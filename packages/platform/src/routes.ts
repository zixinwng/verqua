import { Hono, type Context } from "hono";
import {
  AdapterError,
  dryRunSearchEngine,
  introspectSearchEngine,
  type SearchEngineAuth,
  type SearchEngineFlavor,
} from "@verqua/adapters";
import {
  ENABLED_MODULES,
  type ConnectorFieldMapping,
  type EnabledModule,
  type PushdownExcludeFilter,
  type PushdownScoreBoost,
} from "@verqua/shared";
import { resolveProjectConnectorSchema } from "./adapter-resolver.js";
import { requireAuth, requireRole, requireScope, type PlatformEnv } from "./auth.js";
import { appendAudit } from "./audit.js";
import { isUsableLlmProvider } from "./ai/index.js";
import { openAiCompatibleHeaders } from "./ai/providers.js";
import {
  decryptSecret,
  encryptSecret,
  type EncryptionKeyInput,
} from "./crypto.js";
import type { PlatformDatabase } from "./db/database.js";
import { randomId } from "./ids.js";
import { hashPassword, validatePasswordStrength, verifyPassword } from "./password.js";
import { signSessionToken, SESSION_TTL_SECONDS } from "./session.js";
import { generateApiToken, parseTokenScopes } from "./tokens.js";
import {
  normalizeGatewayPublicUrl,
  normalizeProjectAiCapabilities,
  normalizeProjectApprovalPolicy,
  parseProjectAiCapabilitiesInput,
  parseProjectApprovalPolicyInput,
  resolveTenantProject,
  serializeProject,
} from "./projects.js";
import { mountSearchKeyRoutes } from "./search-keys.js";
import { mountQuerySetRoutes } from "./query-sets.js";
import { mountRbacRoutes, resolveProjectRole } from "./rbac.js";
import { mountGatewayRoutes } from "./gateways.js";
import {
  ChangeRequestService,
} from "./change-requests.js";
import { mountChangeRequestRoutes } from "./change-request-routes.js";
import {
  parseEnabledModules,
  safeJsonParse,
  serializeTenant,
  type ApiTokenRow,
  type AuditLogRow,
  type ConnectorRow,
  type LlmProviderRow,
  type MembershipRow,
  type OutboundWebhookRow,
  type ProjectRow,
  type ProjectStatus,
  type TenantRow,
  type UserRow,
} from "./types.js";

export interface PlatformRoutesDeps {
  db: PlatformDatabase;
  sessionSecret: string;
  encryptionKey: EncryptionKeyInput;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  sessionTtlSeconds?: number;
  connectorTestTimeoutMs?: number;
  llmTestTimeoutMs?: number;
  gatewayInternalToken?: string;
  changeRequests?: ChangeRequestService;
}

const CONNECTOR_TYPES = ["demo", "rest_json", "elasticsearch", "opensearch"] as const;
const LLM_KINDS = ["openai_compatible", "workers_ai"] as const;
type ConnectorType = (typeof CONNECTOR_TYPES)[number];
type LlmProviderKind = (typeof LLM_KINDS)[number];

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  if (!value.every((item) => typeof item === "string")) return null;
  return value as string[];
}

async function readJsonObject(c: Context): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await c.req.json();
    return isRecord(body) ? body : null;
  } catch {
    return null;
  }
}

function serializeToken(row: ApiTokenRow) {
  return {
    id: row.id,
    name: row.name,
    token_prefix: row.token_prefix,
    scopes: parseTokenScopes(row.scopes),
    expires_at: row.expires_at,
    revoked_at: row.revoked_at,
    created_by: row.created_by,
    created_at: row.created_at,
  };
}

function serializeConnector(row: ConnectorRow) {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    config: safeJsonParse<Record<string, unknown>>(row.config_json, {}),
    is_default: Boolean(row.is_default),
    has_secret: Boolean(row.encrypted_secrets),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function serializeLlmProvider(row: LlmProviderRow) {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    base_url: row.base_url,
    model: row.model,
    is_default: Boolean(row.is_default),
    has_api_key: Boolean(row.encrypted_api_key),
    created_at: row.created_at,
  };
}

async function tenantHasUsableDefaultLlm(
  db: PlatformDatabase,
  tenantId: string,
): Promise<boolean> {
  const rows = await db.all<LlmProviderRow>(
    `SELECT id, tenant_id, name, kind, base_url, model, encrypted_api_key, is_default, created_at
     FROM llm_providers WHERE tenant_id = ? AND is_default = ?`,
    [tenantId, true],
  );
  return rows.some((row) => isUsableLlmProvider(row));
}

async function ensureTenantUsableDefaultLlm(
  db: PlatformDatabase,
  tenantId: string,
  options: { excludeId?: string } = {},
): Promise<void> {
  const rows = await db.all<LlmProviderRow>(
    `SELECT id, tenant_id, name, kind, base_url, model, encrypted_api_key, is_default, created_at
     FROM llm_providers WHERE tenant_id = ?
     ORDER BY created_at ASC, id ASC`,
    [tenantId],
  );
  const usable = rows.filter((row) => isUsableLlmProvider(row));
  if (usable.some((row) => Boolean(row.is_default))) return;
  const candidate = usable.find((row) => row.id !== options.excludeId) ?? null;
  if (!candidate) return;
  await db.run("UPDATE llm_providers SET is_default = ? WHERE tenant_id = ?", [false, tenantId]);
  await db.run("UPDATE llm_providers SET is_default = ? WHERE tenant_id = ? AND id = ?", [
    true,
    tenantId,
    candidate.id,
  ]);
}

function serializeWebhook(row: OutboundWebhookRow) {
  const events = safeJsonParse<unknown>(row.events, []);
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    events: Array.isArray(events)
      ? events.filter((value): value is string => typeof value === "string")
      : [],
    enabled: Boolean(row.enabled),
    has_secret: Boolean(row.encrypted_secret),
    created_at: row.created_at,
  };
}

export function createPlatformRoutes(deps: PlatformRoutesDeps): Hono<PlatformEnv> {
  const app = new Hono<PlatformEnv>();
  const db = deps.db;
  const now = (): Date => (deps.now ? deps.now() : new Date());
  const auth = requireAuth({
    db,
    sessionSecret: deps.sessionSecret,
    now,
  });

  async function audit(
    c: Context<PlatformEnv>,
    action: string,
    resourceType: string,
    resourceId: string | null,
    detail?: Record<string, unknown>,
  ): Promise<void> {
    const actor = c.get("auth");
    const tenant = c.get("tenant");
    await appendAudit(db, {
      tenantId: tenant.id,
      actorId: actor.userId ?? actor.id,
      actorType: actor.type,
      action,
      resourceType,
      resourceId,
      detail: detail ?? null,
      now: now(),
    });
  }

  /* ---------------------------------------------------------------- */
  /* Auth                                                             */
  /* ---------------------------------------------------------------- */

  app.post("/auth/login", async (c) => {
    const body = await readJsonObject(c);
    if (!body || !isNonEmptyString(body.email) || typeof body.password !== "string") {
      return c.json({ error: "invalid_request" }, 400);
    }
    const user = await db.get<UserRow>(
      "SELECT id, email, name, password_hash, created_at FROM users WHERE lower(email) = lower(?)",
      [body.email.trim()],
    );
    if (!user || !(await verifyPassword(body.password, user.password_hash))) {
      return c.json({ error: "invalid_credentials" }, 401);
    }
    const memberships = await db.all<
      MembershipRow & {
        slug: string;
        tenant_name: string;
        enabled_modules: string;
        settings: string;
        tenant_created_at: string;
        tenant_updated_at: string;
      }
    >(
      `SELECT m.id, m.tenant_id, m.user_id, m.role, m.created_at,
              t.slug, t.name AS tenant_name, t.enabled_modules, t.settings,
              t.created_at AS tenant_created_at, t.updated_at AS tenant_updated_at
       FROM memberships m
       INNER JOIN tenants t ON t.id = m.tenant_id
       WHERE m.user_id = ?`,
      [user.id],
    );
    if (memberships.length === 0) {
      return c.json({ error: "invalid_credentials" }, 401);
    }
    let membership = memberships[0]!;
    const requestedTenant =
      isNonEmptyString(body.tenant_id)
        ? { kind: "id" as const, value: body.tenant_id.trim() }
        : isNonEmptyString(body.tenant_slug)
          ? { kind: "slug" as const, value: body.tenant_slug.trim() }
          : null;
    if (requestedTenant) {
      const matched = memberships.find((item) =>
        requestedTenant.kind === "id"
          ? item.tenant_id === requestedTenant.value
          : item.slug === requestedTenant.value,
      );
      if (!matched) return c.json({ error: "tenant_not_found" }, 403);
      membership = matched;
    } else if (memberships.length > 1) {
      return c.json({ error: "tenant_required" }, 400);
    }
    const tenantRow: TenantRow = {
      id: membership.tenant_id,
      slug: membership.slug,
      name: membership.tenant_name,
      enabled_modules: membership.enabled_modules,
      settings: membership.settings,
      created_at: membership.tenant_created_at,
      updated_at: membership.tenant_updated_at,
    };
    const ttlSeconds = deps.sessionTtlSeconds ?? SESSION_TTL_SECONDS;
    const token = signSessionToken(
      { userId: user.id, tenantId: tenantRow.id, role: membership.role },
      deps.sessionSecret,
      { ttlSeconds, now: now() },
    );
    return c.json({
      token,
      token_type: "bearer",
      expires_in: ttlSeconds,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        created_at: user.created_at,
      },
      tenant: serializeTenant(tenantRow),
      role: membership.role,
    });
  });

  app.post("/auth/change-password", auth, async (c) => {
    const actor = c.get("auth");
    if (actor.type !== "user") {
      return c.json({ error: "forbidden", reason: "user_session_required" }, 403);
    }
    const userId = actor.userId ?? actor.id;
    if (!actor.role) return c.json({ error: "unauthorized" }, 401);
    const body = await readJsonObject(c);
    if (!body || !isNonEmptyString(body.current_password)) {
      return c.json({ error: "invalid_request", field: "current_password" }, 400);
    }
    if (!isNonEmptyString(body.new_password)) {
      return c.json({ error: "invalid_request", field: "new_password" }, 400);
    }
    const currentPassword = body.current_password;
    const newPassword = body.new_password;
    const user = await db.get<{ id: string; password_hash: string }>(
      "SELECT id, password_hash FROM users WHERE id = ?",
      [userId],
    );
    if (!user) return c.json({ error: "unauthorized" }, 401);
    if (!(await verifyPassword(currentPassword, user.password_hash))) {
      return c.json({ error: "invalid_current_password" }, 400);
    }
    const strength = validatePasswordStrength(newPassword);
    if (!strength.ok) {
      return c.json({ error: "weak_password", reason: strength.reason }, 400);
    }
    const passwordHash = await hashPassword(newPassword);
    await db.run("UPDATE users SET password_hash = ? WHERE id = ?", [passwordHash, userId]);
    await audit(c, "user.password_changed", "user", userId);

    const tenant = c.get("tenant");
    const ttlSeconds = deps.sessionTtlSeconds ?? SESSION_TTL_SECONDS;
    const token = signSessionToken(
      { userId, tenantId: tenant.id, role: actor.role },
      deps.sessionSecret,
      { ttlSeconds, now: now() },
    );
    return c.json({
      ok: true,
      token,
      token_type: "bearer",
      expires_in: ttlSeconds,
    });
  });

  app.get("/auth/me", auth, async (c) => {
    const actor = c.get("auth");
    const user = c.get("user");
    const tenant = c.get("tenant");
    let projectRoles: Array<{
      project_id: string;
      project_slug: string;
      project_name: string;
      role: string;
    }> = [];
    if (user && actor.type === "user") {
      const projects = await db.all<{ id: string; slug: string; name: string }>(
        `SELECT id, slug, name FROM projects
         WHERE tenant_id = ?
         ORDER BY is_default DESC, created_at ASC, id ASC`,
        [tenant.id],
      );
      const resolved = await Promise.all(
        projects.map(async (project) => ({
          project_id: project.id,
          project_slug: project.slug,
          project_name: project.name,
          role: await resolveProjectRole(
            db,
            tenant.id,
            project.id,
            user.id,
            actor.role ?? null,
          ),
        })),
      );
      projectRoles = resolved.filter(
        (item): item is typeof item & { role: string } => item.role !== null,
      );
    }
    return c.json({
      auth: actor,
      user: user
        ? { id: user.id, email: user.email, name: user.name, created_at: user.created_at }
        : null,
      tenant: serializeTenant(tenant),
      project_roles: projectRoles,
    });
  });

  /* ---------------------------------------------------------------- */
  /* Tenant and module switches                                       */
  /* ---------------------------------------------------------------- */

  app.get("/tenant", auth, (c) => {
    return c.json(serializeTenant(c.get("tenant")));
  });

  app.patch("/tenant", auth, requireRole("admin"), async (c) => {
    const body = await readJsonObject(c);
    if (!body) return c.json({ error: "invalid_request" }, 400);
    const tenant = c.get("tenant");
    const sets: string[] = [];
    const params: unknown[] = [];
    const fields: string[] = [];
    if (body.name !== undefined) {
      if (!isNonEmptyString(body.name)) {
        return c.json({ error: "invalid_request", field: "name" }, 400);
      }
      sets.push("name = ?");
      params.push(body.name.trim());
      fields.push("name");
    }
    if (body.slug !== undefined) {
      if (!isNonEmptyString(body.slug)) {
        return c.json({ error: "invalid_request", field: "slug" }, 400);
      }
      sets.push("slug = ?");
      params.push(body.slug.trim());
      fields.push("slug");
    }
    if (body.settings !== undefined) {
      if (!isRecord(body.settings)) {
        return c.json({ error: "invalid_request", field: "settings" }, 400);
      }
      sets.push("settings = ?");
      params.push(JSON.stringify(body.settings));
      fields.push("settings");
    }
    if (sets.length === 0) {
      return c.json({ error: "invalid_request" }, 400);
    }
    sets.push("updated_at = ?");
    params.push(now().toISOString());
    params.push(tenant.id);
    await db.run(`UPDATE tenants SET ${sets.join(", ")} WHERE id = ?`, params);
    const updated = await db.get<TenantRow>(
      "SELECT id, slug, name, enabled_modules, settings, created_at, updated_at FROM tenants WHERE id = ?",
      [tenant.id],
    );
    await audit(c, "tenant.updated", "tenant", tenant.id, { fields });
    return c.json(serializeTenant(updated!));
  });

  app.patch("/modules", auth, requireRole("admin"), async (c) => {
    return c.json(
      {
        error: "module_switches_deprecated",
        replacement: "/v1/platform/projects/:id",
      },
      410,
    );
  });

  /* ---------------------------------------------------------------- */
  /* API tokens                                                       */
  /* ---------------------------------------------------------------- */

  app.get("/api-tokens", auth, requireRole("admin"), async (c) => {
    const tenant = c.get("tenant");
    const rows = await db.all<ApiTokenRow>(
      `SELECT id, tenant_id, name, token_hash, token_prefix, scopes, expires_at, revoked_at, created_by, created_at
       FROM api_tokens WHERE tenant_id = ? ORDER BY created_at ASC, id ASC`,
      [tenant.id],
    );
    return c.json({ items: rows.map(serializeToken) });
  });

  app.post("/api-tokens", auth, requireRole("admin"), async (c) => {
    const body = await readJsonObject(c);
    if (!body || !isNonEmptyString(body.name)) {
      return c.json({ error: "invalid_request", field: "name" }, 400);
    }
    const scopes = body.scopes === undefined ? [] : stringArray(body.scopes);
    if (scopes === null) return c.json({ error: "invalid_request", field: "scopes" }, 400);
    let expiresAt: string | null = null;
    if (body.expires_at !== undefined && body.expires_at !== null) {
      if (typeof body.expires_at !== "string" || Number.isNaN(Date.parse(body.expires_at))) {
        return c.json({ error: "invalid_request", field: "expires_at" }, 400);
      }
      expiresAt = new Date(body.expires_at).toISOString();
    }
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    const generated = generateApiToken();
    const id = randomId("tok");
    const at = now().toISOString();
    await db.run(
      `INSERT INTO api_tokens
        (id, tenant_id, name, token_hash, token_prefix, scopes, expires_at, revoked_at, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        tenant.id,
        body.name.trim(),
        generated.tokenHash,
        generated.tokenPrefix,
        JSON.stringify(scopes),
        expiresAt,
        null,
        actor.userId ?? actor.id,
        at,
      ],
    );
    const row = await db.get<ApiTokenRow>(
      `SELECT id, tenant_id, name, token_hash, token_prefix, scopes, expires_at, revoked_at, created_by, created_at
       FROM api_tokens WHERE id = ?`,
      [id],
    );
    await audit(c, "api_token.created", "api_token", id, { scopes });
    return c.json({ token: generated.token, item: serializeToken(row!) }, 201);
  });

  app.get("/api-tokens/:id", auth, requireRole("admin"), async (c) => {
    const tenant = c.get("tenant");
    const row = await db.get<ApiTokenRow>(
      `SELECT id, tenant_id, name, token_hash, token_prefix, scopes, expires_at, revoked_at, created_by, created_at
       FROM api_tokens WHERE id = ? AND tenant_id = ?`,
      [c.req.param("id"), tenant.id],
    );
    if (!row) return c.json({ error: "not_found" }, 404);
    return c.json({ item: serializeToken(row) });
  });

  app.patch("/api-tokens/:id", auth, requireRole("admin"), async (c) => {
    const body = await readJsonObject(c);
    if (!body) return c.json({ error: "invalid_request" }, 400);
    const tenant = c.get("tenant");
    const id = c.req.param("id");
    const existing = await db.get<ApiTokenRow>(
      "SELECT id, tenant_id, name, token_hash, token_prefix, scopes, expires_at, revoked_at, created_by, created_at FROM api_tokens WHERE id = ? AND tenant_id = ?",
      [id, tenant.id],
    );
    if (!existing) return c.json({ error: "not_found" }, 404);
    const sets: string[] = [];
    const params: unknown[] = [];
    if (body.name !== undefined) {
      if (!isNonEmptyString(body.name)) {
        return c.json({ error: "invalid_request", field: "name" }, 400);
      }
      sets.push("name = ?");
      params.push(body.name.trim());
    }
    if (body.scopes !== undefined) {
      const scopes = stringArray(body.scopes);
      if (scopes === null) return c.json({ error: "invalid_request", field: "scopes" }, 400);
      sets.push("scopes = ?");
      params.push(JSON.stringify(scopes));
    }
    if (sets.length === 0) return c.json({ error: "invalid_request" }, 400);
    params.push(id, tenant.id);
    await db.run(
      `UPDATE api_tokens SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`,
      params,
    );
    const updated = await db.get<ApiTokenRow>(
      "SELECT id, tenant_id, name, token_hash, token_prefix, scopes, expires_at, revoked_at, created_by, created_at FROM api_tokens WHERE id = ?",
      [id],
    );
    await audit(c, "api_token.updated", "api_token", id);
    return c.json({ item: serializeToken(updated!) });
  });

  app.delete("/api-tokens/:id", auth, requireRole("admin"), async (c) => {
    const tenant = c.get("tenant");
    const id = c.req.param("id");
    const existing = await db.get<ApiTokenRow>(
      "SELECT id, tenant_id, name, token_hash, token_prefix, scopes, expires_at, revoked_at, created_by, created_at FROM api_tokens WHERE id = ? AND tenant_id = ?",
      [id, tenant.id],
    );
    if (!existing) return c.json({ error: "not_found" }, 404);
    if (!existing.revoked_at) {
      await db.run("UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND tenant_id = ?", [
        now().toISOString(),
        id,
        tenant.id,
      ]);
    }
    await audit(c, "api_token.revoked", "api_token", id);
    return c.json({ id, revoked: true });
  });

  /* ---------------------------------------------------------------- */
  /* Connectors                                                       */
  /* ---------------------------------------------------------------- */

  app.get("/connectors", auth, async (c) => {
    const tenant = c.get("tenant");
    const rows = await db.all<ConnectorRow>(
      `SELECT id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at
       FROM connectors WHERE tenant_id = ? ORDER BY created_at ASC, id ASC`,
      [tenant.id],
    );
    return c.json({ items: rows.map(serializeConnector) });
  });

  app.post("/connectors", auth, requireRole("admin"), async (c) => {
    const body = await readJsonObject(c);
    if (!body || !isNonEmptyString(body.name)) {
      return c.json({ error: "invalid_request", field: "name" }, 400);
    }
    if (
      typeof body.type !== "string" ||
      !(CONNECTOR_TYPES as readonly string[]).includes(body.type)
    ) {
      return c.json({ error: "invalid_request", field: "type" }, 400);
    }
    if (body.config !== undefined && !isRecord(body.config)) {
      return c.json({ error: "invalid_request", field: "config" }, 400);
    }
    const tenant = c.get("tenant");
    const id = randomId("con");
    const at = now().toISOString();
    let encryptedSecrets: string | null = null;
    if (body.secrets !== undefined && body.secrets !== null) {
      const plaintext =
        typeof body.secrets === "string" ? body.secrets : JSON.stringify(body.secrets);
      encryptedSecrets = await encryptSecret(deps.encryptionKey, plaintext);
    }
    const isDefault = body.is_default === true;
    if (isDefault) {
      await db.run("UPDATE connectors SET is_default = ? WHERE tenant_id = ?", [
        false,
        tenant.id,
      ]);
    }
    await db.run(
      `INSERT INTO connectors
        (id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        tenant.id,
        body.name.trim(),
        body.type as ConnectorType,
        JSON.stringify(body.config ?? {}),
        encryptedSecrets,
        isDefault,
        at,
        at,
      ],
    );
    const row = await db.get<ConnectorRow>(
      "SELECT id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at FROM connectors WHERE id = ?",
      [id],
    );
    await audit(c, "connector.created", "connector", id, { type: body.type });
    return c.json({ item: serializeConnector(row!) }, 201);
  });

  app.get("/connectors/project-schema", auth, async (c) => {
    const tenant = c.get("tenant");
    const projectId = c.req.query("project_id")?.trim() ?? "";
    if (!projectId) {
      return c.json({ error: "invalid_request", field: "project_id" }, 400);
    }
    const project = await resolveTenantProject(db, tenant.id, projectId);
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const result = await resolveProjectConnectorSchema(db, tenant.id, project.id);
    return c.json(result);
  });

  app.post("/connectors/introspect", auth, requireRole("admin"), async (c) => {
    const tenant = c.get("tenant");
    const body = await readJsonObject(c);
    if (!body) return c.json({ error: "invalid_request" }, 400);

    let flavor: SearchEngineFlavor = "elasticsearch";
    let baseUrl = "";
    let index = "";
    let configObj: Record<string, unknown> = isRecord(body.config) ? { ...body.config } : {};
    let secretsObj: Record<string, unknown> = isRecord(body.secrets) ? { ...body.secrets } : {};

    if (isNonEmptyString(body.connector_id)) {
      const row = await db.get<ConnectorRow>(
        "SELECT id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at FROM connectors WHERE id = ? AND tenant_id = ?",
        [body.connector_id.trim(), tenant.id],
      );
      if (!row) return c.json({ error: "not_found" }, 404);
      if (row.type !== "elasticsearch" && row.type !== "opensearch") {
        return c.json(
          { error: "unsupported_connector_type", message: "only elasticsearch/opensearch connectors support introspection" },
          400,
        );
      }
      flavor = row.type;
      configObj = { ...safeJsonParse<Record<string, unknown>>(row.config_json, {}), ...configObj };
      if (row.encrypted_secrets) {
        try {
          const decrypted = await decryptSecret(deps.encryptionKey, row.encrypted_secrets);
          secretsObj = { ...safeJsonParse<Record<string, unknown>>(decrypted, {}), ...secretsObj };
        } catch {
          // proceed with draft secrets if decryption fails
        }
      }
    } else if (body.type === "elasticsearch" || body.type === "opensearch") {
      flavor = body.type;
    }

    baseUrl =
      (isNonEmptyString(body.baseUrl) ? body.baseUrl.trim() : "") ||
      (isNonEmptyString(body.base_url) ? body.base_url.trim() : "") ||
      (isNonEmptyString(configObj.baseUrl) ? configObj.baseUrl.trim() : "") ||
      (isNonEmptyString(configObj.base_url) ? configObj.base_url.trim() : "") ||
      (isNonEmptyString(configObj.endpoint) ? configObj.endpoint.trim() : "");
    index =
      (isNonEmptyString(body.index) ? body.index.trim() : "") ||
      (isNonEmptyString(configObj.index) ? configObj.index.trim() : "");

    if (!baseUrl || !index) {
      return c.json(
        { error: "invalid_connector_config", message: "baseUrl and index are required" },
        400,
      );
    }

    let authHeader: SearchEngineAuth | undefined;
    if (isRecord(body.auth)) {
      if (body.auth.type === "api_key" && isNonEmptyString(body.auth.apiKey)) {
        authHeader = { type: "api_key", apiKey: body.auth.apiKey };
      } else if (
        body.auth.type === "basic" &&
        isNonEmptyString(body.auth.username) &&
        typeof body.auth.password === "string"
      ) {
        authHeader = { type: "basic", username: body.auth.username, password: body.auth.password };
      }
    }
    if (!authHeader) {
      const apiKey =
        typeof secretsObj.api_key === "string" && secretsObj.api_key
          ? secretsObj.api_key
          : typeof secretsObj.token === "string" && secretsObj.token
            ? secretsObj.token
            : undefined;
      if (apiKey) {
        authHeader = { type: "api_key", apiKey };
      } else if (
        typeof secretsObj.username === "string" &&
        secretsObj.username &&
        typeof secretsObj.password === "string"
      ) {
        authHeader = { type: "basic", username: secretsObj.username, password: secretsObj.password };
      }
    }

    const timeoutMs =
      typeof body.timeoutMs === "number" && Number.isFinite(body.timeoutMs)
        ? body.timeoutMs
        : typeof configObj.timeoutMs === "number" && Number.isFinite(configObj.timeoutMs)
          ? configObj.timeoutMs
          : deps.connectorTestTimeoutMs ?? 5000;

    try {
      const result = await introspectSearchEngine({
        flavor,
        baseUrl,
        index,
        ...(authHeader ? { auth: authHeader } : {}),
        timeoutMs,
        ...(deps.fetchImpl ? { fetch: deps.fetchImpl } : {}),
      });
      return c.json(result);
    } catch (error) {
      if (error instanceof AdapterError) {
        return c.json({ error: error.code, message: error.message }, 502);
      }
      return c.json(
        { error: "introspect_failed", message: error instanceof Error ? error.message : String(error) },
        502,
      );
    }
  });

  app.post("/connectors/dry-run", auth, requireRole("admin"), async (c) => {
    const tenant = c.get("tenant");
    const body = await readJsonObject(c);
    if (!body || !isNonEmptyString(body.query)) {
      return c.json({ error: "invalid_request", field: "query" }, 400);
    }

    let flavor: SearchEngineFlavor = "elasticsearch";
    let configObj: Record<string, unknown> = isRecord(body.config) ? { ...body.config } : {};
    let secretsObj: Record<string, unknown> = isRecord(body.secrets) ? { ...body.secrets } : {};

    if (isNonEmptyString(body.connector_id)) {
      const row = await db.get<ConnectorRow>(
        "SELECT id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at FROM connectors WHERE id = ? AND tenant_id = ?",
        [body.connector_id.trim(), tenant.id],
      );
      if (!row) return c.json({ error: "not_found" }, 404);
      if (row.type !== "elasticsearch" && row.type !== "opensearch") {
        return c.json(
          { error: "unsupported_connector_type", message: "only elasticsearch/opensearch connectors support dry-run" },
          400,
        );
      }
      flavor = row.type;
      configObj = { ...safeJsonParse<Record<string, unknown>>(row.config_json, {}), ...configObj };
      if (row.encrypted_secrets) {
        try {
          const decrypted = await decryptSecret(deps.encryptionKey, row.encrypted_secrets);
          secretsObj = { ...safeJsonParse<Record<string, unknown>>(decrypted, {}), ...secretsObj };
        } catch {
          // ignore
        }
      }
    } else if (body.type === "elasticsearch" || body.type === "opensearch") {
      flavor = body.type;
    }

    const baseUrl =
      (isNonEmptyString(body.baseUrl) ? body.baseUrl.trim() : "") ||
      (isNonEmptyString(configObj.baseUrl) ? configObj.baseUrl.trim() : "") ||
      (isNonEmptyString(configObj.base_url) ? configObj.base_url.trim() : "") ||
      (isNonEmptyString(configObj.endpoint) ? configObj.endpoint.trim() : "");
    const index =
      (isNonEmptyString(body.index) ? body.index.trim() : "") ||
      (isNonEmptyString(configObj.index) ? configObj.index.trim() : "");
    if (!baseUrl || !index) {
      return c.json(
        { error: "invalid_connector_config", message: "baseUrl and index are required" },
        400,
      );
    }

    let authHeader: SearchEngineAuth | undefined;
    const apiKey =
      typeof secretsObj.api_key === "string" && secretsObj.api_key
        ? secretsObj.api_key
        : typeof secretsObj.token === "string" && secretsObj.token
          ? secretsObj.token
          : undefined;
    if (apiKey) {
      authHeader = { type: "api_key", apiKey };
    } else if (
      typeof secretsObj.username === "string" &&
      secretsObj.username &&
      typeof secretsObj.password === "string"
    ) {
      authHeader = { type: "basic", username: secretsObj.username, password: secretsObj.password };
    }

    const schema = Array.isArray(body.schema)
      ? (body.schema as ConnectorFieldMapping[])
      : Array.isArray(configObj.schema)
        ? (configObj.schema as ConnectorFieldMapping[])
        : undefined;
    const timeoutMs =
      typeof configObj.timeoutMs === "number" && Number.isFinite(configObj.timeoutMs)
        ? configObj.timeoutMs
        : deps.connectorTestTimeoutMs ?? 5000;

    try {
      const result = await dryRunSearchEngine(
        flavor,
        {
          baseUrl,
          index,
          ...(authHeader ? { auth: authHeader } : {}),
          ...(schema ? { schema } : {}),
          ...(Array.isArray(configObj.search_fields)
            ? {
                search_fields: configObj.search_fields.filter(
                  (f): f is string => typeof f === "string",
                ),
              }
            : {}),
          ...(typeof configObj.category_field === "string"
            ? { category_field: configObj.category_field }
            : {}),
          ...(isRecord(configObj.fields)
            ? { fields: configObj.fields as Record<string, string> }
            : {}),
          timeoutMs,
          ...(deps.fetchImpl ? { fetch: deps.fetchImpl } : {}),
        },
        {
          query: body.query.trim(),
          top_k:
            typeof body.top_k === "number" && Number.isInteger(body.top_k) && body.top_k > 0
              ? Math.min(body.top_k, 50)
              : 10,
          ...(isRecord(body.filters) ? { filters: body.filters } : {}),
          ...(Array.isArray(body.exclude_filters)
            ? { exclude_filters: body.exclude_filters as PushdownExcludeFilter[] }
            : {}),
          ...(Array.isArray(body.score_boosts)
            ? { score_boosts: body.score_boosts as PushdownScoreBoost[] }
            : {}),
        },
      );
      return c.json(result);
    } catch (error) {
      if (error instanceof AdapterError) {
        return c.json({ error: error.code, message: error.message }, 502);
      }
      return c.json(
        { error: "dry_run_failed", message: error instanceof Error ? error.message : String(error) },
        502,
      );
    }
  });

  app.get("/connectors/:id", auth, async (c) => {
    const tenant = c.get("tenant");
    const row = await db.get<ConnectorRow>(
      "SELECT id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at FROM connectors WHERE id = ? AND tenant_id = ?",
      [c.req.param("id"), tenant.id],
    );
    if (!row) return c.json({ error: "not_found" }, 404);
    return c.json({ item: serializeConnector(row) });
  });

  app.patch("/connectors/:id", auth, requireRole("admin"), async (c) => {
    const body = await readJsonObject(c);
    if (!body) return c.json({ error: "invalid_request" }, 400);
    const tenant = c.get("tenant");
    const id = c.req.param("id");
    const existing = await db.get<ConnectorRow>(
      "SELECT id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at FROM connectors WHERE id = ? AND tenant_id = ?",
      [id, tenant.id],
    );
    if (!existing) return c.json({ error: "not_found" }, 404);
    const sets: string[] = [];
    const params: unknown[] = [];
    if (body.name !== undefined) {
      if (!isNonEmptyString(body.name)) {
        return c.json({ error: "invalid_request", field: "name" }, 400);
      }
      sets.push("name = ?");
      params.push(body.name.trim());
    }
    if (body.type !== undefined) {
      if (
        typeof body.type !== "string" ||
        !(CONNECTOR_TYPES as readonly string[]).includes(body.type)
      ) {
        return c.json({ error: "invalid_request", field: "type" }, 400);
      }
      sets.push("type = ?");
      params.push(body.type);
    }
    if (body.config !== undefined) {
      if (!isRecord(body.config)) {
        return c.json({ error: "invalid_request", field: "config" }, 400);
      }
      sets.push("config_json = ?");
      params.push(JSON.stringify(body.config));
    }
    if (body.secrets !== undefined) {
      if (body.secrets === null) {
        sets.push("encrypted_secrets = ?");
        params.push(null);
      } else {
        const plaintext =
          typeof body.secrets === "string" ? body.secrets : JSON.stringify(body.secrets);
        sets.push("encrypted_secrets = ?");
        params.push(await encryptSecret(deps.encryptionKey, plaintext));
      }
    }
    if (body.is_default !== undefined) {
      const isDefault = body.is_default === true;
      if (isDefault) {
        await db.run(
          "UPDATE connectors SET is_default = ? WHERE tenant_id = ? AND id != ?",
          [false, tenant.id, id],
        );
      }
      sets.push("is_default = ?");
      params.push(isDefault);
    }
    if (sets.length === 0) return c.json({ error: "invalid_request" }, 400);
    sets.push("updated_at = ?");
    params.push(now().toISOString(), id, tenant.id);
    await db.run(
      `UPDATE connectors SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`,
      params,
    );
    const updated = await db.get<ConnectorRow>(
      "SELECT id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at FROM connectors WHERE id = ?",
      [id],
    );
    await audit(c, "connector.updated", "connector", id);
    return c.json({ item: serializeConnector(updated!) });
  });

  app.delete("/connectors/:id", auth, requireRole("admin"), async (c) => {
    const tenant = c.get("tenant");
    const id = c.req.param("id");
    const referencingProjects = await db.all<{ id: string }>(
      `SELECT id FROM projects
       WHERE tenant_id = ? AND (primary_connector_id = ? OR staging_connector_id = ?)
       ORDER BY created_at ASC, id ASC`,
      [tenant.id, id, id],
    );
    if (referencingProjects.length > 0) {
      return c.json(
        {
          error: "connector_in_use",
          project_ids: referencingProjects.map((row) => row.id),
        },
        409,
      );
    }
    const result = await db.run("DELETE FROM connectors WHERE id = ? AND tenant_id = ?", [
      id,
      tenant.id,
    ]);
    if (result.changes === 0) return c.json({ error: "not_found" }, 404);
    await audit(c, "connector.deleted", "connector", id);
    return c.json({ id, deleted: true });
  });

  /* ---------------------------------------------------------------- */
  /* Search Projects                                                  */
  /* ---------------------------------------------------------------- */

  async function validateTenantConnector(
    tenantId: string,
    connectorId: string,
  ): Promise<boolean> {
    const row = await db.get<{ id: string }>(
      "SELECT id FROM connectors WHERE id = ? AND tenant_id = ?",
      [connectorId, tenantId],
    );
    return Boolean(row);
  }

  app.get("/projects", auth, async (c) => {
    const tenant = c.get("tenant");
    const status = c.req.query("status");
    const where = ["tenant_id = ?"];
    const params: unknown[] = [tenant.id];
    if (status === "active" || status === "archived") {
      where.push("status = ?");
      params.push(status);
    }
    const rows = await db.all<ProjectRow>(
      `SELECT id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
              field_mapping_json, approval_policy_json, ai_capabilities_json, gateway_public_url, status, is_default, created_at, updated_at
       FROM projects
       WHERE ${where.join(" AND ")}
       ORDER BY is_default DESC, created_at ASC, id ASC`,
      params,
    );
    return c.json({ items: rows.map(serializeProject) });
  });

  app.post("/projects", auth, requireRole("admin"), async (c) => {
    const body = await readJsonObject(c);
    if (!body || !isNonEmptyString(body.name)) {
      return c.json({ error: "invalid_request", field: "name" }, 400);
    }
    if (!isNonEmptyString(body.slug) || !/^[a-z0-9][a-z0-9-_]*$/u.test(body.slug.trim())) {
      return c.json({ error: "invalid_request", field: "slug" }, 400);
    }
    if (body.field_mapping !== undefined && !isRecord(body.field_mapping)) {
      return c.json({ error: "invalid_request", field: "field_mapping" }, 400);
    }
    let createPolicyJson = "{}";
    if (body.approval_policy !== undefined) {
      const parsedPolicy = parseProjectApprovalPolicyInput(body.approval_policy);
      if (!parsedPolicy) {
        return c.json({ error: "invalid_request", field: "approval_policy" }, 400);
      }
      createPolicyJson = JSON.stringify(parsedPolicy);
    }
    let createAiCapabilitiesJson = "{}";
    if (body.ai_capabilities !== undefined) {
      const parsedAi = parseProjectAiCapabilitiesInput(body.ai_capabilities);
      if (!parsedAi) {
        return c.json({ error: "invalid_request", field: "ai_capabilities" }, 400);
      }
      createAiCapabilitiesJson = JSON.stringify(parsedAi);
    }
    let createGatewayPublicUrl: string | null = null;
    if (body.gateway_public_url !== undefined) {
      const parsedUrl = normalizeGatewayPublicUrl(body.gateway_public_url);
      if (parsedUrl === undefined) {
        return c.json({ error: "invalid_request", field: "gateway_public_url" }, 400);
      }
      createGatewayPublicUrl = parsedUrl;
    }
    const status: ProjectStatus =
      body.status === undefined
        ? "active"
        : body.status === "active" || body.status === "archived"
          ? body.status
          : (null as never);
    if (!status) {
      return c.json({ error: "invalid_request", field: "status" }, 400);
    }
    const tenant = c.get("tenant");
    const slug = body.slug.trim();
    const existingSlug = await db.get<{ id: string }>(
      "SELECT id FROM projects WHERE tenant_id = ? AND slug = ?",
      [tenant.id, slug],
    );
    if (existingSlug) {
      return c.json({ error: "project_slug_conflict" }, 409);
    }
    const primaryConnectorId = isNonEmptyString(body.primary_connector_id)
      ? body.primary_connector_id.trim()
      : null;
    if (primaryConnectorId && !(await validateTenantConnector(tenant.id, primaryConnectorId))) {
      return c.json({ error: "connector_not_found", field: "primary_connector_id" }, 404);
    }
    const stagingConnectorId = isNonEmptyString(body.staging_connector_id)
      ? body.staging_connector_id.trim()
      : null;
    if (stagingConnectorId && !(await validateTenantConnector(tenant.id, stagingConnectorId))) {
      return c.json({ error: "connector_not_found", field: "staging_connector_id" }, 404);
    }
    const isDefault = body.is_default === true;
    if (isDefault && status === "archived") {
      return c.json({ error: "default_project_protected" }, 409);
    }
    if (isDefault) {
      await db.run("UPDATE projects SET is_default = ? WHERE tenant_id = ?", [
        false,
        tenant.id,
      ]);
    }
    const id = randomId("proj");
    const at = now().toISOString();
    const description =
      typeof body.description === "string" && body.description.trim().length > 0
        ? body.description.trim()
        : null;
    await db.run(
      `INSERT INTO projects
        (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
         field_mapping_json, approval_policy_json, ai_capabilities_json, gateway_public_url, status, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        tenant.id,
        slug,
        body.name.trim(),
        description,
        primaryConnectorId,
        stagingConnectorId,
        JSON.stringify(body.field_mapping ?? {}),
        createPolicyJson,
        createAiCapabilitiesJson,
        createGatewayPublicUrl,
        status,
        isDefault,
        at,
        at,
      ],
    );
    const created = await db.get<ProjectRow>(
      `SELECT id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
              field_mapping_json, approval_policy_json, ai_capabilities_json, gateway_public_url, status, is_default, created_at, updated_at
       FROM projects WHERE id = ?`,
      [id],
    );
    await audit(c, "project.created", "project", id, { slug });
    return c.json({ item: serializeProject(created!) }, 201);
  });

  app.get("/projects/:id", auth, async (c) => {
    const tenant = c.get("tenant");
    const row = await resolveTenantProject(db, tenant.id, c.req.param("id"));
    if (!row) return c.json({ error: "not_found" }, 404);
    return c.json({ item: serializeProject(row) });
  });

  app.patch("/projects/:id", auth, requireRole("admin"), async (c) => {
    const body = await readJsonObject(c);
    if (!body) return c.json({ error: "invalid_request" }, 400);
    const tenant = c.get("tenant");
    const id = c.req.param("id");
    const existing = await db.get<ProjectRow>(
      `SELECT id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
              field_mapping_json, approval_policy_json, ai_capabilities_json, gateway_public_url, status, is_default, created_at, updated_at
       FROM projects WHERE id = ? AND tenant_id = ?`,
      [id, tenant.id],
    );
    if (!existing) return c.json({ error: "not_found" }, 404);

    const sets: string[] = [];
    const params: unknown[] = [];

    if (body.name !== undefined) {
      if (!isNonEmptyString(body.name)) {
        return c.json({ error: "invalid_request", field: "name" }, 400);
      }
      sets.push("name = ?");
      params.push(body.name.trim());
    }
    if (body.slug !== undefined) {
      if (!isNonEmptyString(body.slug) || !/^[a-z0-9][a-z0-9-_]*$/u.test(body.slug.trim())) {
        return c.json({ error: "invalid_request", field: "slug" }, 400);
      }
      const nextSlug = body.slug.trim();
      if (nextSlug !== existing.slug) {
        const conflict = await db.get<{ id: string }>(
          "SELECT id FROM projects WHERE tenant_id = ? AND slug = ? AND id != ?",
          [tenant.id, nextSlug, id],
        );
        if (conflict) return c.json({ error: "project_slug_conflict" }, 409);
      }
      sets.push("slug = ?");
      params.push(nextSlug);
    }
    if (body.description !== undefined) {
      sets.push("description = ?");
      params.push(
        typeof body.description === "string" && body.description.trim().length > 0
          ? body.description.trim()
          : null,
      );
    }
    if (body.primary_connector_id !== undefined) {
      if (body.primary_connector_id === null || body.primary_connector_id === "") {
        sets.push("primary_connector_id = ?");
        params.push(null);
      } else if (isNonEmptyString(body.primary_connector_id)) {
        const connId = body.primary_connector_id.trim();
        if (!(await validateTenantConnector(tenant.id, connId))) {
          return c.json({ error: "connector_not_found", field: "primary_connector_id" }, 404);
        }
        sets.push("primary_connector_id = ?");
        params.push(connId);
      } else {
        return c.json({ error: "invalid_request", field: "primary_connector_id" }, 400);
      }
    }
    if (body.staging_connector_id !== undefined) {
      if (body.staging_connector_id === null || body.staging_connector_id === "") {
        sets.push("staging_connector_id = ?");
        params.push(null);
      } else if (isNonEmptyString(body.staging_connector_id)) {
        const connId = body.staging_connector_id.trim();
        if (!(await validateTenantConnector(tenant.id, connId))) {
          return c.json({ error: "connector_not_found", field: "staging_connector_id" }, 404);
        }
        sets.push("staging_connector_id = ?");
        params.push(connId);
      } else {
        return c.json({ error: "invalid_request", field: "staging_connector_id" }, 400);
      }
    }
    if (body.field_mapping !== undefined) {
      if (!isRecord(body.field_mapping)) {
        return c.json({ error: "invalid_request", field: "field_mapping" }, 400);
      }
      sets.push("field_mapping_json = ?");
      params.push(JSON.stringify(body.field_mapping));
    }
    const previousApprovalMode = normalizeProjectApprovalPolicy(
      existing.approval_policy_json,
    ).mode;
    let nextApprovalMode: string | null = null;
    if (body.approval_policy !== undefined) {
      const parsedPolicy = parseProjectApprovalPolicyInput(body.approval_policy);
      if (!parsedPolicy) {
        return c.json({ error: "invalid_request", field: "approval_policy" }, 400);
      }
      nextApprovalMode = parsedPolicy.mode;
      sets.push("approval_policy_json = ?");
      params.push(JSON.stringify(parsedPolicy));
    }
    const previousAiCapabilities = normalizeProjectAiCapabilities(
      existing.ai_capabilities_json ?? "{}",
    );
    let nextAiCapabilities: ReturnType<typeof normalizeProjectAiCapabilities> | null = null;
    if (body.ai_capabilities !== undefined) {
      const parsedAi = parseProjectAiCapabilitiesInput(
        body.ai_capabilities,
        previousAiCapabilities,
      );
      if (!parsedAi) {
        return c.json({ error: "invalid_request", field: "ai_capabilities" }, 400);
      }
      nextAiCapabilities = parsedAi;
      sets.push("ai_capabilities_json = ?");
      params.push(JSON.stringify(parsedAi));
    }
    if (body.gateway_public_url !== undefined) {
      const parsedUrl = normalizeGatewayPublicUrl(body.gateway_public_url);
      if (parsedUrl === undefined) {
        return c.json({ error: "invalid_request", field: "gateway_public_url" }, 400);
      }
      sets.push("gateway_public_url = ?");
      params.push(parsedUrl);
    }
    if (body.status !== undefined) {
      if (body.status !== "active" && body.status !== "archived") {
        return c.json({ error: "invalid_request", field: "status" }, 400);
      }
      if (Boolean(existing.is_default) && body.status === "archived") {
        return c.json({ error: "default_project_protected" }, 409);
      }
      sets.push("status = ?");
      params.push(body.status);
    }
    if (body.is_default !== undefined) {
      const nextDefault = body.is_default === true;
      if (Boolean(existing.is_default) && !nextDefault) {
        return c.json({ error: "default_project_protected" }, 409);
      }
      if (nextDefault) {
        await db.run(
          "UPDATE projects SET is_default = ? WHERE tenant_id = ? AND id != ?",
          [false, tenant.id, id],
        );
      }
      sets.push("is_default = ?");
      params.push(nextDefault);
    }

    if (sets.length === 0) return c.json({ error: "invalid_request" }, 400);
    sets.push("updated_at = ?");
    params.push(now().toISOString(), id, tenant.id);
    await db.run(
      `UPDATE projects SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`,
      params,
    );
    const updated = await db.get<ProjectRow>(
      `SELECT id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
              field_mapping_json, approval_policy_json, ai_capabilities_json, gateway_public_url, status, is_default, created_at, updated_at
       FROM projects WHERE id = ?`,
      [id],
    );
    await audit(c, "project.updated", "project", id);
    if (nextApprovalMode !== null && nextApprovalMode !== previousApprovalMode) {
      const actor = c.get("auth");
      await appendAudit(db, {
        tenantId: tenant.id,
        actorId: actor.userId ?? actor.id,
        actorType: actor.type,
        action: "project.approval_policy_updated",
        resourceType: "project",
        resourceId: id,
        detail: {
          project_id: id,
          before: previousApprovalMode,
          after: nextApprovalMode,
        },
        now: now(),
      });
    }
    if (
      nextAiCapabilities !== null &&
      JSON.stringify(nextAiCapabilities) !== JSON.stringify(previousAiCapabilities)
    ) {
      const actor = c.get("auth");
      await appendAudit(db, {
        tenantId: tenant.id,
        actorId: actor.userId ?? actor.id,
        actorType: actor.type,
        action: "project.ai_capabilities_updated",
        resourceType: "project",
        resourceId: id,
        detail: {
          project_id: id,
          before: previousAiCapabilities,
          after: nextAiCapabilities,
        },
        now: now(),
      });
    }
    return c.json({ item: serializeProject(updated!) });
  });

  app.delete("/projects/:id", auth, requireRole("admin"), async (c) => {
    const tenant = c.get("tenant");
    const id = c.req.param("id");
    const existing = await db.get<ProjectRow>(
      `SELECT id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
              field_mapping_json, approval_policy_json, ai_capabilities_json, gateway_public_url, status, is_default, created_at, updated_at
       FROM projects WHERE id = ? AND tenant_id = ?`,
      [id, tenant.id],
    );
    if (!existing) return c.json({ error: "not_found" }, 404);
    if (Boolean(existing.is_default)) {
      return c.json({ error: "default_project_protected" }, 409);
    }
    await db.run("DELETE FROM projects WHERE id = ? AND tenant_id = ?", [id, tenant.id]);
    await audit(c, "project.deleted", "project", id);
    return c.json({ id, deleted: true });
  });

  app.post("/connectors/:id/test", auth, requireRole("admin"), async (c) => {
    const tenant = c.get("tenant");
    const row = await db.get<ConnectorRow>(
      "SELECT id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at FROM connectors WHERE id = ? AND tenant_id = ?",
      [c.req.param("id"), tenant.id],
    );
    if (!row) return c.json({ error: "not_found" }, 404);
    if (row.type === "demo") {
      return c.json({ ok: true, type: "demo", message: "demo connector is ready" });
    }
    const config = safeJsonParse<Record<string, unknown>>(row.config_json, {});
    const endpoint =
      typeof config.endpoint === "string"
        ? config.endpoint
        : typeof config.url === "string"
          ? config.url
          : typeof config.base_url === "string"
            ? config.base_url
            : null;
    if (!endpoint) {
      return c.json(
        { error: "invalid_connector_config", message: "endpoint is required" },
        400,
      );
    }
    const headers: Record<string, string> = {};
    if (isRecord(config.headers)) {
      for (const [key, value] of Object.entries(config.headers)) {
        if (typeof value === "string") headers[key] = value;
      }
    }
    if (row.encrypted_secrets) {
      try {
        const secretsRaw = await decryptSecret(
          deps.encryptionKey,
          row.encrypted_secrets,
        );
        const secrets = safeJsonParse<Record<string, unknown>>(secretsRaw, {});
        const token =
          typeof secrets.token === "string"
            ? secrets.token
            : typeof secrets.api_key === "string"
              ? secrets.api_key
              : null;
        if (token && !headers.authorization) headers.authorization = `Bearer ${token}`;
      } catch {
        // Connection probing still works without optional credentials.
      }
    }
    const controller = new AbortController();
    const timeoutMs = deps.connectorTestTimeoutMs ?? 5000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const fetchImpl = deps.fetchImpl ?? fetch;
      const response = await fetchImpl(endpoint, {
        method: "GET",
        headers,
        signal: controller.signal,
      });
      return c.json({
        ok: response.ok || response.status < 500,
        type: row.type,
        status: response.status,
      });
    } catch (error) {
      const name = (error as { name?: string } | undefined)?.name;
      return c.json({
        ok: false,
        type: row.type,
        error: name === "AbortError" ? "connection_timeout" : "connection_failed",
      });
    } finally {
      clearTimeout(timer);
    }
  });

  /* ---------------------------------------------------------------- */
  /* LLM providers                                                    */
  /* ---------------------------------------------------------------- */

  app.get("/llm-providers", auth, async (c) => {
    const tenant = c.get("tenant");
    const rows = await db.all<LlmProviderRow>(
      `SELECT id, tenant_id, name, kind, base_url, model, encrypted_api_key, is_default, created_at
       FROM llm_providers WHERE tenant_id = ? ORDER BY created_at ASC, id ASC`,
      [tenant.id],
    );
    return c.json({ items: rows.map(serializeLlmProvider) });
  });

  app.post("/llm-providers", auth, requireRole("admin"), async (c) => {
    const body = await readJsonObject(c);
    if (!body || !isNonEmptyString(body.name)) {
      return c.json({ error: "invalid_request", field: "name" }, 400);
    }
    if (
      typeof body.kind !== "string" ||
      !(LLM_KINDS as readonly string[]).includes(body.kind)
    ) {
      return c.json({ error: "invalid_request", field: "kind" }, 400);
    }
    if (!isNonEmptyString(body.model)) {
      return c.json({ error: "invalid_request", field: "model" }, 400);
    }
    if (body.base_url !== undefined && body.base_url !== null && typeof body.base_url !== "string") {
      return c.json({ error: "invalid_request", field: "base_url" }, 400);
    }
    const tenant = c.get("tenant");
    const id = randomId("llm");
    const at = now().toISOString();
    const encryptedApiKey =
      typeof body.api_key === "string" && body.api_key.length > 0
        ? await encryptSecret(deps.encryptionKey, body.api_key)
        : null;
    const baseUrl =
      typeof body.base_url === "string" && body.base_url.length > 0 ? body.base_url : null;
    const kind = body.kind as LlmProviderKind;
    let isDefault = body.is_default === true;
    if (
      !isDefault &&
      isUsableLlmProvider({
        kind,
        base_url: baseUrl,
        encrypted_api_key: encryptedApiKey,
      }) &&
      !(await tenantHasUsableDefaultLlm(db, tenant.id))
    ) {
      isDefault = true;
    }
    if (isDefault) {
      await db.run("UPDATE llm_providers SET is_default = ? WHERE tenant_id = ?", [
        false,
        tenant.id,
      ]);
    }
    await db.run(
      `INSERT INTO llm_providers
        (id, tenant_id, name, kind, base_url, model, encrypted_api_key, is_default, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        tenant.id,
        body.name.trim(),
        kind,
        baseUrl,
        body.model.trim(),
        encryptedApiKey,
        isDefault,
        at,
      ],
    );
    const row = await db.get<LlmProviderRow>(
      "SELECT id, tenant_id, name, kind, base_url, model, encrypted_api_key, is_default, created_at FROM llm_providers WHERE id = ?",
      [id],
    );
    await audit(c, "llm_provider.created", "llm_provider", id, { kind: body.kind });
    return c.json({ item: serializeLlmProvider(row!) }, 201);
  });

  app.get("/llm-providers/:id", auth, async (c) => {
    const tenant = c.get("tenant");
    const row = await db.get<LlmProviderRow>(
      "SELECT id, tenant_id, name, kind, base_url, model, encrypted_api_key, is_default, created_at FROM llm_providers WHERE id = ? AND tenant_id = ?",
      [c.req.param("id"), tenant.id],
    );
    if (!row) return c.json({ error: "not_found" }, 404);
    return c.json({ item: serializeLlmProvider(row) });
  });

  app.patch("/llm-providers/:id", auth, requireRole("admin"), async (c) => {
    const body = await readJsonObject(c);
    if (!body) return c.json({ error: "invalid_request" }, 400);
    const tenant = c.get("tenant");
    const id = c.req.param("id");
    const existing = await db.get<LlmProviderRow>(
      "SELECT id, tenant_id, name, kind, base_url, model, encrypted_api_key, is_default, created_at FROM llm_providers WHERE id = ? AND tenant_id = ?",
      [id, tenant.id],
    );
    if (!existing) return c.json({ error: "not_found" }, 404);
    const sets: string[] = [];
    const params: unknown[] = [];
    let nextKind: LlmProviderKind = existing.kind;
    let nextBaseUrl = existing.base_url;
    let nextEncryptedApiKey = existing.encrypted_api_key;
    if (body.name !== undefined) {
      if (!isNonEmptyString(body.name)) {
        return c.json({ error: "invalid_request", field: "name" }, 400);
      }
      sets.push("name = ?");
      params.push(body.name.trim());
    }
    if (body.kind !== undefined) {
      if (
        typeof body.kind !== "string" ||
        !(LLM_KINDS as readonly string[]).includes(body.kind)
      ) {
        return c.json({ error: "invalid_request", field: "kind" }, 400);
      }
      nextKind = body.kind as LlmProviderKind;
      sets.push("kind = ?");
      params.push(body.kind);
    }
    if (body.base_url !== undefined) {
      if (body.base_url !== null && typeof body.base_url !== "string") {
        return c.json({ error: "invalid_request", field: "base_url" }, 400);
      }
      nextBaseUrl =
        typeof body.base_url === "string" && body.base_url.length > 0
          ? body.base_url
          : null;
      sets.push("base_url = ?");
      params.push(nextBaseUrl);
    }
    if (body.model !== undefined) {
      if (!isNonEmptyString(body.model)) {
        return c.json({ error: "invalid_request", field: "model" }, 400);
      }
      sets.push("model = ?");
      params.push(body.model.trim());
    }
    if (body.api_key !== undefined) {
      if (body.api_key === null) {
        nextEncryptedApiKey = null;
        sets.push("encrypted_api_key = ?");
        params.push(null);
      } else if (typeof body.api_key === "string" && body.api_key.length > 0) {
        nextEncryptedApiKey = await encryptSecret(deps.encryptionKey, body.api_key);
        sets.push("encrypted_api_key = ?");
        params.push(nextEncryptedApiKey);
      } else {
        return c.json({ error: "invalid_request", field: "api_key" }, 400);
      }
    }
    let explicitIsDefault: boolean | undefined;
    if (body.is_default !== undefined) {
      explicitIsDefault = body.is_default === true;
      if (explicitIsDefault) {
        await db.run(
          "UPDATE llm_providers SET is_default = ? WHERE tenant_id = ? AND id != ?",
          [false, tenant.id, id],
        );
      }
      sets.push("is_default = ?");
      params.push(explicitIsDefault);
    } else if (
      isUsableLlmProvider({
        kind: nextKind,
        base_url: nextBaseUrl,
        encrypted_api_key: nextEncryptedApiKey,
      }) &&
      !(await tenantHasUsableDefaultLlm(db, tenant.id))
    ) {
      await db.run(
        "UPDATE llm_providers SET is_default = ? WHERE tenant_id = ? AND id != ?",
        [false, tenant.id, id],
      );
      sets.push("is_default = ?");
      params.push(true);
    }
    if (sets.length === 0) return c.json({ error: "invalid_request" }, 400);
    params.push(id, tenant.id);
    await db.run(
      `UPDATE llm_providers SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`,
      params,
    );
    if (explicitIsDefault === false) {
      await ensureTenantUsableDefaultLlm(db, tenant.id, { excludeId: id });
    }
    const updated = await db.get<LlmProviderRow>(
      "SELECT id, tenant_id, name, kind, base_url, model, encrypted_api_key, is_default, created_at FROM llm_providers WHERE id = ?",
      [id],
    );
    await audit(c, "llm_provider.updated", "llm_provider", id);
    return c.json({ item: serializeLlmProvider(updated!) });
  });

  app.post("/llm-providers/:id/test", auth, requireRole("admin"), async (c) => {
    const tenant = c.get("tenant");
    const row = await db.get<LlmProviderRow>(
      "SELECT id, tenant_id, name, kind, base_url, model, encrypted_api_key, is_default, created_at FROM llm_providers WHERE id = ? AND tenant_id = ?",
      [c.req.param("id"), tenant.id],
    );
    if (!row) return c.json({ error: "not_found" }, 404);
    const model = row.model;
    if (row.kind === "workers_ai") {
      return c.json({
        ok: false,
        latency_ms: 0,
        model,
        error: "binding_not_configured",
      });
    }
    if (row.kind !== "openai_compatible" || !row.base_url || !row.encrypted_api_key) {
      return c.json({ ok: false, latency_ms: 0, model, error: "invalid_config" });
    }
    let apiKey: string;
    try {
      apiKey = (await decryptSecret(deps.encryptionKey, row.encrypted_api_key)).trim();
    } catch {
      return c.json({ ok: false, latency_ms: 0, model, error: "invalid_config" });
    }
    if (!apiKey) {
      return c.json({ ok: false, latency_ms: 0, model, error: "invalid_config" });
    }
    const endpoint = `${row.base_url.replace(/\/+$/u, "")}/chat/completions`;
    const controller = new AbortController();
    const timeoutMs = deps.llmTestTimeoutMs ?? 8000;
    const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
    const startedAt = Date.now();
    try {
      const fetchImpl = deps.fetchImpl ?? fetch;
      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: openAiCompatibleHeaders(row.base_url, apiKey),
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: "ping" }],
          max_tokens: 1,
        }),
        signal: controller.signal,
      });
      const latency_ms = Math.max(0, Date.now() - startedAt);
      if (response.ok) {
        return c.json({ ok: true, latency_ms, model, status: response.status });
      }
      const status = response.status;
      const error =
        status === 401 || status === 403
          ? "invalid_api_key"
          : status === 404
            ? "model_not_found"
            : status === 429
              ? "rate_limited"
              : "upstream_error";
      return c.json({ ok: false, latency_ms, model, error, status });
    } catch (error) {
      const latency_ms = Math.max(0, Date.now() - startedAt);
      const name = (error as { name?: string } | undefined)?.name;
      const timedOut = name === "AbortError" || controller.signal.aborted;
      return c.json({
        ok: false,
        latency_ms,
        model,
        error: timedOut ? "timeout" : "connection_failed",
      });
    } finally {
      clearTimeout(timer);
    }
  });

  app.delete("/llm-providers/:id", auth, requireRole("admin"), async (c) => {
    const tenant = c.get("tenant");
    const id = c.req.param("id");
    const result = await db.run(
      "DELETE FROM llm_providers WHERE id = ? AND tenant_id = ?",
      [id, tenant.id],
    );
    if (result.changes === 0) return c.json({ error: "not_found" }, 404);
    await ensureTenantUsableDefaultLlm(db, tenant.id);
    await audit(c, "llm_provider.deleted", "llm_provider", id);
    return c.json({ id, deleted: true });
  });

  /* ---------------------------------------------------------------- */
  /* Outbound webhooks                                                */
  /* ---------------------------------------------------------------- */

  app.get("/outbound-webhooks", auth, async (c) => {
    const tenant = c.get("tenant");
    const rows = await db.all<OutboundWebhookRow>(
      `SELECT id, tenant_id, name, url, events, encrypted_secret, enabled, created_at
       FROM outbound_webhooks WHERE tenant_id = ? ORDER BY created_at ASC, id ASC`,
      [tenant.id],
    );
    return c.json({ items: rows.map(serializeWebhook) });
  });

  app.post("/outbound-webhooks", auth, requireRole("admin"), async (c) => {
    const body = await readJsonObject(c);
    if (!body || !isNonEmptyString(body.name)) {
      return c.json({ error: "invalid_request", field: "name" }, 400);
    }
    if (
      !isNonEmptyString(body.url) ||
      !/^https?:\/\//iu.test(body.url.trim())
    ) {
      return c.json({ error: "invalid_request", field: "url" }, 400);
    }
    if (!isNonEmptyString(body.secret)) {
      return c.json({ error: "invalid_request", field: "secret" }, 400);
    }
    const events = body.events === undefined ? [] : stringArray(body.events);
    if (events === null) return c.json({ error: "invalid_request", field: "events" }, 400);
    const tenant = c.get("tenant");
    const id = randomId("whk");
    const at = now().toISOString();
    const encryptedSecret = await encryptSecret(deps.encryptionKey, body.secret);
    await db.run(
      `INSERT INTO outbound_webhooks
        (id, tenant_id, name, url, events, encrypted_secret, enabled, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        tenant.id,
        body.name.trim(),
        body.url.trim(),
        JSON.stringify(events),
        encryptedSecret,
        body.enabled === false ? false : true,
        at,
      ],
    );
    const row = await db.get<OutboundWebhookRow>(
      "SELECT id, tenant_id, name, url, events, encrypted_secret, enabled, created_at FROM outbound_webhooks WHERE id = ?",
      [id],
    );
    await audit(c, "outbound_webhook.created", "outbound_webhook", id, { events });
    return c.json({ item: serializeWebhook(row!) }, 201);
  });

  app.get("/outbound-webhooks/:id", auth, async (c) => {
    const tenant = c.get("tenant");
    const row = await db.get<OutboundWebhookRow>(
      "SELECT id, tenant_id, name, url, events, encrypted_secret, enabled, created_at FROM outbound_webhooks WHERE id = ? AND tenant_id = ?",
      [c.req.param("id"), tenant.id],
    );
    if (!row) return c.json({ error: "not_found" }, 404);
    return c.json({ item: serializeWebhook(row) });
  });

  app.patch("/outbound-webhooks/:id", auth, requireRole("admin"), async (c) => {
    const body = await readJsonObject(c);
    if (!body) return c.json({ error: "invalid_request" }, 400);
    const tenant = c.get("tenant");
    const id = c.req.param("id");
    const existing = await db.get<OutboundWebhookRow>(
      "SELECT id, tenant_id, name, url, events, encrypted_secret, enabled, created_at FROM outbound_webhooks WHERE id = ? AND tenant_id = ?",
      [id, tenant.id],
    );
    if (!existing) return c.json({ error: "not_found" }, 404);
    const sets: string[] = [];
    const params: unknown[] = [];
    if (body.name !== undefined) {
      if (!isNonEmptyString(body.name)) {
        return c.json({ error: "invalid_request", field: "name" }, 400);
      }
      sets.push("name = ?");
      params.push(body.name.trim());
    }
    if (body.url !== undefined) {
      if (!isNonEmptyString(body.url) || !/^https?:\/\//iu.test(body.url.trim())) {
        return c.json({ error: "invalid_request", field: "url" }, 400);
      }
      sets.push("url = ?");
      params.push(body.url.trim());
    }
    if (body.events !== undefined) {
      const events = stringArray(body.events);
      if (events === null) return c.json({ error: "invalid_request", field: "events" }, 400);
      sets.push("events = ?");
      params.push(JSON.stringify(events));
    }
    if (body.secret !== undefined) {
      if (!isNonEmptyString(body.secret)) {
        return c.json({ error: "invalid_request", field: "secret" }, 400);
      }
      sets.push("encrypted_secret = ?");
      params.push(await encryptSecret(deps.encryptionKey, body.secret));
    }
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== "boolean") {
        return c.json({ error: "invalid_request", field: "enabled" }, 400);
      }
      sets.push("enabled = ?");
      params.push(body.enabled);
    }
    if (sets.length === 0) return c.json({ error: "invalid_request" }, 400);
    params.push(id, tenant.id);
    await db.run(
      `UPDATE outbound_webhooks SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`,
      params,
    );
    const updated = await db.get<OutboundWebhookRow>(
      "SELECT id, tenant_id, name, url, events, encrypted_secret, enabled, created_at FROM outbound_webhooks WHERE id = ?",
      [id],
    );
    await audit(c, "outbound_webhook.updated", "outbound_webhook", id);
    return c.json({ item: serializeWebhook(updated!) });
  });

  app.delete("/outbound-webhooks/:id", auth, requireRole("admin"), async (c) => {
    const tenant = c.get("tenant");
    const id = c.req.param("id");
    const result = await db.run(
      "DELETE FROM outbound_webhooks WHERE id = ? AND tenant_id = ?",
      [id, tenant.id],
    );
    if (result.changes === 0) return c.json({ error: "not_found" }, 404);
    await audit(c, "outbound_webhook.deleted", "outbound_webhook", id);
    return c.json({ id, deleted: true });
  });

  /* ---------------------------------------------------------------- */
  /* Audit logs                                                       */
  /* ---------------------------------------------------------------- */

  app.get("/audit-logs", auth, requireRole("admin"), async (c) => {
    const tenant = c.get("tenant");
    const clauses = ["tenant_id = ?"];
    const params: unknown[] = [tenant.id];
    const action = c.req.query("action");
    const resourceType = c.req.query("resource_type");
    const resourceId = c.req.query("resource_id");
    if (action) {
      clauses.push("action = ?");
      params.push(action);
    }
    if (resourceType) {
      clauses.push("resource_type = ?");
      params.push(resourceType);
    }
    if (resourceId) {
      clauses.push("resource_id = ?");
      params.push(resourceId);
    }
    const limitRaw = Number.parseInt(c.req.query("limit") ?? "50", 10);
    const offsetRaw = Number.parseInt(c.req.query("offset") ?? "0", 10);
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(limitRaw, 1), 200) : 50;
    const offset = Number.isFinite(offsetRaw) ? Math.max(offsetRaw, 0) : 0;
    params.push(limit, offset);
    const rows = await db.all<AuditLogRow>(
      `SELECT id, tenant_id, actor_id, actor_type, action, resource_type, resource_id, detail, created_at
       FROM audit_logs WHERE ${clauses.join(" AND ")}
       ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
      params,
    );
    return c.json({
      items: rows.map((row) => ({
        ...row,
        detail: row.detail ? safeJsonParse<unknown>(row.detail, row.detail) : null,
      })),
      limit,
      offset,
    });
  });

  /* ---------------------------------------------------------------- */
  /* Benchmark Query Sets                                             */
  /* ---------------------------------------------------------------- */

  mountQuerySetRoutes(app, { db, now, audit }, auth);

  /* ---------------------------------------------------------------- */
  /* Members & project-level RBAC                                     */
  /* ---------------------------------------------------------------- */

  mountRbacRoutes(app, { db, now, audit }, auth, requireRole("admin"));

  /* ---------------------------------------------------------------- */
  /* Gateway control plane                                            */
  /* ---------------------------------------------------------------- */

  mountGatewayRoutes(
    app,
    {
      db,
      now,
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      ...(deps.gatewayInternalToken
        ? { gatewayInternalToken: deps.gatewayInternalToken }
        : {}),
      audit,
    },
    auth,
  );

  /* ---------------------------------------------------------------- */
  /* Project Search API keys                                          */
  /* ---------------------------------------------------------------- */

  mountSearchKeyRoutes(
    app,
    {
      db,
      now,
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      ...(deps.gatewayInternalToken
        ? { gatewayInternalToken: deps.gatewayInternalToken }
        : {}),
      audit,
    },
    auth,
    requireScope("delivery:read"),
  );

  /* ---------------------------------------------------------------- */
  /* Production change requests                                       */
  /* ---------------------------------------------------------------- */

  const changeRequests =
    deps.changeRequests ?? new ChangeRequestService({ db, now });
  mountChangeRequestRoutes(app, { db, service: changeRequests }, auth);

  return app;
}
