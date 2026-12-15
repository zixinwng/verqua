import { Hono, type Context } from "hono";
import {
  requireAuth,
  requireModule,
  type DomainEventBus,
  type PlatformDatabase,
  type PlatformEnv,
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
import { findLowScoreQueries } from "./low-score.js";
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
  submitJudgment,
  type EvalRoundRow,
} from "./rounds.js";

export interface EvalRoutesDeps extends GateDeps {
  db: PlatformDatabase;
  sessionSecret: string;
  now?: () => Date;
  bus?: DomainEventBus;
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
    if (!project) return c.json({ error: "not_found" }, 404);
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
      if (result.error === "not_found") return c.json({ error: "not_found" }, 404);
      return c.json({ error: result.error, detail: result.detail }, 400);
    }
    return c.json(result.project);
  });

  app.get("/projects/:id/rounds", async (c) => {
    const tenant = c.get("tenant");
    const project = await getProject(deps.db, tenant.id, c.req.param("id"));
    if (!project) return c.json({ error: "not_found" }, 404);
    const rows = await deps.db.all<EvalRoundRow>(
      `SELECT id, tenant_id, project_id, name, status, mode, config, created_at, completed_at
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
      const detail = await createRound(deps.db, tenant.id, c.req.param("id"), {
        name: typeof body.name === "string" ? body.name : "",
        ...(typeof body.mode === "string" ? { mode: body.mode } : {}),
        ...(isRecord(body.config) ? { config: body.config } : {}),
        ...(typeof body.status === "string"
          ? { status: body.status as EvalRoundRow["status"] }
          : {}),
        queries: Array.isArray(body.queries)
          ? (body.queries as Parameters<typeof createRound>[3]["queries"])
          : [],
      });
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
