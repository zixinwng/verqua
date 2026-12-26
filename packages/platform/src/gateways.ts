import type { Context, Hono, MiddlewareHandler } from "hono";
import type { PlatformEnv } from "./auth.js";
import type { PlatformDatabase } from "./db/database.js";
import { randomId } from "./ids.js";
import { normalizeGatewayPublicUrl, resolveTenantProject } from "./projects.js";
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

  app.post("/gateways/test-search", auth, async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_request" }, 400);
    }
    if (!isRecord(body) || !isNonEmptyString(body.query)) {
      return c.json({ error: "invalid_request", field: "query" }, 400);
    }
    const queryText = body.query.trim();
    let topK = 5;
    if (body.top_k !== undefined) {
      if (
        typeof body.top_k !== "number" ||
        !Number.isInteger(body.top_k) ||
        body.top_k < 1 ||
        body.top_k > 100
      ) {
        return c.json({ error: "invalid_request", field: "top_k" }, 400);
      }
      topK = body.top_k;
    }
    const tenant = c.get("tenant");
    const projectKey =
      typeof body.project_id === "string" && body.project_id.trim().length > 0
        ? body.project_id.trim()
        : typeof body.project_slug === "string" && body.project_slug.trim().length > 0
          ? body.project_slug.trim()
          : undefined;
    const project = await resolveTenantProject(db, tenant.id, projectKey);
    if (!project) return c.json({ error: "project_not_found" }, 404);

    const nodes = await db.all<GatewayNodeRow>(
      `SELECT id, tenant_id, node_id, host, admin_url, project_slugs_json, active_versions_json,
              blocklist_version, fail_open_count, total_requests, last_heartbeat_at, created_at
       FROM gateway_nodes WHERE tenant_id = ?
       ORDER BY last_heartbeat_at DESC, id ASC`,
      [tenant.id],
    );
    const current = now();
    const tenantSettings = safeJsonParse<Record<string, unknown>>(tenant.settings, {});
    const projectPublicUrl = normalizeGatewayPublicUrl(project.gateway_public_url ?? null) ?? null;
    const tenantPublicUrl =
      typeof tenantSettings.gateway_public_url === "string"
        ? (normalizeGatewayPublicUrl(tenantSettings.gateway_public_url) ?? null)
        : null;

    const allowedOrigins = new Set<string>();
    const addAllowed = (candidate: string | null | undefined) => {
      if (!candidate) return;
      const normalized = normalizeGatewayPublicUrl(candidate);
      if (!normalized) return;
      try {
        allowedOrigins.add(new URL(normalized).origin);
      } catch {
        // ignore invalid candidate
      }
    };
    const normalizeHostUrl = (host: string): string | null => {
      const trimmed = host.trim();
      if (!trimmed) return null;
      if (/^https?:\/\//iu.test(trimmed)) {
        return normalizeGatewayPublicUrl(trimmed) ?? null;
      }
      return normalizeGatewayPublicUrl(`http://${trimmed}`) ?? null;
    };
    const normalizeHostUrlWithDefaultPort = (host: string): string | null => {
      const trimmed = host.trim();
      if (!trimmed || /^https?:\/\//iu.test(trimmed)) return null;
      try {
        const parsed = new URL(`http://${trimmed}`);
        if (!parsed.port) {
          return normalizeGatewayPublicUrl(`http://${trimmed}:8787`) ?? null;
        }
      } catch {
        return null;
      }
      return null;
    };

    addAllowed(projectPublicUrl);
    addAllowed(tenantPublicUrl);
    const serializedNodes = nodes.map((row) => ({
      row,
      online:
        Number.isFinite(Date.parse(row.last_heartbeat_at)) &&
        current.getTime() - Date.parse(row.last_heartbeat_at) <= 90_000,
      slugs: (() => {
        const parsed = safeJsonParse<unknown>(row.project_slugs_json, []);
        return Array.isArray(parsed)
          ? parsed.filter((slug): slug is string => typeof slug === "string")
          : [];
      })(),
    }));
    for (const entry of serializedNodes) {
      addAllowed(entry.row.admin_url);
      addAllowed(normalizeHostUrl(entry.row.host));
      addAllowed(normalizeHostUrlWithDefaultPort(entry.row.host));
    }

    let targetBaseUrl: string | null = null;
    if (body.gateway_url !== undefined && body.gateway_url !== null && String(body.gateway_url).trim() !== "") {
      const requested = normalizeGatewayPublicUrl(body.gateway_url);
      if (!requested) {
        return c.json({ error: "invalid_request", field: "gateway_url" }, 400);
      }
      const origin = new URL(requested).origin;
      if (!allowedOrigins.has(origin)) {
        return c.json(
          {
            error: "ssrf_target_not_allowed",
            message:
              "Target gateway URL must match a registered gateway node or saved gateway_public_url",
          },
          403,
        );
      }
      targetBaseUrl = requested;
    } else {
      const onlineMatching = serializedNodes.find(
        (entry) =>
          entry.online && (entry.slugs.length === 0 || entry.slugs.includes(project.slug)),
      );
      const anyOnline = serializedNodes.find((entry) => entry.online);
      const anyNode = serializedNodes[0];
      const pickNodeUrl = (entry: (typeof serializedNodes)[number] | undefined): string | null => {
        if (!entry) return null;
        return (
          normalizeGatewayPublicUrl(entry.row.admin_url ?? null) ??
          normalizeHostUrlWithDefaultPort(entry.row.host) ??
          normalizeHostUrl(entry.row.host)
        );
      };
      targetBaseUrl =
        projectPublicUrl ??
        tenantPublicUrl ??
        pickNodeUrl(onlineMatching) ??
        pickNodeUrl(anyOnline) ??
        pickNodeUrl(anyNode);
    }

    if (!targetBaseUrl) {
      return c.json({ error: "gateway_not_configured" }, 422);
    }

    const targetUrl = `${targetBaseUrl.replace(/\/+$/u, "")}/v1/projects/${encodeURIComponent(project.slug)}/search`;
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json",
    };
    if (typeof body.api_key === "string" && body.api_key.trim().length > 0) {
      const apiKey = body.api_key.trim();
      headers.authorization = `Bearer ${apiKey}`;
      headers["x-verqua-api-key"] = apiKey;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    const startedMs = Date.now();
    const fetchImpl = deps.fetchImpl ?? fetch;
    try {
      const response = await fetchImpl(targetUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({ query: queryText, top_k: topK }),
        signal: controller.signal,
      });
      const latencyMs = Math.max(0, Date.now() - startedMs);
      const rawText = await response.text();
      let parsedBody: unknown = rawText;
      if (rawText.length > 0) {
        try {
          parsedBody = JSON.parse(rawText) as unknown;
        } catch {
          parsedBody = rawText;
        }
      } else {
        parsedBody = null;
      }
      const traceId = response.headers.get("x-searchlab-trace-id");
      const meta =
        isRecord(parsedBody) && isRecord(parsedBody.meta) ? parsedBody.meta : {};
      const aiAnswer = isRecord(meta.ai_answer) ? meta.ai_answer : null;
      const items =
        isRecord(parsedBody) && Array.isArray(parsedBody.items) ? parsedBody.items : [];
      return c.json({
        ok: response.ok,
        status: response.status,
        target_url: targetUrl,
        latency_ms: latencyMs,
        trace_id:
          traceId ??
          (typeof meta.trace_id === "string" ? meta.trace_id : null),
        headers: {
          "x-searchlab-trace-id": traceId,
          "content-type": response.headers.get("content-type"),
        },
        summary: {
          took_ms:
            typeof meta.took_ms === "number"
              ? meta.took_ms
              : isRecord(parsedBody) && typeof parsedBody.took_ms === "number"
                ? parsedBody.took_ms
                : latencyMs,
          total:
            isRecord(parsedBody) && typeof parsedBody.total === "number"
              ? parsedBody.total
              : items.length,
          items_count: items.length,
          ruleset_version:
            typeof meta.ruleset_version === "string" ? meta.ruleset_version : null,
          experiment_id:
            typeof meta.experiment_id === "string" ? meta.experiment_id : null,
          variant_key:
            typeof meta.variant_key === "string" ? meta.variant_key : null,
          ai_answer_eligible: Boolean(aiAnswer?.eligible),
          has_ai_answer_ticket: Boolean(
            typeof aiAnswer?.answer_token === "string" && aiAnswer.answer_token.length > 0,
          ),
        },
        body: parsedBody,
      });
    } catch (error) {
      const latencyMs = Math.max(0, Date.now() - startedMs);
      return c.json(
        {
          error: "gateway_unreachable",
          message: error instanceof Error ? error.message : String(error),
          target_url: targetUrl,
          latency_ms: latencyMs,
        },
        502,
      );
    } finally {
      clearTimeout(timer);
    }
  });
}
