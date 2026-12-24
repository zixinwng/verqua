import { Hono, type Context } from "hono";
import {
  appendAudit,
  requireAuth,
  requireModule,
  requireScope,
  resolveTenantProject,
  type DomainEventBus,
  type LlmClient,
  type PlatformDatabase,
  type PlatformEnv,
} from "@verqua/platform";
import { interpretConclusion, planExperiment } from "./ai.js";
import {
  compileAssignmentConfig,
  createExperiment,
  createLayer,
  getExperiment,
  listExperiments,
  listLayers,
  pauseExperiment,
  resolveAssignment,
  resolveServerAssignment,
  resumeExperiment,
  updateExperimentStatus,
  type CreateExperimentInput,
  type ExperimentStatus,
  type ExperimentVariantInput,
} from "./assignment.js";
import { confirmConclusion } from "./conclusions.js";
import { ExperimentError } from "./errors.js";
import { computeExperimentReport } from "./report.js";
import {
  ingestEvents,
  serializeAlert,
} from "./telemetry.js";

export interface ExperimentRoutesDeps {
  db: PlatformDatabase;
  sessionSecret: string;
  now?: () => Date;
  bus?: DomainEventBus;
  llmClient?: LlmClient | null;
  validateVariantBindings?: (input: {
    tenantId: string;
    projectId: string;
    variants: ExperimentVariantInput[];
  }) => Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function readJson(c: Context): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await c.req.json();
    return isRecord(body) ? body : null;
  } catch {
    return null;
  }
}

function handleError(c: Context, error: unknown): Response {
  if (error instanceof ExperimentError) {
    return c.json(
      {
        error: error.code,
        ...(error.message && error.message !== error.code ? { detail: error.message } : {}),
      },
      error.status as 400 | 401 | 403 | 404 | 409 | 422,
    );
  }
  throw error;
}

function mapVariantInput(value: unknown): ExperimentVariantInput {
  if (!isRecord(value)) return {};
  return {
    ...(typeof value.variant_key === "string" ? { variant_key: value.variant_key } : {}),
    ...(typeof value.variantKey === "string" ? { variantKey: value.variantKey } : {}),
    ...(typeof value.key === "string" ? { key: value.key } : {}),
    ...(typeof value.name === "string" ? { name: value.name } : {}),
    ...(typeof value.weight === "number" ? { weight: value.weight } : {}),
    ...(typeof value.sub_start === "number" ? { sub_start: value.sub_start } : {}),
    ...(typeof value.subStart === "number" ? { subStart: value.subStart } : {}),
    ...(typeof value.sub_end === "number" ? { sub_end: value.sub_end } : {}),
    ...(typeof value.subEnd === "number" ? { subEnd: value.subEnd } : {}),
    ...(typeof value.is_control === "boolean" ? { is_control: value.is_control } : {}),
    ...(typeof value.isControl === "boolean" ? { isControl: value.isControl } : {}),
    ...(typeof value.ruleset_version === "string"
      ? { ruleset_version: value.ruleset_version }
      : value.ruleset_version === null
        ? { ruleset_version: null }
        : {}),
    ...(typeof value.rulesetVersion === "string"
      ? { rulesetVersion: value.rulesetVersion }
      : value.rulesetVersion === null
        ? { rulesetVersion: null }
        : {}),
    ...(value.payload !== undefined ? { payload: value.payload } : {}),
    ...(value.algorithm_params !== undefined
      ? { algorithm_params: value.algorithm_params }
      : value.algorithmParams !== undefined
        ? { algorithmParams: value.algorithmParams }
        : {}),
  };
}

export function createExperimentRoutes(
  deps: ExperimentRoutesDeps,
): Hono<PlatformEnv> {
  const app = new Hono<PlatformEnv>();
  app.use(
    "*",
    requireAuth({ db: deps.db, sessionSecret: deps.sessionSecret, now: deps.now }),
  );
  app.use("*", requireModule("experiments"));

  app.get("/layers", async (c) => {
    const tenant = c.get("tenant");
    const projectId = c.req.query("project_id");
    const items = await listLayers(
      deps.db,
      tenant.id,
      projectId !== undefined && projectId !== "" ? projectId : undefined,
    );
    return c.json({ items, layers: items });
  });

  app.post("/layers", async (c) => {
    const tenant = c.get("tenant");
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request", detail: "body must be JSON" }, 400);
    try {
      const layer = await createLayer(deps.db, {
        tenantId: tenant.id,
        ...(typeof body.project_id === "string" ? { projectId: body.project_id } : {}),
        name: typeof body.name === "string" ? body.name : "",
        ...(typeof body.description === "string"
          ? { description: body.description }
          : {}),
        ...(typeof body.salt === "string" ? { salt: body.salt } : {}),
        ...(deps.now ? { now: deps.now() } : {}),
      });
      return c.json(layer, 201);
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.get("/experiments", async (c) => {
    const tenant = c.get("tenant");
    const layerId = c.req.query("layer_id");
    const projectId = c.req.query("project_id");
    const items = await listExperiments(
      deps.db,
      tenant.id,
      layerId !== undefined && layerId !== "" ? layerId : undefined,
      projectId !== undefined && projectId !== "" ? projectId : undefined,
    );
    return c.json({ items, experiments: items });
  });

  app.post("/experiments", async (c) => {
    const tenant = c.get("tenant");
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request", detail: "body must be JSON" }, 400);
    try {
      const input: CreateExperimentInput = {
        tenantId: tenant.id,
        ...(typeof body.project_id === "string" ? { projectId: body.project_id } : {}),
        layerId:
          typeof body.layer_id === "string"
            ? body.layer_id
            : typeof body.layerId === "string"
              ? body.layerId
              : "",
        name: typeof body.name === "string" ? body.name : "",
        ...(typeof body.description === "string"
          ? { description: body.description }
          : {}),
        ...(typeof body.status === "string"
          ? { status: body.status as ExperimentStatus }
          : {}),
        ...(typeof body.range_start === "number"
          ? { rangeStart: body.range_start }
          : typeof body.rangeStart === "number"
            ? { rangeStart: body.rangeStart }
            : {}),
        ...(typeof body.range_end === "number"
          ? { rangeEnd: body.range_end }
          : typeof body.rangeEnd === "number"
            ? { rangeEnd: body.rangeEnd }
            : {}),
        ...(body.unallocated === "control" || body.unallocated === "none"
          ? { unallocated: body.unallocated }
          : {}),
        ...(typeof body.assignment_unit === "string"
          ? { assignmentUnit: body.assignment_unit as CreateExperimentInput["assignmentUnit"] }
          : typeof body.assignmentUnit === "string"
            ? { assignmentUnit: body.assignmentUnit as CreateExperimentInput["assignmentUnit"] }
            : {}),
        ...(body.targeting !== undefined ? { targeting: body.targeting } : {}),
        ...(body.trigger !== undefined ? { trigger: body.trigger } : {}),
        ...(body.query_set !== undefined
          ? { querySet: body.query_set }
          : body.querySet !== undefined
            ? { querySet: body.querySet }
            : {}),
        ...(typeof body.guardrail_zero_result_max === "number"
          ? { guardrailZeroResultMax: body.guardrail_zero_result_max }
          : body.guardrail_zero_result_max === null
            ? { guardrailZeroResultMax: null }
            : typeof body.guardrailZeroResultMax === "number"
              ? { guardrailZeroResultMax: body.guardrailZeroResultMax }
              : {}),
        ...(typeof body.created_by === "string" ? { createdBy: body.created_by } : {}),
        variants: Array.isArray(body.variants)
          ? body.variants.map(mapVariantInput)
          : [],
        ...(deps.now ? { now: deps.now() } : {}),
      };
      if (deps.validateVariantBindings && input.variants.length > 0) {
        const project = await resolveTenantProject(deps.db, tenant.id, input.projectId);
        if (project) {
          await deps.validateVariantBindings({
            tenantId: tenant.id,
            projectId: project.id,
            variants: input.variants,
          });
        }
      }
      const detail = await createExperiment(deps.db, input);
      return c.json(detail, 201);
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.get("/experiments/:id", async (c) => {
    const tenant = c.get("tenant");
    const detail = await getExperiment(deps.db, tenant.id, c.req.param("id"));
    if (!detail) return c.json({ error: "not_found" }, 404);
    return c.json(detail);
  });

  app.post("/experiments/:id/start", async (c) => {
    const tenant = c.get("tenant");
    try {
      const detail = await updateExperimentStatus(
        deps.db,
        tenant.id,
        c.req.param("id"),
        "running",
        deps.now ? deps.now() : new Date(),
      );
      return c.json(detail);
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.post("/experiments/:id/pause", async (c) => {
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    const now = deps.now ? deps.now() : new Date();
    const nowIso = now.toISOString();
    const experimentId = c.req.param("id");
    try {
      const detail = await pauseExperiment(deps.db, tenant.id, experimentId, now);
      const actorId = actor.userId ?? actor.id;
      await appendAudit(deps.db, {
        tenantId: tenant.id,
        actorId,
        actorType: actor.type,
        action: "experiment.paused",
        resourceType: "experiment",
        resourceId: detail.id,
        detail: { from: "running", to: "paused", project_id: detail.project_id },
        now,
      });
      if (deps.bus) {
        await deps.bus.publish({
          type: "experiments.experiment.paused",
          tenantId: tenant.id,
          projectId: detail.project_id,
          source: "experiments",
          occurredAt: nowIso,
          payload: {
            experiment_id: detail.id,
            experiment_name: detail.name,
            project_id: detail.project_id,
            status: detail.status,
            previous_status: "running",
            actor_id: actorId,
            occurred_at: nowIso,
          },
        });
      }
      return c.json(detail);
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.post("/experiments/:id/resume", async (c) => {
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    const now = deps.now ? deps.now() : new Date();
    const nowIso = now.toISOString();
    const experimentId = c.req.param("id");
    try {
      const detail = await resumeExperiment(deps.db, tenant.id, experimentId, now);
      const actorId = actor.userId ?? actor.id;
      await appendAudit(deps.db, {
        tenantId: tenant.id,
        actorId,
        actorType: actor.type,
        action: "experiment.resumed",
        resourceType: "experiment",
        resourceId: detail.id,
        detail: { from: "paused", to: "running", project_id: detail.project_id },
        now,
      });
      if (deps.bus) {
        await deps.bus.publish({
          type: "experiments.experiment.resumed",
          tenantId: tenant.id,
          projectId: detail.project_id,
          source: "experiments",
          occurredAt: nowIso,
          payload: {
            experiment_id: detail.id,
            experiment_name: detail.name,
            project_id: detail.project_id,
            status: detail.status,
            previous_status: "paused",
            actor_id: actorId,
            occurred_at: nowIso,
          },
        });
      }
      return c.json(detail);
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.get(
    "/assignment/config",
    requireScope("experiments:read"),
    async (c) => {
      const tenant = c.get("tenant");
      const layerId = c.req.query("layer_id");
      const projectId = c.req.query("project_id");
      if (!layerId) return c.json({ error: "invalid_params", field: "layer_id" }, 400);
      const capabilities = (c.req.query("capabilities") ?? "")
        .split(",")
        .map((value) => value.trim());
      const config = await compileAssignmentConfig(deps.db, tenant.id, layerId, {
        localResolve: capabilities.includes("local_resolve"),
        ...(projectId ? { projectId } : {}),
      });
      if (!config) return c.json({ error: "not_found" }, 404);
      return c.json(config);
    },
  );

  app.post(
    "/assignment/resolve",
    requireScope("experiments:read"),
    async (c) => {
      const tenant = c.get("tenant");
      const body = await readJson(c);
      if (!body) return c.json({ error: "invalid_request", detail: "body must be JSON" }, 400);
      const layerId =
        typeof body.layer_id === "string"
          ? body.layer_id
          : typeof body.layerId === "string"
            ? body.layerId
            : undefined;
      if (!layerId) return c.json({ error: "invalid_params", field: "layer_id" }, 400);
      const config = await compileAssignmentConfig(deps.db, tenant.id, layerId, {
        localResolve: true,
      });
      if (!config) return c.json({ error: "not_found" }, 404);
      try {
        const assignmentInput = {
          ...(typeof body.query === "string" ? { query: body.query } : {}),
          ...(typeof body.query_hash === "string" ? { queryHash: body.query_hash } : {}),
          ...(typeof body.trace_id === "string" ? { traceId: body.trace_id } : {}),
          ...(typeof body.unit_id === "string" ? { unitId: body.unit_id } : {}),
          ...(typeof body.user_id === "string" ? { userId: body.user_id } : {}),
          ...(typeof body.session_id === "string" ? { sessionId: body.session_id } : {}),
          ...(typeof body.request_id === "string" ? { requestId: body.request_id } : {}),
          ...(isRecord(body.user_context)
            ? { userContext: body.user_context as Record<string, string> }
            : {}),
          ...(typeof body.category_l1 === "string" ? { categoryL1: body.category_l1 } : {}),
          ...(typeof body.device === "string" ? { device: body.device } : {}),
          ...(typeof body.market === "string" ? { market: body.market } : {}),
          ...(typeof body.locale === "string" ? { locale: body.locale } : {}),
        };
        const experimentId =
          typeof body.experiment_id === "string"
            ? body.experiment_id
            : typeof body.experimentId === "string"
              ? body.experimentId
              : undefined;
        let assignment = experimentId
          ? null
          : resolveAssignment(config, assignmentInput);
        if (!assignment) {
          assignment = resolveServerAssignment(config, {
            ...assignmentInput,
            ...(experimentId ? { experimentId } : {}),
            ...(typeof body.bucket === "number" && Number.isInteger(body.bucket)
              ? { bucket: body.bucket }
              : {}),
          });
        }
        return c.json({
          variant_key: assignment?.variant_key ?? null,
          assignment,
        });
      } catch (error) {
        return handleError(c, error);
      }
    },
  );

  app.post(
    "/events",
    requireScope("experiments:write"),
    async (c) => {
      const tenant = c.get("tenant");
      const body = await readJson(c);
      if (!body) return c.json({ error: "invalid_params" }, 400);
      try {
        const result = await ingestEvents(
          deps.db,
          { ...(deps.now ? { now: deps.now } : {}) },
          tenant.id,
          body,
        );
        return c.json(result);
      } catch (error) {
        return handleError(c, error);
      }
    },
  );

  app.get("/experiments/:id/report", async (c) => {
    const tenant = c.get("tenant");
    const report = await computeExperimentReport(
      deps.db,
      tenant.id,
      c.req.param("id"),
      deps.now ? deps.now() : new Date(),
    );
    if (!report) return c.json({ error: "not_found" }, 404);
    return c.json(report);
  });

  app.get("/alerts", async (c) => {
    const tenant = c.get("tenant");
    const projectKey = c.req.query("project_id");
    let resolvedProjectId: string | undefined;
    if (projectKey !== undefined && projectKey.trim() !== "") {
      const project = await resolveTenantProject(deps.db, tenant.id, projectKey);
      if (!project) return c.json({ items: [] });
      resolvedProjectId = project.id;
    }
    const rows = resolvedProjectId
      ? await deps.db.all<{
          id: string;
          tenant_id: string;
          project_id: string;
          experiment_id: string;
          alert_type: string;
          severity: string;
          variant_key: string | null;
          message: string;
          details: string;
          suggested_conclusion: string | null;
          status: string;
          created_at: string;
          updated_at: string;
        }>(
          `SELECT id, tenant_id, project_id, experiment_id, alert_type, severity, variant_key, message, details, suggested_conclusion, status, created_at, updated_at
           FROM exp_alerts WHERE tenant_id = ? AND project_id = ? ORDER BY created_at DESC, id DESC`,
          [tenant.id, resolvedProjectId],
        )
      : await deps.db.all<{
          id: string;
          tenant_id: string;
          project_id: string;
          experiment_id: string;
          alert_type: string;
          severity: string;
          variant_key: string | null;
          message: string;
          details: string;
          suggested_conclusion: string | null;
          status: string;
          created_at: string;
          updated_at: string;
        }>(
          `SELECT id, tenant_id, project_id, experiment_id, alert_type, severity, variant_key, message, details, suggested_conclusion, status, created_at, updated_at
           FROM exp_alerts WHERE tenant_id = ? ORDER BY created_at DESC, id DESC`,
          [tenant.id],
        );
    return c.json({ items: rows.map(serializeAlert) });
  });

  app.get("/experiments/:id/alerts", async (c) => {
    const tenant = c.get("tenant");
    const experiment = await getExperiment(deps.db, tenant.id, c.req.param("id"));
    if (!experiment) return c.json({ error: "not_found" }, 404);
    const rows = await deps.db.all<{
      id: string;
      tenant_id: string;
      project_id: string;
      experiment_id: string;
      alert_type: string;
      severity: string;
      variant_key: string | null;
      message: string;
      details: string;
      suggested_conclusion: string | null;
      status: string;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT id, tenant_id, project_id, experiment_id, alert_type, severity, variant_key, message, details, suggested_conclusion, status, created_at, updated_at
       FROM exp_alerts WHERE experiment_id = ? AND tenant_id = ? ORDER BY created_at DESC, id DESC`,
      [experiment.id, tenant.id],
    );
    return c.json({ items: rows.map(serializeAlert) });
  });

  app.post("/experiments/:id/conclusions", async (c) => {
    const tenant = c.get("tenant");
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request", detail: "body must be JSON" }, 400);
    const actor = c.get("auth");
    try {
      const result = await confirmConclusion(
        deps.db,
        {
          ...(deps.bus ? { bus: deps.bus } : {}),
          ...(deps.now ? { now: deps.now } : {}),
        },
        {
          tenantId: tenant.id,
          experimentId: c.req.param("id"),
          decision: body.decision as Parameters<typeof confirmConclusion>[2]["decision"],
          ...(typeof body.variant_key === "string"
            ? { variantKey: body.variant_key }
            : body.variant_key === null
              ? { variantKey: null }
              : {}),
          reason: typeof body.reason === "string" ? body.reason : "",
          humanConfirmed: body.human_confirmed === true,
          decidedBy:
            typeof body.decided_by === "string"
              ? body.decided_by
              : actor.userId ?? actor.id,
          ...(body.evidence !== undefined ? { evidence: body.evidence } : {}),
        },
      );
      return c.json(
        { conclusion: result.conclusion, event_published: result.event_published },
        201,
      );
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.post("/ai/plan", async (c) => {
    const body = await readJson(c);
    if (!body || typeof body.goal !== "string" || body.goal.trim() === "") {
      return c.json({ error: "invalid_request", detail: "goal is required" }, 400);
    }
    const result = await planExperiment(
      {
        goal: body.goal,
        ...(typeof body.ruleset_version === "string"
          ? { rulesetVersion: body.ruleset_version }
          : typeof body.rulesetVersion === "string"
            ? { rulesetVersion: body.rulesetVersion }
            : {}),
        ...(typeof body.primary_metric_id === "string"
          ? { primaryMetricId: body.primary_metric_id }
          : {}),
      },
      { ...(deps.llmClient !== undefined ? { llmClient: deps.llmClient } : {}) },
    );
    return c.json(result);
  });

  app.post("/ai/interpret", async (c) => {
    const body = await readJson(c);
    if (!body || !isRecord(body.deterministic)) {
      return c.json(
        { error: "invalid_request", detail: "deterministic conclusion is required" },
        400,
      );
    }
    const deterministic = body.deterministic;
    const result = await interpretConclusion(
      {
        deterministic: {
          type: deterministic.type as Parameters<typeof interpretConclusion>[0]["deterministic"]["type"],
          ...(typeof deterministic.variant_key === "string"
            ? { variant_key: deterministic.variant_key }
            : {}),
          ...(typeof deterministic.reason === "string"
            ? { reason: deterministic.reason }
            : {}),
          ...(typeof deterministic.text === "string" ? { text: deterministic.text } : {}),
        },
        guardrailBreached:
          body.guardrail_breached === true || body.guardrailBreached === true,
        srmBreached: body.srm_breached === true || body.srmBreached === true,
        underpowered: body.underpowered === true,
      },
      { ...(deps.llmClient !== undefined ? { llmClient: deps.llmClient } : {}) },
    );
    return c.json(result);
  });

  return app;
}
