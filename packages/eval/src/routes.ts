import { Hono, type Context } from "hono";
import {
  QUERY_SET_KINDS,
  checkProjectAiCapability,
  createSampledQuerySet,
  requireAuth,
  requireModule,
  resolveProjectRole,
  resolveTenantProject,
  type DomainEventBus,
  type EncryptionKeyInput,
  type PlatformDatabase,
  type PlatformEnv,
  type ProjectAdapterResolver,
  type QuerySetKind,
} from "@verqua/platform";
import type { MetricsReader } from "@verqua/shared";
import { EvalError } from "./errors.js";
import {
  createEvalPersona,
  deleteEvalPersona,
  generatePersonaDrafts,
  getEvalPersona,
  listEvalPersonas,
  updateEvalPersona,
} from "./personas.js";
import type { UserProfileV1 } from "@verqua/shared";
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
  previewTelemetryQuerySet,
  parseTelemetryQuerySetParams,
  type ResolveClusterQueries,
} from "./telemetry-query-sets.js";
import { promptFingerprint } from "./judge-prompt.js";
import { computeRoundPersonalizationMetrics } from "./personalization-metrics.js";
import type { PersonaSerpExecutor } from "./persona-rounds.js";
import { queryHash } from "./fingerprint.js";
import {
  countRoundProgress,
  generateAiInsights,
  preannotateRound,
  resolveEvalLlmClient,
} from "./llm.js";
import {
  getProject,
  parseGradingLevels,
  updateProject,
  type EvalProject,
} from "./projects.js";
import {
  completeRound,
  createRound,
  enrichRoundRows,
  getRound,
  getRoundRow,
  listRoundJudgments,
  startRound,
  submitJudgment,
  type EvalComparisonReplay,
  type EvalLiveTargetResolver,
  type EvalRoundRow,
} from "./rounds.js";
import {
  addStandardFromRoundItem,
  deleteGoldLabel,
  listGoldLabels,
  updateGoldLabel,
  upsertGoldLabels,
  type GoldLabelScope,
} from "./gold-labels.js";
import {
  deleteProjectQuery,
  importProjectQueries,
  listProjectQueries,
} from "./queries.js";
import { getQuerySetProfile } from "./query-set-profile.js";
import {
  bulkPromoteGoldLabels,
  listStandardBankCandidates,
  lookupProductMetadata,
  parseCandidateSourceFilter,
  parseGradeFilter,
  promoteStandardBankCandidates,
} from "./standard-bank.js";
import {
  drawQuerySetSample,
  previewQuerySetSampling,
  type SamplingSpec,
} from "./sampling.js";
import {
  getExamStatus,
  getNextExamQuestion,
  getProjectQcHealth,
  startExam,
  submitExamAnswer,
  unsuspendRater,
} from "./exam.js";
import {
  getNextArbitrationCase,
  getNextRatingTask,
  getWorkbenchSummary,
  submitRatingTask,
  triggerRoundResample,
} from "./workbench.js";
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

export interface EvalGatePushToCasesInput {
  tenantId: string;
  projectId: string;
  gateRunId: string;
  roundId: string;
  rulesetVersion: string | null;
  queries: LowScoreQuery[];
}

export interface EvalRoutesDeps extends GateDeps {
  db: PlatformDatabase;
  sessionSecret: string;
  now?: () => Date;
  bus?: DomainEventBus;
  encryptionKey?: EncryptionKeyInput;
  adapterResolver?: ProjectAdapterResolver;
  metricsReader?: MetricsReader;
  resolveClusterQueries?: ResolveClusterQueries;
  comparisonReplay?: EvalComparisonReplay;
  liveTargetResolver?: EvalLiveTargetResolver;
  /** Optional explicit push seam (tests or custom wiring). */
  pushToCases?: (
    input: EvalPushToCasesInput,
  ) => Promise<{ pushed: number; cluster_ids: string[] }>;
  pushGateRegressionsToCases?: (
    input: EvalGatePushToCasesInput,
  ) => Promise<{ pushed: number; cluster_ids: string[] }>;
  /** Auto-register the rules.gate.requested consumer when true. */
  registerEvents?: boolean;
  /** Injected port to sample de-identified profiles from telemetry `tel_user_profiles`. */
  sampleTelemetryProfiles?: (
    tenantId: string,
    projectId: string,
    opts: { cohort?: string; limit?: number },
  ) => Promise<Array<{ profile: UserProfileV1; cohort: string; user_id_hash?: string }>>;
  personaSerpExecutor?: PersonaSerpExecutor;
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

function projectConfigFromBody(
  body: Record<string, unknown>,
): {
  gradingLevels?: number;
  fingerprintFields?: string[];
  qcRatio?: number;
  qcConfig?: Record<string, unknown>;
  symptomTagsConfig?: unknown;
  scoringGuidelines?: unknown;
  llmPrompt?: unknown;
} {
  const result: {
    gradingLevels?: number;
    fingerprintFields?: string[];
    qcRatio?: number;
    qcConfig?: Record<string, unknown>;
    symptomTagsConfig?: unknown;
    scoringGuidelines?: unknown;
    llmPrompt?: unknown;
  } = {};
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
  if (isRecord(body.qc_config)) result.qcConfig = body.qc_config;
  else if (isRecord(body.qcConfig)) result.qcConfig = body.qcConfig;
  if (body.symptom_tags_config !== undefined) {
    result.symptomTagsConfig = body.symptom_tags_config;
  } else if (body.symptomTagsConfig !== undefined) {
    result.symptomTagsConfig = body.symptomTagsConfig;
  }
  if (body.scoring_guidelines !== undefined) {
    result.scoringGuidelines = body.scoring_guidelines;
  } else if (body.scoringGuidelines !== undefined) {
    result.scoringGuidelines = body.scoringGuidelines;
  }
  if (body.llm_prompt !== undefined) {
    result.llmPrompt = body.llm_prompt;
  } else if (body.llmPrompt !== undefined) {
    result.llmPrompt = body.llmPrompt;
  }
  return result;
}

function parseRoundConfigObject(config: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(config) as unknown;
    if (isRecord(parsed)) return parsed;
  } catch {
    // ignore malformed legacy config
  }
  return {};
}

function isHiddenFromList(row: EvalRoundRow): boolean {
  const parsed = parseRoundConfigObject(row.config);
  return parsed.hidden_from_list === true;
}

function filterVisibleRounds(rows: EvalRoundRow[]): EvalRoundRow[] {
  return rows.filter((row) => !isHiddenFromList(row));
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
      error.status as 400 | 401 | 404 | 409 | 422 | 500 | 503,
    );
  }
  if (
    isRecord(error) &&
    typeof error.status === "number" &&
    error.status >= 400 &&
    error.status < 500 &&
    typeof error.code === "string"
  ) {
    return c.json({ error: error.code }, error.status as 400 | 401 | 404 | 409 | 422);
  }
  throw error;
}

async function buildGatePushQueries(
  db: PlatformDatabase,
  tenantId: string,
  gate: NonNullable<Awaited<ReturnType<typeof getGateRun>>>,
  requested: string[] | null,
): Promise<LowScoreQuery[]> {
  const rawRegressed = Array.isArray(gate.regressed_queries)
    ? gate.regressed_queries
    : [];
  const entries = rawRegressed.filter((entry): entry is Record<string, unknown> => {
    if (!isRecord(entry) || typeof entry.query !== "string" || entry.query.trim() === "") {
      return false;
    }
    return requested ? requested.includes(entry.query) : true;
  });
  const detail = gate.candidate_round_id
    ? await getRound(db, tenantId, gate.candidate_round_id)
    : null;
  const queryRows = detail?.queries ?? [];
  const out: LowScoreQuery[] = [];
  for (const entry of entries) {
    const text = String(entry.query).trim();
    const queryId = typeof entry.query_id === "string" ? entry.query_id : "";
    const matched =
      queryRows.find((q) => q.id === queryId) ??
      queryRows.find((q) => q.text === text) ??
      null;
    const items = (matched?.items ?? [])
      .slice()
      .sort((a, b) => a.rank - b.rank)
      .slice(0, 5)
      .map((item) => {
        const itemJudgments = (detail?.judgments ?? []).filter(
          (j) => j.item_row_id === item.id && j.source !== "resample",
        );
        const priority: Record<string, number> = {
          arbitration: 4,
          human: 3,
          reused: 2,
          llm: 1,
        };
        itemJudgments.sort(
          (a, b) =>
            (priority[b.source] ?? 0) - (priority[a.source] ?? 0) ||
            (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0),
        );
        const winner = itemJudgments[0];
        const tags = new Set<string>();
        for (const judgment of itemJudgments) {
          for (const tag of judgment.symptom_tags ?? []) tags.add(tag);
        }
        return {
          rank: item.rank,
          product_id: item.item_id,
          item_id: item.item_id,
          title: item.title,
          grade: winner ? winner.grade : null,
          symptom_tags: [...tags],
        };
      });
    const targetScore =
      typeof entry.target_score === "number" ? entry.target_score : 0;
    const baseScore = typeof entry.base_score === "number" ? entry.base_score : 0;
    const delta = typeof entry.delta === "number" ? entry.delta : targetScore - baseScore;
    out.push({
      query_id: matched?.id ?? (queryId || text),
      query: text,
      query_hash: matched?.query_hash ?? queryHash(text),
      avg_score: targetScore,
      zero_result: items.length === 0,
      error_tags: ["regressed"],
      symptom_tags: [],
      reasons: [
        `gate delta ${delta.toFixed(3)} (baseline ${baseScore.toFixed(3)} → target ${targetScore.toFixed(3)})`,
      ],
      daily_pv: matched?.daily_pv ?? null,
      category: matched?.category ?? null,
      top_k_items: items,
    });
  }
  return out;
}

export function createEvalRoutes(deps: EvalRoutesDeps): Hono<PlatformEnv> {
  const app = new Hono<PlatformEnv>();
  app.use("*", requireAuth({ db: deps.db, sessionSecret: deps.sessionSecret, now: deps.now }));
  app.use("*", requireModule("eval"));

  const actorCanArbitrate = async (
    c: Context<PlatformEnv>,
    projectId: string,
  ): Promise<boolean> => {
    const actor = c.get("auth");
    if (actor.type !== "user") return false;
    const tenant = c.get("tenant");
    const userId = actor.userId ?? actor.id;
    const role = await resolveProjectRole(
      deps.db,
      tenant.id,
      projectId,
      userId,
      actor.role ?? null,
    );
    return role === "project_admin";
  };

  const requireEvalAssist = async (
    c: Context<PlatformEnv>,
    tenantId: string,
    projectId: string,
  ): Promise<Response | null> => {
    const check = await checkProjectAiCapability(
      deps.db,
      tenantId,
      projectId,
      "eval_assist",
    );
    if (!check.allowed) {
      return c.json(
        {
          error: "ai_capability_disabled",
          project_id: projectId,
          capability: "eval_assist",
          master_disabled: check.master_disabled,
        },
        403,
      );
    }
    return null;
  };

  if (deps.registerEvents !== false && deps.bus) {
    registerEvalEventHandlers(deps.bus, deps);
  }

  app.get("/rounds", async (c) => {
    const tenant = c.get("tenant");
    const projectKey = c.req.query("project_id");
    const rawTarget = c.req.query("eval_target")?.trim();
    const targetFilter =
      rawTarget === "search" || rawTarget === "ai_answer" ? rawTarget : null;
    const filterTarget = (rows: EvalRoundRow[]) =>
      targetFilter
        ? rows.filter((row) => (row.eval_target ?? "search") === targetFilter)
        : rows;
    if (projectKey !== undefined && projectKey.trim() !== "") {
      const project = await resolveTenantProject(deps.db, tenant.id, projectKey);
      if (!project) return c.json({ items: [] });
      const rows = await deps.db.all<EvalRoundRow>(
        `SELECT id, tenant_id, project_id, name, status, mode, source_mode, eval_target, connector_id, config, created_at, completed_at
         FROM eval_rounds WHERE tenant_id = ? AND project_id = ? ORDER BY created_at DESC, id DESC`,
        [tenant.id, project.id],
      );
      return c.json({
        items: await enrichRoundRows(deps.db, filterTarget(filterVisibleRounds(rows))),
      });
    }
    const rows = await deps.db.all<EvalRoundRow>(
      `SELECT id, tenant_id, project_id, name, status, mode, source_mode, eval_target, connector_id, config, created_at, completed_at
       FROM eval_rounds WHERE tenant_id = ? ORDER BY created_at DESC, id DESC`,
      [tenant.id],
    );
    return c.json({
      items: await enrichRoundRows(deps.db, filterTarget(filterVisibleRounds(rows))),
    });
  });

  app.get("/gates", async (c) => {
    const tenant = c.get("tenant");
    const projectKey = c.req.query("project_id");
    if (projectKey !== undefined && projectKey.trim() !== "") {
      const project = await resolveTenantProject(deps.db, tenant.id, projectKey);
      if (!project) return c.json({ items: [], total: 0 });
      const items = await listGateRuns(deps.db, tenant.id, project.id);
      return c.json({ items, total: items.length });
    }
    const items = await listGateRuns(deps.db, tenant.id);
    return c.json({ items, total: items.length });
  });

  app.get("/projects/:id/config", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    return c.json(project);
  });

  app.patch("/projects/:id/config", async (c) => {
    const tenant = c.get("tenant");
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request", detail: "body must be JSON" }, 400);
    const input = projectConfigFromBody(body);
    const patch: Parameters<typeof updateProject>[3] = {
      ...(input.gradingLevels !== undefined ? { gradingLevels: input.gradingLevels } : {}),
      ...(input.fingerprintFields !== undefined
        ? { fingerprintFields: input.fingerprintFields }
        : {}),
      ...(input.qcRatio !== undefined ? { qcRatio: input.qcRatio } : {}),
      ...(input.qcConfig !== undefined ? { qcConfig: input.qcConfig } : {}),
      ...(input.symptomTagsConfig !== undefined
        ? { symptomTagsConfig: input.symptomTagsConfig }
        : {}),
      ...(input.scoringGuidelines !== undefined
        ? { scoringGuidelines: input.scoringGuidelines }
        : {}),
      ...(input.llmPrompt !== undefined ? { llmPrompt: input.llmPrompt } : {}),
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
    const evalTarget = c.req.query("eval_target")?.trim();
    const rows = evalTarget && evalTarget !== "all"
      ? await deps.db.all<EvalRoundRow>(
          `SELECT id, tenant_id, project_id, name, status, mode, source_mode, eval_target, connector_id, config, created_at, completed_at
           FROM eval_rounds WHERE project_id = ? AND tenant_id = ? AND eval_target = ? ORDER BY created_at DESC, id DESC`,
          [project.id, tenant.id, evalTarget],
        )
      : await deps.db.all<EvalRoundRow>(
          `SELECT id, tenant_id, project_id, name, status, mode, source_mode, eval_target, connector_id, config, created_at, completed_at
           FROM eval_rounds WHERE project_id = ? AND tenant_id = ? ORDER BY created_at DESC, id DESC`,
          [project.id, tenant.id],
        );
    return c.json({ items: await enrichRoundRows(deps.db, filterVisibleRounds(rows)) });
  });

  app.post("/projects/:id/rounds", async (c) => {
    const tenant = c.get("tenant");
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request", detail: "body must be JSON" }, 400);
    const aiModes = new Set([
      "fast_llm",
      "hybrid_async",
      "llm_cascade",
      "llm_panel",
      "llm_human",
    ]);
    if (typeof body.mode === "string" && aiModes.has(body.mode)) {
      const project = await getProject(deps.db, tenant.id, c.req.param("id"));
      if (project) {
        const denied = await requireEvalAssist(c, tenant.id, project.id);
        if (denied) return denied;
      }
    }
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
          ...(typeof body.query_set_id === "string" ? { query_set_id: body.query_set_id } : {}),
          ...(typeof body.reuse_gold_labels === "boolean"
            ? { reuse_gold_labels: body.reuse_gold_labels }
            : {}),
          ...(typeof body.top_k === "number" ? { top_k: body.top_k } : {}),
          ...(body.execution_target !== undefined
            ? {
                execution_target: body.execution_target as Parameters<
                  typeof createRound
                >[3]["execution_target"],
              }
            : {}),
          ...(body.comparison_target !== undefined
            ? {
                comparison_target: body.comparison_target as Parameters<
                  typeof createRound
                >[3]["comparison_target"],
              }
            : {}),
          ...(isRecord(body.config) ? { config: body.config } : {}),
          ...(body.eval_mode === "persona"
            ? {
                eval_mode: "persona" as const,
                persona_ids: Array.isArray(body.persona_ids)
                  ? body.persona_ids.filter((x): x is string => typeof x === "string")
                  : [],
              }
            : {}),
          ...(typeof body.status === "string"
            ? { status: body.status as EvalRoundRow["status"] }
            : {}),
          queries: Array.isArray(body.queries)
            ? (body.queries as Parameters<typeof createRound>[3]["queries"])
            : [],
        },
        {
          adapterResolver: deps.adapterResolver,
          ...(deps.comparisonReplay ? { comparisonReplay: deps.comparisonReplay } : {}),
          ...(deps.liveTargetResolver ? { liveTargetResolver: deps.liveTargetResolver } : {}),
          ...(deps.personaSerpExecutor ? { personaSerpExecutor: deps.personaSerpExecutor } : {}),
        },
      );
      return c.json(detail, 201);
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.post("/rounds/:id/start", async (c) => {
    const tenant = c.get("tenant");
    try {
      const round = await startRound(deps.db, tenant.id, c.req.param("id"));
      return c.json({ round: serializeRoundRow(round) });
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.post("/rounds/:id/resample", async (c) => {
    const tenant = c.get("tenant");
    try {
      const result = await triggerRoundResample(
        deps.db,
        tenant.id,
        c.req.param("id"),
        deps.now ? deps.now() : new Date(),
      );
      return c.json(result);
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
    const denied = await requireEvalAssist(c, tenant.id, round.project_id);
    if (denied) return denied;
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
      const preannotateInput = {
        tenantId: tenant.id,
        llmClient: resolved.client,
        secondaryClient: deps.cascadeSecondaryClient ?? null,
        llmConfigId: resolved.source === "llm" ? resolved.llmConfigId : null,
        ...(deps.confidenceThreshold !== undefined
          ? { confidenceThreshold: deps.confidenceThreshold }
          : {}),
        ...(deps.now ? { now: deps.now() } : {}),
      };
      const result = await preannotateRound(deps.db, {
        ...preannotateInput,
        roundId: round.id,
      });
      let baselineRoundId: string | undefined;
      let baselineAnnotated = 0;
      const roundConfig = parseRoundConfigObject(round.config);
      const comparisonConfig = isRecord(roundConfig.comparison)
        ? roundConfig.comparison
        : null;
      if (
        comparisonConfig &&
        typeof comparisonConfig.baseline_round_id === "string" &&
        comparisonConfig.baseline_round_id.trim() !== "" &&
        comparisonConfig.baseline_round_id !== round.id
      ) {
        baselineRoundId = comparisonConfig.baseline_round_id;
        try {
          const baselineResult = await preannotateRound(deps.db, {
            ...preannotateInput,
            roundId: baselineRoundId,
          });
          baselineAnnotated = baselineResult.annotated;
        } catch {
          baselineAnnotated = 0;
        }
      }
      const progress = await countRoundProgress(deps.db, round.id);
      return c.json({
        round_id: round.id,
        annotated: result.annotated,
        source: resolved.source,
        llm_config_id: resolved.llmConfigId,
        model: resolved.model,
        ...(result.prompt_version ? { prompt_version: result.prompt_version } : {}),
        ...(result.prompt_source ? { prompt_source: result.prompt_source } : {}),
        ...(result.prompt_sha256 ? { prompt_sha256: result.prompt_sha256 } : {}),
        ...(baselineRoundId
          ? {
              baseline_round_id: baselineRoundId,
              baseline_annotated: baselineAnnotated,
            }
          : {}),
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
    const denied = await requireEvalAssist(c, tenant.id, round.project_id);
    if (denied) return denied;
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

  app.post("/rounds/:id/query-sets", async (c) => {
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    const round = await getRoundRow(deps.db, tenant.id, c.req.param("id"));
    if (!round) return c.json({ error: "not_found" }, 404);
    const body = (await readJson(c)) ?? {};
    const requestedIds = Array.isArray(body.query_ids)
      ? body.query_ids.filter((value): value is string => typeof value === "string")
      : null;
    const requestedQueries = Array.isArray(body.queries)
      ? body.queries.filter((value): value is string => typeof value === "string")
      : null;
    const maxScore = typeof body.max_score === "number" ? body.max_score : 1.5;
    const symptomTag = typeof body.symptom_tag === "string" ? body.symptom_tag : undefined;
    const low = await findLowScoreQueries(deps.db, round.id, {
      maxScore,
      limit: 500,
      ...(symptomTag ? { symptomTag } : {}),
    });
    const selected = requestedIds
      ? low.queries.filter((query) => requestedIds.includes(query.query_id))
      : requestedQueries
        ? low.queries.filter((query) => requestedQueries.includes(query.query))
        : low.queries;
    if (selected.length === 0) {
      return c.json({ error: "queries_empty" }, 422);
    }
    const requestedKind = typeof body.kind === "string" ? body.kind : "regression";
    if (!(QUERY_SET_KINDS as readonly string[]).includes(requestedKind)) {
      return c.json({ error: "invalid_request", field: "kind" }, 400);
    }
    const name =
      typeof body.name === "string" && body.name.trim() !== ""
        ? body.name.trim()
        : round.name;
    const description =
      typeof body.description === "string" && body.description.trim() !== ""
        ? body.description.trim()
        : null;
    const selection = requestedIds || requestedQueries ? "selected" : "all";
    try {
      const created = await createSampledQuerySet(deps.db, {
        tenantId: tenant.id,
        projectId: round.project_id,
        name,
        ...(typeof body.slug === "string" && body.slug.trim() !== ""
          ? { slug: body.slug.trim() }
          : {}),
        kind: requestedKind as QuerySetKind,
        method: "low_score",
        spec: {
          source: "eval_round",
          round_id: round.id,
          round_name: round.name,
          low_score_max_score: maxScore,
          ...(symptomTag ? { symptom_tag: symptomTag } : {}),
          selection,
          saved_at: (deps.now ? deps.now() : new Date()).toISOString(),
        },
        description,
        createdBy: actor.userId ?? actor.id,
        items: selected.map((row) => ({
          query: row.query,
          category: row.category,
          daily_pv: row.daily_pv,
          tags: row.symptom_tags,
        })),
        ...(deps.now ? { now: deps.now() } : {}),
      });
      return c.json(created, 201);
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
    const requestedIds = Array.isArray(body.query_ids)
      ? body.query_ids.filter((value): value is string => typeof value === "string")
      : null;
    const maxScore = typeof body.max_score === "number" ? body.max_score : 1.5;
    const symptomTag = typeof body.symptom_tag === "string" ? body.symptom_tag : undefined;
    const low = await findLowScoreQueries(deps.db, round.id, {
      maxScore,
      limit: 500,
      ...(symptomTag ? { symptomTag } : {}),
    });
    const selected = requestedIds
      ? low.queries.filter((query) => requestedIds.includes(query.query_id))
      : requested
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

  /* --------------------------- Test Persona Library --------------------------- */

  const resolveProjectRoleForActor = async (c: Context, projectId: string): Promise<string | null> => {
    const actor = c.get("auth");
    if (actor.type === "token") return "project_admin";
    const tenant = c.get("tenant");
    return resolveProjectRole(
      deps.db,
      tenant.id,
      projectId,
      actor.userId ?? actor.id,
      actor.role ?? null,
    );
  };

  const canWritePersonas = (role: string | null): boolean =>
    role === "project_admin" || role === "editor" || role === "owner" || role === "admin";

  app.get("/projects/:id/personas", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const role = await resolveProjectRoleForActor(c, project.id);
    if (!role) return c.json({ error: "forbidden" }, 403);
    const items = await listEvalPersonas(deps.db, tenant.id, project.id, {
      ...(c.req.query("source") ? { source: c.req.query("source") } : {}),
      ...(c.req.query("cohort") ? { cohort: c.req.query("cohort") } : {}),
    });
    return c.json({ items });
  });

  app.post("/projects/:id/personas", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const role = await resolveProjectRoleForActor(c, project.id);
    if (!canWritePersonas(role)) return c.json({ error: "forbidden" }, 403);
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request" }, 400);
    try {
      const item = await createEvalPersona(
        deps.db,
        tenant.id,
        project.id,
        {
          name: body.name,
          description: body.description,
          cohort: body.cohort,
          profile: body.profile,
          realtime_events: body.realtime_events,
          source: body.source,
          user_id_hash: body.user_id_hash,
        },
        deps.now ? deps.now() : new Date(),
      );
      return c.json({ item }, 201);
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.post("/projects/:id/personas/generate", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const role = await resolveProjectRoleForActor(c, project.id);
    if (!canWritePersonas(role)) return c.json({ error: "forbidden" }, 403);
    const body = (await readJson(c)) ?? {};
    try {
      const resolved = await resolveEvalLlmClient(deps.db, tenant.id, {
        llmClient: deps.llmClient,
        ...(deps.encryptionKey ? { encryptionKey: deps.encryptionKey } : {}),
      });
      const catRows = await deps.db.all<{ category: string }>(
        `SELECT DISTINCT category FROM eval_queries WHERE project_id = ? AND category IS NOT NULL AND category != '' LIMIT 10`,
        [project.id],
      ).catch(() => [] as Array<{ category: string }>);
      const hotRows = await deps.db.all<{ text: string }>(
        `SELECT text FROM eval_queries WHERE project_id = ? ORDER BY created_at DESC LIMIT 20`,
        [project.id],
      ).catch(() => [] as Array<{ text: string }>);
      const drafts = await generatePersonaDrafts(
        { categories: catRows.map((r) => r.category), hotQueries: hotRows.map((r) => r.text) },
        {
          count: typeof body.count === "number" ? body.count : 8,
          llmClient: resolved.source === "llm" ? resolved.client : null,
        },
      );
      const now = deps.now ? deps.now() : new Date();
      const items = [];
      for (const draft of drafts) {
        const item = await createEvalPersona(
          deps.db,
          tenant.id,
          project.id,
          {
            name: draft.name,
            description: draft.description,
            cohort: draft.cohort,
            profile: draft.profile,
            realtime_events: draft.realtime_events,
            source: "ai_generated",
          },
          now,
        );
        items.push(item);
      }
      return c.json({ items });
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.post("/projects/:id/personas/sample", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const role = await resolveProjectRoleForActor(c, project.id);
    if (!canWritePersonas(role)) return c.json({ error: "forbidden" }, 403);
    const body = (await readJson(c)) ?? {};
    if (!deps.sampleTelemetryProfiles) {
      return c.json({ items: [], count: 0, known: false });
    }
    const opts: { cohort?: string; limit?: number } = {
      limit: typeof body.limit === "number" ? Math.min(50, Math.max(1, Math.trunc(body.limit))) : 5,
      ...(typeof body.cohort === "string" && body.cohort.trim() ? { cohort: body.cohort.trim() } : {}),
    };
    const sampled = await deps.sampleTelemetryProfiles(tenant.id, project.id, opts);
    const now = deps.now ? deps.now() : new Date();
    const items = [];
    for (const entry of sampled) {
      const name =
        (typeof (body.name_prefix) === "string" ? String(body.name_prefix) : "遥测抽样画像") +
        `-${items.length + 1}`;
      const item = await createEvalPersona(
        deps.db,
        tenant.id,
        project.id,
        {
          name,
          description: `从脱敏遥测画像抽样（${entry.cohort}）`,
          cohort: entry.cohort,
          profile: entry.profile,
          user_id_hash: entry.user_id_hash ?? null,
          source: "telemetry_sampled",
        },
        now,
      );
      items.push(item);
    }
    return c.json({ items, count: items.length, known: items.length > 0 });
  });

  app.patch("/personas/:personaId", async (c) => {
    const tenant = c.get("tenant");
    const existing = await getEvalPersona(deps.db, tenant.id, c.req.param("personaId"));
    if (!existing) return c.json({ error: "not_found" }, 404);
    const role = await resolveProjectRoleForActor(c, existing.project_id);
    if (!canWritePersonas(role)) return c.json({ error: "forbidden" }, 403);
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request" }, 400);
    try {
      const item = await updateEvalPersona(
        deps.db,
        tenant.id,
        existing.id,
        {
          name: body.name,
          description: body.description,
          cohort: body.cohort,
          profile: body.profile,
          realtime_events: body.realtime_events,
          user_id_hash: body.user_id_hash,
        },
        deps.now ? deps.now() : new Date(),
      );
      return c.json({ item });
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.delete("/personas/:personaId", async (c) => {
    const tenant = c.get("tenant");
    const existing = await getEvalPersona(deps.db, tenant.id, c.req.param("personaId"));
    if (!existing) return c.json({ error: "not_found" }, 404);
    const role = await resolveProjectRoleForActor(c, existing.project_id);
    if (!canWritePersonas(role)) return c.json({ error: "forbidden" }, 403);
    await deleteEvalPersona(deps.db, tenant.id, existing.id);
    return c.json({ deleted: true });
  });

  app.get("/rounds/:id/personalization-metrics", async (c) => {
    const tenant = c.get("tenant");
    const round = await getRoundRow(deps.db, tenant.id, c.req.param("id"));
    if (!round) return c.json({ error: "not_found" }, 404);
    return c.json(await computeRoundPersonalizationMetrics(deps.db, round.id));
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
        ...(body.personalization_fit !== undefined
          ? { personalizationFit: body.personalization_fit as number | null }
          : {}),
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
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const items = await listGateRuns(deps.db, tenant.id, project.id);
    return c.json({ items, total: items.length });
  });

  /* --------------------- Gold labels & calibration -------------------- */

  app.get("/projects/:id/gold-labels", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const scopeParam = c.req.query("scope");
    const scope: GoldLabelScope =
      scopeParam === "standard" || scopeParam === "reuse" || scopeParam === "all"
        ? scopeParam
        : "all";
    const items = await listGoldLabels(deps.db, tenant.id, project.id, { scope });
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
      if (isRecord(body) && typeof body.from_item_row_id === "string" && body.from_item_row_id.trim() !== "") {
        const result = await addStandardFromRoundItem(deps.db, tenant.id, project.id, {
          itemRowId: body.from_item_row_id.trim(),
          ...(typeof body.grade === "number" ? { grade: body.grade } : {}),
          ...(typeof body.rationale === "string" ? { rationale: body.rationale } : {}),
          ...(deps.now ? { now: deps.now() } : {}),
        });
        return c.json(result, 201);
      }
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

  app.patch("/projects/:id/gold-labels/:labelId", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request" }, 400);
    try {
      const updated = await updateGoldLabel(deps.db, tenant.id, project.id, c.req.param("labelId"), {
        ...(typeof body.grade === "number" ? { grade: body.grade } : {}),
        ...(typeof body.rationale === "string" || body.rationale === null
          ? { rationale: body.rationale as string | null }
          : {}),
        ...(typeof body.is_standard === "boolean" ? { is_standard: body.is_standard } : {}),
        ...(typeof body.active === "boolean" ? { active: body.active } : {}),
        ...(deps.now ? { now: deps.now() } : {}),
      });
      if (!updated) return c.json({ error: "not_found" }, 404);
      return c.json({ item: updated });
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

  app.post("/projects/:id/gold-labels/bulk-promote", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request" }, 400);
    try {
      const result = await bulkPromoteGoldLabels(deps.db, tenant.id, project.id, body.ids, {
        ...(deps.now ? { now: deps.now() } : {}),
      });
      return c.json(result);
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  /* ------------------- Standard bank workflows ----------------------- */

  app.get("/projects/:id/standard-bank/candidates", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const roundId = c.req.query("round_id") ?? "";
    if (!roundId.trim()) {
      return c.json({ error: "invalid_request", field: "round_id" }, 400);
    }
    const sources = parseCandidateSourceFilter(
      c.req.query("source") ?? c.req.query("sources"),
    );
    const grades = parseGradeFilter(c.req.query("grade") ?? c.req.query("grades"));
    const tagParam = c.req.query("has_symptom_tags");
    const hasSymptomTags =
      tagParam === "true" || tagParam === "1"
        ? true
        : tagParam === "false" || tagParam === "0"
          ? false
          : undefined;
    try {
      return c.json(
        await listStandardBankCandidates(deps.db, tenant.id, project.id, {
          roundId,
          ...(sources.length > 0 ? { sources } : {}),
          ...(grades.length > 0 ? { grades } : {}),
          ...(hasSymptomTags !== undefined ? { hasSymptomTags } : {}),
          ...(c.req.query("q") ? { q: c.req.query("q")! } : {}),
        }),
      );
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.post("/projects/:id/standard-bank/promote", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request" }, 400);
    try {
      const result = await promoteStandardBankCandidates(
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

  app.get("/projects/:id/products/lookup", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const itemId = c.req.query("item_id") ?? "";
    if (!itemId.trim()) {
      return c.json({ error: "invalid_request", field: "item_id" }, 400);
    }
    try {
      const found = await lookupProductMetadata(
        deps.db,
        tenant.id,
        project.id,
        itemId,
        c.req.query("query"),
      );
      if (found.found) return c.json(found);
      if (deps.adapterResolver) {
        try {
          const resolved = await deps.adapterResolver.resolve({
            tenantId: tenant.id,
            projectId: project.id,
          });
          const items = resolved.adapter.fetchByIds
            ? await resolved.adapter.fetchByIds([itemId.trim()])
            : [];
          const first = items[0];
          if (first) {
            return c.json({
              found: true,
              source: "connector",
              item_id: first.item_id,
              title: first.title ?? first.item_id,
              category: first.category ?? null,
              image_url: first.image_url ?? null,
              price:
                first.price === undefined || first.price === null
                  ? null
                  : String(first.price),
              attrs: first.attributes ?? null,
              query: c.req.query("query") ?? null,
            });
          }
        } catch {
          // Ignore connector lookup failures and return an explicit not-found.
        }
      }
      return c.json(found);
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  /* ---------------- Telemetry-generated Query Sets ---------------- */

  const handleTelemetryQuerySet = async (c: Context, create: boolean) => {
    const tenant = c.get("tenant");
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request", detail: "body must be JSON" }, 400);
    const metricsReader = deps.metricsReader;
    if (!metricsReader) {
      return c.json({ error: "metrics_unavailable" }, 503);
    }
    const project = await getProject(deps.db, tenant.id, c.req.param("id") ?? "");
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const parsed = parseTelemetryQuerySetParams(body);
    if (!parsed.ok) {
      return c.json(
        { error: "invalid_request", ...(parsed.field ? { field: parsed.field } : {}), detail: parsed.detail },
        400,
      );
    }
    try {
      const preview = await previewTelemetryQuerySet({
        tenantId: tenant.id,
        projectId: project.id,
        params: parsed.value,
        metricsReader,
        ...(deps.resolveClusterQueries
          ? { resolveClusterQueries: deps.resolveClusterQueries }
          : {}),
        ...(deps.now ? { now: deps.now() } : {}),
      });
      if (!create) {
        return c.json(preview);
      }
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!name) {
        return c.json({ error: "invalid_request", field: "name" }, 400);
      }
      const kindRaw =
        typeof body.kind === "string" && body.kind.trim() !== ""
          ? body.kind.trim()
          : parsed.value.preset === "top_pv"
            ? "head"
            : parsed.value.preset === "zero_result"
              ? "zero_result"
              : "regression";
      if (!(QUERY_SET_KINDS as readonly string[]).includes(kindRaw)) {
        return c.json({ error: "invalid_request", field: "kind" }, 400);
      }
      const actor = c.get("auth");
      const created = await createSampledQuerySet(deps.db, {
        tenantId: tenant.id,
        projectId: project.id,
        name,
        ...(typeof body.slug === "string" && body.slug.trim() !== ""
          ? { slug: body.slug.trim() }
          : {}),
        kind: kindRaw as QuerySetKind,
        method: "telemetry",
        spec: {
          source: "telemetry",
          preset: parsed.value.preset,
          window: {
            from: parsed.value.from,
            to: parsed.value.to,
            granularity: parsed.value.granularity,
            env: parsed.value.env,
            source: parsed.value.source,
          },
          filters: {
            limit: parsed.value.limit,
            min_pv: parsed.value.min_pv,
            min_zero_result_rate: parsed.value.min_zero_result_rate,
            max_ctr: parsed.value.max_ctr,
            cluster_id: parsed.value.cluster_id,
          },
          cluster: preview.cluster,
          provenance: preview.provenance,
          generated_at: preview.generated_at,
        },
        description:
          typeof body.description === "string" && body.description.trim() !== ""
            ? body.description.trim()
            : null,
        createdBy: actor.userId ?? actor.id,
        items: preview.items.map((item) => ({
          query: item.query,
          daily_pv: item.daily_pv,
          tags: ["telemetry", parsed.value.preset],
        })),
        ...(deps.now ? { now: deps.now() } : {}),
      });
      return c.json({ ...created, summary: preview }, 201);
    } catch (error) {
      return handleEvalError(c, error);
    }
  };

  app.post("/projects/:id/query-sets/telemetry/preview", (c) =>
    handleTelemetryQuerySet(c, false),
  );
  app.post("/projects/:id/query-sets/telemetry", (c) =>
    handleTelemetryQuerySet(c, true),
  );

  app.get("/projects/:id/query-sets/:querySetId/profile", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    try {
      return c.json(
        await getQuerySetProfile(
          deps.db,
          tenant.id,
          project.id,
          c.req.param("querySetId"),
        ),
      );
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  /* ------------------- Project Query Library & Sampling --------------- */

  app.get("/projects/:id/queries", async (c) => {
    const tenant = c.get("tenant");
    try {
      const limit = c.req.query("limit") ? Number(c.req.query("limit")) : undefined;
      const offset = c.req.query("offset") ? Number(c.req.query("offset")) : undefined;
      const res = await listProjectQueries(deps.db, tenant.id, c.req.param("id"), {
        ...(c.req.query("q") ? { q: c.req.query("q")! } : {}),
        ...(c.req.query("category") ? { category: c.req.query("category")! } : {}),
        ...(c.req.query("query_type") ? { queryType: c.req.query("query_type")! } : {}),
        ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
        ...(offset !== undefined && Number.isFinite(offset) ? { offset } : {}),
      });
      return c.json(res);
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.post("/projects/:id/queries/import", async (c) => {
    const tenant = c.get("tenant");
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request" }, 400);
    try {
      const res = await importProjectQueries(deps.db, tenant.id, c.req.param("id"), {
        ...(Array.isArray(body.queries)
          ? { queries: body.queries as Parameters<typeof importProjectQueries>[3]["queries"] }
          : {}),
        ...(body.format === "csv" || body.format === "jsonl" || body.format === "json"
          ? { format: body.format }
          : {}),
        ...(typeof body.content === "string" ? { content: body.content } : {}),
        ...(deps.now ? { now: deps.now() } : {}),
      });
      return c.json(res, 201);
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.delete("/projects/:id/queries/:queryId", async (c) => {
    const tenant = c.get("tenant");
    try {
      const deleted = await deleteProjectQuery(
        deps.db,
        tenant.id,
        c.req.param("id"),
        c.req.param("queryId"),
      );
      if (!deleted) return c.json({ error: "not_found" }, 404);
      return c.json({ id: c.req.param("queryId"), deleted: true });
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.post("/projects/:id/query-sets/preview", async (c) => {
    const tenant = c.get("tenant");
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request" }, 400);
    const spec = (isRecord(body.spec) ? body.spec : body) as unknown as SamplingSpec;
    try {
      const res = await previewQuerySetSampling(deps.db, tenant.id, c.req.param("id"), spec);
      return c.json({
        stats: res.stats,
        estimated_size: res.estimated_size,
        preview_items: res.sampled.slice(0, 10),
        spec: res.normalized_spec,
      });
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.post("/projects/:id/query-sets/sample", async (c) => {
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request" }, 400);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) return c.json({ error: "invalid_request", field: "name" }, 400);
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const spec = (isRecord(body.spec) ? body.spec : {}) as unknown as SamplingSpec;
    try {
      const draw = await drawQuerySetSample(deps.db, tenant.id, project.id, spec);
      const created = await createSampledQuerySet(deps.db, {
        tenantId: tenant.id,
        projectId: project.id,
        name,
        ...(typeof body.slug === "string" ? { slug: body.slug } : {}),
        ...(typeof body.kind === "string" ? { kind: body.kind as QuerySetKind } : { kind: "custom" }),
        method: draw.normalized_spec.method,
        spec: {
          ...draw.normalized_spec,
          library_size: draw.stats.frameSize,
          excluded_null_frequency: draw.stats.excludedNullFrequency,
          strata_summary: draw.stats.strata,
          drawn_at: (deps.now ? deps.now() : new Date()).toISOString(),
        },
        description: typeof body.description === "string" ? body.description : null,
        createdBy: actor.userId ?? actor.id,
        items: draw.sampled.map((item) => ({
          query: item.query,
          category: item.category,
          daily_pv: item.daily_pv,
          stratum: item.stratum,
          inclusion_prob: item.inclusion_prob,
        })),
        ...(deps.now ? { now: deps.now() } : {}),
      });
      return c.json({ ...created, stats: draw.stats }, 201);
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  /* ------------------- Exam, Workbenches & QC Health ------------------ */

  app.get("/projects/:id/workbench/summary", async (c) => {
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    try {
      return c.json(
        await getWorkbenchSummary(
          deps.db,
          tenant.id,
          project.id,
          actor.userId ?? actor.id,
          { canArbitrate: await actorCanArbitrate(c, project.id) },
        ),
      );
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.get("/projects/:id/exam/status", async (c) => {
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    try {
      return c.json(
        await getExamStatus(deps.db, tenant.id, c.req.param("id"), actor.userId ?? actor.id),
      );
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.post("/projects/:id/exam/start", async (c) => {
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    try {
      const exam = await startExam(
        deps.db,
        tenant.id,
        c.req.param("id"),
        actor.userId ?? actor.id,
        deps.now ? deps.now() : new Date(),
      );
      return c.json({ exam }, 201);
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.get("/projects/:id/exam/next", async (c) => {
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    try {
      return c.json(
        await getNextExamQuestion(deps.db, tenant.id, c.req.param("id"), actor.userId ?? actor.id),
      );
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.post("/exam/:assignmentId/submit", async (c) => {
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request" }, 400);
    try {
      return c.json(
        await submitExamAnswer(deps.db, tenant.id, actor.userId ?? actor.id, c.req.param("assignmentId"), {
          grade: body.grade as number,
          reason: typeof body.reason === "string" ? body.reason : null,
          ...(deps.now ? { now: deps.now() } : {}),
        }),
      );
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.get("/projects/:id/tasks/next", async (c) => {
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    try {
      return c.json(
        await getNextRatingTask(deps.db, tenant.id, c.req.param("id"), actor.userId ?? actor.id, {
          ...(c.req.query("round_id") ? { roundId: c.req.query("round_id")! } : {}),
          ...(deps.now ? { now: deps.now() } : {}),
        }),
      );
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.post("/tasks/:assignmentId/submit", async (c) => {
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    const body = await readJson(c);
    if (!body) return c.json({ error: "invalid_request" }, 400);
    try {
      return c.json(
        await submitRatingTask(deps.db, tenant.id, actor.userId ?? actor.id, c.req.param("assignmentId"), {
          grade: body.grade as number,
          reason: typeof body.reason === "string" ? body.reason : null,
          symptomTags: body.symptom_tags ?? body.symptomTags,
          ...(body.personalization_fit !== undefined
            ? { personalizationFit: body.personalization_fit as number | null }
            : {}),
          ...(deps.now ? { now: deps.now() } : {}),
        }),
      );
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.get("/projects/:id/arbitration/next", async (c) => {
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    try {
      const isAdmin = await actorCanArbitrate(c, project.id);
      return c.json(
        await getNextArbitrationCase(deps.db, tenant.id, project.id, actor.userId ?? actor.id, {
          ...(c.req.query("round_id") ? { roundId: c.req.query("round_id")! } : {}),
          isAdmin,
        }),
      );
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.get("/projects/:id/qc/health", async (c) => {
    const tenant = c.get("tenant");
    try {
      return c.json(await getProjectQcHealth(deps.db, tenant.id, c.req.param("id")));
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.post("/projects/:id/qc/qualifications/:userId/unsuspend", async (c) => {
    const tenant = c.get("tenant");
    try {
      const updated = await unsuspendRater(
        deps.db,
        tenant.id,
        c.req.param("id"),
        c.req.param("userId"),
        deps.now ? deps.now() : new Date(),
      );
      if (!updated) return c.json({ error: "not_found" }, 404);
      return c.json({ qualification: updated });
    } catch (error) {
      return handleEvalError(c, error);
    }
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
    const denied = await requireEvalAssist(c, tenant.id, project.id);
    if (denied) return denied;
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
        ...(body.scope === "all" || body.scope === "reuse" || body.scope === "standard"
          ? { scope: body.scope }
          : {}),
        ...(deps.now ? { now: deps.now() } : {}),
      });
      return c.json(run, 201);
    } catch (error) {
      return handleEvalError(c, error);
    }
  });

  app.post("/projects/:id/calibrations/:runId/lock", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const run = await deps.db.get<{
      id: string;
      tenant_id: string;
      project_id: string;
      model: string;
      llm_config_id: string | null;
      status: string;
      kappa: number | null;
      metadata: string;
    }>(
      `SELECT id, tenant_id, project_id, model, llm_config_id, status, kappa, metadata
       FROM eval_calibration_runs WHERE id = ? AND tenant_id = ? AND project_id = ?`,
      [c.req.param("runId"), tenant.id, project.id],
    );
    if (!run) return c.json({ error: "not_found" }, 404);
    let metadata: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(run.metadata) as unknown;
      if (isRecord(parsed)) metadata = parsed;
    } catch {
      metadata = {};
    }
    const threshold =
      typeof metadata.kappa_threshold === "number"
        ? metadata.kappa_threshold
        : project.qc_config.kappa_threshold;
    const kappa = run.kappa === null ? null : Number(run.kappa);
    const passed =
      typeof metadata.passed === "boolean"
        ? metadata.passed
        : run.status === "done" && kappa !== null && kappa >= threshold;
    if (run.status !== "done" || !passed || kappa === null) {
      return c.json({ error: "calibration_not_passed" }, 422);
    }
    const currentSha = promptFingerprint(project).promptSha256;
    const promptVersion =
      typeof metadata.prompt_version === "string" ? metadata.prompt_version : null;
    const promptSha =
      typeof metadata.prompt_sha256 === "string" ? metadata.prompt_sha256 : null;
    if (!promptSha || !promptVersion || promptSha !== currentSha) {
      return c.json(
        {
          error: "prompt_changed_after_calibration",
          detail: "Run calibration again for the current prompt before locking",
          current_prompt_sha256: currentSha,
        },
        409,
      );
    }
    const result = await updateProject(deps.db, tenant.id, project.id, {
      judgeConfig: {
        locked_prompt: {
          calibration_run_id: run.id,
          llm_config_id: run.llm_config_id,
          model: run.model,
          prompt_version: promptVersion,
          prompt_sha256: promptSha,
          kappa,
          kappa_threshold: threshold,
          locked_at: (deps.now ? deps.now() : new Date()).toISOString(),
        },
      },
      ...(deps.now ? { now: deps.now() } : {}),
    });
    if (!result.ok) {
      if (result.error === "not_found") return c.json({ error: "project_not_found" }, 404);
      return c.json({ error: result.error, detail: result.detail }, 400);
    }
    return c.json(result.project);
  });

  app.delete("/projects/:id/calibrations/lock", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const result = await updateProject(deps.db, tenant.id, project.id, {
      judgeConfig: { locked_prompt: null },
      ...(deps.now ? { now: deps.now() } : {}),
    });
    if (!result.ok) {
      if (result.error === "not_found") return c.json({ error: "project_not_found" }, 404);
      return c.json({ error: result.error, detail: result.detail }, 400);
    }
    return c.json(result.project);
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
        symptomTags: body.symptom_tags ?? body.symptomTags,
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

  app.post("/gates/:gate_run_id/push-to-cases", async (c) => {
    const tenant = c.get("tenant");
    const gate = await getGateRun(deps.db, tenant.id, c.req.param("gate_run_id"));
    if (!gate) return c.json({ error: "not_found" }, 404);
    if (!deps.pushGateRegressionsToCases) {
      return c.json({ error: "push_to_cases_unavailable" }, 503);
    }
    const body = (await readJson(c)) ?? {};
    const requested = Array.isArray(body.queries)
      ? body.queries.filter((value): value is string => typeof value === "string")
      : null;
    const queries = await buildGatePushQueries(deps.db, tenant.id, gate, requested);
    if (queries.length === 0) {
      return c.json({ pushed: 0, cluster_ids: [] });
    }
    try {
      const result = await deps.pushGateRegressionsToCases({
        tenantId: tenant.id,
        projectId: gate.project_id,
        gateRunId: gate.gate_run_id ?? gate.id,
        roundId: gate.candidate_round_id ?? gate.gate_run_id ?? gate.id,
        rulesetVersion:
          typeof gate.source_ref?.ruleset_version === "string"
            ? gate.source_ref.ruleset_version
            : null,
        queries,
      });
      return c.json(result);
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
