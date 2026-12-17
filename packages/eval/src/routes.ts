import { Hono, type Context } from "hono";
import {
  requireAuth,
  requireModule,
  type DomainEventBus,
  type EncryptionKeyInput,
  type PlatformDatabase,
  type PlatformEnv,
  type ProjectAdapterResolver,
} from "@verqua/platform";
import { EvalError } from "./errors.js";
import { registerEvalEventHandlers } from "./events.js";
import {
  createGateRun,
  getGateRun,
  listGateRuns,
  type GateDeps,
} from "./gates/lifecycle.js";
import { validateGateRequest } from "./gates/request.js";
import { findLowScoreQueries, type LowScoreQuery } from "./low-score.js";
import {
  countRoundProgress,
  generateAiInsights,
  preannotateRound,
  resolveEvalLlmClient,
} from "./llm.js";
import {
  createProject,
  getProject,
  listProjects,
  parseGradingLevels,
  updateProject,
  type EvalProject,
} from "./projects.js";
import {
  completeRound,
  createRound,
  getRound,
  getRoundRow,
  listRoundJudgments,
  submitJudgment,
  type EvalRoundRow,
} from "./rounds.js";
import {
  deleteGoldLabel,
  listGoldLabels,
  upsertGoldLabels,
} from "./gold-labels.js";
import {
  listCalibrationRuns,
  runGoldLabelCalibration,
} from "./calibration.js";
import {
  arbitrateRoundItem,
  buildBlindPairs,
  getQcSummary,
  recordBlindVote,
} from "./blind-qc.js";

export interface EvalPushToCasesInput {
  tenantId: string;
  projectId: string;
  roundId: string;
  queries: LowScoreQuery[];
}

export interface EvalRoutesDeps extends GateDeps {
  db: PlatformDatabase;
  sessionSecret: string;
  now?: () => Date;
  bus?: DomainEventBus;
  encryptionKey?: EncryptionKeyInput;
  adapterResolver?: ProjectAdapterResolver;
  /** Optional explicit push seam (tests or custom wiring). */
  pushToCases?: (
    input: EvalPushToCasesInput,
  ) => Promise<{ pushed: number; cluster_ids: string[] }>;
  /** Auto-register the rules.gate.requested consumer when true. */
  registerEvents?: boolean;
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

function projectFromBody(
  body: Record<string, unknown>,
  partial = false,
): {
  name?: string;
  gradingLevels?: number;
  fingerprintFields?: string[];
  qcRatio?: number;
  symptomTagsConfig?: unknown;
} {
  const result: {
    name?: string;
    gradingLevels?: number;
    fingerprintFields?: string[];
    qcRatio?: number;
    symptomTagsConfig?: unknown;
  } = {};
  if (body.name !== undefined) result.name = body.name as string;
  if (body.grading_levels !== undefined) {
    result.gradingLevels = body.grading_levels as number;
  } else if (body.gradingLevels !== undefined) {
    result.gradingLevels = body.gradingLevels as number;
  }
  if (body.fingerprint_fields !== undefined) {
    result.fingerprintFields = body.fingerprint_fields as string[];
  } else if (body.fingerprintFields !== undefined) {
    result.fingerprintFields = body.fingerprintFields as string[];
  }
  if (body.qc_ratio !== undefined) result.qcRatio = body.qc_ratio as number;
  else if (body.qcRatio !== undefined) result.qcRatio = body.qcRatio as number;
  if (body.symptom_tags_config !== undefined) {
    result.symptomTagsConfig = body.symptom_tags_config;
  } else if (body.symptomTagsConfig !== undefined) {
    result.symptomTagsConfig = body.symptomTagsConfig;
  }
  if (partial) return result;
  return result;
}

function serializeRoundRow(row: EvalRoundRow) {
  return { ...row };
}

function handleEvalError(c: Context, error: unknown): Response {
  if (error instanceof EvalError) {
    return c.json(
      {
        error: error.code,
        ...(error.message && error.message !== error.code ? { detail: error.message } : {}),
      },
      error.status as 400 | 401 | 404 | 409 | 422,
    );
  }
  throw error;
}

export function createEvalRoutes(deps: EvalRoutesDeps): Hono<PlatformEnv> {
  const app = new Hono<PlatformEnv>();
  app.use("*", requireAuth({ db: deps.db, sessionSecret: deps.sessionSecret, now: deps.now }));
  app.use("*", requireModule("eval"));

  if (deps.registerEvents !== false && deps.bus) {
    registerEvalEventHandlers(deps.bus, deps);
  }

  app.get("/projects", async (c) => {
    const tenant = c.get("tenant");
    const items = await listProjects(deps.db, tenant.id);
    return c.json({ items, projects: items });
  });

  app.post("/projects", async (c) => {
    const tenant = c.get("tenant");
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request", detail: "body must be JSON" }, 400);
    const input = projectFromBody(body);
    try {
      const project = await createProject(deps.db, {
        tenantId: tenant.id,
        name: typeof input.name === "string" ? input.name : "",
        ...(input.gradingLevels !== undefined ? { gradingLevels: input.gradingLevels } : {}),
        ...(input.fingerprintFields !== undefined
          ? { fingerprintFields: input.fingerprintFields }
          : {}),
        ...(input.qcRatio !== undefined ? { qcRatio: input.qcRatio } : {}),
        ...(input.symptomTagsConfig !== undefined
          ? { symptomTagsConfig: input.symptomTagsConfig }
          : {}),
        ...(deps.now ? { now: deps.now() } : {}),
      });
      return c.json(project, 201);
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.get("/projects/:id", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    return c.json(project);
  });

  app.get("/projects/:id/config", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    return c.json(project);
  });

  app.patch("/projects/:id", async (c) => {
    const tenant = c.get("tenant");
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request", detail: "body must be JSON" }, 400);
    const input = projectFromBody(body, true);
    const patch: Parameters<typeof updateProject>[3] = {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.gradingLevels !== undefined ? { gradingLevels: input.gradingLevels } : {}),
      ...(input.fingerprintFields !== undefined
        ? { fingerprintFields: input.fingerprintFields }
        : {}),
      ...(input.qcRatio !== undefined ? { qcRatio: input.qcRatio } : {}),
      ...(input.symptomTagsConfig !== undefined
        ? { symptomTagsConfig: input.symptomTagsConfig }
        : {}),
      ...(deps.now ? { now: deps.now() } : {}),
    };
    const result = await updateProject(deps.db, tenant.id, c.req.param("id"), patch);
    if (!result.ok) {
      if (result.error === "not_found") return c.json({ error: "project_not_found" }, 404);
      return c.json({ error: result.error, detail: result.detail }, 400);
    }
    return c.json(result.project);
  });

  app.patch("/projects/:id/config", async (c) => {
    const tenant = c.get("tenant");
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request", detail: "body must be JSON" }, 400);
    const input = projectFromBody(body, true);
    const patch: Parameters<typeof updateProject>[3] = {
      ...(input.gradingLevels !== undefined ? { gradingLevels: input.gradingLevels } : {}),
      ...(input.fingerprintFields !== undefined
        ? { fingerprintFields: input.fingerprintFields }
        : {}),
      ...(input.qcRatio !== undefined ? { qcRatio: input.qcRatio } : {}),
      ...(input.symptomTagsConfig !== undefined
        ? { symptomTagsConfig: input.symptomTagsConfig }
        : {}),
      ...(deps.now ? { now: deps.now() } : {}),
    };
    const result = await updateProject(deps.db, tenant.id, c.req.param("id"), patch);
    if (!result.ok) {
      if (result.error === "not_found") return c.json({ error: "project_not_found" }, 404);
      return c.json({ error: result.error, detail: result.detail }, 400);
    }
    return c.json(result.project);
  });

  app.get("/projects/:id/rounds", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const rows = await deps.db.all<EvalRoundRow>(
      `SELECT id, tenant_id, project_id, name, status, mode, source_mode, connector_id, config, created_at, completed_at
       FROM eval_rounds WHERE project_id = ? AND tenant_id = ? ORDER BY created_at DESC, id DESC`,
      [project.id, tenant.id],
    );
    return c.json({ items: rows.map(serializeRoundRow) });
  });

  app.post("/projects/:id/rounds", async (c) => {
    const tenant = c.get("tenant");
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request", detail: "body must be JSON" }, 400);
    try {
      const sourceMode =
        body.source_mode === "connector" || body.source_mode === "manual"
          ? body.source_mode
          : undefined;
      const env =
        body.env === "primary" || body.env === "staging" ? body.env : undefined;
      const detail = await createRound(
        deps.db,
        tenant.id,
        c.req.param("id"),
        {
          name: typeof body.name === "string" ? body.name : "",
          ...(typeof body.mode === "string" ? { mode: body.mode } : {}),
          ...(sourceMode ? { source_mode: sourceMode } : {}),
          ...(env ? { env } : {}),
          ...(typeof body.connector_id === "string" ? { connector_id: body.connector_id } : {}),
          ...(typeof body.top_k === "number" ? { top_k: body.top_k } : {}),
          ...(isRecord(body.config) ? { config: body.config } : {}),
          ...(typeof body.status === "string"
            ? { status: body.status as EvalRoundRow["status"] }
            : {}),
          queries: Array.isArray(body.queries)
            ? (body.queries as Parameters<typeof createRound>[3]["queries"])
            : [],
        },
        { adapterResolver: deps.adapterResolver },
      );
      return c.json(detail, 201);
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.get("/rounds/:id", async (c) => {
    const tenant = c.get("tenant");
    const detail = await getRound(deps.db, tenant.id, c.req.param("id"));
    if (!detail) return c.json({ error: "not_found" }, 404);
    return c.json(detail);
  });

  app.get("/rounds/:id/judgments", async (c) => {
    const tenant = c.get("tenant");
    const round = await getRoundRow(deps.db, tenant.id, c.req.param("id"));
    if (!round) return c.json({ error: "not_found" }, 404);
    const items = await listRoundJudgments(deps.db, tenant.id, round.id);
    return c.json({ items, total: items.length });
  });

  app.post("/rounds/:id/complete", async (c) => {
    const tenant = c.get("tenant");
    const body = (await readJson(c)) ?? {};
    try {
      const result = await completeRound(
        deps.db,
        {
          ...(deps.bus ? { bus: deps.bus } : {}),
          ...(deps.now ? { now: deps.now } : {}),
        },
        tenant.id,
        c.req.param("id"),
        typeof body.low_score_max_score === "number"
          ? { lowScoreMaxScore: body.low_score_max_score }
          : {},
      );
      return c.json({
        round: result.round,
        event: result.event
          ? {
              id: result.event.event.id,
              type: result.event.event.type,
              published: !result.event.skipped,
              skipped: result.event.skipped,
            }
          : null,
      });
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.get("/rounds/:id/low-score-queries", async (c) => {
    const tenant = c.get("tenant");
    const round = await getRoundRow(deps.db, tenant.id, c.req.param("id"));
    if (!round) return c.json({ error: "not_found" }, 404);
    const numberParam = (name: string): number | undefined => {
      const raw = c.req.query(name);
      if (raw === undefined || raw === "") return undefined;
      const value = Number(raw);
      return Number.isFinite(value) ? value : undefined;
    };
    const result = await findLowScoreQueries(deps.db, round.id, {
      maxScore: numberParam("max_score") ?? numberParam("maxScore") ?? 1.5,
      limit: numberParam("limit") ?? 50,
      topK: numberParam("top_k") ?? numberParam("topK") ?? 5,
      relevanceThreshold: numberParam("relevance_threshold") ?? 1,
      ...(c.req.query("symptom_tag")
        ? { symptomTag: c.req.query("symptom_tag")! }
        : {}),
      ...(c.req.query("cursor") !== undefined
        ? { cursor: c.req.query("cursor")! }
        : {}),
    });
    return c.json(result);
  });

  app.post("/rounds/:id/preannotate", async (c) => {
    const tenant = c.get("tenant");
    const round = await getRoundRow(deps.db, tenant.id, c.req.param("id"));
    if (!round) return c.json({ error: "not_found" }, 404);
    const body = (await readJson(c)) ?? {};
    const llmConfigId =
      typeof body.llm_config_id === "string"
        ? body.llm_config_id
        : typeof body.llmConfigId === "string"
          ? body.llmConfigId
          : null;
    try {
      const resolved = await resolveEvalLlmClient(deps.db, tenant.id, {
        llmClient: deps.llmClient,
        ...(deps.encryptionKey ? { encryptionKey: deps.encryptionKey } : {}),
        llmConfigId,
      });
      const result = await preannotateRound(deps.db, {
        tenantId: tenant.id,
        roundId: round.id,
        llmClient: resolved.client,
        secondaryClient: deps.cascadeSecondaryClient ?? null,
        llmConfigId: resolved.source === "llm" ? resolved.llmConfigId : null,
        ...(deps.confidenceThreshold !== undefined
          ? { confidenceThreshold: deps.confidenceThreshold }
          : {}),
        ...(deps.now ? { now: deps.now() } : {}),
      });
      const progress = await countRoundProgress(deps.db, round.id);
      return c.json({
        round_id: round.id,
        annotated: result.annotated,
        source: resolved.source,
        llm_config_id: resolved.llmConfigId,
        model: resolved.model,
        ...progress,
      });
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.post("/rounds/:id/ai-insights", async (c) => {
    const tenant = c.get("tenant");
    const round = await getRoundRow(deps.db, tenant.id, c.req.param("id"));
    if (!round) return c.json({ error: "not_found" }, 404);
    const body = (await readJson(c)) ?? {};
    const llmConfigId =
      typeof body.llm_config_id === "string"
        ? body.llm_config_id
        : typeof body.llmConfigId === "string"
          ? body.llmConfigId
          : null;
    try {
      const resolved = await resolveEvalLlmClient(deps.db, tenant.id, {
        llmClient: deps.llmClient,
        ...(deps.encryptionKey ? { encryptionKey: deps.encryptionKey } : {}),
        llmConfigId,
      });
      const result = await generateAiInsights(deps.db, {
        tenantId: tenant.id,
        roundId: round.id,
        ...(typeof body.max_score === "number" ? { maxScore: body.max_score } : {}),
        ...(typeof body.symptom_tag === "string"
          ? { symptomTag: body.symptom_tag }
          : {}),
        llmClient: resolved.client,
      });
      return c.json({
        round_id: round.id,
        ...result.insights,
        low_score_count: result.lowScore.total,
        metrics: result.metrics,
        model: resolved.model,
      });
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.post("/rounds/:id/push-to-cases", async (c) => {
    const tenant = c.get("tenant");
    const round = await getRoundRow(deps.db, tenant.id, c.req.param("id"));
    if (!round) return c.json({ error: "not_found" }, 404);
    const body = (await readJson(c)) ?? {};
    const requested = Array.isArray(body.queries)
      ? body.queries.filter((value): value is string => typeof value === "string")
      : null;
    const maxScore = typeof body.max_score === "number" ? body.max_score : 1.5;
    const symptomTag = typeof body.symptom_tag === "string" ? body.symptom_tag : undefined;
    const low = await findLowScoreQueries(deps.db, round.id, {
      maxScore,
      limit: 500,
      ...(symptomTag ? { symptomTag } : {}),
    });
    const selected = requested
      ? low.queries.filter((query) => requested.includes(query.query))
      : low.queries;
    if (selected.length === 0) {
      return c.json({ pushed: 0, cluster_ids: [] });
    }
    if (deps.pushToCases) {
      return c.json(
        await deps.pushToCases({
          tenantId: tenant.id,
          projectId: round.project_id,
          roundId: round.id,
          queries: selected,
        }),
      );
    }
    if (!deps.bus) {
      return c.json({ pushed: 0, cluster_ids: [] });
    }
    const now = (deps.now ? deps.now() : new Date()).toISOString();
    const published = await deps.bus.publish({
      type: "eval.round.completed",
      tenantId: tenant.id,
      projectId: round.project_id,
      source: "eval",
      occurredAt: now,
      payload: {
        round_id: round.id,
        project_id: round.project_id,
        completed_at: round.completed_at ?? now,
        low_score_max_score: maxScore,
        low_score_query_count: selected.length,
        low_score_queries: selected,
        pushed_to_cases: true,
      },
    });
    if (published.skipped) {
      return c.json({ pushed: 0, cluster_ids: [] });
    }
    const clusterIds: string[] = [];
    try {
      const placeholders = selected.map(() => "?").join(", ");
      const rows = await deps.db.all<{ cluster_id: string | null }>(
        `SELECT DISTINCT cluster_id FROM case_items
         WHERE tenant_id = ? AND project_id = ? AND cluster_id IS NOT NULL AND query_hash IN (${placeholders})`,
        [tenant.id, round.project_id, ...selected.map((query) => query.query_hash)],
      );
      for (const row of rows) {
        if (row.cluster_id && !clusterIds.includes(row.cluster_id)) {
          clusterIds.push(row.cluster_id);
        }
      }
    } catch {
      // cases tables may not be present in isolated eval databases.
    }
    return c.json({ pushed: selected.length, cluster_ids: clusterIds });
  });

  app.post("/judgments", async (c) => {
    const tenant = c.get("tenant");
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request", detail: "body must be JSON" }, 400);
    const actor = c.get("auth");
    try {
      const judgment = await submitJudgment(deps.db, {
        tenantId: tenant.id,
        roundId: typeof body.round_id === "string" ? body.round_id : "",
        itemRowId:
          typeof body.item_row_id === "string"
            ? body.item_row_id
            : typeof body.item_id === "string"
              ? body.item_id
              : "",
        grade: body.grade as number,
        reason: typeof body.reason === "string" ? body.reason : null,
        source: (body.source as Parameters<typeof submitJudgment>[1]["source"]) ?? "human",
        symptomTags: body.symptom_tags ?? body.symptomTags,
        annotatorId:
          typeof body.annotator_id === "string"
            ? body.annotator_id
            : actor.userId ?? null,
        confidence: typeof body.confidence === "number" ? body.confidence : null,
        llmConfigId: typeof body.llm_config_id === "string" ? body.llm_config_id : null,
        ...(deps.now ? { now: deps.now() } : {}),
      });
      return c.json(judgment, 201);
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.post("/projects/:id/gates", async (c) => {
    const tenant = c.get("tenant");
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request", detail: "body must be JSON" }, 400);
    const result = await createGateRun(
      deps.db,
      deps,
      { tenantId: tenant.id, projectId: c.req.param("id") },
      body,
    );
    if (!result.ok) {
      return c.json(
        {
          error: result.error,
          ...(result.detail !== undefined ? { detail: result.detail } : {}),
        },
        result.status,
      );
    }
    const gate = await getGateRun(deps.db, tenant.id, result.gateRunId);
    if (!gate) return c.json({ error: "not_found" }, 404);
    return c.json(gate, result.created ? 201 : 200);
  });

  app.get("/projects/:id/gates", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "not_found" }, 404);
    const items = await listGateRuns(deps.db, tenant.id, project.id);
    return c.json({ items, total: items.length });
  });

  /* --------------------- Gold labels & calibration -------------------- */

  app.get("/projects/:id/gold-labels", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const items = await listGoldLabels(deps.db, tenant.id, project.id);
    return c.json({ items, total: items.length });
  });

  app.post("/projects/:id/gold-labels", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_request", detail: "body must be JSON" }, 400);
    }
    try {
      const result = await upsertGoldLabels(
        deps.db,
        tenant.id,
        project.id,
        body,
        deps.now ? { now: deps.now() } : {},
      );
      return c.json(result, 201);
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.delete("/projects/:id/gold-labels/:labelId", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const labelId = c.req.param("labelId");
    const deleted = await deleteGoldLabel(deps.db, tenant.id, project.id, labelId);
    if (!deleted) return c.json({ error: "not_found" }, 404);
    return c.json({ id: labelId, deleted: true });
  });

  app.get("/projects/:id/calibrations", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const items = await listCalibrationRuns(deps.db, tenant.id, project.id);
    return c.json({ items, total: items.length });
  });

  app.post("/projects/:id/calibrations", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const body = (await readJson(c)) ?? {};
    const llmConfigId =
      typeof body.llm_config_id === "string"
        ? body.llm_config_id
        : typeof body.llmConfigId === "string"
          ? body.llmConfigId
          : null;
    try {
      const resolved = await resolveEvalLlmClient(deps.db, tenant.id, {
        llmClient: deps.llmClient,
        ...(deps.encryptionKey ? { encryptionKey: deps.encryptionKey } : {}),
        llmConfigId,
      });
      const threshold =
        typeof body.kappa_threshold === "number"
          ? body.kappa_threshold
          : typeof body.kappaThreshold === "number"
            ? body.kappaThreshold
            : deps.calibrationKappaThreshold;
      const run = await runGoldLabelCalibration(deps.db, {
        tenantId: tenant.id,
        projectId: project.id,
        llmClient: resolved.client,
        llmConfigId: resolved.source === "llm" ? resolved.llmConfigId : null,
        ...(threshold !== undefined ? { kappaThreshold: threshold } : {}),
        ...(deps.now ? { now: deps.now() } : {}),
      });
      return c.json(run, 201);
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  /* -------------------- Blind review & QC arbitration ----------------- */

  app.get("/rounds/:id/blind-pairs", async (c) => {
    const tenant = c.get("tenant");
    const round = await getRoundRow(deps.db, tenant.id, c.req.param("id"));
    if (!round) return c.json({ error: "not_found" }, 404);
    const baselineRoundId = c.req.query("baseline_round_id");
    if (!baselineRoundId) {
      return c.json({ error: "invalid_request", field: "baseline_round_id" }, 400);
    }
    try {
      const result = await buildBlindPairs(
        deps.db,
        tenant.id,
        round.id,
        baselineRoundId,
      );
      return c.json(result);
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.post("/rounds/:id/blind-votes", async (c) => {
    const tenant = c.get("tenant");
    const round = await getRoundRow(deps.db, tenant.id, c.req.param("id"));
    if (!round) return c.json({ error: "not_found" }, 404);
    const body = (await readJson(c)) ?? {};
    const actor = c.get("auth");
    try {
      const result = await recordBlindVote(deps.db, {
        tenantId: tenant.id,
        roundId: round.id,
        ...(typeof body.query_id === "string" ? { queryId: body.query_id } : {}),
        ...(typeof body.pair_id === "string" ? { pairId: body.pair_id } : {}),
        vote: typeof body.vote === "string" ? body.vote : "",
        voterId:
          typeof body.voter_id === "string"
            ? body.voter_id
            : actor.userId ?? null,
        ...(deps.now ? { now: deps.now() } : {}),
      });
      return c.json(result, 201);
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.get("/rounds/:id/qc-summary", async (c) => {
    const tenant = c.get("tenant");
    const round = await getRoundRow(deps.db, tenant.id, c.req.param("id"));
    if (!round) return c.json({ error: "not_found" }, 404);
    try {
      return c.json(await getQcSummary(deps.db, tenant.id, round.id));
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.post("/rounds/:id/arbitrate", async (c) => {
    const tenant = c.get("tenant");
    const round = await getRoundRow(deps.db, tenant.id, c.req.param("id"));
    if (!round) return c.json({ error: "not_found" }, 404);
    const body = (await readJson(c)) ?? {};
    const actor = c.get("auth");
    const itemRowId =
      typeof body.item_row_id === "string"
        ? body.item_row_id
        : typeof body.itemRowId === "string"
          ? body.itemRowId
          : "";
    if (!itemRowId) {
      return c.json({ error: "invalid_request", field: "item_row_id" }, 400);
    }
    try {
      const judgment = await arbitrateRoundItem(deps.db, {
        tenantId: tenant.id,
        roundId: round.id,
        itemRowId,
        grade: body.grade as number,
        reason: typeof body.reason === "string" ? body.reason : null,
        annotatorId:
          typeof body.annotator_id === "string"
            ? body.annotator_id
            : actor.userId ?? null,
        ...(deps.now ? { now: deps.now() } : {}),
      });
      return c.json(judgment, 201);
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.get("/gates/:gate_run_id", async (c) => {
    const tenant = c.get("tenant");
    const gate = await getGateRun(deps.db, tenant.id, c.req.param("gate_run_id"));
    if (!gate) return c.json({ error: "not_found" }, 404);
    return c.json(gate);
  });

  return app;
}

export { validateGateRequest, parseGradingLevels };
export type { EvalProject };
