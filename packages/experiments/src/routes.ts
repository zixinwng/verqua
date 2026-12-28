import { PERSONALIZATION_GUARDRAIL_TEMPLATE } from "./metrics.js";
import { Hono, type Context } from "hono";
import type { MiddlewareHandler } from "hono";
import {
  checkProjectAiCapability,
  requireAuth,
  requireModule,
  requireScope,
  resolveRuntimeLlmClient,
  resolveTenantProject,
  type DomainEventBus,
  type LlmClient,
  type LlmClientResolver,
  type PlatformDatabase,
  type PlatformEnv,
} from "@verqua/platform";
import { interpretConclusion, planExperiment } from "./ai.js";
import {
  archiveProjectMetric,
  createProjectMetric,
  listMetricTemplates,
  listProjectMetrics,
  resolveMetricsProject,
  updateProjectMetric,
  type ExperimentGuardrailRule,
} from "./metrics.js";
import {
  pauseExperimentFromAlert,
  updateAlertStatus,
  type AlertStatus,
} from "./alerts.js";
import {
  compileAssignmentConfig,
  createExperiment,
  createLayer,
  getExperiment,
  getLayerOccupancy,
  listExperiments,
  listLayers,
  resolveAssignment,
  resolveServerAssignment,
  type CreateExperimentInput,
  type ExperimentAnalysisParams,
  type ExperimentStatus,
  type ExperimentVariantInput,
} from "./assignment.js";
import { confirmConclusion } from "./conclusions.js";
import { ExperimentError } from "./errors.js";
import {
  listLifecycleEvents,
  pauseExperiment,
  rampExperiment,
  resumeExperiment,
  startExperiment,
  type LifecycleActor,
} from "./lifecycle.js";
import { computeExperimentReport } from "./report.js";
import type { ExperimentReportCache } from "./report-cache.js";
import { listExperimentSummaries } from "./summary.js";
import {
  ALERT_COLUMNS,
  ingestEvents,
  serializeAlert,
  type RawAlertRow,
} from "./telemetry.js";

export interface ExperimentRoutesDeps {
  db: PlatformDatabase;
  sessionSecret: string;
  now?: () => Date;
  bus?: DomainEventBus;
  llmClient?: LlmClient | null;
  llmClientResolver?: LlmClientResolver;
  reportCache?: ExperimentReportCache;
  onTelemetryMirrored?: Parameters<typeof ingestEvents>[1]["onTelemetryMirrored"];
  validateVariantBindings?: (input: {
    tenantId: string;
    projectId: string;
    variants: ExperimentVariantInput[];
  }) => Promise<void>;
  validateLinkedEntities?: (input: {
    tenantId: string;
    projectId: string;
    clusterIds?: string[];
    querySetId?: string;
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
        ...(error.details !== undefined ? { details: error.details } : {}),
      },
      error.status as 400 | 401 | 403 | 404 | 409 | 422,
    );
  }
  throw error;
}

function actorOf(c: Context<PlatformEnv>): LifecycleActor {
  const auth = c.get("auth");
  return {
    type: auth.type === "user" ? "user" : "token",
    id: auth.userId ?? auth.id,
  };
}

const requireExperimentWrite: MiddlewareHandler<PlatformEnv> = async (c, next) => {
  const actor = c.get("auth");
  if (!actor) return c.json({ error: "unauthorized" }, 401);
  if (actor.type === "user") {
    if (actor.role === "viewer") {
      return c.json({ error: "forbidden", reason: "insufficient_role" }, 403);
    }
    await next();
    return;
  }
  const scopes = actor.scopes ?? [];
  if (!scopes.includes("experiments:write") && !scopes.includes("*")) {
    return c.json({ error: "insufficient_scope", scope: "experiments:write" }, 403);
  }
  await next();
};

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

function pickFirst(body: Record<string, unknown>, keys: readonly string[]): {
  present: boolean;
  value: unknown;
} {
  for (const key of keys) {
    if (body[key] !== undefined) return { present: true, value: body[key] };
  }
  return { present: false, value: undefined };
}

function optionalNumberField(
  body: Record<string, unknown>,
  keys: readonly string[],
  field: string,
): number | null | undefined {
  const picked = pickFirst(body, keys);
  if (!picked.present) return undefined;
  if (picked.value === null) return null;
  if (typeof picked.value !== "number" || !Number.isFinite(picked.value)) {
    throw new ExperimentError(400, "invalid_request", `${field} must be a number`);
  }
  return picked.value;
}

function optionalBooleanField(
  body: Record<string, unknown>,
  keys: readonly string[],
  field: string,
): boolean | undefined {
  const picked = pickFirst(body, keys);
  if (!picked.present) return undefined;
  if (typeof picked.value !== "boolean") {
    throw new ExperimentError(400, "invalid_request", `${field} must be a boolean`);
  }
  return picked.value;
}

function optionalStringField(
  body: Record<string, unknown>,
  keys: readonly string[],
  field: string,
): string | null | undefined {
  const picked = pickFirst(body, keys);
  if (!picked.present) return undefined;
  if (picked.value === null) return null;
  if (typeof picked.value !== "string") {
    throw new ExperimentError(400, "invalid_request", `${field} must be a string`);
  }
  return picked.value;
}

function optionalStringArrayField(
  body: Record<string, unknown>,
  keys: readonly string[],
  field: string,
): string[] | undefined {
  const picked = pickFirst(body, keys);
  if (!picked.present) return undefined;
  if (picked.value === null) return [];
  if (!Array.isArray(picked.value) || picked.value.some((entry) => typeof entry !== "string")) {
    throw new ExperimentError(400, "invalid_request", `${field} must be an array of strings`);
  }
  return picked.value as string[];
}

function extractProjectKey(body: Record<string, unknown>): string | undefined {
  const raw = body.project_id ?? body.projectId;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function splitFilter(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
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
  if (deps.reportCache) {
    const reportCache = deps.reportCache;
    app.use("*", async (c, next) => {
      await next();
      const method = c.req.method.toUpperCase();
      if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;
      if (c.res.status < 200 || c.res.status >= 400) return;
      const tenant = c.get("tenant");
      if (tenant) reportCache.invalidateTenant(tenant.id);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Metric library                                                      */
  /* ------------------------------------------------------------------ */

  app.get("/metrics", requireScope("experiments:read"), async (c) => {
    const tenant = c.get("tenant");
    try {
      const project = await resolveMetricsProject(deps.db, tenant.id, c.req.query("project_id"));
      const includeArchived = ["1", "true"].includes(
        (c.req.query("include_archived") ?? "").toLowerCase(),
      );
      const items = await listProjectMetrics(deps.db, tenant.id, project.id, {
        includeArchived,
        ...(deps.now ? { now: deps.now() } : {}),
      });
      return c.json({ items, project_id: project.id });
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.get("/metrics/guardrail-templates/personalization", requireScope("experiments:read"), async (c) => {
    return c.json({
      items: PERSONALIZATION_GUARDRAIL_TEMPLATE.map((rule) => ({ ...rule })),
    });
  });

  app.get("/metrics/templates", requireScope("experiments:read"), async (c) => {
    const tenant = c.get("tenant");
    try {
      const project = await resolveMetricsProject(deps.db, tenant.id, c.req.query("project_id"));
      const items = await listMetricTemplates(deps.db, tenant.id, project.id, {
        ...(deps.now ? { now: deps.now() } : {}),
      });
      return c.json({ items, templates: items, project_id: project.id });
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.post("/metrics", requireExperimentWrite, async (c) => {
    const tenant = c.get("tenant");
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request", detail: "body must be JSON" }, 400);
    try {
      const project = await resolveMetricsProject(deps.db, tenant.id, extractProjectKey(body));
      const created = await createProjectMetric(deps.db, {
        tenantId: tenant.id,
        projectId: project.id,
        createdBy: c.get("auth").userId ?? c.get("auth").id ?? null,
        metric_key: body.metric_key ?? body.metricKey,
        name: body.name,
        description: body.description,
        category: body.category,
        stat_type: body.stat_type ?? body.statType,
        unit_scope: body.unit_scope ?? body.unitScope,
        direction: body.direction,
        value_format: body.value_format ?? body.valueFormat,
        ...(body.definition !== undefined ? { definition: body.definition } : {}),
        ...(body.definition_json !== undefined ? { definition_json: body.definition_json } : {}),
        ...(body.is_default_guardrail !== undefined
          ? { is_default_guardrail: body.is_default_guardrail }
          : {}),
        ...(body.default_guardrail_config !== undefined
          ? { default_guardrail_config: body.default_guardrail_config }
          : {}),
        ...(body.default_guardrail_config_json !== undefined
          ? { default_guardrail_config_json: body.default_guardrail_config_json }
          : {}),
        ...(deps.now ? { now: deps.now() } : {}),
      });
      return c.json(created, 201);
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.patch("/metrics/:id", requireExperimentWrite, async (c) => {
    const tenant = c.get("tenant");
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request", detail: "body must be JSON" }, 400);
    try {
      const updated = await updateProjectMetric(deps.db, {
        tenantId: tenant.id,
        metricId: c.req.param("id"),
        actorId: c.get("auth").userId ?? c.get("auth").id ?? null,
        body,
        ...(deps.now ? { now: deps.now() } : {}),
      });
      return c.json(updated);
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.delete("/metrics/:id", requireExperimentWrite, async (c) => {
    const tenant = c.get("tenant");
    try {
      const archived = await archiveProjectMetric(deps.db, {
        tenantId: tenant.id,
        metricId: c.req.param("id"),
        ...(deps.now ? { now: deps.now() } : {}),
      });
      return c.json(archived);
    } catch (error) {
      return handleError(c, error);
    }
  });

  async function guardExperimentAi(
    c: Context<PlatformEnv>,
    tenantId: string,
    projectId: string,
  ): Promise<Response | null> {
    const check = await checkProjectAiCapability(
      deps.db,
      tenantId,
      projectId,
      "experiment_assist",
    );
    if (!check.allowed) {
      return c.json(
        {
          error: "ai_capability_disabled",
          project_id: projectId,
          capability: "experiment_assist",
          master_disabled: check.master_disabled,
        },
        403,
      );
    }
    return null;
  }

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

  app.get("/layers/:id/occupancy", async (c) => {
    const tenant = c.get("tenant");
    const projectKey = c.req.query("project_id");
    let resolvedProjectId: string | undefined;
    if (projectKey !== undefined && projectKey.trim() !== "") {
      const project = await resolveTenantProject(deps.db, tenant.id, projectKey);
      if (!project) return c.json({ error: "not_found" }, 404);
      resolvedProjectId = project.id;
    }
    const widthRaw = c.req.query("width");
    let width: number | undefined;
    if (widthRaw !== undefined && widthRaw !== "") {
      width = Number(widthRaw);
      if (!Number.isInteger(width)) {
        return c.json({ error: "invalid_request", detail: "width must be an integer" }, 400);
      }
    }
    try {
      const occupancy = await getLayerOccupancy(deps.db, tenant.id, c.req.param("id"), {
        ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
        ...(width !== undefined ? { width } : {}),
        ...(deps.now ? { now: deps.now() } : {}),
      });
      if (!occupancy) return c.json({ error: "not_found" }, 404);
      return c.json(occupancy);
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.post("/layers", requireExperimentWrite, async (c) => {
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
    const statusParam = c.req.query("status")?.trim();
    const rawItems = await listExperiments(
      deps.db,
      tenant.id,
      layerId !== undefined && layerId !== "" ? layerId : undefined,
      projectId !== undefined && projectId !== "" ? projectId : undefined,
    );
    const allowedStatuses = statusParam
      ? new Set(
          statusParam
            .split(",")
            .map((entry) => entry.trim())
            .filter(Boolean),
        )
      : null;
    const items =
      allowedStatuses && allowedStatuses.size > 0
        ? rawItems.filter((item) => allowedStatuses.has(String(item.status)))
        : rawItems;
    return c.json({ items, experiments: items });
  });

  app.get("/summaries", async (c) => {
    const tenant = c.get("tenant");
    const projectKey = c.req.query("project_id");
    let resolvedProjectId: string | undefined;
    if (projectKey !== undefined && projectKey.trim() !== "") {
      const project = await resolveTenantProject(deps.db, tenant.id, projectKey);
      if (!project) return c.json({ items: [] });
      resolvedProjectId = project.id;
    }
    const layerId = c.req.query("layer_id");
    const items = await listExperimentSummaries(deps.db, tenant.id, {
      ...(resolvedProjectId ? { projectId: resolvedProjectId } : {}),
      ...(layerId !== undefined && layerId !== "" ? { layerId } : {}),
      ...(deps.now ? { now: deps.now() } : {}),
    });
    return c.json({ items });
  });

  app.post("/experiments", requireExperimentWrite, async (c) => {
    const tenant = c.get("tenant");
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request", detail: "body must be JSON" }, 400);
    try {
      const guardrailZeroResultMax = optionalNumberField(
        body,
        ["guardrail_zero_result_max", "guardrailZeroResultMax"],
        "guardrail_zero_result_max",
      );
      const guardrailP95LatencyMaxMs = optionalNumberField(
        body,
        ["guardrail_p95_latency_max_ms", "guardrailP95LatencyMaxMs"],
        "guardrail_p95_latency_max_ms",
      );
      const guardrailCtrDropMaxRel = optionalNumberField(
        body,
        ["guardrail_ctr_drop_max_rel", "guardrailCtrDropMaxRel"],
        "guardrail_ctr_drop_max_rel",
      );
      const guardrailErrorRateMax = optionalNumberField(
        body,
        ["guardrail_error_rate_max", "guardrailErrorRateMax"],
        "guardrail_error_rate_max",
      );
      const guardrailAutoPause = optionalBooleanField(
        body,
        ["guardrail_auto_pause", "guardrailAutoPause"],
        "guardrail_auto_pause",
      );
      const querySetId = optionalStringField(
        body,
        ["query_set_id", "querySetId"],
        "query_set_id",
      );
      const clusterId = optionalStringField(
        body,
        ["cluster_id", "clusterId"],
        "cluster_id",
      );
      const clusterIds = optionalStringArrayField(
        body,
        ["cluster_ids", "clusterIds"],
        "cluster_ids",
      );
      const experimentProfile = optionalStringField(
        body,
        ["experiment_profile", "experimentProfile"],
        "experiment_profile",
      );
      const primaryMetricId = optionalStringField(
        body,
        ["primary_metric_id", "primaryMetricId"],
        "primary_metric_id",
      );
      const secondaryMetricIds = optionalStringArrayField(
        body,
        ["secondary_metric_ids", "secondaryMetricIds"],
        "secondary_metric_ids",
      );
      const guardrailConfigsRaw =
        body.guardrail_configs !== undefined
          ? body.guardrail_configs
          : body.guardrailConfigs;
      if (
        guardrailConfigsRaw !== undefined &&
        guardrailConfigsRaw !== null &&
        !Array.isArray(guardrailConfigsRaw)
      ) {
        throw new ExperimentError(400, "invalid_guardrail", "guardrail_configs must be an array");
      }
      const analysisRaw =
        body.analysis_params !== undefined
          ? body.analysis_params
          : body.analysisParams !== undefined
            ? body.analysisParams
            : undefined;
      if (
        analysisRaw !== undefined &&
        analysisRaw !== null &&
        (!isRecord(analysisRaw))
      ) {
        throw new ExperimentError(400, "invalid_request", "analysis_params must be an object");
      }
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
        ...(guardrailZeroResultMax !== undefined
          ? { guardrailZeroResultMax }
          : {}),
        ...(guardrailP95LatencyMaxMs !== undefined
          ? { guardrailP95LatencyMaxMs }
          : {}),
        ...(guardrailCtrDropMaxRel !== undefined
          ? { guardrailCtrDropMaxRel }
          : {}),
        ...(guardrailErrorRateMax !== undefined
          ? { guardrailErrorRateMax }
          : {}),
        ...(guardrailAutoPause !== undefined ? { guardrailAutoPause } : {}),
        ...(querySetId !== undefined ? { querySetId } : {}),
        ...(clusterId !== undefined ? { clusterId } : {}),
        ...(clusterIds !== undefined ? { clusterIds } : {}),
        ...(analysisRaw !== undefined
          ? { analysisParams: analysisRaw as ExperimentAnalysisParams | null }
          : {}),
        ...(experimentProfile !== undefined && experimentProfile !== null
          ? { experimentProfile: experimentProfile as CreateExperimentInput["experimentProfile"] }
          : {}),
        ...(primaryMetricId !== undefined ? { primaryMetricId } : {}),
        ...(secondaryMetricIds !== undefined ? { secondaryMetricIds } : {}),
        ...(guardrailConfigsRaw !== undefined
          ? {
              guardrailConfigs: (guardrailConfigsRaw ?? []) as ExperimentGuardrailRule[],
            }
          : {}),
        ...(typeof body.created_by === "string" ? { createdBy: body.created_by } : {}),
        variants: Array.isArray(body.variants)
          ? body.variants.map(mapVariantInput)
          : [],
        ...(deps.now ? { now: deps.now() } : {}),
      };
      const layer = await deps.db.get<{ project_id: string }>(
        "SELECT project_id FROM exp_layers WHERE id = ? AND tenant_id = ?",
        [input.layerId, tenant.id],
      );
      let resolvedProjectId: string | undefined;
      if (input.projectId) {
        const project = await resolveTenantProject(deps.db, tenant.id, input.projectId);
        if (project) resolvedProjectId = project.id;
      } else if (layer) {
        resolvedProjectId = layer.project_id;
      }
      if (resolvedProjectId) {
        if (deps.validateVariantBindings && input.variants.length > 0) {
          await deps.validateVariantBindings({
            tenantId: tenant.id,
            projectId: resolvedProjectId,
            variants: input.variants,
          });
        }
        const linkedClusters = Array.from(
          new Set(
            [clusterId ?? "", ...(clusterIds ?? [])]
              .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
              .filter(Boolean),
          ),
        );
        if (
          deps.validateLinkedEntities &&
          (linkedClusters.length > 0 || (querySetId && querySetId.trim() !== ""))
        ) {
          await deps.validateLinkedEntities({
            tenantId: tenant.id,
            projectId: resolvedProjectId,
            ...(linkedClusters.length > 0 ? { clusterIds: linkedClusters } : {}),
            ...(querySetId && querySetId.trim() !== ""
              ? { querySetId: querySetId.trim() }
              : {}),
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

  app.post("/experiments/:id/start", requireExperimentWrite, async (c) => {
    const tenant = c.get("tenant");
    try {
      const detail = await startExperiment(deps.db, tenant.id, c.req.param("id"), {
        actor: actorOf(c),
        ...(deps.now ? { now: deps.now() } : {}),
        ...(deps.bus ? { bus: deps.bus } : {}),
      });
      return c.json(detail);
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.post("/experiments/:id/pause", requireExperimentWrite, async (c) => {
    const tenant = c.get("tenant");
    const body = (await readJson(c)) ?? {};
    try {
      const detail = await pauseExperiment(
        deps.db,
        tenant.id,
        c.req.param("id"),
        typeof body.reason === "string" ? body.reason : "",
        {
          actor: actorOf(c),
          ...(deps.now ? { now: deps.now() } : {}),
          ...(deps.bus ? { bus: deps.bus } : {}),
        },
      );
      return c.json(detail);
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.post("/experiments/:id/resume", requireExperimentWrite, async (c) => {
    const tenant = c.get("tenant");
    const body = (await readJson(c)) ?? {};
    try {
      const detail = await resumeExperiment(
        deps.db,
        tenant.id,
        c.req.param("id"),
        typeof body.reason === "string" ? body.reason : "",
        {
          actor: actorOf(c),
          ...(deps.now ? { now: deps.now() } : {}),
          ...(deps.bus ? { bus: deps.bus } : {}),
        },
      );
      return c.json(detail);
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.post("/experiments/:id/ramp", requireExperimentWrite, async (c) => {
    const tenant = c.get("tenant");
    const body = (await readJson(c)) ?? {};
    try {
      const trafficPct = optionalNumberField(
        body,
        ["traffic_pct", "trafficPct"],
        "traffic_pct",
      );
      const rangeStart = optionalNumberField(
        body,
        ["range_start", "rangeStart"],
        "range_start",
      );
      const rangeEnd = optionalNumberField(
        body,
        ["range_end", "rangeEnd"],
        "range_end",
      );
      const result = await rampExperiment(
        deps.db,
        tenant.id,
        c.req.param("id"),
        {
          reason: typeof body.reason === "string" ? body.reason : "",
          ...(trafficPct !== undefined && trafficPct !== null ? { trafficPct } : {}),
          ...(rangeStart !== undefined && rangeStart !== null ? { rangeStart } : {}),
          ...(rangeEnd !== undefined && rangeEnd !== null ? { rangeEnd } : {}),
        },
        {
          actor: actorOf(c),
          ...(deps.now ? { now: deps.now() } : {}),
          ...(deps.bus ? { bus: deps.bus } : {}),
        },
      );
      return c.json(result);
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.get("/experiments/:id/lifecycle-events", async (c) => {
    const tenant = c.get("tenant");
    const experiment = await getExperiment(deps.db, tenant.id, c.req.param("id"));
    if (!experiment) return c.json({ error: "not_found" }, 404);
    const items = await listLifecycleEvents(deps.db, tenant.id, experiment.id);
    return c.json({ items });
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
          {
            ...(deps.now ? { now: deps.now } : {}),
            ...(deps.bus ? { bus: deps.bus } : {}),
            ...(deps.onTelemetryMirrored
              ? { onTelemetryMirrored: deps.onTelemetryMirrored }
              : {}),
          },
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
    const granularityRaw = c.req.query("granularity");
    let granularity: "day" | "hour" = "day";
    if (granularityRaw !== undefined && granularityRaw !== "") {
      if (granularityRaw !== "day" && granularityRaw !== "hour") {
        return c.json({ error: "invalid_params", field: "granularity" }, 400);
      }
      granularity = granularityRaw;
    }
    const now = deps.now ? deps.now() : new Date();
    const report = deps.reportCache
      ? await deps.reportCache.getOrCompute(
          deps.db,
          tenant.id,
          c.req.param("id"),
          now,
          { granularity },
        )
      : await computeExperimentReport(
          deps.db,
          tenant.id,
          c.req.param("id"),
          now,
          { granularity },
        );
    if (!report) return c.json({ error: "not_found" }, 404);
    return c.json(report);
  });

  app.get("/alerts", async (c) => {
    const tenant = c.get("tenant");
    const clauses = ["tenant_id = ?"];
    const params: unknown[] = [tenant.id];
    const projectKey = c.req.query("project_id");
    if (projectKey !== undefined && projectKey.trim() !== "") {
      const project = await resolveTenantProject(deps.db, tenant.id, projectKey);
      if (!project) return c.json({ items: [] });
      clauses.push("project_id = ?");
      params.push(project.id);
    }
    const experimentId = c.req.query("experiment_id");
    if (experimentId !== undefined && experimentId.trim() !== "") {
      clauses.push("experiment_id = ?");
      params.push(experimentId.trim());
    }
    const alertType = c.req.query("alert_type");
    if (alertType !== undefined && alertType.trim() !== "") {
      clauses.push("alert_type = ?");
      params.push(alertType.trim());
    }
    const statuses = splitFilter(c.req.query("status"));
    if (statuses.length > 0) {
      clauses.push(`status IN (${statuses.map(() => "?").join(", ")})`);
      params.push(...statuses);
    }
    const severities = splitFilter(c.req.query("severity"));
    if (severities.length > 0) {
      clauses.push(`severity IN (${severities.map(() => "?").join(", ")})`);
      params.push(...severities);
    }
    const rows = await deps.db.all<RawAlertRow>(
      `SELECT ${ALERT_COLUMNS} FROM exp_alerts
       WHERE ${clauses.join(" AND ")}
       ORDER BY created_at DESC, id DESC`,
      params,
    );
    return c.json({ items: rows.map(serializeAlert) });
  });

  app.patch("/alerts/:id", requireExperimentWrite, async (c) => {
    const tenant = c.get("tenant");
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request", detail: "body must be JSON" }, 400);
    try {
      const result = await updateAlertStatus(
        deps.db,
        tenant.id,
        c.req.param("id"),
        {
          status: body.status as AlertStatus,
          ...(typeof body.note === "string" || body.note === null
            ? { note: body.note as string | null }
            : {}),
        },
        {
          actor: actorOf(c),
          ...(deps.now ? { now: deps.now() } : {}),
          ...(deps.bus ? { bus: deps.bus } : {}),
        },
      );
      return c.json(result);
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.post("/alerts/:id/pause-experiment", requireExperimentWrite, async (c) => {
    const tenant = c.get("tenant");
    const body = (await readJson(c)) ?? {};
    try {
      const result = await pauseExperimentFromAlert(
        deps.db,
        tenant.id,
        c.req.param("id"),
        { ...(typeof body.reason === "string" ? { reason: body.reason } : {}) },
        {
          actor: actorOf(c),
          ...(deps.now ? { now: deps.now() } : {}),
          ...(deps.bus ? { bus: deps.bus } : {}),
        },
      );
      return c.json(result);
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.get("/experiments/:id/alerts", async (c) => {
    const tenant = c.get("tenant");
    const experiment = await getExperiment(deps.db, tenant.id, c.req.param("id"));
    if (!experiment) return c.json({ error: "not_found" }, 404);
    const rows = await deps.db.all<RawAlertRow>(
      `SELECT ${ALERT_COLUMNS} FROM exp_alerts
       WHERE experiment_id = ? AND tenant_id = ?
       ORDER BY created_at DESC, id DESC`,
      [experiment.id, tenant.id],
    );
    return c.json({ items: rows.map(serializeAlert) });
  });

  app.post("/experiments/:id/conclusions", requireExperimentWrite, async (c) => {
    const tenant = c.get("tenant");
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request", detail: "body must be JSON" }, 400);
    try {
      const clusterIds = optionalStringArrayField(
        body,
        ["cluster_ids", "clusterIds"],
        "cluster_ids",
      );
      const activateWinner = optionalBooleanField(
        body,
        ["activate_winner", "activateWinner"],
        "activate_winner",
      );
      const result = await confirmConclusion(
        deps.db,
        {
          ...(deps.bus ? { bus: deps.bus } : {}),
          ...(deps.now ? { now: deps.now } : {}),
          ...(deps.validateLinkedEntities
            ? { validateLinkedEntities: deps.validateLinkedEntities }
            : {}),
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
              : c.get("auth").userId ?? c.get("auth").id,
          ...(body.evidence !== undefined ? { evidence: body.evidence } : {}),
          ...(clusterIds !== undefined ? { clusterIds } : {}),
          ...(activateWinner !== undefined ? { activateWinner } : {}),
          actor: actorOf(c),
        },
      );
      return c.json(
        {
          conclusion: result.conclusion,
          event_published: result.event_published,
          closure: result.closure,
        },
        201,
      );
    } catch (error) {
      return handleError(c, error);
    }
  });

  app.post("/ai/plan", async (c) => {
    const tenant = c.get("tenant");
    const body = await readJson(c);
    if (!body || typeof body.goal !== "string" || body.goal.trim() === "") {
      return c.json({ error: "invalid_request", detail: "goal is required" }, 400);
    }
    const projectKey = extractProjectKey(body);
    const project = await resolveTenantProject(deps.db, tenant.id, projectKey);
    if (projectKey && !project) {
      return c.json({ error: "project_not_found" }, 404);
    }
    if (project) {
      const denied = await guardExperimentAi(c, tenant.id, project.id);
      if (denied) return denied;
    }
    let metricsCatalog:
      | Array<{
          id: string;
          name?: string;
          isGuardrail?: boolean;
          statType?: string;
          direction?: string;
          defaultGuardrailConfig?: ExperimentGuardrailRule | null;
        }>
      | undefined;
    if (project) {
      try {
        const projectMetrics = await listProjectMetrics(deps.db, tenant.id, project.id, {
          ...(deps.now ? { now: deps.now() } : {}),
        });
        metricsCatalog = projectMetrics.map((metric) => ({
          id: metric.metric_key,
          name: metric.name,
          isGuardrail: metric.is_default_guardrail,
          statType: metric.stat_type,
          direction: metric.direction,
          defaultGuardrailConfig: metric.default_guardrail_config,
        }));
      } catch {
        metricsCatalog = undefined;
      }
    }
    const llmClient = await resolveRuntimeLlmClient(deps, tenant.id);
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
        ...(metricsCatalog ? { metrics: metricsCatalog } : {}),
      },
      { llmClient },
    );
    return c.json(result);
  });

  app.post("/ai/interpret", async (c) => {
    const tenant = c.get("tenant");
    const body = await readJson(c);
    if (!body || !isRecord(body.deterministic)) {
      return c.json(
        { error: "invalid_request", detail: "deterministic conclusion is required" },
        400,
      );
    }
    const projectKey = extractProjectKey(body);
    const experimentIdRaw = body.experiment_id ?? body.experimentId;
    const experimentId =
      typeof experimentIdRaw === "string" && experimentIdRaw.trim().length > 0
        ? experimentIdRaw.trim()
        : undefined;
    let projectId: string | null = null;
    if (projectKey) {
      const project = await resolveTenantProject(deps.db, tenant.id, projectKey);
      if (!project) {
        return c.json({ error: "project_not_found" }, 404);
      }
      projectId = project.id;
    } else if (experimentId) {
      const row = await deps.db.get<{ project_id: string }>(
        "SELECT project_id FROM exp_experiments WHERE id = ? AND tenant_id = ?",
        [experimentId, tenant.id],
      );
      projectId = row?.project_id ?? null;
    } else {
      const project = await resolveTenantProject(deps.db, tenant.id);
      projectId = project?.id ?? null;
    }
    if (projectId) {
      const denied = await guardExperimentAi(c, tenant.id, projectId);
      if (denied) return denied;
    }
    const deterministic = body.deterministic;
    const llmClient = await resolveRuntimeLlmClient(deps, tenant.id);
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
      { llmClient },
    );
    return c.json(result);
  });

  return app;
}
