import { Hono, type Context } from "hono";
import {
  checkProjectAiCapability,
  requireAuth,
  requireModule,
  resolveTenantProject,
  type PlatformEnv,
  type PlatformVariables,
} from "@verqua/platform";
import type { AuthActor } from "@verqua/platform";
import { CasesError, isCasesError } from "./errors.js";
import { parseDaysParam } from "./metrics.js";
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
      ...(deps.llmClientResolver ? { llmClientResolver: deps.llmClientResolver } : {}),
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

  const guardDiagnosisCapability = async (
    c: Context<PlatformEnv>,
    projectId: string,
  ): Promise<Response | null> => {
    const check = await checkProjectAiCapability(
      deps.db,
      tenantIdOf(c),
      projectId,
      "diagnosis",
    );
    if (!check.allowed) {
      return c.json(
        {
          error: "ai_capability_disabled",
          project_id: projectId,
          capability: "diagnosis",
          master_disabled: check.master_disabled,
        },
        403,
      );
    }
    return null;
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
    const project = await resolveTenantProject(
      deps.db,
      tenantIdOf(c),
      typeof body.project_id === "string" && body.project_id.trim()
        ? body.project_id.trim()
        : undefined,
    );
    if (project) {
      const denied = await guardDiagnosisCapability(c, project.id);
      if (denied) return denied;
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
    let useAi: false | undefined = body.use_ai === false ? false : undefined;
    if (useAi !== false) {
      const aiProjectId =
        projectKey ?? (await resolveTenantProject(deps.db, tenantIdOf(c)))?.id;
      if (aiProjectId) {
        const check = await checkProjectAiCapability(
          deps.db,
          tenantIdOf(c),
          aiProjectId,
          "diagnosis",
        );
        if (!check.allowed) {
          useAi = false;
        }
      }
    }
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
      ...(useAi === false ? { useAi: false } : {}),
    });
    return c.json(result);
  });

  app.post("/cases/batch/assign-cluster", async (c) => {
    const body = await readJson(c);
    const result = await service.batchAssignCluster(
      tenantIdOf(c),
      body,
      actorOf(c.get("auth")),
    );
    return c.json(result);
  });

  app.post("/cases/batch/close", async (c) => {
    const body = await readJson(c);
    const result = await service.batchCloseCases(
      tenantIdOf(c),
      body,
      actorOf(c.get("auth")),
    );
    return c.json(result);
  });

  app.post("/cases/batch/eval", async (c) => {
    const body = await readJson(c);
    const result = await service.batchCreateEval(
      tenantIdOf(c),
      body,
      actorOf(c.get("auth")),
      deps.evalRounds,
    );
    return c.json(result);
  });

  app.post("/scan/telemetry", ingestScope, async (c) => {
    const body = await readJson(c);
    const result = await service.scanTelemetry(
      tenantIdOf(c),
      body,
      actorOf(c.get("auth")),
      deps.metricsReader ? { metricsReader: deps.metricsReader } : {},
    );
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
    const days = parseDaysParam(c.req.query("days"));
    const projectRaw = c.req.query("project_id")?.trim();
    const projectId = projectRaw
      ? await resolveCasesProjectId(deps.db, tenantIdOf(c), projectRaw)
      : undefined;
    const page = await service.listCasesPage(
      tenantIdOf(c),
      {
        ...(projectId ? { project_id: projectId } : {}),
        ...(c.req.query("status") ? { status: c.req.query("status")! } : {}),
        ...(c.req.query("cluster_id") ? { cluster_id: c.req.query("cluster_id")! } : {}),
        ...(c.req.query("query_hash") ? { query_hash: c.req.query("query_hash")! } : {}),
        ...(c.req.query("search")?.trim() ? { search: c.req.query("search")!.trim() } : {}),
        ...(c.req.query("signal_type")?.trim()
          ? { signal_type: c.req.query("signal_type")!.trim() }
          : {}),
        ...(c.req.query("severity")?.trim() ? { severity: c.req.query("severity")!.trim() } : {}),
        ...(Number.isFinite(limitRaw) && limitRaw > 0 ? { limit: limitRaw } : {}),
        ...(Number.isFinite(offsetRaw) && offsetRaw >= 0 ? { offset: offsetRaw } : {}),
        days,
      },
      {
        ...(deps.metricsReader ? { metricsReader: deps.metricsReader } : {}),
        ...(deps.now ? { now: deps.now() } : {}),
      },
    );
    return c.json(page);
  });

  app.post("/cases/:id/discover-similar", ingestScope, async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const bodyRecord =
      body && typeof body === "object" && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : {};
    const envRaw = bodyRecord.env;
    if (envRaw !== undefined && envRaw !== null && envRaw !== "primary" && envRaw !== "staging") {
      throw new CasesError(422, "invalid_params", "env must be primary or staging");
    }
    const caseRow = await deps.db.get<{ project_id: string }>(
      "SELECT project_id FROM case_items WHERE id = ? AND tenant_id = ?",
      [c.req.param("id"), tenantIdOf(c)],
    );
    let useAi = true;
    if (caseRow) {
      const check = await checkProjectAiCapability(
        deps.db,
        tenantIdOf(c),
        caseRow.project_id,
        "diagnosis",
      );
      if (!check.allowed) useAi = false;
    }
    const result = await service.discoverSimilarBadcases(
      tenantIdOf(c),
      {
        caseId: c.req.param("id"),
        ...(envRaw === "primary" || envRaw === "staging" ? { env: envRaw } : {}),
        ...(typeof bodyRecord.limit === "number" ? { limit: bodyRecord.limit } : {}),
        ...(typeof bodyRecord.days === "number" ? { days: bodyRecord.days } : {}),
        ...(!useAi ? { useAi: false } : {}),
      },
      {
        ...(deps.autoDiagnosis ? { diagnoser: deps.autoDiagnosis } : {}),
        ...(deps.metricsReader ? { metricsReader: deps.metricsReader } : {}),
        ...(deps.now ? { now: deps.now() } : {}),
      },
    );
    return c.json(result);
  });

  app.get("/cases/:id", async (c) => {
    const days = parseDaysParam(c.req.query("days"));
    const item = await service.getCase(tenantIdOf(c), c.req.param("id"), {
      days,
      ...(deps.metricsReader ? { metricsReader: deps.metricsReader } : {}),
      ...(deps.now ? { now: deps.now() } : {}),
    });
    return c.json(item);
  });

  app.post("/clusters/:id/discover-similar", ingestScope, async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const bodyRecord =
      body && typeof body === "object" && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : {};
    const envRaw = bodyRecord.env;
    if (envRaw !== undefined && envRaw !== null && envRaw !== "primary" && envRaw !== "staging") {
      throw new CasesError(422, "invalid_params", "env must be primary or staging");
    }
    const clusterRow = await deps.db.get<{ project_id: string }>(
      "SELECT project_id FROM case_clusters WHERE id = ? AND tenant_id = ?",
      [c.req.param("id"), tenantIdOf(c)],
    );
    let useAi = true;
    if (clusterRow) {
      const check = await checkProjectAiCapability(
        deps.db,
        tenantIdOf(c),
        clusterRow.project_id,
        "diagnosis",
      );
      if (!check.allowed) useAi = false;
    }
    const result = await service.discoverSimilarBadcases(
      tenantIdOf(c),
      {
        clusterId: c.req.param("id"),
        ...(envRaw === "primary" || envRaw === "staging" ? { env: envRaw } : {}),
        ...(typeof bodyRecord.limit === "number" ? { limit: bodyRecord.limit } : {}),
        ...(typeof bodyRecord.days === "number" ? { days: bodyRecord.days } : {}),
        ...(!useAi ? { useAi: false } : {}),
      },
      {
        ...(deps.autoDiagnosis ? { diagnoser: deps.autoDiagnosis } : {}),
        ...(deps.metricsReader ? { metricsReader: deps.metricsReader } : {}),
        ...(deps.now ? { now: deps.now() } : {}),
      },
    );
    return c.json(result);
  });

  app.post("/clusters/:id/expanded-badcases", ingestScope, async (c) => {
    const body = await readJson(c);
    const result = await service.createExpandedBadcases(
      tenantIdOf(c),
      String(c.req.param("id") ?? ""),
      body,
      actorOf(c.get("auth")),
    );
    return c.json(result, 201);
  });

  app.get("/clusters", async (c) => {
    const attention =
      c.req.query("attention") === "1" ||
      c.req.query("attention") === "true";
    const limitRaw = Number(c.req.query("limit"));
    const offsetRaw = Number(c.req.query("offset"));
    const days = parseDaysParam(c.req.query("days"));
    const projectRaw = c.req.query("project_id")?.trim();
    const projectId = projectRaw
      ? await resolveCasesProjectId(deps.db, tenantIdOf(c), projectRaw)
      : undefined;
    const q = (name: string): string | undefined => {
      const value = c.req.query(name)?.trim();
      return value ? value : undefined;
    };
    const page = await service.listClustersPage(
      tenantIdOf(c),
      {
        ...(projectId ? { project_id: projectId } : {}),
        ...(c.req.query("status") ? { status: c.req.query("status")! } : {}),
        ...(attention ? { attention: true } : {}),
        ...(q("queue") ? { queue: q("queue")! } : {}),
        ...(q("sort") ? { sort: q("sort")! } : {}),
        ...(q("search") ? { search: q("search")! } : {}),
        ...(q("signal") ? { signal: q("signal")! } : {}),
        ...(q("signal_bucket") ? { signal_bucket: q("signal_bucket")! } : {}),
        ...(q("signal_type") ? { signal_type: q("signal_type")! } : {}),
        ...(q("root_cause") ? { root_cause: q("root_cause")! } : {}),
        ...(q("root_cause_category") ? { root_cause_category: q("root_cause_category")! } : {}),
        ...(q("severity") ? { severity: q("severity")! } : {}),
        ...(Number.isFinite(limitRaw) && limitRaw > 0 ? { limit: limitRaw } : {}),
        ...(Number.isFinite(offsetRaw) && offsetRaw >= 0 ? { offset: offsetRaw } : {}),
        days,
      },
      {
        ...(deps.metricsReader ? { metricsReader: deps.metricsReader } : {}),
        ...(deps.now ? { now: deps.now() } : {}),
      },
    );
    return c.json(page);
  });

  app.get("/clusters/merge-suggestions", async (c) => {
    const limitRaw = Number(c.req.query("limit"));
    const offsetRaw = Number(c.req.query("offset"));
    const projectRaw = c.req.query("project_id")?.trim();
    const projectId = projectRaw
      ? await resolveCasesProjectId(deps.db, tenantIdOf(c), projectRaw)
      : undefined;
    const page = await service.listMergeSuggestions(tenantIdOf(c), {
      ...(projectId ? { project_id: projectId } : {}),
      ...(Number.isFinite(limitRaw) && limitRaw > 0 ? { limit: limitRaw } : {}),
      ...(Number.isFinite(offsetRaw) && offsetRaw >= 0 ? { offset: offsetRaw } : {}),
    });
    return c.json(page);
  });

  app.post("/clusters/merge-suggestions/refresh", async (c) => {
    const body = await readJson(c);
    const projectRaw =
      typeof body.project_id === "string" && body.project_id.trim()
        ? await resolveCasesProjectId(deps.db, tenantIdOf(c), body.project_id.trim())
        : undefined;
    const result = await service.refreshMergeSuggestions(tenantIdOf(c), {
      ...(projectRaw ? { project_id: projectRaw } : {}),
      ...(typeof body.threshold === "number" ? { threshold: body.threshold } : {}),
    });
    return c.json(result);
  });

  app.post("/clusters/merge-suggestions/:id/confirm", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const result = await service.confirmMergeSuggestion(
      tenantIdOf(c),
      c.req.param("id"),
      {
        ...(body && typeof body === "object" && "project_id" in body
          ? { projectKey: (body as { project_id?: unknown }).project_id }
          : {}),
        actor: actorOf(c.get("auth")),
      },
    );
    return c.json(result);
  });

  app.post("/clusters/merge-suggestions/:id/ignore", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const result = await service.ignoreMergeSuggestion(
      tenantIdOf(c),
      c.req.param("id"),
      {
        ...(body && typeof body === "object" && "project_id" in body
          ? { projectKey: (body as { project_id?: unknown }).project_id }
          : {}),
        actor: actorOf(c.get("auth")),
      },
    );
    return c.json(result);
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
    const clusterRow = await deps.db.get<{ project_id: string }>(
      "SELECT project_id FROM case_clusters WHERE id = ? AND tenant_id = ?",
      [c.req.param("id"), tenantIdOf(c)],
    );
    if (clusterRow) {
      const denied = await guardDiagnosisCapability(c, clusterRow.project_id);
      if (denied) return denied;
    }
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

  app.post("/clusters/:id/attribution/confirm", async (c) => {
    const body = await readJson(c);
    const result = await service.confirmClusterAttribution(
      tenantIdOf(c),
      c.req.param("id"),
      body,
      actorOf(c.get("auth")),
    );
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

  app.get("/clusters/:id/verification", async (c) => {
    const daysRaw = c.req.query("days");
    const envRaw = c.req.query("env");
    const result = await service.getClusterVerification(tenantIdOf(c), c.req.param("id"), {
      ...(daysRaw !== undefined ? { days: daysRaw as unknown as number } : {}),
      ...(envRaw !== undefined ? { env: envRaw as "primary" | "staging" } : {}),
      ...(deps.metricsReader ? { metricsReader: deps.metricsReader } : {}),
      ...(deps.verificationLinks ? { linkResolver: deps.verificationLinks } : {}),
    });
    return c.json(result);
  });

  app.post("/clusters/:id/verification/serp", async (c) => {
    if (!deps.autoDiagnosis) {
      return c.json(
        { error: "auto_diagnosis_unavailable", message: "Auto diagnosis provider is not configured" },
        503,
      );
    }
    const body = await c.req.json().catch(() => ({}));
    const result = await service.sampleClusterSerp(
      tenantIdOf(c),
      c.req.param("id"),
      body,
      deps.autoDiagnosis,
      actorOf(c.get("auth")),
    );
    return c.json(result);
  });

  app.post("/clusters/:id/confirm-closure", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const result = await service.confirmClusterClosure(
      tenantIdOf(c),
      c.req.param("id"),
      body,
      actorOf(c.get("auth")),
      {
        ...(deps.metricsReader ? { metricsReader: deps.metricsReader } : {}),
        ...(deps.verificationLinks ? { linkResolver: deps.verificationLinks } : {}),
      },
    );
    return c.json(result);
  });

  app.get("/clusters/:id/routing", async (c) => {
    const result = await service.getClusterRouting(tenantIdOf(c), c.req.param("id"));
    return c.json(result);
  });

  app.get("/clusters/:id/tickets", async (c) => {
    const result = await service.listActionTickets(tenantIdOf(c), c.req.param("id"));
    return c.json(result);
  });

  app.post("/clusters/:id/tickets", async (c) => {
    const body = await readJson(c);
    const result = await service.createActionTicket(
      tenantIdOf(c),
      c.req.param("id"),
      body,
      actorOf(c.get("auth")),
    );
    return c.json(result, 201);
  });

  app.post("/clusters/:id/query-set", async (c) => {
    const body = await readJson(c);
    const result = await service.createClusterQuerySet(
      tenantIdOf(c),
      c.req.param("id"),
      body,
      actorOf(c.get("auth")),
    );
    return c.json(result, 201);
  });

  app.get("/clusters/:id/exports/samples", async (c) => {
    const result = await service.exportClusterSamples(tenantIdOf(c), c.req.param("id"), {
      ...(c.req.query("format") ? { format: c.req.query("format")! } : {}),
      ...(c.req.query("project_id") ? { projectKey: c.req.query("project_id")! } : {}),
      ...(c.req.query("include_user_context") === "true" || c.req.query("include_user_context") === "1"
        ? { include_user_context: true }
        : {}),
    });
    return c.json(result);
  });

  app.get("/clusters/:id/exports/brief", async (c) => {
    const result = await service.exportClusterBrief(tenantIdOf(c), c.req.param("id"), {
      ...(c.req.query("format") ? { format: c.req.query("format")! } : {}),
      ...(c.req.query("ticket_id") ? { ticketId: c.req.query("ticket_id")! } : {}),
      ...(c.req.query("project_id") ? { projectKey: c.req.query("project_id")! } : {}),
    });
    return c.json(result);
  });

  app.patch("/tickets/:id", async (c) => {
    const body = await readJson(c);
    const result = await service.updateActionTicket(
      tenantIdOf(c),
      c.req.param("id"),
      body,
      actorOf(c.get("auth")),
    );
    return c.json(result);
  });

  app.get("/clusters/:id/events", async (c) => {
    const items = await service.listClusterEvents(tenantIdOf(c), c.req.param("id"));
    return c.json({ items });
  });

  app.get("/clusters/:id", async (c) => {
    const days = parseDaysParam(c.req.query("days"));
    const cluster = await service.getCluster(tenantIdOf(c), c.req.param("id"), {
      days,
      ...(deps.metricsReader ? { metricsReader: deps.metricsReader } : {}),
      ...(deps.now ? { now: deps.now() } : {}),
    });
    return c.json(cluster);
  });

  return app;
}
