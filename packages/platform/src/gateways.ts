import type { Context, Hono, MiddlewareHandler } from "hono";
import type { PlatformEnv } from "./auth.js";
import type { PlatformDatabase } from "./db/database.js";
import { randomId } from "./ids.js";
import {
  safeJsonParse,
  type GatewayNodeRow,
} from "./types.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function serializeGatewayNode(
  row: GatewayNodeRow,
  now: Date,
): Record<string, unknown> {
  const slugs = safeJsonParse<unknown>(row.project_slugs_json, []);
  const versions = safeJsonParse<unknown>(row.active_versions_json, {});
  const lastHeartbeatMs = Date.parse(row.last_heartbeat_at);
  const online =
    Number.isFinite(lastHeartbeatMs) && now.getTime() - lastHeartbeatMs <= 90_000;
  const totalRequests = Number(row.total_requests ?? 0);
  const failOpenCount = Number(row.fail_open_count ?? 0);
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    node_id: row.node_id,
    host: row.host,
    admin_url: row.admin_url ?? null,
    project_slugs: Array.isArray(slugs)
      ? slugs.filter((slug): slug is string => typeof slug === "string")
      : [],
    active_versions: isRecord(versions) ? versions : {},
    blocklist_version: row.blocklist_version ?? null,
    fail_open_count: failOpenCount,
    total_requests: totalRequests,
    fail_open_rate: totalRequests > 0 ? failOpenCount / totalRequests : 0,
    last_heartbeat_at: row.last_heartbeat_at,
    created_at: row.created_at,
    status: online ? "online" : "stale",
  };
}

export function mountGatewayRoutes(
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
): void {
  const db = deps.db;
  const now = deps.now;

  async function getNode(tenantId: string, id: string): Promise<GatewayNodeRow | null> {
    return (
      (await db.get<GatewayNodeRow>(
        `SELECT id, tenant_id, node_id, host, admin_url, project_slugs_json, active_versions_json,
                blocklist_version, fail_open_count, total_requests, last_heartbeat_at, created_at
         FROM gateway_nodes WHERE id = ? AND tenant_id = ?`,
        [id, tenantId],
      )) ?? null
    );
  }

  app.post("/gateways/heartbeat", auth, async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_request" }, 400);
    }
    if (!isRecord(body) || !isNonEmptyString(body.node_id)) {
      return c.json({ error: "invalid_request", field: "node_id" }, 400);
    }
    if (!isNonEmptyString(body.host)) {
      return c.json({ error: "invalid_request", field: "host" }, 400);
    }
    const projectSlugs =
      body.project_slugs === undefined
        ? []
        : Array.isArray(body.project_slugs) &&
            body.project_slugs.every((item) => typeof item === "string")
          ? (body.project_slugs as string[])
          : null;
    if (projectSlugs === null) {
      return c.json({ error: "invalid_request", field: "project_slugs" }, 400);
    }
    const activeVersions = body.active_versions === undefined ? {} : body.active_versions;
    if (!isRecord(activeVersions)) {
      return c.json({ error: "invalid_request", field: "active_versions" }, 400);
    }
    const failOpenCount =
      typeof body.fail_open_count === "number" &&
      Number.isFinite(body.fail_open_count) &&
      body.fail_open_count >= 0
        ? Math.trunc(body.fail_open_count)
        : 0;
    const totalRequests =
      typeof body.total_requests === "number" &&
      Number.isFinite(body.total_requests) &&
      body.total_requests >= 0
        ? Math.trunc(body.total_requests)
        : 0;
    const adminUrl = isNonEmptyString(body.admin_url) ? body.admin_url.trim() : null;
    const blocklistVersion =
      typeof body.blocklist_version === "string" && body.blocklist_version.length > 0
        ? body.blocklist_version
        : null;
    const tenant = c.get("tenant");
    const nodeId = body.node_id.trim();
    const host = body.host.trim();
    const at = now().toISOString();
    const existing = await db.get<GatewayNodeRow>(
      `SELECT id, tenant_id, node_id, host, admin_url, project_slugs_json, active_versions_json,
              blocklist_version, fail_open_count, total_requests, last_heartbeat_at, created_at
       FROM gateway_nodes WHERE tenant_id = ? AND node_id = ?`,
      [tenant.id, nodeId],
    );
    let id: string;
    if (existing) {
      id = existing.id;
      await db.run(
        `UPDATE gateway_nodes
         SET host = ?, admin_url = ?, project_slugs_json = ?, active_versions_json = ?,
             blocklist_version = ?, fail_open_count = ?, total_requests = ?, last_heartbeat_at = ?
         WHERE id = ? AND tenant_id = ?`,
        [
          host,
          adminUrl,
          JSON.stringify(projectSlugs),
          JSON.stringify(activeVersions),
          blocklistVersion,
          failOpenCount,
          totalRequests,
          at,
          id,
          tenant.id,
        ],
      );
    } else {
      id = randomId("gwn");
      await db.run(
        `INSERT INTO gateway_nodes
          (id, tenant_id, node_id, host, admin_url, project_slugs_json, active_versions_json,
           blocklist_version, fail_open_count, total_requests, last_heartbeat_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          tenant.id,
          nodeId,
          host,
          adminUrl,
          JSON.stringify(projectSlugs),
          JSON.stringify(activeVersions),
          blocklistVersion,
          failOpenCount,
          totalRequests,
          at,
          at,
        ],
      );
    }
    const row = (await getNode(tenant.id, id))!;
    return c.json({ item: serializeGatewayNode(row, now()) });
  });

  app.get("/gateways", auth, async (c) => {
    const tenant = c.get("tenant");
    const rows = await db.all<GatewayNodeRow>(
      `SELECT id, tenant_id, node_id, host, admin_url, project_slugs_json, active_versions_json,
              blocklist_version, fail_open_count, total_requests, last_heartbeat_at, created_at
       FROM gateway_nodes WHERE tenant_id = ?
       ORDER BY last_heartbeat_at DESC, id ASC`,
      [tenant.id],
    );
    const current = now();
    return c.json({ items: rows.map((row) => serializeGatewayNode(row, current)) });
  });

  app.post("/gateways/:id/invalidate", auth, async (c) => {
    const tenant = c.get("tenant");
    const row = await getNode(tenant.id, c.req.param("id"));
    if (!row) return c.json({ error: "not_found" }, 404);
    if (!row.admin_url) return c.json({ error: "admin_url_not_configured" }, 422);
    let body: unknown = {};
    try {
      body = await c.req.json();
    } catch {
      body = {};
    }
    const bodyToken =
      isRecord(body) && isNonEmptyString(body.internal_token)
        ? body.internal_token.trim()
        : null;
    const settings = safeJsonParse<Record<string, unknown>>(tenant.settings, {});
    const token =
      bodyToken ??
      deps.gatewayInternalToken ??
      (typeof settings.gateway_internal_token === "string"
        ? settings.gateway_internal_token
        : undefined);
    const url = `${row.admin_url.replace(/\/+$/u, "")}/internal/cache/invalidate`;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (token) {
      headers.authorization = `Bearer ${token}`;
      headers["x-searchlab-internal-token"] = token;
    }
    const fetchImpl = deps.fetchImpl ?? fetch;
    let result: unknown = null;
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ node_id: row.node_id }),
      });
      if (!response.ok) {
        return c.json(
          { error: "gateway_invalidate_failed", status: response.status },
          502,
        );
      }
      try {
        result = await response.json();
      } catch {
        result = null;
      }
    } catch {
      return c.json({ error: "gateway_invalidate_failed" }, 502);
    }
    await deps.audit(c, "gateway.invalidated", "gateway_node", row.id, {
      node_id: row.node_id,
      admin_url: row.admin_url,
    });
    return c.json({
      invalidated: true,
      gateway_id: row.id,
      node_id: row.node_id,
      result,
    });
  });
}
