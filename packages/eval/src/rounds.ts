import {
  ProjectAdapterError,
  randomId,
  type DomainEventBus,
  type PlatformDatabase,
  type ProjectAdapterResolver,
  type PublishEventResult,
} from "@verqua/platform";
import { sha256Hex } from "@verqua/shared";
import { EvalError } from "./errors.js";
import { createPersonaRound, type PersonaSerpExecutor } from "./persona-rounds.js";
import { listEvalPersonas, type EvalPersona } from "./personas.js";
import { computePersonalizationMetrics, type PersonalizationMetrics } from "./personalization-metrics.js";
import { summarizeAiAnswerRound } from "./ai-answer-eval.js";
import { productFingerprint, queryHash } from "./fingerprint.js";
import { findLowScoreQueries } from "./low-score.js";
import { getProject, type EvalProject } from "./projects.js";
import {
  filterLlmSymptomTags,
  parseSymptomTagList,
  parseSymptomTagsConfig,
  validateHumanSymptomTags,
} from "./symptom-tags.js";
import { maybeCompleteGateForRound } from "./gates/completion.js";

export type EvalRoundStatus = "draft" | "rating" | "arbitrating" | "done" | "collecting";
export type JudgmentSource = "human" | "arbitration" | "llm" | "reused" | "resample";

export interface EvalRoundRow {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  status: EvalRoundStatus;
  mode: string;
  source_mode?: string;
  eval_target?: string;
  connector_id?: string | null;
  config: string;
  created_at: string;
  completed_at: string | null;
}

export interface EvalQueryRow {
  id: string;
  tenant_id: string;
  project_id: string;
  text: string;
  query_hash: string;
  category: string | null;
  daily_pv: number | null;
  created_at: string;
}

export interface EvalItemRow {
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
}

export interface EvalJudgmentRow {
  id: string;
  tenant_id: string;
  round_id: string;
  query_id: string;
  item_row_id: string;
  source: JudgmentSource;
  grade: number;
  personalization_fit?: number | null;
  reason: string | null;
  confidence: number | null;
  symptom_tags: string;
  annotator_id: string | null;
  llm_config_id: string | null;
  created_at: string;
}

export interface EvalJudgment {
  id: string;
  tenant_id: string;
  round_id: string;
  query_id: string;
  item_row_id: string;
  source: JudgmentSource;
  grade: number;
  personalization_fit?: number | null;
  reason: string | null;
  confidence: number | null;
  symptom_tags: string[];
  annotator_id: string | null;
  llm_config_id: string | null;
  created_at: string;
}

export interface EvalRuleHit {
  rule_id: string;
  type: string;
  match_mode?: string;
  match_pattern?: string;
  priority?: number;
  scope?: "query" | "item";
  payload?: Record<string, unknown> | null;
  ruleset_id?: string | null;
  ruleset_version?: string | null;
  ruleset_name?: string | null;
}

export interface EvalExecutionSnapshot {
  source_mode: "connector" | "manual";
  connector_id?: string | null;
  connector_name?: string | null;
  env?: "primary" | "staging";
  top_k?: number;
  eval_mode: "single_target" | "compare_baseline" | "manual";
  query_set_id?: string | null;
  query_set_name?: string | null;
  pipeline?: {
    profile_id?: string | null;
    profile: string;
    name?: string | null;
    version: string;
    source: "override" | "live_active" | "system_preset";
  } | null;
  ruleset?: {
    ruleset_id?: string | null;
    name?: string | null;
    version: string;
    source: "override" | "live_active";
  } | null;
}

export interface EvalQueryTrace {
  query_id: string;
  query: string;
  effective_query: string;
  expanded_queries: string[];
  matched_rules: EvalRuleHit[];
}

export interface EvalMatchedRuleSummary {
  rule_id: string;
  type: string;
  match_mode?: string;
  match_pattern?: string;
  ruleset_id?: string | null;
  ruleset_version?: string | null;
  ruleset_name?: string | null;
  query_count: number;
  item_count: number;
  payload?: Record<string, unknown> | null;
}

export type EvalLiveTargetResolver = (input: {
  tenantId: string;
  projectId: string;
  env?: "primary" | "staging";
}) => Promise<{
  pipeline?: {
    profile_id?: string | null;
    profile: string;
    name?: string | null;
    version: string;
    is_system_preset?: boolean;
  } | null;
  ruleset?: {
    ruleset_id?: string | null;
    name?: string | null;
    version: string;
  } | null;
} | null>;

export interface EvalRoundDetail {
  round: EvalRoundRow;
  queries: Array<EvalQueryRow & { items: EvalItemRow[] }>;
  judgments: EvalJudgment[];
  failed_queries?: Array<{ query: string; error: string }>;
  connector?: { id: string; name: string; type: string };
  comparison?: EvalRoundComparison | null;
  execution_snapshot?: EvalExecutionSnapshot | null;
  query_traces?: Record<string, EvalQueryTrace>;
  matched_rules_summary?: EvalMatchedRuleSummary[];
  ai_answer_summary?: Awaited<ReturnType<typeof summarizeAiAnswerRound>> | null;
  eval_mode?: "query" | "persona";
  personas?: EvalPersona[];
  personalization_metrics?: PersonalizationMetrics;
}

export interface RoundInputItem {
  item_id: string;
  title: string;
  category?: string | null;
  image_url?: string | null;
  price?: string | number | null;
  attrs?: unknown;
  rank: number;
  score?: number | null;
  matched_rules?: EvalRuleHit[];
  personalization_meta?: Record<string, unknown>;
}

export interface RoundInputQuery {
  query: string;
  category?: string | null;
  daily_pv?: number | null;
  items?: RoundInputItem[];
}

export interface EvalComparisonPipelineTarget {
  profile: string;
  version: string;
  profile_id?: string;
}

export type EvalComparisonTarget =
  | {
      type: "ruleset";
      ruleset_id?: string;
      ruleset_version: string;
    }
  | ({
      type: "pipeline";
    } & EvalComparisonPipelineTarget)
  | {
      type: "combined";
      ruleset_id?: string;
      ruleset_version: string;
      pipeline: EvalComparisonPipelineTarget;
    };

export interface EvalComparisonReplayInput {
  tenantId: string;
  projectId: string;
  env: "primary" | "staging";
  topK: number;
  target: EvalComparisonTarget;
  queries: Array<{ query: string }>;
}

export interface EvalComparisonReplayItem {
  query: string;
  items: RoundInputItem[];
  effective_query?: string;
  expanded_queries?: string[];
  matched_rules?: EvalRuleHit[];
  resolved_pipeline?: EvalExecutionSnapshot["pipeline"];
  resolved_ruleset?: EvalExecutionSnapshot["ruleset"];
  error?: string;
}

export type EvalComparisonReplay = (
  input: EvalComparisonReplayInput,
) => Promise<EvalComparisonReplayItem[]>;

export interface EvalRoundComparison {
  target: EvalComparisonTarget;
  baseline_round_id: string;
  env: "primary" | "staging";
  top_k: number;
  role?: "candidate" | "baseline";
  candidate_round_id?: string;
  failed_queries?: Array<{ query: string; error: string }>;
}

export interface CreateRoundInput {
  name: string;
  mode?: string;
  source_mode?: "connector" | "manual";
  connector_id?: string | null;
  query_set_id?: string | null;
  reuse_gold_labels?: boolean;
  env?: "primary" | "staging";
  top_k?: number;
  execution_target?: EvalComparisonTarget | null;
  comparison_target?: EvalComparisonTarget | null;
  config?: Record<string, unknown>;
  status?: EvalRoundStatus;
  eval_mode?: "query" | "persona";
  persona_ids?: string[];
  queries: Array<RoundInputQuery | string>;
}

export interface EvalRoundSummaryRow extends EvalRoundRow {
  query_count: number;
  item_count: number;
  judged_count: number;
  is_gate_round: boolean;
  query_set_id: string | null;
  query_set_name: string | null;
}

export interface SubmitJudgmentInput {
  tenantId: string;
  roundId: string;
  itemRowId: string;
  grade: number;
  reason?: string | null;
  source?: JudgmentSource;
  symptomTags?: unknown;
  annotatorId?: string | null;
  confidence?: number | null;
  llmConfigId?: string | null;
  personalizationFit?: number | null;
  now?: Date;
}

export interface CompleteRoundDeps {
  bus?: DomainEventBus;
  now?: () => Date;
}

function safeJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function serializeJudgment(row: EvalJudgmentRow): EvalJudgment {
  return {
    ...row,
    symptom_tags: parseSymptomTagList(row.symptom_tags),
  };
}

export async function getRoundRow(
  db: PlatformDatabase,
  tenantId: string,
  roundId: string,
): Promise<EvalRoundRow | null> {
  return (
    (await db.get<EvalRoundRow>(
      `SELECT id, tenant_id, project_id, name, status, mode, source_mode, eval_target, connector_id, config, created_at, completed_at
       FROM eval_rounds WHERE id = ? AND tenant_id = ?`,
      [roundId, tenantId],
    )) ?? null
  );
}

export async function getRound(
  db: PlatformDatabase,
  tenantId: string,
  roundId: string,
): Promise<EvalRoundDetail | null> {
  const round = await getRoundRow(db, tenantId, roundId);
  if (!round) return null;
  const queries = await db.all<EvalQueryRow>(
    `SELECT id, tenant_id, project_id, text, query_hash, category, daily_pv, created_at
     FROM eval_queries WHERE project_id = ? ORDER BY created_at ASC, id ASC`,
    [round.project_id],
  );
  const items = await db.all<EvalItemRow>(
    `SELECT id, tenant_id, round_id, query_id, item_id, persona_id, title, category, image_url, price, attrs, rank, fingerprint, created_at
     FROM eval_items WHERE round_id = ? ORDER BY query_id ASC, rank ASC, id ASC`,
    [roundId],
  );
  const itemsByQuery = new Map<string, EvalItemRow[]>();
  for (const item of items) {
    const list = itemsByQuery.get(item.query_id) ?? [];
    list.push(item);
    itemsByQuery.set(item.query_id, list);
  }
  // Only queries with items in this round or queries explicitly tied to it
  // should surface. Use eval_items + gate query metadata to identify them.
  const queryIds = new Set(items.map((item) => item.query_id));
  try {
    const parsed = JSON.parse(round.config) as {
      gate_queries?: Array<{ query_id?: string }>;
      query_ids?: unknown;
    };
    if (Array.isArray(parsed.gate_queries)) {
      for (const entry of parsed.gate_queries) {
        if (typeof entry?.query_id === "string") queryIds.add(entry.query_id);
      }
    }
    if (Array.isArray(parsed.query_ids)) {
      for (const id of parsed.query_ids) {
        if (typeof id === "string") queryIds.add(id);
      }
    }
  } catch {
    // Ignore malformed legacy config.
  }
  const visibleQueries =
    round.config !== "{}" || queryIds.size > 0
      ? queries.filter((query) => queryIds.has(query.id))
      : queries;
  const judgments = await listRoundJudgments(db, tenantId, roundId);
  const parsedComparison = parseComparisonConfig(round.config);
  const comparison =
    parsedComparison &&
    parsedComparison.target &&
    typeof parsedComparison.target === "object" &&
    !Array.isArray(parsedComparison.target)
      ? (parsedComparison as unknown as EvalRoundComparison)
      : null;
  const executionSnapshot = parseExecutionSnapshot(round.config);
  const queryTraces = parseQueryTraces(round.config);
  const matchedRulesSummary = parseMatchedRulesSummary(round.config);
  const aiAnswerSummary =
    round.eval_target === "ai_answer"
      ? await summarizeAiAnswerRound(db, tenantId, roundId).catch(() => null)
      : null;
  const parsedRoundConfig = safeJsonObject(round.config);
  const isPersonaRound = parsedRoundConfig.eval_mode === "persona";
  const roundPersonas = isPersonaRound
    ? (await listEvalPersonas(db, tenantId, round.project_id).catch(() => [])).filter(
        (p) =>
          !Array.isArray(parsedRoundConfig.persona_ids) ||
          (parsedRoundConfig.persona_ids as unknown[]).includes(p.id),
      )
    : [];
  return {
    round,
    queries: visibleQueries.map((query) => ({
      ...query,
      items: itemsByQuery.get(query.id) ?? [],
    })),
    ...(isPersonaRound
      ? {
          eval_mode: "persona" as const,
          personas: roundPersonas,
          personalization_metrics: computePersonalizationMetrics({
            items,
            judgments,
            personas: roundPersonas,
          }),
        }
      : {}),
    judgments,
    ...(comparison ? { comparison } : {}),
    ...(aiAnswerSummary ? { ai_answer_summary: aiAnswerSummary } : {}),
    execution_snapshot: executionSnapshot,
    query_traces: queryTraces,
    matched_rules_summary: matchedRulesSummary,
  };
}

export async function listRoundJudgments(
  db: PlatformDatabase,
  tenantId: string,
  roundId: string,
): Promise<EvalJudgment[]> {
  const round = await getRoundRow(db, tenantId, roundId);
  if (!round) return [];
  const rows = await db.all<EvalJudgmentRow>(
    `SELECT id, tenant_id, round_id, query_id, item_row_id, source, grade, personalization_fit, reason, confidence, symptom_tags, annotator_id, llm_config_id, created_at
     FROM eval_judgments WHERE round_id = ? ORDER BY created_at ASC, id ASC`,
    [roundId],
  );
  return rows.map(serializeJudgment);
}

export async function ensureQuery(
  db: PlatformDatabase,
  input: {
    tenantId: string;
    projectId: string;
    text: string;
    category?: string | null;
    dailyPv?: number | null;
    now?: string;
  },
): Promise<EvalQueryRow> {
  const hash = queryHash(input.text);
  const existing = await db.get<EvalQueryRow>(
    `SELECT id, tenant_id, project_id, text, query_hash, category, daily_pv, created_at
     FROM eval_queries WHERE project_id = ? AND query_hash = ?`,
    [input.projectId, hash],
  );
  if (existing) return existing;
  const row: EvalQueryRow = {
    id: randomId("evq"),
    tenant_id: input.tenantId,
    project_id: input.projectId,
    text: input.text,
    query_hash: hash,
    category: input.category ?? null,
    daily_pv: input.dailyPv ?? null,
    created_at: input.now ?? new Date().toISOString(),
  };
  await db.run(
    `INSERT INTO eval_queries
      (id, tenant_id, project_id, text, query_hash, category, daily_pv, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.tenant_id,
      row.project_id,
      row.text,
      row.query_hash,
      row.category,
      row.daily_pv,
      row.created_at,
    ],
  );
  return row;
}

export async function insertRoundItems(
  db: PlatformDatabase,
  input: {
    tenantId: string;
    projectId: string;
    roundId: string;
    queryId: string;
    project: EvalProject;
    items: RoundInputItem[];
    personaId?: string;
    now?: string;
  },
): Promise<EvalItemRow[]> {
  const rows: EvalItemRow[] = [];
  for (const item of input.items) {
    if (
      typeof item.item_id !== "string" ||
      item.item_id.trim() === "" ||
      typeof item.title !== "string" ||
      item.title.trim() === "" ||
      !Number.isInteger(item.rank) ||
      item.rank < 1
    ) {
      throw new EvalError(400, "invalid_request", "items require item_id, title and rank");
    }
    const originalAttrs =
      item.attrs === undefined || item.attrs === null
        ? null
        : typeof item.attrs === "string"
          ? item.attrs
          : JSON.stringify(item.attrs);
    const price =
      item.price === undefined || item.price === null
        ? null
        : typeof item.price === "number"
          ? String(item.price)
          : item.price;
    // Always compute fingerprint on original clean attrs BEFORE attaching _eval_trace
    // so gold-label reuse across rounds is unaffected by rule trace metadata.
    const fingerprint = productFingerprint(input.project.fingerprint_fields, {
      title: item.title,
      category: item.category ?? null,
      image_url: item.image_url ?? null,
      price,
      attrs: originalAttrs,
      item_id: item.item_id,
    });
    const tracedAttrs = attachEvalTraceToAttrs(item.attrs, originalAttrs, item);
    const attrs =
      item.personalization_meta && Object.keys(item.personalization_meta).length > 0
        ? JSON.stringify({
            ...safeJsonObject(tracedAttrs),
            _personalization: item.personalization_meta,
          })
        : tracedAttrs;
    const row: EvalItemRow = {
      id: randomId("evi"),
      tenant_id: input.tenantId,
      round_id: input.roundId,
      query_id: input.queryId,
      item_id: item.item_id,
      persona_id: input.personaId ?? "",
      title: item.title,
      category: item.category ?? null,
      image_url: item.image_url ?? null,
      price,
      attrs,
      rank: item.rank,
      fingerprint,
      created_at: input.now ?? new Date().toISOString(),
    };
    await db.run(
      `INSERT INTO eval_items
        (id, tenant_id, round_id, query_id, item_id, persona_id, title, category, image_url, price, attrs, rank, fingerprint, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id,
        row.tenant_id,
        row.round_id,
        row.query_id,
        row.item_id,
        row.persona_id,
        row.title,
        row.category,
        row.image_url,
        row.price,
        row.attrs,
        row.rank,
        row.fingerprint,
        row.created_at,
      ],
    );
    rows.push(row);
  }
  return rows;
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const idx = nextIndex++;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx]!, idx);
    }
  });
  await Promise.all(workers);
  return results;
}

function parseRoundConfigObject(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  return null;
}

function parseComparisonConfig(raw: string | null | undefined): Record<string, unknown> | null {
  const parsed = parseRoundConfigObject(raw);
  if (!parsed) return null;
  const comparison = parsed.comparison;
  if (comparison && typeof comparison === "object" && !Array.isArray(comparison)) {
    return comparison as Record<string, unknown>;
  }
  return null;
}

function parseExecutionSnapshot(raw: string | null | undefined): EvalExecutionSnapshot | null {
  const parsed = parseRoundConfigObject(raw);
  if (!parsed) return null;
  const snap = parsed.execution_snapshot;
  if (snap && typeof snap === "object" && !Array.isArray(snap)) {
    return snap as EvalExecutionSnapshot;
  }
  return null;
}

function parseQueryTraces(raw: string | null | undefined): Record<string, EvalQueryTrace> {
  const parsed = parseRoundConfigObject(raw);
  if (!parsed) return {};
  const traces = parsed.query_traces;
  if (traces && typeof traces === "object" && !Array.isArray(traces)) {
    return traces as Record<string, EvalQueryTrace>;
  }
  return {};
}

function parseMatchedRulesSummary(raw: string | null | undefined): EvalMatchedRuleSummary[] {
  const parsed = parseRoundConfigObject(raw);
  if (!parsed) return [];
  const summary = parsed.matched_rules_summary;
  if (Array.isArray(summary)) {
    return summary as EvalMatchedRuleSummary[];
  }
  return [];
}

function attachEvalTraceToAttrs(
  rawAttrs: unknown,
  originalAttrsJson: string | null,
  item: RoundInputItem,
): string | null {
  const hasScore = typeof item.score === "number" && Number.isFinite(item.score);
  const hasRules = Array.isArray(item.matched_rules) && item.matched_rules.length > 0;
  if (!hasScore && !hasRules) return originalAttrsJson;
  const trace: { score?: number; matched_rules?: EvalRuleHit[] } = {};
  if (hasScore) trace.score = item.score!;
  if (hasRules) trace.matched_rules = item.matched_rules!;

  let base: unknown = rawAttrs;
  if (typeof rawAttrs === "string") {
    try {
      base = JSON.parse(rawAttrs) as unknown;
    } catch {
      base = rawAttrs;
    }
  }
  if (base && typeof base === "object" && !Array.isArray(base)) {
    return JSON.stringify({
      ...(base as Record<string, unknown>),
      _eval_trace: trace,
    });
  }
  if (base === undefined || base === null) {
    return JSON.stringify({ _eval_trace: trace });
  }
  return JSON.stringify({ value: base, _eval_trace: trace });
}

function buildMatchedRulesSummary(
  queries: Array<{ id: string; text: string; items: EvalItemRow[] }>,
  queryTraces: Record<string, EvalQueryTrace>,
): EvalMatchedRuleSummary[] {
  const map = new Map<
    string,
    {
      rule_id: string;
      type: string;
      match_mode?: string;
      match_pattern?: string;
      ruleset_id?: string | null;
      ruleset_version?: string | null;
      ruleset_name?: string | null;
      payload?: Record<string, unknown> | null;
      queryIds: Set<string>;
      itemIds: Set<string>;
    }
  >();

  const recordHit = (hit: EvalRuleHit, queryId: string, itemRowId?: string) => {
    if (!hit?.rule_id) return;
    let entry = map.get(hit.rule_id);
    if (!entry) {
      entry = {
        rule_id: hit.rule_id,
        type: hit.type,
        ...(hit.match_mode ? { match_mode: hit.match_mode } : {}),
        ...(hit.match_pattern ? { match_pattern: hit.match_pattern } : {}),
        ...(hit.ruleset_id !== undefined ? { ruleset_id: hit.ruleset_id } : {}),
        ...(hit.ruleset_version !== undefined ? { ruleset_version: hit.ruleset_version } : {}),
        ...(hit.ruleset_name !== undefined ? { ruleset_name: hit.ruleset_name } : {}),
        ...(hit.payload ? { payload: hit.payload } : {}),
        queryIds: new Set<string>(),
        itemIds: new Set<string>(),
      };
      map.set(hit.rule_id, entry);
    }
    entry.queryIds.add(queryId);
    if (itemRowId) entry.itemIds.add(itemRowId);
  };

  for (const query of queries) {
    const trace = queryTraces[query.id];
    if (trace && Array.isArray(trace.matched_rules)) {
      for (const hit of trace.matched_rules) {
        recordHit(hit, query.id);
      }
    }
    for (const item of query.items) {
      if (!item.attrs) continue;
      try {
        const parsed = JSON.parse(item.attrs) as {
          _eval_trace?: { matched_rules?: EvalRuleHit[] };
        };
        const hits = parsed?._eval_trace?.matched_rules;
        if (Array.isArray(hits)) {
          for (const hit of hits) recordHit(hit, query.id, item.id);
        }
      } catch {
        // ignore non-JSON attrs
      }
    }
  }

  return [...map.values()]
    .map((entry) => ({
      rule_id: entry.rule_id,
      type: entry.type,
      ...(entry.match_mode ? { match_mode: entry.match_mode } : {}),
      ...(entry.match_pattern ? { match_pattern: entry.match_pattern } : {}),
      ...(entry.ruleset_id !== undefined ? { ruleset_id: entry.ruleset_id } : {}),
      ...(entry.ruleset_version !== undefined ? { ruleset_version: entry.ruleset_version } : {}),
      ...(entry.ruleset_name !== undefined ? { ruleset_name: entry.ruleset_name } : {}),
      ...(entry.payload ? { payload: entry.payload } : {}),
      query_count: entry.queryIds.size,
      item_count: entry.itemIds.size,
    }))
    .sort((a, b) => b.query_count - a.query_count || b.item_count - a.item_count || a.rule_id.localeCompare(b.rule_id));
}

function normalizePipelineTarget(
  raw: unknown,
  fieldName: string,
): EvalComparisonPipelineTarget {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new EvalError(
      400,
      "invalid_request",
      `${fieldName}.pipeline requires profile and version`,
    );
  }
  const record = raw as Record<string, unknown>;
  if (
    typeof record.profile !== "string" ||
    record.profile.trim() === "" ||
    typeof record.version !== "string" ||
    record.version.trim() === ""
  ) {
    throw new EvalError(
      400,
      "invalid_request",
      `${fieldName}.pipeline requires profile and version`,
    );
  }
  return {
    profile: record.profile.trim(),
    version: record.version.trim(),
    ...(typeof record.profile_id === "string" && record.profile_id.trim() !== ""
      ? { profile_id: record.profile_id.trim() }
      : {}),
  };
}

function normalizeTarget(
  raw: unknown,
  fieldName = "comparison_target",
): EvalComparisonTarget | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new EvalError(400, "invalid_request", `${fieldName} must be an object`);
  }
  const record = raw as Record<string, unknown>;
  if (record.type === "ruleset") {
    if (
      typeof record.ruleset_version !== "string" ||
      record.ruleset_version.trim() === ""
    ) {
      throw new EvalError(
        400,
        "invalid_request",
        `${fieldName}.ruleset_version is required`,
      );
    }
    return {
      type: "ruleset",
      ruleset_version: record.ruleset_version.trim(),
      ...(typeof record.ruleset_id === "string" && record.ruleset_id.trim() !== ""
        ? { ruleset_id: record.ruleset_id.trim() }
        : {}),
    };
  }
  if (record.type === "pipeline") {
    return {
      type: "pipeline",
      ...normalizePipelineTarget(record, fieldName),
    };
  }
  if (record.type === "combined") {
    if (
      typeof record.ruleset_version !== "string" ||
      record.ruleset_version.trim() === ""
    ) {
      throw new EvalError(
        400,
        "invalid_request",
        `${fieldName}.ruleset_version is required`,
      );
    }
    return {
      type: "combined",
      ruleset_version: record.ruleset_version.trim(),
      ...(typeof record.ruleset_id === "string" && record.ruleset_id.trim() !== ""
        ? { ruleset_id: record.ruleset_id.trim() }
        : {}),
      pipeline: normalizePipelineTarget(record.pipeline, fieldName),
    };
  }
  throw new EvalError(
    400,
    "invalid_request",
    `${fieldName}.type must be ruleset, pipeline or combined`,
  );
}

export async function createRound(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  input: CreateRoundInput,
  deps: {
    adapterResolver?: ProjectAdapterResolver;
    comparisonReplay?: EvalComparisonReplay;
    liveTargetResolver?: EvalLiveTargetResolver;
    personaSerpExecutor?: PersonaSerpExecutor;
  } = {},
): Promise<
  EvalRoundDetail & {
    reuse_summary?: { reused: number; fresh: number };
    comparison?: { target: EvalComparisonTarget; baseline_round_id: string; env: "primary" | "staging"; top_k: number };
  }
> {
  const projectRow = await getProject(db, tenantId, projectId);
  if (!projectRow) throw new EvalError(404, "not_found");
  if (input.eval_mode === "persona" || input.config?.eval_mode === "persona") {
    const created = await createPersonaRound(db, tenantId, projectRow.id, input, {
      adapterResolver: deps.adapterResolver,
      ...(deps.personaSerpExecutor ? { personaSerpExecutor: deps.personaSerpExecutor } : {}),
      ensureQuery,
      insertRoundItems,
      submitJudgment,
    });
    const detail = await getRound(db, tenantId, created.roundId);
    if (!detail) throw new EvalError(500, "internal_error", "persona round detail missing");
    return detail as never;
  }
  if (typeof input.name !== "string" || input.name.trim() === "") {
    throw new EvalError(400, "invalid_request", "name is required");
  }
  if (!Array.isArray(input.queries)) {
    throw new EvalError(400, "invalid_request", "queries must be an array");
  }
  const sourceMode = input.source_mode === "connector" ? "connector" : "manual";
  const executionTarget = normalizeTarget(input.execution_target, "execution_target");
  const comparisonTarget = normalizeTarget(input.comparison_target, "comparison_target");
  if (executionTarget && comparisonTarget) {
    throw new EvalError(
      400,
      "invalid_request",
      "execution_target and comparison_target are mutually exclusive",
    );
  }
  if (executionTarget && sourceMode !== "connector") {
    throw new EvalError(
      400,
      "invalid_request",
      "execution_target requires connector source mode",
    );
  }
  if (comparisonTarget && sourceMode !== "connector") {
    throw new EvalError(
      400,
      "invalid_request",
      "comparison_target requires connector source mode",
    );
  }
  let querySetId: string | null = null;
  let querySetName: string | null = null;
  let rawQueries: Array<RoundInputQuery | string> = input.queries;

  if (typeof input.query_set_id === "string" && input.query_set_id.trim() !== "") {
    const qset = await db.get<{ id: string; project_id: string; name: string }>(
      "SELECT id, project_id, name FROM query_sets WHERE id = ? AND tenant_id = ?",
      [input.query_set_id.trim(), tenantId],
    );
    if (!qset) throw new EvalError(404, "query_set_not_found");
    if (qset.project_id !== projectRow.id) {
      throw new EvalError(
        400,
        "cross_project_operation_forbidden",
        "query set belongs to another project",
      );
    }
    querySetId = qset.id;
    querySetName = qset.name;
    if (rawQueries.length === 0) {
      const qsItems = await db.all<{ query: string; category: string | null; daily_pv: number | null }>(
        `SELECT query, category, daily_pv FROM query_set_items
         WHERE tenant_id = ? AND query_set_id = ? ORDER BY created_at ASC, id ASC`,
        [tenantId, qset.id],
      );
      rawQueries = qsItems.map((row) => ({
        query: row.query,
        ...(row.category ? { category: row.category } : {}),
        ...(row.daily_pv !== null ? { daily_pv: Number(row.daily_pv) } : {}),
      }));
    }
  }

  const normalizedQueries: RoundInputQuery[] = rawQueries.map((entry) => {
    if (typeof entry === "string") return { query: entry };
    return { ...entry };
  });
  for (const queryInput of normalizedQueries) {
    if (typeof queryInput.query !== "string" || queryInput.query.trim() === "") {
      throw new EvalError(400, "invalid_request", "query text is required");
    }
  }

  let resolvedConnector: { id: string; name: string; type: string } | undefined;
  const failedQueries: Array<{ query: string; error: string }> = [];
  const topK = Math.min(Math.max(Number.isInteger(input.top_k) ? input.top_k! : 10, 1), 50);
  const comparisonEnv = input.env ?? "primary";
  const replayTraceByQuery = new Map<
    string,
    {
      effective_query: string;
      expanded_queries: string[];
      matched_rules: EvalRuleHit[];
    }
  >();
  let resolvedPipelineMeta: EvalExecutionSnapshot["pipeline"] = null;
  let resolvedRulesetMeta: EvalExecutionSnapshot["ruleset"] = null;

  if (sourceMode === "connector") {
    if (!deps.adapterResolver) {
      throw new EvalError(
        422,
        "project_connector_not_configured",
        "adapter resolver is not configured",
      );
    }
    let resolved;
    try {
      resolved = await deps.adapterResolver.resolve({
        tenantId,
        projectId: projectRow.id,
        ...(input.env ? { env: input.env } : {}),
        ...(input.connector_id ? { connectorId: input.connector_id } : {}),
      });
    } catch (error) {
      if (error instanceof ProjectAdapterError) {
        throw new EvalError(error.status, error.code, error.message);
      }
      throw error;
    }
    resolvedConnector = resolved.connector;

    // In single-target override mode, skip redundant baseline adapter.search calls.
    if (!executionTarget) {
      await runWithConcurrency(normalizedQueries, 5, async (queryInput) => {
        try {
          const res = await resolved.adapter.search({
            query: queryInput.query.trim(),
            top_k: topK,
          });
          queryInput.items = res.items.map((item, idx) => ({
            item_id: item.item_id,
            title: item.title && item.title.trim() !== "" ? item.title : item.item_id,
            category: item.category ?? null,
            image_url: item.image_url ?? null,
            price: item.price ?? null,
            attrs: item.attributes ?? null,
            score: typeof item.score === "number" ? item.score : null,
            rank: typeof item.rank === "number" && Number.isInteger(item.rank) && item.rank >= 1 ? item.rank : idx + 1,
          }));
        } catch (error) {
          failedQueries.push({
            query: queryInput.query,
            error: error instanceof Error ? error.message : String(error),
          });
          queryInput.items = [];
        }
      });
    }
  }

  const baselineItemsByQuery = normalizedQueries.map((queryInput) => ({
    query: queryInput.query.trim(),
    items: (queryInput.items ?? []).map((item) => ({ ...item })),
  }));
  const comparisonFailedQueries: Array<{ query: string; error: string }> = [];
  const replayTarget = executionTarget ?? comparisonTarget;
  if (replayTarget) {
    if (!deps.comparisonReplay) {
      throw new EvalError(422, "comparison_unavailable");
    }
    const replayed = await deps.comparisonReplay({
      tenantId,
      projectId: projectRow.id,
      env: comparisonEnv,
      topK,
      target: replayTarget,
      queries: normalizedQueries.map((q) => ({ query: q.query.trim() })),
    });
    const byQuery = new Map(replayed.map((entry) => [entry.query.trim(), entry]));
    for (let index = 0; index < normalizedQueries.length; index += 1) {
      const queryInput = normalizedQueries[index]!;
      const queryText = queryInput.query.trim();
      const hit = byQuery.get(queryText);
      const baseline = baselineItemsByQuery[index]!.items;
      if (hit) {
        if (!resolvedPipelineMeta && hit.resolved_pipeline) {
          resolvedPipelineMeta = hit.resolved_pipeline;
        }
        if (!resolvedRulesetMeta && hit.resolved_ruleset) {
          resolvedRulesetMeta = hit.resolved_ruleset;
        }
      }
      if (hit && !hit.error) {
        queryInput.items = hit.items;
        replayTraceByQuery.set(queryText, {
          effective_query: hit.effective_query ?? queryText,
          expanded_queries: Array.isArray(hit.expanded_queries) ? hit.expanded_queries : [],
          matched_rules: Array.isArray(hit.matched_rules) ? hit.matched_rules : [],
        });
      } else {
        const message = hit?.error ?? "comparison_replay_failed";
        if (executionTarget) {
          failedQueries.push({ query: queryText, error: message });
          queryInput.items = [];
        } else {
          comparisonFailedQueries.push({ query: queryText, error: message });
          queryInput.items = baseline;
        }
      }
    }
  }

  let liveMeta: Awaited<ReturnType<EvalLiveTargetResolver>> = null;
  if (sourceMode === "connector" && deps.liveTargetResolver) {
    try {
      liveMeta = await deps.liveTargetResolver({
        tenantId,
        projectId: projectRow.id,
        env: comparisonEnv,
      });
    } catch {
      liveMeta = null;
    }
  }

  const livePipelineSnapshot: EvalExecutionSnapshot["pipeline"] = liveMeta?.pipeline
    ? {
        profile_id: liveMeta.pipeline.profile_id ?? null,
        profile: liveMeta.pipeline.profile,
        name: liveMeta.pipeline.name ?? null,
        version: liveMeta.pipeline.version,
        source: liveMeta.pipeline.is_system_preset ? "system_preset" : "live_active",
      }
    : null;
  const liveRulesetSnapshot: EvalExecutionSnapshot["ruleset"] = liveMeta?.ruleset
    ? {
        ruleset_id: liveMeta.ruleset.ruleset_id ?? null,
        name: liveMeta.ruleset.name ?? null,
        version: liveMeta.ruleset.version,
        source: "live_active",
      }
    : null;

  const executionSnapshot: EvalExecutionSnapshot =
    sourceMode === "manual"
      ? {
          source_mode: "manual",
          eval_mode: "manual",
          ...(querySetId ? { query_set_id: querySetId, query_set_name: querySetName } : {}),
        }
      : {
          source_mode: "connector",
          connector_id: resolvedConnector?.id ?? null,
          connector_name: resolvedConnector?.name ?? null,
          env: comparisonEnv,
          top_k: topK,
          eval_mode: comparisonTarget ? "compare_baseline" : "single_target",
          ...(querySetId ? { query_set_id: querySetId, query_set_name: querySetName } : {}),
          pipeline: resolvedPipelineMeta ?? livePipelineSnapshot,
          ruleset: resolvedRulesetMeta ?? liveRulesetSnapshot,
        };

  const baselineExecutionSnapshot: EvalExecutionSnapshot | null = comparisonTarget
    ? {
        source_mode: "connector",
        connector_id: resolvedConnector?.id ?? null,
        connector_name: resolvedConnector?.name ?? null,
        env: comparisonEnv,
        top_k: topK,
        eval_mode: "single_target",
        ...(querySetId ? { query_set_id: querySetId, query_set_name: querySetName } : {}),
        pipeline: livePipelineSnapshot,
        ruleset: liveRulesetSnapshot,
      }
    : null;

  const now = new Date().toISOString();
  const comparisonCandidate = comparisonTarget
    ? {
        target: comparisonTarget,
        baseline_round_id: "",
        env: comparisonEnv,
        top_k: topK,
      }
    : null;
  const round: EvalRoundRow = {
    id: randomId("evr"),
    tenant_id: tenantId,
    project_id: projectRow.id,
    name: input.name.trim(),
    status: input.status ?? "draft",
    mode: input.mode ?? "human",
    source_mode: sourceMode,
    connector_id: resolvedConnector?.id ?? null,
    config: JSON.stringify(input.config ?? {}),
    created_at: now,
    completed_at: null,
  };
  const baselineRoundId = comparisonTarget ? randomId("evr") : null;
  if (comparisonTarget && comparisonCandidate) {
    comparisonCandidate.baseline_round_id = baselineRoundId!;
  }
  const baselineRound: EvalRoundRow | null =
    comparisonTarget && baselineRoundId
      ? {
          id: baselineRoundId,
          tenant_id: tenantId,
          project_id: projectRow.id,
          name: `${input.name.trim()} · baseline`,
          status: input.status ?? "draft",
          mode: input.mode ?? "human",
          source_mode: sourceMode,
          connector_id: resolvedConnector?.id ?? null,
          config: JSON.stringify({
            ...(input.config ?? {}),
            comparison: {
              role: "baseline",
              target: comparisonTarget,
              candidate_round_id: round.id,
              env: comparisonEnv,
              top_k: topK,
            },
            hidden_from_list: true,
          }),
          created_at: now,
          completed_at: null,
        }
      : null;
  if (baselineRound) {
    await db.run(
      `INSERT INTO eval_rounds
        (id, tenant_id, project_id, name, status, mode, source_mode, connector_id, config, created_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        baselineRound.id,
        baselineRound.tenant_id,
        baselineRound.project_id,
        baselineRound.name,
        baselineRound.status,
        baselineRound.mode,
        baselineRound.source_mode,
        baselineRound.connector_id,
        baselineRound.config,
        baselineRound.created_at,
        baselineRound.completed_at,
      ],
    );
  }
  await db.run(
    `INSERT INTO eval_rounds
      (id, tenant_id, project_id, name, status, mode, source_mode, connector_id, config, created_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      round.id,
      round.tenant_id,
      round.project_id,
      round.name,
      round.status,
      round.mode,
      round.source_mode,
      round.connector_id,
      round.config,
      round.created_at,
      round.completed_at,
    ],
  );
  const project = projectRow;
  const queries: Array<EvalQueryRow & { items: EvalItemRow[] }> = [];
  const reusedJudgments: EvalJudgment[] = [];
  let reusedCount = 0;
  let freshCount = 0;
  const reuseGold = input.reuse_gold_labels === true;

  for (const queryInput of normalizedQueries) {
    const queryRow = await ensureQuery(db, {
      tenantId,
      projectId: projectRow.id,
      text: queryInput.query,
      category: queryInput.category ?? null,
      dailyPv: queryInput.daily_pv ?? null,
      now,
    });
    const items = await insertRoundItems(db, {
      tenantId,
      projectId: projectRow.id,
      roundId: round.id,
      queryId: queryRow.id,
      project,
      items: queryInput.items ?? [],
      now,
    });
    if (baselineRound) {
      const baselineEntry = baselineItemsByQuery.find(
        (entry) => entry.query === queryInput.query.trim(),
      );
      await insertRoundItems(db, {
        tenantId,
        projectId: projectRow.id,
        roundId: baselineRound.id,
        queryId: queryRow.id,
        project,
        items: baselineEntry?.items ?? [],
        now,
      });
    }
    if (reuseGold) {
      for (const item of items) {
        const gold = await db.get<{
          grade: number;
          symptom_tags: string;
          version: number;
        }>(
          `SELECT grade, symptom_tags, version FROM eval_gold_labels
           WHERE project_id = ? AND query_id = ? AND item_id = ? AND fingerprint = ? AND active = ?
           ORDER BY version DESC LIMIT 1`,
          [projectRow.id, queryRow.id, item.item_id, item.fingerprint, true],
        );
        if (gold) {
          const j = await submitJudgment(db, {
            tenantId,
            roundId: round.id,
            itemRowId: item.id,
            source: "reused",
            grade: Number(gold.grade),
            reason: `复用自第 ${gold.version} 版标签`,
            symptomTags: parseSymptomTagList(gold.symptom_tags),
          });
          reusedJudgments.push(j);
          reusedCount += 1;
        } else {
          freshCount += 1;
        }
      }
    }
    queries.push({ ...queryRow, items });
  }
  const queryIds = queries.map((query) => query.id);
  const queryTraces: Record<string, EvalQueryTrace> = {};
  for (const query of queries) {
    const trace = replayTraceByQuery.get(query.text.trim());
    if (trace) {
      queryTraces[query.id] = {
        query_id: query.id,
        query: query.text,
        effective_query: trace.effective_query,
        expanded_queries: trace.expanded_queries,
        matched_rules: trace.matched_rules,
      };
    }
  }
  const matchedRulesSummary = buildMatchedRulesSummary(queries, queryTraces);
  const storedConfig: Record<string, unknown> = {
    ...(input.config ?? {}),
    ...(querySetId ? { query_set_id: querySetId, query_set_name: querySetName } : {}),
    ...(reuseGold ? { reuse_summary: { reused: reusedCount, fresh: freshCount } } : {}),
    execution_snapshot: executionSnapshot,
    ...(Object.keys(queryTraces).length > 0 ? { query_traces: queryTraces } : {}),
    ...(matchedRulesSummary.length > 0 ? { matched_rules_summary: matchedRulesSummary } : {}),
    ...(comparisonCandidate
      ? {
          comparison: {
            role: "candidate",
            ...comparisonCandidate,
            ...(comparisonFailedQueries.length > 0
              ? { failed_queries: comparisonFailedQueries }
              : {}),
          },
        }
      : {}),
    query_ids: queryIds,
  };
  round.config = JSON.stringify(storedConfig);
  await db.run(`UPDATE eval_rounds SET config = ? WHERE id = ? AND tenant_id = ?`, [
    round.config,
    round.id,
    tenantId,
  ]);
  if (baselineRound) {
    let baselineConfig: Record<string, unknown> = {};
    try {
      const parsedBaseline = JSON.parse(baselineRound.config) as unknown;
      if (parsedBaseline && typeof parsedBaseline === "object" && !Array.isArray(parsedBaseline)) {
        baselineConfig = parsedBaseline as Record<string, unknown>;
      }
    } catch {
      baselineConfig = {};
    }
    baselineConfig.query_ids = queryIds;
    if (baselineExecutionSnapshot) {
      baselineConfig.execution_snapshot = baselineExecutionSnapshot;
    }
    baselineRound.config = JSON.stringify(baselineConfig);
    await db.run(`UPDATE eval_rounds SET config = ? WHERE id = ? AND tenant_id = ?`, [
      baselineRound.config,
      baselineRound.id,
      tenantId,
    ]);
  }
  return {
    round,
    queries,
    judgments: reusedJudgments,
    ...(reuseGold ? { reuse_summary: { reused: reusedCount, fresh: freshCount } } : {}),
    ...(sourceMode === "connector" ? { failed_queries: failedQueries } : {}),
    ...(resolvedConnector ? { connector: resolvedConnector } : {}),
    execution_snapshot: executionSnapshot,
    query_traces: queryTraces,
    matched_rules_summary: matchedRulesSummary,
    ...(comparisonCandidate
      ? {
          comparison: {
            target: comparisonTarget!,
            baseline_round_id: comparisonCandidate.baseline_round_id,
            env: comparisonEnv,
            top_k: topK,
          },
        }
      : {}),
  };
}

export async function submitJudgment(
  db: PlatformDatabase,
  input: SubmitJudgmentInput,
): Promise<EvalJudgment> {
  const round = await getRoundRow(db, input.tenantId, input.roundId);
  if (!round) throw new EvalError(404, "not_found");
  const projectRow = await getProject(db, input.tenantId, round.project_id);
  if (!projectRow) throw new EvalError(404, "not_found");
  const item = await db.get<EvalItemRow>(
    `SELECT id, tenant_id, round_id, query_id, item_id, title, category, image_url, price, attrs, rank, fingerprint, created_at
     FROM eval_items WHERE id = ? AND round_id = ?`,
    [input.itemRowId, input.roundId],
  );
  if (!item) throw new EvalError(404, "not_found");

  if (
    typeof input.grade !== "number" ||
    !Number.isInteger(input.grade) ||
    input.grade < 0 ||
    input.grade >= projectRow.grading_levels
  ) {
    throw new EvalError(400, "invalid_grade");
  }
  const source = input.source ?? "human";
  if (!["human", "arbitration", "llm", "reused", "resample"].includes(source)) {
    throw new EvalError(400, "invalid_request", "invalid judgment source");
  }
  const reason =
    typeof input.reason === "string" && input.reason.trim() !== ""
      ? input.reason.trim()
      : null;
  if (source !== "llm" && source !== "reused" && input.grade < 2 && reason === null) {
    throw new EvalError(400, "reason_required");
  }

  const tagConfig = parseSymptomTagsConfig(projectRow.symptom_tags_config);
  let tags: string[];
  if (source === "llm" || source === "reused") {
    tags = filterLlmSymptomTags(tagConfig, input.symptomTags).tags;
  } else {
    const validated = validateHumanSymptomTags(tagConfig, input.symptomTags, input.grade);
    if (!validated.ok) throw new EvalError(400, validated.error);
    tags = validated.tags;
  }

  if (
    input.personalizationFit !== undefined &&
    input.personalizationFit !== null &&
    (typeof input.personalizationFit !== "number" ||
      !Number.isInteger(input.personalizationFit) ||
      input.personalizationFit < 0 ||
      input.personalizationFit > 2)
  ) {
    throw new EvalError(400, "invalid_personalization_fit", "personalization_fit must be an integer between 0 and 2");
  }

  const row: EvalJudgmentRow = {
    id: randomId("evj"),
    tenant_id: input.tenantId,
    round_id: input.roundId,
    query_id: item.query_id,
    item_row_id: item.id,
    source,
    grade: input.grade,
    personalization_fit: input.personalizationFit ?? null,
    reason,
    confidence: input.confidence ?? null,
    symptom_tags: JSON.stringify(tags),
    annotator_id: input.annotatorId ?? null,
    llm_config_id: input.llmConfigId ?? null,
    created_at: (input.now ?? new Date()).toISOString(),
  };
  await db.run(
    `INSERT INTO eval_judgments
      (id, tenant_id, round_id, query_id, item_row_id, source, grade, personalization_fit, reason, confidence, symptom_tags, annotator_id, llm_config_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.tenant_id,
      row.round_id,
      row.query_id,
      row.item_row_id,
      row.source,
      row.grade,
      row.personalization_fit ?? null,
      row.reason,
      row.confidence,
      row.symptom_tags,
      row.annotator_id,
      row.llm_config_id,
      row.created_at,
    ],
  );
  return serializeJudgment(row);
}

export async function arbitrateItem(
  db: PlatformDatabase,
  input: Omit<SubmitJudgmentInput, "source"> & { arbitratorId?: string },
): Promise<EvalJudgment> {
  return submitJudgment(db, {
    ...input,
    source: "arbitration",
    annotatorId: input.annotatorId ?? input.arbitratorId ?? null,
  });
}

export interface ItemResolution {
  status: "no_votes" | "needs_arbitration" | "agreed" | "arbitrated";
  grade: number | null;
  source: JudgmentSource | null;
  judgments: EvalJudgment[];
}

/**
 * Blind vote resolution for one item: arbitration overrules, two agreeing
 * human votes settle, and disagreement requires blind arbitration.
 */
export async function resolveItemVotes(
  db: PlatformDatabase,
  roundId: string,
  itemRowId: string,
): Promise<ItemResolution> {
  const rows = await db.all<EvalJudgmentRow>(
    `SELECT id, tenant_id, round_id, query_id, item_row_id, source, grade, personalization_fit, reason, confidence, symptom_tags, annotator_id, llm_config_id, created_at
     FROM eval_judgments WHERE round_id = ? AND item_row_id = ? ORDER BY created_at ASC, id ASC`,
    [roundId, itemRowId],
  );
  const judgments = rows.map(serializeJudgment);
  if (judgments.length === 0) {
    return { status: "no_votes", grade: null, source: null, judgments };
  }
  const arbitration = judgments.filter((judgment) => judgment.source === "arbitration");
  if (arbitration.length > 0) {
    const latest = arbitration[arbitration.length - 1]!;
    return { status: "arbitrated", grade: latest.grade, source: latest.source, judgments };
  }
  const humans = judgments.filter(
    (judgment) => judgment.source === "human" || judgment.source === "reused",
  );
  if (humans.length >= 2) {
    const latestTwo = humans.slice(-2);
    if (latestTwo[0]!.grade === latestTwo[1]!.grade) {
      return {
        status: "agreed",
        grade: latestTwo[1]!.grade,
        source: latestTwo[1]!.source,
        judgments,
      };
    }
    return { status: "needs_arbitration", grade: null, source: null, judgments };
  }
  const llm = judgments.filter((judgment) => judgment.source === "llm");
  if (humans.length === 1) {
    const latest = humans[humans.length - 1]!;
    return { status: "agreed", grade: latest.grade, source: latest.source, judgments };
  }
  if (llm.length > 0) {
    const latest = llm[llm.length - 1]!;
    return { status: "agreed", grade: latest.grade, source: latest.source, judgments };
  }
  return { status: "no_votes", grade: null, source: null, judgments };
}

/** Deterministic QC sampling over eval item row ids using the project ratio. */
export function selectQcItemIds(itemRowIds: string[], qcRatio: number): string[] {
  if (qcRatio <= 0) return [];
  if (qcRatio >= 1) return [...itemRowIds];
  const threshold = Math.floor(qcRatio * 10_000);
  return itemRowIds.filter((id) => {
    const digest = sha256Hex(id);
    const bucket = Number.parseInt(digest.slice(0, 8), 16) % 10_000;
    return bucket < threshold;
  });
}

export interface UpsertGoldLabelInput {
  tenantId: string;
  projectId: string;
  queryId: string;
  itemId: string;
  grade: number;
  fingerprint: string | null;
  symptomTags: string[];
  source: string;
  isStandard?: boolean;
  title?: string | null;
  category?: string | null;
  imageUrl?: string | null;
  price?: string | null;
  attrs?: string | null;
  rationale?: string | null;
  now?: string;
}

export async function upsertGoldLabel(
  db: PlatformDatabase,
  input: UpsertGoldLabelInput,
): Promise<void> {
  const now = input.now ?? new Date().toISOString();
  const existing = await db.get<{
    id: string;
    version: number;
    grade: number;
    symptom_tags: string;
    fingerprint: string | null;
    is_standard: number | boolean;
    title: string | null;
    category: string | null;
    image_url: string | null;
    price: string | null;
    attrs: string | null;
    rationale: string | null;
    use_count: number;
  }>(
    `SELECT id, version, grade, symptom_tags, fingerprint, is_standard, title, category, image_url, price, attrs, rationale, use_count
     FROM eval_gold_labels
     WHERE project_id = ? AND query_id = ? AND item_id = ? AND active = ?
     ORDER BY version DESC LIMIT 1`,
    [input.projectId, input.queryId, input.itemId, true],
  );
  // Scheme A: never demote an existing curated standard question when a round completes.
  const effectiveIsStandard =
    input.isStandard === true || (existing ? Boolean(existing.is_standard) : false);
  const title = input.title ?? existing?.title ?? null;
  const category = input.category ?? existing?.category ?? null;
  const imageUrl = input.imageUrl ?? existing?.image_url ?? null;
  const price = input.price ?? existing?.price ?? null;
  const attrs = input.attrs ?? existing?.attrs ?? null;
  const rationale = input.rationale ?? existing?.rationale ?? null;
  const useCount = existing ? Number(existing.use_count ?? 0) : 0;

  if (
    existing &&
    existing.grade === input.grade &&
    existing.fingerprint === input.fingerprint &&
    existing.symptom_tags === JSON.stringify(input.symptomTags) &&
    Boolean(existing.is_standard) === effectiveIsStandard &&
    existing.title === title &&
    existing.rationale === rationale
  ) {
    return;
  }
  if (existing) {
    await db.run(
      `UPDATE eval_gold_labels SET active = ?, updated_at = ? WHERE id = ?`,
      [false, now, existing.id],
    );
  }
  const nextVersion = existing ? existing.version + 1 : 1;
  await db.run(
    `INSERT INTO eval_gold_labels
      (id, tenant_id, project_id, query_id, item_id, grade, fingerprint, symptom_tags, source, is_standard, title, category, image_url, price, attrs, rationale, use_count, version, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      randomId("evg"),
      input.tenantId,
      input.projectId,
      input.queryId,
      input.itemId,
      input.grade,
      input.fingerprint,
      JSON.stringify(input.symptomTags),
      input.source,
      effectiveIsStandard,
      title,
      category,
      imageUrl,
      price,
      attrs,
      rationale,
      useCount,
      nextVersion,
      true,
      now,
      now,
    ],
  );
}

export async function startRound(
  db: PlatformDatabase,
  tenantId: string,
  roundId: string,
): Promise<EvalRoundRow> {
  const round = await getRoundRow(db, tenantId, roundId);
  if (!round) throw new EvalError(404, "not_found");
  if (round.status === "draft") {
    await db.run(
      "UPDATE eval_rounds SET status = ? WHERE id = ? AND tenant_id = ?",
      ["rating", roundId, tenantId],
    );
    return { ...round, status: "rating" };
  }
  return round;
}

export async function enrichRoundRows(
  db: PlatformDatabase,
  rows: EvalRoundRow[],
): Promise<EvalRoundSummaryRow[]> {
  const out: EvalRoundSummaryRow[] = [];
  for (const row of rows) {
    const isAiAnswer = row.eval_target === "ai_answer";
    const counts = isAiAnswer
      ? await db
          .get<{ item_count: number | string; query_count: number | string }>(
            `SELECT COUNT(*) AS item_count, COUNT(DISTINCT query_id) AS query_count
             FROM eval_ai_answer_items WHERE round_id = ?`,
            [row.id],
          )
          .catch(() => undefined)
      : await db.get<{ item_count: number | string; query_count: number | string }>(
          `SELECT COUNT(*) AS item_count, COUNT(DISTINCT query_id) AS query_count
           FROM eval_items WHERE round_id = ?`,
          [row.id],
        );
    const judged = isAiAnswer
      ? await db
          .get<{ judged_count: number | string }>(
            `SELECT COUNT(DISTINCT answer_item_id) AS judged_count
             FROM eval_ai_answer_scores WHERE round_id = ?`,
            [row.id],
          )
          .catch(() => undefined)
      : await db.get<{ judged_count: number | string }>(
          `SELECT COUNT(DISTINCT item_row_id) AS judged_count
           FROM eval_judgments WHERE round_id = ? AND source != 'resample'`,
          [row.id],
        );
    let parsed: Record<string, unknown> = {};
    try {
      const val = JSON.parse(row.config) as unknown;
      if (val && typeof val === "object" && !Array.isArray(val)) {
        parsed = val as Record<string, unknown>;
      }
    } catch {
      parsed = {};
    }
    const isGateRound =
      typeof parsed.gate_run_id === "string" && parsed.gate_run_id.trim() !== "";
    const querySetId =
      typeof parsed.query_set_id === "string" && parsed.query_set_id.trim() !== ""
        ? parsed.query_set_id
        : null;
    const querySetName =
      typeof parsed.query_set_name === "string" && parsed.query_set_name.trim() !== ""
        ? parsed.query_set_name
        : null;
    const configQueryCount = Array.isArray(parsed.query_ids) ? parsed.query_ids.length : 0;
    const itemQueryCount = Number(counts?.query_count ?? 0);
    out.push({
      ...row,
      query_count: Math.max(itemQueryCount, configQueryCount),
      item_count: Number(counts?.item_count ?? 0),
      judged_count: Number(judged?.judged_count ?? 0),
      is_gate_round: isGateRound,
      query_set_id: querySetId,
      query_set_name: querySetName,
    });
  }
  return out;
}

export interface CompleteRoundResult {
  round: EvalRoundRow;
  event: PublishEventResult<Record<string, unknown>> | null;
}

export async function completeRound(
  db: PlatformDatabase,
  deps: CompleteRoundDeps,
  tenantId: string,
  roundId: string,
  options: { lowScoreMaxScore?: number } = {},
): Promise<CompleteRoundResult> {
  const round = await getRoundRow(db, tenantId, roundId);
  if (!round) throw new EvalError(404, "not_found");
  const now = deps.now ? deps.now() : new Date();
  const nowIso = now.toISOString();

  // Materialize gold labels from the resolved judgment state of each item.
  const items = await db.all<EvalItemRow>(
    `SELECT id, tenant_id, round_id, query_id, item_id, title, category, image_url, price, attrs, rank, fingerprint, created_at
     FROM eval_items WHERE round_id = ?`,
    [roundId],
  );
  for (const item of items) {
    const resolution = await resolveItemVotes(db, roundId, item.id);
    const usable =
      resolution.grade !== null
        ? resolution
        : await (async () => {
            const rows = await db.all<EvalJudgmentRow>(
              `SELECT id, tenant_id, round_id, query_id, item_row_id, source, grade, reason, confidence, symptom_tags, annotator_id, llm_config_id, created_at
               FROM eval_judgments WHERE round_id = ? AND item_row_id = ? ORDER BY created_at ASC, id ASC`,
              [roundId, item.id],
            );
            const judgments = rows.map(serializeJudgment);
            const latest = judgments[judgments.length - 1];
            if (!latest) return null;
            return {
              status: "agreed" as const,
              grade: latest.grade,
              source: latest.source,
              judgments,
            };
          })();
    if (!usable || usable.grade === null) continue;
    const latestJudgment = usable.judgments[usable.judgments.length - 1];
    const tags = new Set<string>();
    for (const judgment of usable.judgments) {
      for (const tag of judgment.symptom_tags) tags.add(tag);
    }
    await upsertGoldLabel(db, {
      tenantId,
      projectId: round.project_id,
      queryId: item.query_id,
      itemId: item.item_id,
      grade: usable.grade,
      fingerprint: item.fingerprint,
      symptomTags: [...tags],
      source: usable.source ?? "human",
      isStandard: false,
      title: item.title,
      category: item.category,
      imageUrl: item.image_url,
      price: item.price,
      attrs: item.attrs,
      now: nowIso,
    });
    void latestJudgment;
  }

  await db.run(
    `UPDATE eval_rounds SET status = ?, completed_at = ? WHERE id = ? AND tenant_id = ?`,
    ["done", nowIso, roundId, tenantId],
  );
  const updated: EvalRoundRow = { ...round, status: "done", completed_at: nowIso };

  const maxScore = options.lowScoreMaxScore ?? 1.5;
  const low = await findLowScoreQueries(db, roundId, { maxScore, limit: 100 });
  let syntheticGateRound = false;
  try {
    const parsed = JSON.parse(round.config) as { gate_run_id?: unknown };
    syntheticGateRound =
      typeof parsed.gate_run_id === "string" && parsed.gate_run_id.trim() !== "";
  } catch {
    syntheticGateRound = false;
  }
  let event: PublishEventResult<Record<string, unknown>> | null = null;
  if (deps.bus && !syntheticGateRound) {
    event = await deps.bus.publish({
      type: "eval.round.completed",
      tenantId,
      projectId: round.project_id,
      source: "eval",
      occurredAt: nowIso,
      payload: {
        round_id: roundId,
        project_id: round.project_id,
        completed_at: nowIso,
        low_score_max_score: maxScore,
        low_score_query_count: low.total,
        low_score_queries: low.queries,
      },
    });
  }

  await maybeCompleteGateForRound(db, roundId, {
    bus: deps.bus,
    now: deps.now,
  });

  return { round: updated, event };
}
