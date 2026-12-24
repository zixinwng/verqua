import { Hono, type Context } from "hono";
import {
  requireAuth,
  requireModule,
  type PlatformEnv,
  type PlatformVariables,
} from "@verqua/platform";
import type { AuthActor } from "@verqua/platform";
import { CasesError, isCasesError } from "./errors.js";
import { CasesService, type CasesRouteDeps } from "./service.js";
import { importCasesFromEval } from "./import-eval.js";
import { organizeCases } from "./organize.js";
import type { CasesActor } from "./model.js";
import { resolveCasesProjectId } from "./model.js";

export interface CasesRoutesDeps extends CasesRouteDeps {
  service?: CasesService;
}

async function readJson(c: Context<PlatformEnv>): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await c.req.json();
    if (body && typeof body === "object" && !Array.isArray(body)) {
      return body as Record<string, unknown>;
    }
  } catch {
    // fall through to 400
  }
  throw new CasesError(400, "invalid_json", "Request body must be a JSON object");
}

function actorOf(actor: AuthActor): CasesActor {
  return {
    type: actor.type,
    id: actor.userId ?? actor.id,
    userId: actor.userId ?? null,
  };
}

function tenantIdOf(c: Context<PlatformEnv, string, {}>): string {
  return c.get("tenant").id;
}

export function createCasesRoutes(deps: CasesRoutesDeps): Hono<PlatformEnv> {
  const app = new Hono<PlatformEnv>();
  const service =
    deps.service ??
    new CasesService({
      db: deps.db,
      ...(deps.eventBus ? { eventBus: deps.eventBus } : {}),
      ...(deps.llmClient ? { llmClient: deps.llmClient } : {}),
      ...(deps.now ? { now: deps.now } : {}),
    });

  app.use(
    "*",
    requireAuth({
      db: deps.db,
      sessionSecret: deps.sessionSecret,
      ...(deps.now ? { now: deps.now } : {}),
    }),
    requireModule("cases"),
  );

  const ingestScope = async (
    c: Context<PlatformEnv>,
    next: () => Promise<void>,
  ): Promise<Response | void> => {
    const actor = c.get("auth");
    if (actor.type === "token") {
      const scopes = actor.scopes ?? [];
      if (!scopes.includes("cases:ingest") && !scopes.includes("*")) {
        return c.json({ error: "insufficient_scope", scope: "cases:ingest" }, 403);
      }
    }
    await next();
  };

  app.onError((error, c) => {
    if (isCasesError(error)) {
      return c.json(
        {
          error: error.code,
          message: error.message,
          ...(error.details === undefined ? {} : { details: error.details }),
        },
        error.status as 400 | 401 | 403 | 404 | 409 | 413 | 422 | 500,
      );
    }
    return c.json({ error: "internal_error" }, 500);
  });

  app.post("/ingest/badcases", ingestScope, async (c) => {
    const body = await readJson(c);
    const result = await service.ingestBadcases(
      tenantIdOf(c),
      body,
      actorOf(c.get("auth")),
    );
    return c.json(result);
  });

  app.post("/ingest/import", ingestScope, async (c) => {
    const body = await readJson(c);
    const result = await service.importCases(
      tenantIdOf(c),
      body,
      actorOf(c.get("auth")),
    );
    return c.json(result);
  });

  app.post("/import/eval", ingestScope, async (c) => {
    const body = await readJson(c);
    const result = await service.importFromEval(
      tenantIdOf(c),
      body,
      actorOf(c.get("auth")),
    );
    return c.json(result);
  });

  app.post("/auto-diagnose", ingestScope, async (c) => {
    if (!deps.autoDiagnosis) {
      return c.json(
        { error: "auto_diagnosis_unavailable", message: "Auto diagnosis provider is not configured" },
        503,
      );
    }
    const body = await readJson(c);
    if (typeof body.query !== "string" || !body.query.trim()) {
      throw new CasesError(422, "invalid_params", "query is required");
    }
    const envRaw = body.env;
    if (envRaw !== undefined && envRaw !== "primary" && envRaw !== "staging") {
      throw new CasesError(422, "invalid_params", "env must be primary or staging");
    }
    const result = await service.autoDiagnoseBadcase(deps.autoDiagnosis, {
      tenantId: tenantIdOf(c),
      ...(typeof body.project_id === "string" && body.project_id.trim()
        ? { projectKey: body.project_id.trim() }
        : {}),
      query: body.query,
      ...(envRaw ? { env: envRaw } : {}),
      actor: actorOf(c.get("auth")),
    });
    return c.json(result, 201);
  });

  app.post("/organize", ingestScope, async (c) => {
    const body = await readJson(c);
    const projectKey =
      typeof body.project_id === "string" && body.project_id.trim()
        ? await resolveCasesProjectId(deps.db, tenantIdOf(c), body.project_id)
        : undefined;
    const result = await service.organizeClusters(tenantIdOf(c), {
      ...(projectKey ? { projectId: projectKey } : {}),
      ...(typeof body.batch_id === "string" && body.batch_id.trim()
        ? { batchId: body.batch_id.trim() }
        : {}),
      ...(Array.isArray(body.case_ids)
        ? {
            caseIds: body.case_ids.filter(
              (value): value is string => typeof value === "string",
            ),
          }
        : {}),
      ...(body.use_ai === false ? { useAi: false } : {}),
    });
    return c.json(result);
  });

  app.get("/overview", async (c) => {
    const daysRaw = c.req.query("days");
    let days = 7;
    if (daysRaw !== undefined) {
      const parsed = Number(daysRaw);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 90) {
        throw new CasesError(422, "invalid_params", "days must be an integer between 1 and 90");
      }
      days = parsed;
    }
    const projectId = await resolveCasesProjectId(
      deps.db,
      tenantIdOf(c),
      c.req.query("project_id"),
    );
    const result = await service.getOverview(tenantIdOf(c), projectId, {
      days,
      ...(deps.metricsReader ? { metricsReader: deps.metricsReader } : {}),
    });
    return c.json(result);
  });

  app.get("/cases", async (c) => {
    const limitRaw = Number(c.req.query("limit"));
    const offsetRaw = Number(c.req.query("offset"));
    const items = await service.listCases(tenantIdOf(c), {
      ...(c.req.query("project_id") ? { project_id: c.req.query("project_id")! } : {}),
      ...(c.req.query("status") ? { status: c.req.query("status")! } : {}),
      ...(c.req.query("cluster_id") ? { cluster_id: c.req.query("cluster_id")! } : {}),
      ...(c.req.query("query_hash") ? { query_hash: c.req.query("query_hash")! } : {}),
      ...(Number.isFinite(limitRaw) && limitRaw > 0 ? { limit: limitRaw } : {}),
      ...(Number.isFinite(offsetRaw) && offsetRaw > 0 ? { offset: offsetRaw } : {}),
    });
    return c.json({ items });
  });

  app.get("/cases/:id", async (c) => {
    const item = await service.getCase(tenantIdOf(c), c.req.param("id"));
    return c.json(item);
  });

  app.get("/clusters", async (c) => {
    const attention =
      c.req.query("attention") === "1" ||
      c.req.query("attention") === "true";
    const limitRaw = Number(c.req.query("limit"));
    const offsetRaw = Number(c.req.query("offset"));
    const items = await service.listClusters(tenantIdOf(c), {
      ...(c.req.query("project_id") ? { project_id: c.req.query("project_id")! } : {}),
      ...(c.req.query("status") ? { status: c.req.query("status")! } : {}),
      ...(attention ? { attention: true } : {}),
      ...(c.req.query("queue") ? { queue: c.req.query("queue")! } : {}),
      ...(c.req.query("sort") ? { sort: c.req.query("sort")! } : {}),
      ...(Number.isFinite(limitRaw) && limitRaw > 0 ? { limit: limitRaw } : {}),
      ...(Number.isFinite(offsetRaw) && offsetRaw > 0 ? { offset: offsetRaw } : {}),
    });
    return c.json({ items });
  });

  app.post("/clusters/merge", async (c) => {
    const body = await readJson(c);
    const clusterIds = Array.isArray(body.cluster_ids)
      ? body.cluster_ids.filter((value): value is string => typeof value === "string")
      : [];
    const result = await service.mergeClusters(tenantIdOf(c), {
      cluster_ids: clusterIds,
      ...(typeof body.target_cluster_id === "string"
        ? { target_cluster_id: body.target_cluster_id }
        : {}),
    });
    return c.json(result);
  });

  app.post("/clusters/:id/attribute", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const forceRule =
      typeof body === "object" &&
      body !== null &&
      (body as { force_rule?: unknown }).force_rule === true;
    const result = await service.attributeCluster(tenantIdOf(c), c.req.param("id"), {
      forceRule,
    });
    return c.json(result);
  });

  app.post("/clusters/:id/handoff", async (c) => {
    const result = await service.handoffCluster(
      tenantIdOf(c),
      c.req.param("id"),
      actorOf(c.get("auth")),
    );
    return c.json(result);
  });

  app.post("/clusters/:id/split", async (c) => {
    const body = await readJson(c);
    const caseIds = Array.isArray(body.case_ids)
      ? body.case_ids.filter((value): value is string => typeof value === "string")
      : [];
    const result = await service.splitCluster(tenantIdOf(c), {
      cluster_id: c.req.param("id"),
      case_ids: caseIds,
      ...(typeof body.target_cluster_id === "string"
        ? { target_cluster_id: body.target_cluster_id }
        : {}),
      ...(typeof body.title === "string" ? { title: body.title } : {}),
    });
    return c.json(result);
  });

  app.post("/clusters/:id/recluster", async (c) => {
    const result = await service.reclusterCluster(tenantIdOf(c), c.req.param("id"));
    return c.json(result);
  });

  app.post("/clusters/:id/status", async (c) => {
    const body = await readJson(c);
    if (typeof body.status !== "string") {
      throw new CasesError(422, "invalid_params", "status is required");
    }
    const result = await service.updateClusterStatus(
      tenantIdOf(c),
      c.req.param("id"),
      body.status,
    );
    return c.json(result);
  });

  app.get("/clusters/:id/events", async (c) => {
    const items = await service.listClusterEvents(tenantIdOf(c), c.req.param("id"));
    return c.json({ items });
  });

  app.get("/clusters/:id", async (c) => {
    const cluster = await service.getCluster(tenantIdOf(c), c.req.param("id"));
    return c.json(cluster);
  });

  return app;
}
