import {
  randomId,
  type DomainEventBus,
  type EncryptionKeyInput,
  type LlmClient,
  type PlatformDatabase,
  type ProjectAdapterResolver,
} from "@verqua/platform";
import { cascadeAnnotateItem, findCalibratedLlm, resolveEvalLlmClient } from "../llm.js";
import { resolveJudgePrompt } from "../judge-prompt.js";
import type { EvalProject } from "../projects.js";
import { getProject } from "../projects.js";
import {
  createRound,
  ensureQuery,
  getRoundRow,
  submitJudgment,
  type EvalRoundDetail,
} from "../rounds.js";
import { parseSymptomTagList, parseSymptomTagsConfig } from "../symptom-tags.js";
import { maybeCompleteGateForRound } from "./completion.js";
import { validateGateRequest } from "./request.js";
import type {
  GateCreateInput,
  GateItem,
  GateQueryMeta,
  GateReplayResolver,
  GateStatus,
  GateVerdict,
} from "./types.js";

export interface GateDeps {
  llmClient?: LlmClient | null;
  cascadeSecondaryClient?: LlmClient | null;
  encryptionKey?: EncryptionKeyInput;
  adapterResolver?: ProjectAdapterResolver;
  gateReplayResolver?: GateReplayResolver;
  calibrationKappaThreshold?: number;
  confidenceThreshold?: number;
  bus?: DomainEventBus;
  now?: () => Date;
}

export interface EvalGateRunRow {
  id: string;
  gate_run_id: string;
  tenant_id: string;
  project_id: string;
  idempotency_key: string;
  request_fingerprint: string;
  mode: "fast_llm" | "hybrid_async";
  status: GateStatus;
  verdict: GateVerdict | null;
  source_ref: Record<string, unknown>;
  baseline_round_id: string | null;
  candidate_round_id: string | null;
  thresholds: Record<string, unknown>;
  metrics: Record<string, unknown> | null;
  failed_checks: unknown[];
  regressed_queries: unknown[];
  callback_url: string | null;
  error_code: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

interface RawGateRow {
  id: string;
  tenant_id: string;
  project_id: string;
  idempotency_key: string;
  request_fingerprint: string;
  mode: "fast_llm" | "hybrid_async";
  status: GateStatus;
  verdict: GateVerdict | null;
  source_ref: string;
  baseline_round_id: string | null;
  candidate_round_id: string | null;
  thresholds: string;
  metrics: string | null;
  failed_checks: string;
  regressed_queries: string;
  callback_url: string | null;
  error_code: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function serializeGateRow(row: RawGateRow): EvalGateRunRow {
  return {
    id: row.id,
    gate_run_id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    idempotency_key: row.idempotency_key,
    request_fingerprint: row.request_fingerprint,
    mode: row.mode,
    status: row.status,
    verdict: row.verdict,
    source_ref: parseJson<Record<string, unknown>>(row.source_ref, {}),
    baseline_round_id: row.baseline_round_id,
    candidate_round_id: row.candidate_round_id,
    thresholds: parseJson<Record<string, unknown>>(row.thresholds, {}),
    metrics: parseJson<Record<string, unknown> | null>(row.metrics, null),
    failed_checks: parseJson<unknown[]>(row.failed_checks, []),
    regressed_queries: parseJson<unknown[]>(row.regressed_queries, []),
    callback_url: row.callback_url,
    error_code: row.error_code,
    created_at: row.created_at,
    updated_at: row.updated_at,
    completed_at: row.completed_at,
  };
}

async function rawGateRow(
  db: PlatformDatabase,
  gateRunId: string,
): Promise<RawGateRow | null> {
  return (
    (await db.get<RawGateRow>(
      `SELECT id, tenant_id, project_id, idempotency_key, request_fingerprint, mode, status, verdict, source_ref, baseline_round_id, candidate_round_id, thresholds, metrics, failed_checks, regressed_queries, callback_url, error_code, created_at, updated_at, completed_at
       FROM eval_gate_runs WHERE id = ?`,
      [gateRunId],
    )) ?? null
  );
}

export async function getGateRun(
  db: PlatformDatabase,
  tenantId: string,
  gateRunId: string,
): Promise<EvalGateRunRow | null> {
  const row = await rawGateRow(db, gateRunId);
  if (!row || row.tenant_id !== tenantId) return null;
  return serializeGateRow(row);
}

export async function listGateRuns(
  db: PlatformDatabase,
  tenantId: string,
  projectId?: string,
): Promise<EvalGateRunRow[]> {
  if (projectId) {
    const rows = await db.all<RawGateRow>(
      `SELECT id, tenant_id, project_id, idempotency_key, request_fingerprint, mode, status, verdict, source_ref, baseline_round_id, candidate_round_id, thresholds, metrics, failed_checks, regressed_queries, callback_url, error_code, created_at, updated_at, completed_at
       FROM eval_gate_runs WHERE tenant_id = ? AND project_id = ?
       ORDER BY created_at DESC, id DESC`,
      [tenantId, projectId],
    );
    return rows.map(serializeGateRow);
  }
  const rows = await db.all<RawGateRow>(
    `SELECT id, tenant_id, project_id, idempotency_key, request_fingerprint, mode, status, verdict, source_ref, baseline_round_id, candidate_round_id, thresholds, metrics, failed_checks, regressed_queries, callback_url, error_code, created_at, updated_at, completed_at
     FROM eval_gate_runs WHERE tenant_id = ?
     ORDER BY created_at DESC, id DESC`,
    [tenantId],
  );
  return rows.map(serializeGateRow);
}

export type GateCreateResult =
  | {
      ok: true;
      created: boolean;
      gateRunId: string;
      status: GateStatus;
      verdict: GateVerdict | null;
      baselineRoundId: string | null;
      candidateRoundId: string | null;
    }
  | {
      ok: false;
      status: 400 | 404 | 409 | 422;
      error: string;
      detail?: string;
    };

async function resultFor(
  db: PlatformDatabase,
  gateRunId: string,
  created: boolean,
): Promise<GateCreateResult> {
  const gate = await rawGateRow(db, gateRunId);
  if (!gate) return { ok: false, status: 404, error: "not_found" };
  return {
    ok: true,
    created,
    gateRunId: gate.id,
    status: gate.status,
    verdict: gate.verdict,
    baselineRoundId: gate.baseline_round_id,
    candidateRoundId: gate.candidate_round_id,
  };
}

function roundConfig(
  gateRunId: string,
  gateQueries: GateQueryMeta[],
): Record<string, unknown> {
  return { gate_run_id: gateRunId, gate_queries: gateQueries };
}

async function createSyntheticRound(
  db: PlatformDatabase,
  input: {
    tenantId: string;
    projectId: string;
    gateRunId: string;
    name: string;
    status: "done" | "rating";
    mode: string;
    gateQueries: GateQueryMeta[];
    queries: GateCreateInput["queries"];
    side: "baseline_items" | "candidate_items";
  },
): Promise<EvalRoundDetail> {
  return createRound(db, input.tenantId, input.projectId, {
    name: input.name,
    status: input.status,
    mode: input.mode,
    config: roundConfig(input.gateRunId, input.gateQueries),
    queries: input.queries.map((query) => ({
      query: query.query,
      items: query[input.side].map((item) => ({
        item_id: item.product_id,
        title: item.title,
        category: item.category,
        image_url: item.image_url,
        price: item.price,
        attrs: item.attrs,
        rank: item.rank,
      })),
    })),
  });
}

async function gradeFastRound(
  db: PlatformDatabase,
  deps: GateDeps,
  input: {
    tenantId: string;
    projectId: string;
    projectLevels: number;
    symptomConfig: ReturnType<typeof parseSymptomTagsConfig>;
    project: EvalProject;
    round: EvalRoundDetail;
    gateQueries: GateCreateInput["queries"];
    now: Date;
  },
): Promise<void> {
  const nowIso = input.now.toISOString();
  const prompt = await resolveJudgePrompt(db, input.project, { preferLocked: true });
  for (let index = 0; index < input.round.queries.length; index += 1) {
    const detailQuery = input.round.queries[index]!;
    const queryInput = input.gateQueries[index]!;
    for (const item of detailQuery.items) {
      const gold = await db.get<{
        id: string;
        grade: number;
        symptom_tags: string;
      }>(
        `SELECT id, grade, symptom_tags FROM eval_gold_labels
         WHERE project_id = ? AND query_id = ? AND item_id = ? AND fingerprint = ? AND active = ?
         ORDER BY version DESC LIMIT 1`,
        [
          input.projectId,
          detailQuery.id,
          item.item_id,
          item.fingerprint,
          true,
        ],
      );
      if (gold) {
        await submitJudgment(db, {
          tenantId: input.tenantId,
          roundId: input.round.round.id,
          itemRowId: item.id,
          source: "reused",
          grade: gold.grade,
          reason: "gold_label_reuse",
          symptomTags: parseSymptomTagList(gold.symptom_tags),
          now: input.now,
        });
        continue;
      }
      if (!deps.llmClient) {
        throw new Error("llm_client_unavailable");
      }
      const annotation = await cascadeAnnotateItem(
        deps.llmClient,
        deps.cascadeSecondaryClient ?? null,
        {
          query: queryInput.query,
          item: {
            item_id: item.item_id,
            title: item.title,
            category: item.category,
            price: item.price,
          },
          levels: input.projectLevels,
          symptomTagsConfig: input.symptomConfig,
        },
        {
          confidenceThreshold: deps.confidenceThreshold ?? 0.8,
          symptomTagsConfig: input.symptomConfig,
          systemPrompt: prompt.systemPrompt,
        },
      );
      await submitJudgment(db, {
        tenantId: input.tenantId,
        roundId: input.round.round.id,
        itemRowId: item.id,
        source: "llm",
        grade: annotation.grade,
        reason: annotation.reason,
        confidence: annotation.confidence,
        symptomTags: annotation.symptom_tags,
        now: input.now,
      });
    }
  }
  await db.run(
    `UPDATE eval_rounds SET completed_at = ? WHERE id = ? AND tenant_id = ?`,
    [nowIso, input.round.round.id, input.tenantId],
  );
}

export async function createGateRun(
  db: PlatformDatabase,
  deps: GateDeps,
  scope: { tenantId: string; projectId: string },
  raw: unknown,
): Promise<GateCreateResult> {
  const validated = validateGateRequest(raw);
  if (!validated.ok) {
    return {
      ok: false,
      status: 400,
      error: validated.error,
      detail: validated.detail,
    };
  }
  const input = validated.input;
  const project = await getProject(db, scope.tenantId, scope.projectId);
  if (!project) return { ok: false, status: 404, error: "project_not_found" };
  const projectId = project.id;

  const existing = await db.get<{
    id: string;
    request_fingerprint: string;
  }>(
    `SELECT id, request_fingerprint FROM eval_gate_runs WHERE project_id = ? AND idempotency_key = ?`,
    [projectId, input.idempotency_key],
  );
  if (existing) {
    if (existing.request_fingerprint !== validated.fingerprint) {
      return { ok: false, status: 409, error: "idempotency_conflict" };
    }
    return resultFor(db, existing.id, false);
  }

  let baselineRoundId: string | null = null;
  if (input.baseline_round_id !== undefined) {
    const baselineRow = await db.get<{ id: string }>(
      `SELECT id FROM eval_rounds WHERE id = ? AND project_id = ? AND tenant_id = ?`,
      [input.baseline_round_id, projectId, scope.tenantId],
    );
    if (!baselineRow) return { ok: false, status: 404, error: "not_found" };
    baselineRoundId = baselineRow.id;
  }

  if (input.mode === "fast_llm") {
    const gatePrompt = await resolveJudgePrompt(db, project, { preferLocked: true });
    const calibrated = await findCalibratedLlm(
      db,
      projectId,
      deps.calibrationKappaThreshold ?? 0.6,
      gatePrompt.promptVersion,
    );
    if (!calibrated) {
      return { ok: false, status: 422, error: "llm_calibration_required" };
    }
    if (!deps.llmClient && !deps.encryptionKey) {
      return { ok: false, status: 422, error: "llm_not_configured" };
    }
  }

  // Resolve query_set_id when queries were omitted
  let resolvedQueries = input.queries.map((q) => ({ ...q }));
  if (resolvedQueries.length === 0 && input.query_set_id) {
    const qset = await db.get<{ id: string; project_id: string }>(
      "SELECT id, project_id FROM query_sets WHERE id = ? AND tenant_id = ?",
      [input.query_set_id, scope.tenantId],
    );
    if (!qset) return { ok: false, status: 404, error: "query_set_not_found" };
    if (qset.project_id !== projectId) {
      return { ok: false, status: 400, error: "cross_project_operation_forbidden" };
    }
    const qsItems = await db.all<{ query: string }>(
      `SELECT query FROM query_set_items WHERE tenant_id = ? AND query_set_id = ? ORDER BY created_at ASC, id ASC`,
      [scope.tenantId, qset.id],
    );
    if (qsItems.length === 0) {
      return { ok: false, status: 400, error: "invalid_request", detail: "query set is empty" };
    }
    resolvedQueries = qsItems.map((row) => ({
      query: row.query,
      role: "target" as const,
      baseline_items: [],
      candidate_items: [],
    }));
  }

  // Auto-replay live SERP when baseline_items or candidate_items are empty
  const needsReplay = resolvedQueries.some(
    (q) => q.baseline_items.length === 0 || q.candidate_items.length === 0,
  );
  if (needsReplay && (deps.gateReplayResolver || deps.adapterResolver)) {
    try {
      if (deps.gateReplayResolver) {
        const replayed = await deps.gateReplayResolver({
          tenantId: scope.tenantId,
          projectId,
          env: input.env ?? "primary",
          topK: input.top_k ?? 10,
          rulesetId: input.source_ref.ruleset_id,
          rulesetVersion: input.source_ref.ruleset_version,
          queries: resolvedQueries.map((q) => ({ query: q.query, role: q.role })),
        });
        const byQuery = new Map(replayed.map((r) => [r.query, r]));
        resolvedQueries = resolvedQueries.map((q) => {
          const hit = byQuery.get(q.query);
          if (!hit) return q;
          return {
            ...q,
            baseline_items: q.baseline_items.length > 0 ? q.baseline_items : hit.baseline_items,
            candidate_items: q.candidate_items.length > 0 ? q.candidate_items : hit.candidate_items,
          };
        });
      } else if (deps.adapterResolver) {
        const resolved = await deps.adapterResolver.resolve({
          tenantId: scope.tenantId,
          projectId,
          env: input.env ?? "primary",
        });
        const topK = input.top_k ?? 10;
        for (const q of resolvedQueries) {
          if (q.baseline_items.length === 0 || q.candidate_items.length === 0) {
            const res = await resolved.adapter.search({ query: q.query, top_k: topK });
            const mapped: GateItem[] = res.items.map((item, idx) => ({
              rank: typeof item.rank === "number" && item.rank >= 1 ? item.rank : idx + 1,
              product_id: item.item_id,
              title: item.title || item.item_id,
              category: item.category ?? null,
              image_url: item.image_url ?? null,
              price: item.price !== undefined && item.price !== null ? String(item.price) : null,
              attrs: item.attributes ? JSON.stringify(item.attributes) : null,
            }));
            if (q.baseline_items.length === 0) q.baseline_items = mapped;
            if (q.candidate_items.length === 0) q.candidate_items = mapped;
          }
        }
      }
    } catch {
      // Keep original empty items if replay fails so caller gets deterministic verdict/error
    }
  }

  let resolvedGateDeps: GateDeps = deps;
  if (input.mode === "fast_llm" && !deps.llmClient && deps.encryptionKey) {
    const resolved = await resolveEvalLlmClient(db, scope.tenantId, {
      encryptionKey: deps.encryptionKey,
    });
    resolvedGateDeps = { ...deps, llmClient: resolved.client };
  }

  const now = deps.now ? deps.now() : new Date();
  const nowIso = now.toISOString();
  const gateRunId = randomId("gate");
  try {
    await db.run(
      `INSERT INTO eval_gate_runs
        (id, tenant_id, project_id, idempotency_key, request_fingerprint, mode, status, verdict, source_ref, baseline_round_id, candidate_round_id, thresholds, metrics, failed_checks, regressed_queries, callback_url, error_code, created_at, updated_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        gateRunId,
        scope.tenantId,
        projectId,
        input.idempotency_key,
        validated.fingerprint,
        input.mode,
        "queued",
        null,
        JSON.stringify({
          ...input.source_ref,
          ...(input.query_set_id && !input.source_ref.query_set_id
            ? { query_set_id: input.query_set_id }
            : {}),
        }),
        baselineRoundId,
        null,
        JSON.stringify(input.thresholds),
        null,
        "[]",
        "[]",
        input.callback_url ?? null,
        null,
        nowIso,
        nowIso,
        null,
      ],
    );

    const queryIds: string[] = [];
    for (const query of resolvedQueries) {
      const row = await ensureQuery(db, {
        tenantId: scope.tenantId,
        projectId,
        text: query.query,
        now: nowIso,
      });
      queryIds.push(row.id);
    }
    const gateQueries: GateQueryMeta[] = resolvedQueries.map((query, index) => ({
      query_id: queryIds[index]!,
      query: query.query,
      role: query.role,
    }));

    if (input.mode === "fast_llm") {
      if (baselineRoundId === null) {
        const baselineDetail = await createSyntheticRound(db, {
          tenantId: scope.tenantId,
          projectId,
          gateRunId,
          name: `Gate ${gateRunId} baseline`,
          status: "done",
          mode: "llm_cascade",
          gateQueries,
          queries: resolvedQueries,
          side: "baseline_items",
        });
        baselineRoundId = baselineDetail.round.id;
      }
      const candidateDetail = await createSyntheticRound(db, {
        tenantId: scope.tenantId,
        projectId,
        gateRunId,
        name: `Gate ${gateRunId} candidate`,
        status: "done",
        mode: "llm_cascade",
        gateQueries,
        queries: resolvedQueries,
        side: "candidate_items",
      });
      const candidateRoundId = candidateDetail.round.id;

      await db.run(
        `UPDATE eval_gate_runs SET status = ?, baseline_round_id = ?, candidate_round_id = ?, updated_at = ? WHERE id = ?`,
        ["running", baselineRoundId, candidateRoundId, nowIso, gateRunId],
      );

      const symptomConfig = project.symptom_tags_config;
      const baselineForGrade = await createRoundFromExistingId(
        db,
        scope.tenantId,
        baselineRoundId,
      );
      await gradeFastRound(db, resolvedGateDeps, {
        tenantId: scope.tenantId,
        projectId,
        projectLevels: project.grading_levels,
        symptomConfig,
        project,
        round: baselineForGrade,
        gateQueries: resolvedQueries,
        now,
      });
      await gradeFastRound(db, resolvedGateDeps, {
        tenantId: scope.tenantId,
        projectId,
        projectLevels: project.grading_levels,
        symptomConfig,
        project,
        round: candidateDetail,
        gateQueries: resolvedQueries,
        now,
      });
      await maybeCompleteGateForRound(db, candidateRoundId, {
        bus: deps.bus,
        now: deps.now,
      });
      return resultFor(db, gateRunId, true);
    }

    // hybrid_async: create review rounds awaiting human judgments.
    if (baselineRoundId === null) {
      const baselineDetail = await createSyntheticRound(db, {
        tenantId: scope.tenantId,
        projectId,
        gateRunId,
        name: `Gate ${gateRunId} baseline`,
        status: "rating",
        mode: "human",
        gateQueries,
        queries: resolvedQueries,
        side: "baseline_items",
      });
      baselineRoundId = baselineDetail.round.id;
    }
    const candidateDetail = await createSyntheticRound(db, {
      tenantId: scope.tenantId,
      projectId,
      gateRunId,
      name: `Gate ${gateRunId} candidate`,
      status: "rating",
      mode: "human",
      gateQueries,
      queries: resolvedQueries,
      side: "candidate_items",
    });
    const candidateRoundId = candidateDetail.round.id;
    await db.run(
      `UPDATE eval_gate_runs SET status = ?, baseline_round_id = ?, candidate_round_id = ?, updated_at = ? WHERE id = ?`,
      ["running", baselineRoundId, candidateRoundId, nowIso, gateRunId],
    );
    return resultFor(db, gateRunId, true);
  } catch (error) {
    await db.run(
      `UPDATE eval_gate_runs SET status = ?, error_code = ?, updated_at = ? WHERE id = ?`,
      ["failed", "gate_setup_failed", new Date().toISOString(), gateRunId],
    );
    throw error;
  }
}

async function createRoundFromExistingId(
  db: PlatformDatabase,
  tenantId: string,
  roundId: string,
): Promise<EvalRoundDetail> {
  const round = await getRoundRow(db, tenantId, roundId);
  if (!round) throw new Error("round_not_found");
  const items = await db.all<{
    id: string;
    tenant_id: string;
    round_id: string;
    query_id: string;
    item_id: string;
    persona_id: string;
    title: string;
    category: string | null;
    image_url: string | null;
    price: string | null;
    attrs: string | null;
    rank: number;
    fingerprint: string;
    created_at: string;
  }>(
    `SELECT id, tenant_id, round_id, query_id, item_id, persona_id, title, category, image_url, price, attrs, rank, fingerprint, created_at
     FROM eval_items WHERE round_id = ? ORDER BY query_id ASC, rank ASC, id ASC`,
    [roundId],
  );
  let queryIds: string[] = [];
  try {
    const parsed = JSON.parse(round.config) as { query_ids?: unknown };
    if (Array.isArray(parsed.query_ids)) {
      queryIds = parsed.query_ids.filter(
        (id): id is string => typeof id === "string",
      );
    }
  } catch {
    // ignore
  }
  const queryRows = [];
  for (const queryId of queryIds) {
    const query = await db.get<{
      id: string;
      tenant_id: string;
      project_id: string;
      text: string;
      query_hash: string;
      category: string | null;
      daily_pv: number | null;
      created_at: string;
    }>(
      `SELECT id, tenant_id, project_id, text, query_hash, category, daily_pv, created_at FROM eval_queries WHERE id = ?`,
      [queryId],
    );
    if (query) {
      queryRows.push({
        ...query,
        items: items.filter((item) => item.query_id === queryId),
      });
    }
  }
  return { round, queries: queryRows, judgments: [] };
}
