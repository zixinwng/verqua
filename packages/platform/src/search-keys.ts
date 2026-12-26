import type { Context, Hono, MiddlewareHandler } from "hono";
import { sha256Hex } from "@verqua/shared";
import type { PlatformEnv } from "./auth.js";
import type { PlatformDatabase } from "./db/database.js";
import { randomHex, randomId } from "./ids.js";
import { resolveTenantProject } from "./projects.js";
import { resolveProjectRole } from "./rbac.js";
import {
  SEARCH_API_KEY_SCOPES,
  safeJsonParse,
  type DeliveredSearchKey,
  type GatewayNodeRow,
  type SearchApiKey,
  type SearchApiKeyRow,
  type SearchApiKeyScope,
} from "./types.js";

const VALID_SCOPE_SET = new Set<string>(SEARCH_API_KEY_SCOPES);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export interface GeneratedSearchApiKey {
  key: string;
  keyPrefix: string;
  keyHash: string;
}

export function generateSearchApiKey(): GeneratedSearchApiKey {
  const key = `vq_live_${randomHex(32)}`;
  return {
    key,
    keyPrefix: key.slice(0, 16),
    keyHash: sha256Hex(key),
  };
}

export function parseSearchKeyScopes(raw: string | null | undefined): SearchApiKeyScope[] {
  const parsed = safeJsonParse<unknown>(raw ?? "[]", []);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (entry): entry is SearchApiKeyScope =>
      typeof entry === "string" && VALID_SCOPE_SET.has(entry),
  );
}

export function serializeSearchApiKey(row: SearchApiKeyRow, now: Date): SearchApiKey {
  let status: SearchApiKey["status"] = "active";
  if (row.revoked_at) {
    status = "revoked";
  } else if (row.expires_at && row.expires_at <= now.toISOString()) {
    status = "expired";
  }
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    name: row.name,
    key_prefix: row.key_prefix,
    scopes: parseSearchKeyScopes(row.scopes),
    status,
    expires_at: row.expires_at ?? null,
    revoked_at: row.revoked_at ?? null,
    last_used_at: row.last_used_at ?? null,
    created_by: row.created_by ?? null,
    created_at: row.created_at,
  };
}

export interface SearchKeysDeliveryPayload {
  version: string;
  etag: string;
  items: DeliveredSearchKey[];
}

export async function buildActiveSearchKeysDelivery(
  db: PlatformDatabase,
  tenantId: string,
  projectIdOrSlug?: string | null,
  now: Date = new Date(),
): Promise<SearchKeysDeliveryPayload> {
  const nowIso = now.toISOString();
  const params: unknown[] = [tenantId, nowIso];
  let projectFilter = "";
  if (projectIdOrSlug && projectIdOrSlug.trim().length > 0) {
    const project = await resolveTenantProject(db, tenantId, projectIdOrSlug);
    if (!project) {
      const version = `sak-${sha256Hex("[]").slice(0, 12)}`;
      return { version, etag: `"${version}"`, items: [] };
    }
    projectFilter = "AND k.project_id = ?";
    params.push(project.id);
  }
  const rows = await db.all<{
    key_hash: string;
    project_slug: string;
    scopes: string;
    expires_at: string | null;
  }>(
    `SELECT k.key_hash, p.slug AS project_slug, k.scopes, k.expires_at
     FROM search_api_keys k
     INNER JOIN projects p ON p.id = k.project_id AND p.tenant_id = k.tenant_id
     WHERE k.tenant_id = ?
       AND k.revoked_at IS NULL
       AND (k.expires_at IS NULL OR k.expires_at > ?)
       ${projectFilter}
     ORDER BY k.created_at ASC, k.id ASC`,
    params,
  );
  const items: DeliveredSearchKey[] = rows.map((row) => ({
    key_hash: row.key_hash,
    project_slug: row.project_slug,
    scopes: parseSearchKeyScopes(row.scopes),
    expires_at: row.expires_at ?? null,
  }));
  const version = `sak-${sha256Hex(JSON.stringify(items)).slice(0, 12)}`;
  return { version, etag: `"${version}"`, items };
}

function ifNoneMatchMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  const trimmed = header.trim();
  if (trimmed === "*") return true;
  return trimmed
    .split(",")
    .map((entry) => entry.trim().replace(/^W\//iu, ""))
    .some((entry) => entry === etag || entry === etag.replace(/^W\//iu, ""));
}

async function canManageProjectSearchKeys(
  db: PlatformDatabase,
  c: Context<PlatformEnv>,
  projectId: string,
): Promise<boolean> {
  const actor = c.get("auth");
  const tenant = c.get("tenant");
  if (!actor || !tenant) return false;
  if (actor.type === "token") {
    const scopes = actor.scopes ?? [];
    return scopes.includes("admin") || scopes.includes("*");
  }
  if (actor.role === "owner" || actor.role === "admin") return true;
  const userId = actor.userId ?? actor.id;
  const role = await resolveProjectRole(db, tenant.id, projectId, userId, actor.role ?? null);
  return role === "project_admin";
}

async function notifyGatewaysOfKeyRevocation(
  db: PlatformDatabase,
  deps: {
    tenantId: string;
    projectSlug: string;
    tenantSettings: string;
    now: Date;
    fetchImpl?: typeof fetch;
    gatewayInternalToken?: string;
  },
): Promise<number> {
  const nodes = await db.all<GatewayNodeRow>(
    `SELECT id, tenant_id, node_id, host, admin_url, project_slugs_json, active_versions_json,
            blocklist_version, fail_open_count, total_requests, last_heartbeat_at, created_at
     FROM gateway_nodes WHERE tenant_id = ?`,
    [deps.tenantId],
  );
  const settings = safeJsonParse<Record<string, unknown>>(deps.tenantSettings, {});
  const token =
    deps.gatewayInternalToken ??
    (typeof settings.gateway_internal_token === "string"
      ? settings.gateway_internal_token
      : undefined);
  const fetchImpl = deps.fetchImpl ?? fetch;
  let invalidated = 0;

  for (const node of nodes) {
    if (!node.admin_url) continue;
    const lastHeartbeatMs = Date.parse(node.last_heartbeat_at);
    const isOnline =
      Number.isFinite(lastHeartbeatMs) && deps.now.getTime() - lastHeartbeatMs <= 90_000;
    if (!isOnline) continue;
    const slugs = safeJsonParse<unknown>(node.project_slugs_json, []);
    const matchesProject =
      !Array.isArray(slugs) ||
      slugs.length === 0 ||
      slugs.includes(deps.projectSlug);
    if (!matchesProject) continue;
    const url = `${node.admin_url.replace(/\/+$/u, "")}/internal/cache/invalidate`;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (token) {
      headers.authorization = `Bearer ${token}`;
      headers["x-searchlab-internal-token"] = token;
    }
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ node_id: node.node_id, reason: "search_api_key_revoked" }),
      });
      if (response.ok) invalidated += 1;
    } catch {
      // Best-effort invalidation: gateways also refresh via polling.
    }
  }
  return invalidated;
}

export function mountSearchKeyRoutes(
  app: Hono<PlatformEnv>,
  deps: {
    db: PlatformDatabase;
    now: () => Date;
    fetchImpl?: typeof fetch;
    gatewayInternalToken?: string;
    audit: (
      c: Context<PlatformEnv>,
      action: string,
      resourceType: string,
      resourceId: string | null,
      detail?: Record<string, unknown>,
    ) => Promise<void>;
  },
  auth: MiddlewareHandler<PlatformEnv>,
  requireDeliveryScope: MiddlewareHandler<PlatformEnv>,
): void {
  const { db, now } = deps;

  app.get("/projects/:projectId/search-keys", auth, async (c) => {
    const tenant = c.get("tenant");
    const project = await resolveTenantProject(db, tenant.id, c.req.param("projectId"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    if (!(await canManageProjectSearchKeys(db, c, project.id))) {
      return c.json({ error: "forbidden", reason: "insufficient_project_role" }, 403);
    }
    const rows = await db.all<SearchApiKeyRow>(
      `SELECT id, tenant_id, project_id, name, key_prefix, key_hash, scopes,
              expires_at, revoked_at, last_used_at, created_by, created_at
       FROM search_api_keys
       WHERE tenant_id = ? AND project_id = ?
       ORDER BY created_at DESC, id DESC`,
      [tenant.id, project.id],
    );
    const current = now();
    return c.json({ items: rows.map((row) => serializeSearchApiKey(row, current)) });
  });

  app.post("/projects/:projectId/search-keys", auth, async (c) => {
    const tenant = c.get("tenant");
    const project = await resolveTenantProject(db, tenant.id, c.req.param("projectId"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    if (!(await canManageProjectSearchKeys(db, c, project.id))) {
      return c.json({ error: "forbidden", reason: "insufficient_project_role" }, 403);
    }
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_request" }, 400);
    }
    if (!isRecord(body) || !isNonEmptyString(body.name)) {
      return c.json({ error: "invalid_request", field: "name" }, 400);
    }
    let scopes: SearchApiKeyScope[] = [...SEARCH_API_KEY_SCOPES];
    if (body.scopes !== undefined) {
      if (
        !Array.isArray(body.scopes) ||
        body.scopes.length === 0 ||
        !body.scopes.every(
          (entry) => typeof entry === "string" && VALID_SCOPE_SET.has(entry),
        )
      ) {
        return c.json({ error: "invalid_request", field: "scopes" }, 400);
      }
      scopes = [...new Set(body.scopes as SearchApiKeyScope[])];
    }
    let expiresAt: string | null = null;
    if (body.expires_at !== undefined && body.expires_at !== null && body.expires_at !== "") {
      if (typeof body.expires_at !== "string" || Number.isNaN(Date.parse(body.expires_at))) {
        return c.json({ error: "invalid_request", field: "expires_at" }, 400);
      }
      expiresAt = new Date(Date.parse(body.expires_at)).toISOString();
    }
    const generated = generateSearchApiKey();
    const id = randomId("sak");
    const current = now();
    const at = current.toISOString();
    const actor = c.get("auth");
    await db.run(
      `INSERT INTO search_api_keys
        (id, tenant_id, project_id, name, key_prefix, key_hash, scopes,
         expires_at, revoked_at, last_used_at, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        tenant.id,
        project.id,
        body.name.trim(),
        generated.keyPrefix,
        generated.keyHash,
        JSON.stringify(scopes),
        expiresAt,
        null,
        null,
        actor.userId ?? actor.id,
        at,
      ],
    );
    const created = await db.get<SearchApiKeyRow>(
      `SELECT id, tenant_id, project_id, name, key_prefix, key_hash, scopes,
              expires_at, revoked_at, last_used_at, created_by, created_at
       FROM search_api_keys WHERE id = ?`,
      [id],
    );
    await deps.audit(c, "search_api_key.created", "search_api_key", id, {
      project_id: project.id,
      project_slug: project.slug,
      name: body.name.trim(),
      key_prefix: generated.keyPrefix,
      scopes,
      expires_at: expiresAt,
    });
    return c.json(
      {
        item: serializeSearchApiKey(created!, current),
        key: generated.key,
      },
      201,
    );
  });

  app.delete("/projects/:projectId/search-keys/:keyId", auth, async (c) => {
    const tenant = c.get("tenant");
    const project = await resolveTenantProject(db, tenant.id, c.req.param("projectId"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    if (!(await canManageProjectSearchKeys(db, c, project.id))) {
      return c.json({ error: "forbidden", reason: "insufficient_project_role" }, 403);
    }
    const keyId = c.req.param("keyId");
    const existing = await db.get<SearchApiKeyRow>(
      `SELECT id, tenant_id, project_id, name, key_prefix, key_hash, scopes,
              expires_at, revoked_at, last_used_at, created_by, created_at
       FROM search_api_keys WHERE id = ? AND tenant_id = ? AND project_id = ?`,
      [keyId, tenant.id, project.id],
    );
    if (!existing) return c.json({ error: "not_found" }, 404);
    const current = now();
    const revokedAt = existing.revoked_at ?? current.toISOString();
    if (!existing.revoked_at) {
      await db.run(
        `UPDATE search_api_keys SET revoked_at = ? WHERE id = ? AND tenant_id = ?`,
        [revokedAt, keyId, tenant.id],
      );
      await deps.audit(c, "search_api_key.revoked", "search_api_key", keyId, {
        project_id: project.id,
        project_slug: project.slug,
        key_prefix: existing.key_prefix,
      });
    }
    const invalidatedGateways = await notifyGatewaysOfKeyRevocation(db, {
      tenantId: tenant.id,
      projectSlug: project.slug,
      tenantSettings: tenant.settings,
      now: current,
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      ...(deps.gatewayInternalToken
        ? { gatewayInternalToken: deps.gatewayInternalToken }
        : {}),
    });
    return c.json({
      id: keyId,
      revoked: true,
      revoked_at: revokedAt,
      invalidated_gateways: invalidatedGateways,
    });
  });

  app.get("/delivery/search-keys/active", auth, requireDeliveryScope, async (c) => {
    const tenant = c.get("tenant");
    const payload = await buildActiveSearchKeysDelivery(
      db,
      tenant.id,
      c.req.query("project_id") ?? c.req.query("project_slug"),
      now(),
    );
    c.header("ETag", payload.etag);
    c.header("Cache-Control", "private, max-age=15");
    c.header("Vary", "Authorization");
    if (ifNoneMatchMatches(c.req.header("if-none-match"), payload.etag)) {
      return c.body(null, 304);
    }
    return c.json(payload);
  });
}
