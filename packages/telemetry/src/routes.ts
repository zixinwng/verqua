import { Hono, type Context } from "hono";
import {
  ChangeRequestError,
  requireAuth,
  requireRole,
  resolveProjectRole,
  resolveTenantProject,
  type ChangeRequestService,
  type PlatformEnv,
} from "@verqua/platform";
import { TELEMETRY_LIMITS } from "@verqua/shared";
import { TelemetryError } from "./errors.js";
import { isRecord } from "./model.js";
import {
  TelemetryService,
  type TelemetryServiceOptions,
} from "./service.js";

export interface TelemetryRoutesDeps extends TelemetryServiceOptions {
  sessionSecret: string;
  changeRequests: ChangeRequestService;
  service?: TelemetryService;
}

function errorResponse(c: Context<PlatformEnv>, error: unknown): Response {
  if (error instanceof TelemetryError || error instanceof ChangeRequestError) {
    return c.json(
      {
        error: error.code,
        message: error.message,
        ...(error.details === undefined ? {} : { details: error.details }),
      },
      error.status as 400 | 401 | 403 | 404 | 409 | 413 | 422 | 500 | 502,
    );
  }
  return c.json(
    {
      error: "internal_error",
      message: error instanceof Error ? error.message : "internal error",
    },
    500,
  );
}

async function readJson(c: Context<PlatformEnv>): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await c.req.json();
    return isRecord(body) ? body : null;
  } catch {
    return null;
  }
}

function routeParam(c: Context<PlatformEnv>, name: string): string {
  const value = c.req.param(name);
  if (!value) {
    throw new TelemetryError(400, "invalid_request", `${name} is required`);
  }
  return value;
}

export function createTelemetryRoutes(deps: TelemetryRoutesDeps): Hono<PlatformEnv> {
  const app = new Hono<PlatformEnv>();
  const db = deps.db;
  const now = deps.now ?? (() => new Date());
  const service = deps.service ?? new TelemetryService(deps);
  service.registerChangeHandlers(deps.changeRequests);
  const auth = requireAuth({
    db,
    sessionSecret: deps.sessionSecret,
    now,
  });
  const admin = requireRole("admin");

  function route(
    handler: (c: Context<PlatformEnv>) => Promise<Response>,
  ) {
    return async (c: Context<PlatformEnv>): Promise<Response> => {
      try {
        return await handler(c);
      } catch (error) {
        return errorResponse(c, error);
      }
    };
  }

  app.post(
    "/events",
    route(async (c) => {
      const key = c.req.header("x-verqua-ingest-key");
      const authCtx = await service.authenticateIngestKey(key);
      if (!authCtx) {
        return c.json({ error: "invalid_ingest_key" }, 401);
      }
      const raw = await c.req.text();
      const bytes = new TextEncoder().encode(raw).length;
      if (bytes > TELEMETRY_LIMITS.maxBatchBytes) {
        return c.json(
          {
            error: "batch_too_large",
            details: { max_bytes: TELEMETRY_LIMITS.maxBatchBytes },
          },
          413,
        );
      }
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return c.json({ error: "invalid_request", message: "Body must be valid JSON" }, 400);
      }
      const result = await service.ingestEvents(
        authCtx.tenantId,
        authCtx.projectId,
        body,
      );
      return c.json(result);
    }),
  );

  app.get(
    "/metrics/queries",
    auth,
    route(async (c) => {
      const tenant = c.get("tenant");
      const actor = c.get("auth");
      const projectKey = c.req.query("project_id");
      if (!projectKey) {
        return c.json({ error: "invalid_request", field: "project_id" }, 400);
      }
      const project = await resolveTenantProject(db, tenant.id, projectKey);
      if (!project) return c.json({ error: "project_not_found" }, 404);
      if (actor.type === "user") {
        const userId = actor.userId ?? actor.id;
        const role = await resolveProjectRole(
          db,
          tenant.id,
          project.id,
          userId,
          actor.role ?? null,
        );
        if (!role) return c.json({ error: "forbidden", reason: "insufficient_project_role" }, 403);
      }
      const queryHash = c.req.query("query_hash")?.trim() ?? "";
      if (queryHash && !/^[a-f0-9]{64}$/u.test(queryHash)) {
        return c.json({ error: "invalid_request", field: "query_hash" }, 400);
      }
      const from = c.req.query("from");
      const to = c.req.query("to");
      if (!from || !to) {
        return c.json({ error: "invalid_request", field: from ? "to" : "from" }, 400);
      }
      const granularityRaw = c.req.query("granularity") ?? "day";
      if (granularityRaw !== "hour" && granularityRaw !== "day") {
        return c.json({ error: "invalid_request", field: "granularity" }, 400);
      }
      const query = c.req.query("query") ?? undefined;
      const result = await service.getQueryMetrics({
        tenantId: tenant.id,
        projectId: project.id,
        ...(queryHash ? { queryHashes: [queryHash] } : {}),
        ...(query ? { query } : {}),
        from,
        to,
        granularity: granularityRaw,
        ...(c.req.query("env") ? { env: c.req.query("env")! } : {}),
        ...(c.req.query("source") ? { source: c.req.query("source")! } : {}),
      });
      return c.json(result);
    }),
  );

  app.get(
    "/metrics/overview",
    auth,
    route(async (c) => {
      const tenant = c.get("tenant");
      const actor = c.get("auth");
      const projectKey = c.req.query("project_id");
      if (!projectKey) {
        return c.json({ error: "invalid_request", field: "project_id" }, 400);
      }
      const project = await resolveTenantProject(db, tenant.id, projectKey);
      if (!project) return c.json({ error: "project_not_found" }, 404);
      if (actor.type === "user") {
        const userId = actor.userId ?? actor.id;
        const role = await resolveProjectRole(
          db,
          tenant.id,
          project.id,
          userId,
          actor.role ?? null,
        );
        if (!role) return c.json({ error: "forbidden", reason: "insufficient_project_role" }, 403);
      }
      const daysRaw = c.req.query("days");
      let days = 7;
      if (daysRaw !== undefined) {
        const parsed = Number(daysRaw);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 90) {
          return c.json({ error: "invalid_request", field: "days" }, 400);
        }
        days = parsed;
      }
      const summary = await service.getProjectMetricsSummary({
        tenantId: tenant.id,
        projectId: project.id,
        days,
        ...(c.req.query("env") ? { env: c.req.query("env")! } : {}),
      });
      return c.json(summary);
    }),
  );

  app.get(
    "/metrics/ai-answer",
    auth,
    route(async (c) => {
      const tenant = c.get("tenant");
      const actor = c.get("auth");
      const projectKey = c.req.query("project_id");
      if (!projectKey) {
        return c.json({ error: "invalid_request", field: "project_id" }, 400);
      }
      const project = await resolveTenantProject(db, tenant.id, projectKey);
      if (!project) return c.json({ error: "project_not_found" }, 404);
      if (actor.type === "user") {
        const userId = actor.userId ?? actor.id;
        const role = await resolveProjectRole(
          db,
          tenant.id,
          project.id,
          userId,
          actor.role ?? null,
        );
        if (!role) return c.json({ error: "forbidden", reason: "insufficient_project_role" }, 403);
      }
      const daysRaw = c.req.query("days");
      let days = 7;
      if (daysRaw !== undefined) {
        const parsed = Number(daysRaw);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 90) {
          return c.json({ error: "invalid_request", field: "days" }, 400);
        }
        days = parsed;
      }
      const result = await service.getAiAnswerResolutionMetrics({
        tenantId: tenant.id,
        projectId: project.id,
        days,
        ...(c.req.query("from") ? { from: c.req.query("from")! } : {}),
        ...(c.req.query("to") ? { to: c.req.query("to")! } : {}),
        ...(c.req.query("experiment_id") ? { experimentId: c.req.query("experiment_id")! } : {}),
      });
      return c.json(result);
    }),
  );

  app.post(
    "/ingest-keys",
    auth,
    admin,
    route(async (c) => {
      const body = await readJson(c);
      if (!body) return c.json({ error: "invalid_request" }, 400);
      const tenant = c.get("tenant");
      if (typeof body.project_id !== "string" || !body.project_id.trim()) {
        return c.json({ error: "invalid_request", field: "project_id" }, 400);
      }
      const project = await resolveTenantProject(db, tenant.id, body.project_id);
      if (!project) return c.json({ error: "project_not_found" }, 404);
      if (typeof body.name !== "string" || !body.name.trim()) {
        return c.json({ error: "invalid_request", field: "name" }, 400);
      }
      const created = await service.createIngestKey(
        tenant.id,
        project.id,
        body.name,
        c.get("auth"),
      );
      return c.json(created, 201);
    }),
  );

  app.get(
    "/ingest-keys",
    auth,
    admin,
    route(async (c) => {
      const tenant = c.get("tenant");
      const projectKey = c.req.query("project_id");
      let projectId: string | undefined;
      if (projectKey) {
        const project = await resolveTenantProject(db, tenant.id, projectKey);
        if (!project) return c.json({ error: "project_not_found" }, 404);
        projectId = project.id;
      }
      const items = await service.listIngestKeys(tenant.id, projectId);
      return c.json({ items });
    }),
  );

  app.delete(
    "/ingest-keys/:id",
    auth,
    admin,
    route(async (c) => {
      const tenant = c.get("tenant");
      const item = await service.revokeIngestKey(
        tenant.id,
        routeParam(c, "id"),
        c.get("auth"),
      );
      return c.json(item);
    }),
  );

  app.get(
    "/sources",
    auth,
    admin,
    route(async (c) => {
      const tenant = c.get("tenant");
      const projectKey = c.req.query("project_id");
      let projectId: string | undefined;
      if (projectKey) {
        const project = await resolveTenantProject(db, tenant.id, projectKey);
        if (!project) return c.json({ error: "project_not_found" }, 404);
        projectId = project.id;
      }
      return c.json({ items: await service.listSources(tenant.id, projectId) });
    }),
  );

  app.get(
    "/sources/:id",
    auth,
    admin,
    route(async (c) => {
      const tenant = c.get("tenant");
      return c.json(await service.getSource(tenant.id, routeParam(c, "id")));
    }),
  );

  app.get(
    "/sources/:id/sync-runs",
    auth,
    admin,
    route(async (c) => {
      const tenant = c.get("tenant");
      const source = await service.getSource(tenant.id, routeParam(c, "id"));
      return c.json({
        items: await service.listSyncRuns(tenant.id, source.id),
      });
    }),
  );

  app.post(
    "/sources",
    auth,
    admin,
    route(async (c) => {
      const body = await readJson(c);
      if (!body) return c.json({ error: "invalid_request" }, 400);
      const tenant = c.get("tenant");
      if (typeof body.project_id !== "string" || !body.project_id.trim()) {
        return c.json({ error: "invalid_request", field: "project_id" }, 400);
      }
      const project = await resolveTenantProject(db, tenant.id, body.project_id);
      if (!project) return c.json({ error: "project_not_found" }, 404);
      const created = await service.createSource({
        tenantId: tenant.id,
        projectId: project.id,
        name: typeof body.name === "string" ? body.name : "",
        kind: typeof body.kind === "string" ? body.kind : "",
        config: body.config,
        ...(body.secrets === undefined ? {} : { secrets: body.secrets }),
        actor: c.get("auth"),
      });
      return c.json(created, 201);
    }),
  );

  app.patch(
    "/sources/:id",
    auth,
    admin,
    route(async (c) => {
      const body = await readJson(c);
      if (!body) return c.json({ error: "invalid_request" }, 400);
      const tenant = c.get("tenant");
      const updated = await service.updateDraftSource({
        tenantId: tenant.id,
        sourceId: routeParam(c, "id"),
        ...(body.name === undefined ? {} : { name: body.name }),
        ...(body.config === undefined ? {} : { config: body.config }),
        ...(body.secrets === undefined ? {} : { secrets: body.secrets }),
        actor: c.get("auth"),
      });
      return c.json(updated);
    }),
  );

  app.delete(
    "/sources/:id",
    auth,
    admin,
    route(async (c) => {
      const tenant = c.get("tenant");
      return c.json(
        await service.deleteDraftSource({
          tenantId: tenant.id,
          sourceId: routeParam(c, "id"),
          actor: c.get("auth"),
        }),
      );
    }),
  );

  app.post(
    "/sources/:id/activate",
    auth,
    route(async (c) => {
      const tenant = c.get("tenant");
      const changeRequest = await service.proposeSourceActivation(deps.changeRequests, {
        tenantId: tenant.id,
        sourceId: routeParam(c, "id"),
        actor: c.get("auth"),
      });
      return c.json({ change_request: changeRequest }, 201);
    }),
  );

  app.post(
    "/sources/:id/update",
    auth,
    route(async (c) => {
      const body = await readJson(c);
      if (!body) return c.json({ error: "invalid_request" }, 400);
      const tenant = c.get("tenant");
      const changeRequest = await service.proposeSourceUpdate(deps.changeRequests, {
        tenantId: tenant.id,
        sourceId: routeParam(c, "id"),
        ...(body.name === undefined ? {} : { name: body.name }),
        ...(body.config === undefined ? {} : { config: body.config }),
        ...(body.secrets === undefined ? {} : { secrets: body.secrets }),
        actor: c.get("auth"),
      });
      return c.json({ change_request: changeRequest }, 201);
    }),
  );

  app.post(
    "/sources/:id/disable",
    auth,
    route(async (c) => {
      const tenant = c.get("tenant");
      const changeRequest = await service.proposeSourceDisable(deps.changeRequests, {
        tenantId: tenant.id,
        sourceId: routeParam(c, "id"),
        actor: c.get("auth"),
      });
      return c.json({ change_request: changeRequest }, 201);
    }),
  );

  app.post(
    "/sources/:id/sync",
    auth,
    route(async (c) => {
      const body = await readJson(c);
      if (!body) return c.json({ error: "invalid_request" }, 400);
      const tenant = c.get("tenant");
      const changeRequest = await service.proposeSourceSync(deps.changeRequests, {
        tenantId: tenant.id,
        sourceId: routeParam(c, "id"),
        from: body.from,
        to: body.to,
        granularity: body.granularity,
        actor: c.get("auth"),
      });
      return c.json({ change_request: changeRequest }, 201);
    }),
  );

  app.post(
    "/retention/prune",
    auth,
    admin,
    route(async (c) => {
      const body = (await readJson(c)) ?? {};
      if (body.before !== undefined && typeof body.before !== "string") {
        return c.json({ error: "invalid_request", field: "before" }, 400);
      }
      if (
        body.retention_days !== undefined &&
        (typeof body.retention_days !== "number" ||
          !Number.isFinite(body.retention_days) ||
          body.retention_days <= 0)
      ) {
        return c.json({ error: "invalid_request", field: "retention_days" }, 400);
      }
      const tenant = c.get("tenant");
      const result = await service.pruneEvents(tenant.id, {
        ...(typeof body.before === "string" ? { before: body.before } : {}),
        ...(typeof body.retention_days === "number"
          ? { retentionDays: body.retention_days }
          : {}),
      });
      return c.json(result);
    }),
  );

  return app;
}
