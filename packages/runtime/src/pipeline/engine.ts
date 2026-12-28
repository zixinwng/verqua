import type { ItemPersonalizationTrace, ProfileResolutionStatus } from "@verqua/shared";
import { applyPersonalizationGuard } from "../personalization/guard.js";
import { SearchError } from "../errors.js";
import type { SearchItem, SearchWarning } from "../types.js";
import {
  candidateFromItem,
  finalizeCandidates,
  mergeCandidateBatch,
  normalizeAdapterItem,
  round6,
  toCandidateView,
} from "./candidate.js";
import {
  RULE_HOOK_FOR_TYPE,
  activeRulesForState,
  applyHook,
  isGloballyBlocked,
  type HookState,
} from "./hooks.js";
import { compilePushdownInstructions } from "./pushdown.js";
import { runBuiltinQu } from "../qu/engine.js";
import { callAdapter, withPromiseTimeout } from "./providers.js";
import { stageParams } from "./definition.js";
import type {
  AdMixProvider,
  Candidate,
  FailurePolicy,
  FusionStrategy,
  PipelineDefinition,
  PipelineRunInput,
  PipelineRunResult,
  PipelineStageDefinition,
  RankOutput,
  RankProviderInput,
  RecallProvider,
  StageTrace,
} from "./types.js";

function failurePolicyFor(stage: PipelineStageDefinition): FailurePolicy {
  if (stage.failure_policy) return stage.failure_policy;
  return stage.kind === "recall" || stage.kind === "rule_hook" ? "required" : "fail_open";
}

function stageConfigFor(stage: PipelineStageDefinition): Record<string, unknown> {
  return stageParams(stage);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function validateRecallResult(result: unknown): { items: unknown[] } {
  if (
    !result ||
    typeof result !== "object" ||
    !Array.isArray((result as { items?: unknown }).items)
  ) {
    throw new Error("recall provider returned invalid response");
  }
  return { items: (result as { items: unknown[] }).items };
}

function validateRankOutput(
  output: unknown,
): Array<{ item_id: string; score: number; sub_scores?: Record<string, number> }> {
  if (
    !output ||
    typeof output !== "object" ||
    !Array.isArray((output as { order?: unknown }).order)
  ) {
    throw new Error("rank provider returned invalid response");
  }
  const entries: Array<{ item_id: string; score: number; sub_scores?: Record<string, number> }> = [];
  for (const raw of (output as { order: unknown[] }).order) {
    if (!raw || typeof raw !== "object") {
      throw new Error("rank provider returned invalid order entry");
    }
    const itemId = (raw as { item_id?: unknown }).item_id;
    const score = (raw as { score?: unknown }).score;
    if (typeof itemId !== "string" || itemId === "") {
      throw new Error("rank provider returned invalid item_id");
    }
    if (typeof score !== "number" || !Number.isFinite(score)) {
      throw new Error("rank provider returned non-finite score");
    }
    const rawSub = (raw as { sub_scores?: unknown }).sub_scores;
    let subScores: Record<string, number> | undefined;
    if (rawSub && typeof rawSub === "object" && !Array.isArray(rawSub)) {
      const cleaned: Record<string, number> = {};
      for (const [k, v] of Object.entries(rawSub as Record<string, unknown>)) {
        if (typeof v === "number" && Number.isFinite(v)) {
          cleaned[k] = v;
        }
      }
      if (Object.keys(cleaned).length > 0) subScores = cleaned;
    }
    entries.push(
      subScores ? { item_id: itemId, score, sub_scores: subScores } : { item_id: itemId, score },
    );
  }
  return entries;
}

function buildHookState(input: PipelineRunInput, nowMs: number): HookState {
  const topK = Math.max(1, input.top_k);
  const multiplier = input.candidate_multiplier ?? 2;
  const cap = input.candidate_cap ?? 100;
  const isFirstPage = (input.request.offset ?? 0) === 0 && !input.request.cursor && !input.deep_page;
  const rankWindowSize = input.definition.budget?.rank_window_size;
  const recallTopK =
    isFirstPage && typeof rankWindowSize === "number" && rankWindowSize > 0
      ? Math.min(
          Math.max(rankWindowSize, topK),
          input.definition.budget?.max_candidates ?? rankWindowSize,
        )
      : input.deep_page
        ? topK
        : Math.min(Math.max(topK * multiplier, 1), cap);
  const state: HookState = {
    request: input.request,
    normalized_query: input.normalized_query,
    effective_query: input.normalized_query,
    expanded_queries: [],
    ruleset: input.ruleset,
    blocklist: input.blocklist,
    candidates: [],
    next_order: 0,
    warnings: input.warnings,
    applied: input.applied,
    top_k: topK,
    recall_top_k: recallTopK,
    now_ms: nowMs,
    known_items: new Map(),
    excluded: new Set(input.request.exclude_item_ids ?? []),
    blocked_item_ids: new Set(),
    pushed_down_rule_ids: new Set(),
    qu_config: input.qu_config ?? null,
    qu_provider: input.qu_provider ?? null,
    parsed_query: input.request.parsed_query ?? null,
    ...(input.deep_page ? { deep_page: true } : {}),
    ...(input.seen_ids && input.seen_ids.length > 0 ? { seen_ids: new Set(input.seen_ids) } : {}),
    async recall_query(query: string): Promise<SearchItem[]> {
      const response = await callAdapter(
        input.adapter,
        input.request,
        query,
        recallTopK,
        [],
        input.upstream_timeout_ms ?? 800,
      );
      const items: SearchItem[] = [];
      response.items.forEach((raw, index) => {
        if (!raw || typeof raw.item_id !== "string" || raw.item_id === "") return;
        const item = normalizeAdapterItem(raw, index + 1);
        state.known_items.set(item.item_id, item);
        items.push(item);
      });
      return items;
    },
    async fetch_by_ids(ids: string[]): Promise<SearchItem[]> {
      if (ids.length === 0) return [];
      if (typeof input.adapter.fetchByIds !== "function") {
        for (const id of ids) {
          state.warnings.push({
            code: "FETCH_BY_IDS_UNSUPPORTED",
            message: "adapter does not implement fetchByIds; item metadata was skipped",
            item_id: id,
          });
        }
        return [];
      }
      try {
        const fetched = await input.adapter.fetchByIds(ids);
        const normalized: SearchItem[] = [];
        fetched.forEach((raw, index) => {
          if (!raw || typeof raw.item_id !== "string" || raw.item_id === "") return;
          const item = normalizeAdapterItem(raw, index + 1);
          state.known_items.set(item.item_id, item);
          normalized.push(item);
        });
        return normalized;
      } catch {
        for (const id of ids) {
          state.warnings.push({
            code: "FETCH_BY_IDS_FAILED",
            message: "fetchByIds failed for item",
            item_id: id,
          });
        }
        return [];
      }
    },
  };
  return state;
}

interface FetchRecallOutput {
  items: SearchItem[];
  total?: number;
  pushed_down_rule_ids?: string[];
  es_sort_values?: unknown[];
  pit_id?: string;
  dsl_preview?: Record<string, unknown>;
  warnings?: SearchWarning[];
}

function applyRecallMetadata(state: HookState, meta: FetchRecallOutput): void {
  if (typeof meta.total === "number" && Number.isFinite(meta.total)) {
    state.upstream_total = Math.max(state.upstream_total ?? 0, meta.total);
  }
  if (Array.isArray(meta.pushed_down_rule_ids)) {
    for (const ruleId of meta.pushed_down_rule_ids) {
      state.pushed_down_rule_ids.add(ruleId);
      if (ruleId !== "__blocklist__") {
        state.applied.add(ruleId);
      }
    }
  }
  if (!state.es_sort_values && Array.isArray(meta.es_sort_values)) {
    state.es_sort_values = meta.es_sort_values;
  }
  if (!state.pit_id && typeof meta.pit_id === "string" && meta.pit_id.length > 0) {
    state.pit_id = meta.pit_id;
  }
  if (!state.es_dsl_preview && meta.dsl_preview && typeof meta.dsl_preview === "object") {
    state.es_dsl_preview = meta.dsl_preview;
  }
  if (Array.isArray(meta.warnings)) {
    for (const warning of meta.warnings) {
      state.warnings.push(warning);
    }
  }
}

async function fetchRecallItems(
  stage: PipelineStageDefinition,
  effectiveQuery: string,
  expandedQueries: string[],
  recallTopK: number,
  providers: PipelineRunInput["providers"],
  input: PipelineRunInput,
  pushdown: ReturnType<typeof compilePushdownInstructions>,
  parsedQuery: HookState["parsed_query"],
  deepPage: boolean | undefined,
): Promise<FetchRecallOutput> {
  const provider: RecallProvider | undefined = providers.recall?.[stage.provider ?? ""];
  if (!provider) {
    throw new SearchError(
      "PIPELINE_PROVIDER_MISSING",
      `recall provider not found: ${stage.provider ?? ""}`,
    );
  }
  const operation = provider.search({
    query: effectiveQuery,
    expanded_queries: expandedQueries,
    top_k: recallTopK,
    offset: input.request.offset ?? 0,
    request: input.request,
    stage,
    ...(pushdown.exclude_filters.length > 0 ? { exclude_filters: pushdown.exclude_filters } : {}),
    ...(pushdown.score_boosts.length > 0 && !deepPage
      ? { score_boosts: pushdown.score_boosts }
      : {}),
    ...(parsedQuery ? { parsed_query: parsedQuery } : {}),
    ...(input.search_after ? { search_after: input.search_after } : {}),
    ...(input.pit_id ? { pit_id: input.pit_id } : {}),
    ...(input.cursor_pagination ? { cursor_pagination: true } : {}),
  });
  const result =
    stage.timeout_ms !== undefined
      ? await withPromiseTimeout(
          operation,
          stage.timeout_ms,
          () =>
            new SearchError(
              "STAGE_TIMEOUT",
              `stage ${stage.stage_id} timed out after ${stage.timeout_ms}ms`,
              { retryable: true },
            ),
        )
      : await operation;
  const validated = validateRecallResult(result);
  const items: SearchItem[] = [];
  validated.items.forEach((raw, index) => {
    if (!raw || typeof raw !== "object") return;
    const itemId = (raw as { item_id?: unknown }).item_id;
    if (typeof itemId !== "string" || itemId === "") return;
    items.push(normalizeAdapterItem(raw as never, index + 1));
  });
  return {
    items,
    ...(typeof result.total === "number" && Number.isFinite(result.total)
      ? { total: result.total }
      : {}),
    ...(Array.isArray(result.pushed_down_rule_ids)
      ? { pushed_down_rule_ids: result.pushed_down_rule_ids }
      : {}),
    ...(Array.isArray(result.es_sort_values) ? { es_sort_values: result.es_sort_values } : {}),
    ...(typeof result.pit_id === "string" && result.pit_id.length > 0
      ? { pit_id: result.pit_id }
      : {}),
    ...(result.dsl_preview && typeof result.dsl_preview === "object"
      ? { dsl_preview: result.dsl_preview }
      : {}),
    ...(Array.isArray(result.warnings) ? { warnings: result.warnings } : {}),
  };
}

async function runRecallStage(
  stage: PipelineStageDefinition,
  state: HookState,
  providers: PipelineRunInput["providers"],
  input: PipelineRunInput,
): Promise<Candidate[]> {
  const pushdown = compilePushdownInstructions(
    state,
    (types) => activeRulesForState(state, state.effective_query, types),
    input.adapter,
    input.definition,
  );
  for (const w of pushdown.warnings) {
    state.warnings.push(w);
  }
  const fetched = await fetchRecallItems(
    stage,
    state.effective_query,
    [...state.expanded_queries],
    state.recall_top_k,
    providers,
    input,
    pushdown,
    state.parsed_query,
    state.deep_page,
  );
  applyRecallMetadata(state, fetched);
  for (const item of fetched.items) {
    state.known_items.set(item.item_id, item);
  }
  const incoming = fetched.items.map((item) =>
    candidateFromItem(item, stage.provider ?? "recall", state.next_order++, "organic"),
  );
  state.candidates = mergeCandidateBatch(state.candidates, incoming);
  return incoming;
}

function runFusionStage(
  stage: PipelineStageDefinition,
  state: HookState,
  pendingBranches: Array<{ stage_id: string; candidates: Candidate[] }>,
): void {
  const params = stageConfigFor(stage);
  const rawStrategy = stage.provider ?? "rrf";
  const strategy: FusionStrategy =
    rawStrategy === "weighted" || rawStrategy === "max_score" ? rawStrategy : "rrf";
  const rrfK =
    typeof params.rrf_k === "number" && Number.isFinite(params.rrf_k) && params.rrf_k > 0
      ? params.rrf_k
      : 60;
  const rawWeights =
    params.weights && typeof params.weights === "object" && !Array.isArray(params.weights)
      ? (params.weights as Record<string, unknown>)
      : {};

  const sources =
    pendingBranches.length > 0
      ? pendingBranches
      : [{ stage_id: "candidates", candidates: state.candidates }];

  interface AccEntry {
    candidate: Candidate;
    score: number;
    hasScore: boolean;
    firstOrder: number;
    subScores: Record<string, number>;
  }
  const acc = new Map<string, AccEntry>();

  for (const branch of sources) {
    const rawW = rawWeights[branch.stage_id];
    const weight =
      typeof rawW === "number" && Number.isFinite(rawW) && rawW >= 0 ? rawW : 1;
    // Order branch deterministically by score DESC, source_order ASC, item_id ASC for rank-based fusion.
    const ranked = [...branch.candidates].sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.source_order !== b.source_order) return a.source_order - b.source_order;
      return a.item.item_id.localeCompare(b.item.item_id);
    });
    ranked.forEach((candidate, idx) => {
      const id = candidate.item.item_id;
      const contrib =
        strategy === "rrf"
          ? weight / (rrfK + idx + 1)
          : strategy === "weighted"
            ? weight * candidate.score
            : candidate.score;
      const existing = acc.get(id);
      if (!existing) {
        acc.set(id, {
          candidate,
          score: contrib,
          hasScore: true,
          firstOrder: candidate.source_order,
          subScores: { [branch.stage_id]: round6(contrib) },
        });
        return;
      }
      if (strategy === "max_score") {
        if (!existing.hasScore || contrib > existing.score) {
          existing.score = contrib;
          existing.candidate = {
            ...candidate,
            source_order: existing.firstOrder,
            origin: existing.candidate.origin,
          };
        }
      } else {
        existing.score += contrib;
        if (candidate.score > existing.candidate.score) {
          existing.candidate = {
            ...candidate,
            source_order: existing.firstOrder,
            origin: existing.candidate.origin,
          };
        }
      }
      existing.subScores[branch.stage_id] = round6(contrib);
    });
  }

  const fused = [...acc.values()]
    .sort((left, right) => {
      const leftScore = round6(left.score);
      const rightScore = round6(right.score);
      if (rightScore !== leftScore) return rightScore - leftScore;
      if (left.firstOrder !== right.firstOrder) return left.firstOrder - right.firstOrder;
      return left.candidate.item.item_id.localeCompare(right.candidate.item.item_id);
    })
    .map((entry) => {
      const fusedScore = round6(entry.score);
      return {
        ...entry.candidate,
        source_order: entry.firstOrder,
        score: fusedScore,
        stage_scores: {
          ...(entry.candidate.stage_scores ?? {}),
          [stage.stage_id]: fusedScore,
        },
        sub_scores: {
          ...(entry.candidate.sub_scores ?? {}),
          ...entry.subScores,
        },
      };
    });

  state.candidates = fused;
}

interface PersonalizationStageTraceData {
  items?: ItemPersonalizationTrace[];
  skipped_reason?: string;
  profile_status?: ProfileResolutionStatus;
}

async function runRankStage(
  stage: PipelineStageDefinition,
  state: HookState,
  input: PipelineRunInput,
  stageKind: "rank" | "rerank",
  invoke: (rankInput: RankProviderInput) => Promise<RankOutput>,
): Promise<PersonalizationStageTraceData | undefined> {
  const params = stageConfigFor(stage);
  const topN =
    typeof params.top_n === "number" && Number.isFinite(params.top_n)
      ? Math.max(1, Math.trunc(params.top_n))
      : undefined;
  const featureFields =
    Array.isArray(stage.config?.feature_fields)
      ? stage.config.feature_fields.filter(
          (field): field is string => typeof field === "string" && field.trim() !== "",
        )
      : undefined;
  const candidates = state.candidates.map((candidate) => {
    const view = toCandidateView(candidate);
    if (featureFields && featureFields.length > 0) {
      const filtered: Record<string, unknown> = {};
      for (const field of featureFields) {
        if (field in view.attributes) {
          filtered[field] = view.attributes[field];
        }
      }
      return { ...view, attributes: filtered };
    }
    return view;
  });
  const output = await invoke({
    query: state.effective_query,
    candidates,
    ...(topN !== undefined ? { top_n: topN } : {}),
    params,
    stage,
    trace_id: input.trace_id,
    stage_kind: stageKind,
    ...(state.request.user_context ? { user_context: state.request.user_context } : {}),
    ...(featureFields && featureFields.length > 0 ? { feature_fields: featureFields } : {}),
    parsed_query: state.parsed_query ?? null,
  });
  const entries = validateRankOutput(output);

  const isBuiltin = stageKind === "rerank" && stage.provider === "builtin_lightweight";
  const rawMode = params.personalization_mode;
  const modeIsOff = rawMode === "off";
  const guardActive =
    stageKind === "rerank" &&
    !modeIsOff &&
    (isBuiltin || params.personalization_guard === true || typeof rawMode === "string");
  const statusField = input.profileStatus ? { profile_status: input.profileStatus } : {};

  if (guardActive) {
    if (output.personalization?.skipped) {
      return {
        ...(output.personalization.skipped_reason
          ? { skipped_reason: output.personalization.skipped_reason }
          : {}),
        ...statusField,
      };
    }
    const guarded = applyPersonalizationGuard({
      candidates: state.candidates,
      order: entries,
      details: output.personalization?.details,
      params,
      query: state.effective_query,
      parsedQuery: state.parsed_query,
      topK: input.top_k,
      isBuiltin,
    });
    const byId = new Map(state.candidates.map((c) => [c.item.item_id, c]));
    const subScoresById = new Map(entries.map((e) => [e.item_id, e.sub_scores]));
    const finalScoreById = new Map(
      guarded.orderedIds.map((id) => [id, guarded.finalScores[id] ?? 0]),
    );
    const next: typeof state.candidates = [];
    for (const id of guarded.orderedIds) {
      const candidate = byId.get(id);
      if (!candidate) continue;
      const score = finalScoreById.get(id) ?? candidate.score;
      const subScores = subScoresById.get(id);
      next.push({
        ...candidate,
        score,
        stage_scores: { ...(candidate.stage_scores ?? {}), [stage.stage_id]: score },
        ...(subScores ? { sub_scores: { ...candidate.sub_scores, ...subScores } } : {}),
      });
      byId.delete(id);
    }
    for (const candidate of byId.values()) {
      next.push({
        ...candidate,
        stage_scores: { ...(candidate.stage_scores ?? {}), [stage.stage_id]: candidate.score },
      });
    }
    state.candidates = next;
    return { items: guarded.items, ...statusField };
  }
  const byId = new Map(state.candidates.map((candidate) => [candidate.item.item_id, candidate]));
  const used = new Set<string>();
  const ordered: typeof state.candidates = [];
  for (const entry of entries) {
    if (used.has(entry.item_id)) continue;
    const candidate = byId.get(entry.item_id);
    if (!candidate) continue;
    used.add(entry.item_id);
    ordered.push({
      ...candidate,
      score: entry.score,
      stage_scores: { ...(candidate.stage_scores ?? {}), [stage.stage_id]: entry.score },
      ...(entry.sub_scores ? { sub_scores: { ...entry.sub_scores } } : {}),
    });
  }
  for (const candidate of state.candidates) {
    if (!used.has(candidate.item.item_id)) ordered.push(candidate);
  }
  state.candidates = ordered;
  return undefined;
}

async function runAdMixStage(
  stage: PipelineStageDefinition,
  state: HookState,
  provider: AdMixProvider,
): Promise<void> {
  const params = stageConfigFor(stage);
  const rawSlots = Array.isArray(params.slots) ? params.slots : [];
  const slots = [...new Set(rawSlots.filter(isPositiveInteger))].sort((a, b) => a - b);
  if (slots.length === 0) return;
  const configuredMax =
    typeof params.max_ads === "number" && Number.isFinite(params.max_ads)
      ? Math.max(0, Math.trunc(params.max_ads))
      : slots.length;
  const maxAds = Math.min(configuredMax, slots.length);
  if (maxAds === 0) return;
  const response = await provider.fetchAds({
    query: state.effective_query,
    ...(state.request.user_context ? { user_context: state.request.user_context } : {}),
    slots: slots.length,
    max_ads: maxAds,
    params,
    stage,
  });
  if (
    !response ||
    typeof response !== "object" ||
    !Array.isArray((response as { items?: unknown }).items)
  ) {
    throw new Error("ad provider returned invalid response");
  }
  const organicIds = new Set(state.candidates.map((candidate) => candidate.item.item_id));
  const ads: typeof state.candidates = [];
  for (const raw of (response as { items: unknown[] }).items) {
    if (ads.length >= maxAds) break;
    if (!raw || typeof raw !== "object") continue;
    const itemId = (raw as { item_id?: unknown }).item_id;
    if (typeof itemId !== "string" || itemId === "") continue;
    if (organicIds.has(itemId)) continue;
    if (ads.some((ad) => ad.item.item_id === itemId)) continue;
    if (state.excluded.has(itemId)) continue;
    const item = normalizeAdapterItem(raw as never, ads.length + 1);
    if (isGloballyBlocked(item, state.blocklist)) {
      state.blocked_item_ids.add(itemId);
      continue;
    }
    item.source = "ad";
    ads.push(
      candidateFromItem(item, stage.provider ?? "ad_mix", state.next_order, "ad"),
    );
    state.next_order += 1;
  }
  const result = [...state.candidates];
  ads.forEach((ad, index) => {
    const position = slots[Math.min(index, slots.length - 1)]!;
    const insertAt = Math.min(Math.max(position - 1, 0), result.length);
    result.splice(insertAt, 0, ad);
  });
  state.candidates = result;
}

function rulesetWouldUseMissingHook(
  definition: PipelineDefinition,
  ruleset: PipelineRunInput["ruleset"],
  nowMs: number,
): string[] {
  if (!ruleset) return [];
  const present = new Set<string>();
  for (const stage of definition.stages) {
    if (stage.kind === "rule_hook" && stage.hook) present.add(stage.hook);
  }
  const missing = new Set<string>();
  for (const rule of ruleset.rules) {
    const hook = RULE_HOOK_FOR_TYPE[rule.type];
    if (present.has(hook)) continue;
    if (rule.starts_at) {
      const start = Date.parse(rule.starts_at);
      if (Number.isFinite(start) && start > nowMs) continue;
    }
    if (rule.expires_at) {
      const expiry = Date.parse(rule.expires_at);
      if (Number.isFinite(expiry) && expiry <= nowMs) continue;
    }
    missing.add(hook);
  }
  return [...missing].sort();
}

export async function executePipeline(input: PipelineRunInput): Promise<PipelineRunResult> {
  const now = input.now ?? Date.now;
  const nowMs = now();
  const state = buildHookState(input, nowMs);
  const traces: StageTrace[] = [];
  const definition = input.definition;

  for (const hook of rulesetWouldUseMissingHook(definition, input.ruleset, nowMs)) {
    input.warnings.push({
      code: "RULE_HOOK_OMITTED",
      message: `rule hook ${hook} is not configured; bound rules were skipped`,
    });
  }

  const flushPendingBranches = (
    branches: Array<{ stage_id: string; candidates: Candidate[] }>,
  ) => {
    if (branches.length === 0) return;
    for (const branch of branches) {
      state.candidates = mergeCandidateBatch(state.candidates, branch.candidates);
    }
    branches.length = 0;
  };

  const hasUpcomingFusion = (fromIndex: number): boolean => {
    let k = fromIndex + 1;
    while (k < definition.stages.length && definition.stages[k]!.kind === "recall") {
      k += 1;
    }
    return k < definition.stages.length && definition.stages[k]!.kind === "fusion";
  };

  let pendingRecallBranches: Array<{ stage_id: string; candidates: Candidate[] }> = [];
  const stages = definition.stages;

  for (let i = 0; i < stages.length; ) {
    const stage = stages[i]!;

    // Concurrent parallel recall wave.
    if (stage.kind === "recall" && stage.parallel_group) {
      const groupName = stage.parallel_group;
      let j = i;
      while (
        j < stages.length &&
        stages[j]!.kind === "recall" &&
        stages[j]!.parallel_group === groupName
      ) {
        j += 1;
      }
      const wave = stages.slice(i, j);
      const inputCount = state.candidates.length;
      const effectiveSnapshot = state.effective_query;
      const expandedSnapshot = [...state.expanded_queries];
      const wavePushdown = compilePushdownInstructions(
        state,
        (types) => activeRulesForState(state, effectiveSnapshot, types),
        input.adapter,
        input.definition,
      );
      for (const w of wavePushdown.warnings) {
        state.warnings.push(w);
      }

      const waveOutcomes = await Promise.all(
        wave.map(async (branchStage) => {
          const branchStartedAt = now();
          try {
            const fetched = await fetchRecallItems(
              branchStage,
              effectiveSnapshot,
              expandedSnapshot,
              state.recall_top_k,
              input.providers,
              input,
              wavePushdown,
              state.parsed_query,
              state.deep_page,
            );
            const cappedItems =
              branchStage.max_candidates !== undefined &&
              fetched.items.length > branchStage.max_candidates
                ? fetched.items.slice(0, branchStage.max_candidates)
                : fetched.items;
            return {
              stage: branchStage,
              ok: true as const,
              fetched,
              items: cappedItems,
              durationMs: Math.max(0, Math.round(now() - branchStartedAt)),
            };
          } catch (error) {
            return {
              stage: branchStage,
              ok: false as const,
              error,
              durationMs: Math.max(0, Math.round(now() - branchStartedAt)),
            };
          }
        }),
      );

      for (const outcome of waveOutcomes) {
        if (!outcome.ok && failurePolicyFor(outcome.stage) === "required") {
          const err = outcome.error;
          if (err instanceof SearchError) throw err;
          throw new SearchError(
            "STAGE_FAILED",
            `stage ${outcome.stage.stage_id} failed: ${err instanceof Error ? err.message : String(err)}`,
            { cause: err, retryable: true },
          );
        }
      }

      const waveBranches: Array<{ stage_id: string; candidates: Candidate[] }> = [];
      for (const outcome of waveOutcomes) {
        if (!outcome.ok) {
          const err = outcome.error;
          input.warnings.push({
            code: "STAGE_FAILED_OPEN",
            message: `stage ${outcome.stage.stage_id} failed open: ${err instanceof Error ? err.message : String(err)}`,
          });
          input.logger?.warn?.("runtime.stage_failed_open", {
            stage_id: outcome.stage.stage_id,
            kind: outcome.stage.kind,
            parallel_group: groupName,
            error: err instanceof Error ? err.message : String(err),
          });
          traces.push({
            stage_id: outcome.stage.stage_id,
            kind: outcome.stage.kind,
            status: "failed_open",
            duration_ms: outcome.durationMs,
            input_count: inputCount,
            output_count: 0,
            parallel_group: groupName,
            warning_code: "STAGE_FAILED_OPEN",
          });
          waveBranches.push({ stage_id: outcome.stage.stage_id, candidates: [] });
          continue;
        }
        applyRecallMetadata(state, outcome.fetched);
        for (const item of outcome.items) {
          state.known_items.set(item.item_id, item);
        }
        const branchCandidates = outcome.items.map((item) =>
          candidateFromItem(
            item,
            outcome.stage.provider ?? "recall",
            state.next_order++,
            "organic",
          ),
        );
        waveBranches.push({
          stage_id: outcome.stage.stage_id,
          candidates: branchCandidates,
        });
        traces.push({
          stage_id: outcome.stage.stage_id,
          kind: outcome.stage.kind,
          status: "ok",
          duration_ms: outcome.durationMs,
          input_count: inputCount,
          output_count: branchCandidates.length,
          parallel_group: groupName,
        });
      }

      const nextStage = stages[j];
      if (nextStage && nextStage.kind === "fusion") {
        pendingRecallBranches.push(...waveBranches);
      } else {
        flushPendingBranches(waveBranches);
      }
      i = j;
      continue;
    }

    if (stage.kind !== "fusion" && stage.kind !== "recall" && pendingRecallBranches.length > 0) {
      flushPendingBranches(pendingRecallBranches);
    }

    const inputCount =
      stage.kind === "fusion" && pendingRecallBranches.length > 0
        ? pendingRecallBranches.reduce((sum, b) => sum + b.candidates.length, 0)
        : state.candidates.length;
    const startedAt = now();
    const candidatesSnapshot = state.candidates;
    const effectiveSnapshot = state.effective_query;
    const expandedSnapshot = [...state.expanded_queries];
    const orderSnapshot = state.next_order;
    const warningsLength = state.warnings.length;
    const appliedSnapshot = new Set(state.applied);
    let failedOpenWarning: string | undefined;
    let failed = false;
    let sequentialIncoming: Candidate[] | null = null;
    let personalizationTraceData: PersonalizationStageTraceData | undefined;

    const shouldSkipForDeepPage =
      state.deep_page === true &&
      (stage.kind === "rank" ||
        stage.kind === "rerank" ||
        stage.kind === "ad_mix" ||
        (stage.kind === "rule_hook" &&
          (stage.hook === "score_adjust" || stage.hook === "finalize")));
    if (shouldSkipForDeepPage) {
      traces.push({
        stage_id: stage.stage_id,
        kind: stage.kind,
        status: "skipped",
        duration_ms: 0,
        input_count: inputCount,
        output_count: inputCount,
      });
      i += 1;
      continue;
    }

    try {
      const operation = (async () => {
        if (stage.kind === "query_understanding") {
          const provider = input.providers.query_understanding?.[stage.provider ?? ""];
          if (provider) {
            state.parsed_query = await provider.parse({
              query: state.effective_query,
              raw_query: state.request.query,
              ...(state.request.user_context ? { user_context: state.request.user_context } : {}),
            });
          } else {
            state.parsed_query = runBuiltinQu(
              state.request.query,
              state.effective_query,
              state.qu_config,
            );
          }
          return;
        }
        if (stage.kind === "rule_hook") {
          if (!stage.hook) throw new SearchError("PIPELINE_INVALID", "rule hook stage missing hook");
          await applyHook(stage.hook, state);
          return;
        }
        if (stage.kind === "recall") {
          sequentialIncoming = await runRecallStage(stage, state, input.providers, input);
          return;
        }
        if (stage.kind === "fusion") {
          runFusionStage(stage, state, pendingRecallBranches);
          pendingRecallBranches = [];
          return;
        }
        if (stage.kind === "rank") {
          const provider = input.providers.rank?.[stage.provider ?? ""];
          if (!provider) {
            throw new SearchError(
              "PIPELINE_PROVIDER_MISSING",
              `rank provider not found: ${stage.provider ?? ""}`,
            );
          }
          await runRankStage(stage, state, input, "rank", (rankInput) => provider.rank(rankInput));
          return;
        }
        if (stage.kind === "rerank") {
          const provider = input.providers.rerank?.[stage.provider ?? ""];
          if (!provider) {
            throw new SearchError(
              "PIPELINE_PROVIDER_MISSING",
              `rerank provider not found: ${stage.provider ?? ""}`,
            );
          }
          personalizationTraceData = await runRankStage(stage, state, input, "rerank", (rankInput) => provider.rerank(rankInput));
          return;
        }
        if (stage.kind === "ad_mix") {
          const provider = input.providers.ad_mix?.[stage.provider ?? ""];
          if (!provider) {
            throw new SearchError(
              "PIPELINE_PROVIDER_MISSING",
              `ad_mix provider not found: ${stage.provider ?? ""}`,
            );
          }
          await runAdMixStage(stage, state, provider);
          return;
        }
      })();

      if (stage.timeout_ms !== undefined && stage.kind !== "recall") {
        await withPromiseTimeout(
          operation,
          stage.timeout_ms,
          () =>
            new SearchError(
              "STAGE_TIMEOUT",
              `stage ${stage.stage_id} timed out after ${stage.timeout_ms}ms`,
              { retryable: true },
            ),
        );
      } else {
        await operation;
      }
    } catch (error) {
      const policy = failurePolicyFor(stage);
      if (policy === "required") {
        if (error instanceof SearchError) throw error;
        throw new SearchError(
          "STAGE_FAILED",
          `stage ${stage.stage_id} failed: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error, retryable: true },
        );
      }
      failed = true;
      failedOpenWarning = "STAGE_FAILED_OPEN";
      state.candidates = candidatesSnapshot;
      state.effective_query = effectiveSnapshot;
      state.expanded_queries = expandedSnapshot;
      state.next_order = orderSnapshot;
      state.warnings.length = warningsLength;
      state.applied.clear();
      for (const id of appliedSnapshot) state.applied.add(id);
      input.warnings.push({
        code: "STAGE_FAILED_OPEN",
        message: `stage ${stage.stage_id} failed open: ${error instanceof Error ? error.message : String(error)}`,
      });
      input.logger?.warn?.("runtime.stage_failed_open", {
        stage_id: stage.stage_id,
        kind: stage.kind,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    if (stage.max_candidates !== undefined && state.candidates.length > stage.max_candidates) {
      state.candidates = state.candidates.slice(0, stage.max_candidates);
    }

    if (stage.kind === "recall" && sequentialIncoming && !failed) {
      if (hasUpcomingFusion(i)) {
        pendingRecallBranches.push({
          stage_id: stage.stage_id,
          candidates: sequentialIncoming,
        });
      }
    }

    const trace: StageTrace = {
      stage_id: stage.stage_id,
      kind: stage.kind,
      status: failed ? "failed_open" : "ok",
      duration_ms: Math.max(0, Math.round(now() - startedAt)),
      input_count: inputCount,
      output_count: state.candidates.length,
    };
    if (failedOpenWarning) trace.warning_code = failedOpenWarning;
    if (!failed && personalizationTraceData) {
      if (personalizationTraceData.profile_status) {
        trace.profile_status = personalizationTraceData.profile_status;
      }
      if (personalizationTraceData.skipped_reason) {
        trace.skipped_reason = personalizationTraceData.skipped_reason;
      }
      if (personalizationTraceData.items && personalizationTraceData.items.length > 0) {
        trace.personalization_items = personalizationTraceData.items;
      }
    }
    traces.push(trace);
    i += 1;
  }

  flushPendingBranches(pendingRecallBranches);

  const allCandidates = finalizeCandidates(
    state.candidates,
    Math.max(state.candidates.length, 1),
  );
  const items = allCandidates.slice(0, Math.max(1, Math.trunc(state.top_k)));
  return {
    items,
    all_candidates: state.candidates.length > 0 ? allCandidates : [],
    total_candidates: state.candidates.length,
    upstream_total: state.upstream_total ?? state.candidates.length,
    effective_query: state.effective_query,
    expanded_queries: [...state.expanded_queries],
    pipeline_id: definition.pipeline_id,
    pipeline_version: definition.pipeline_version,
    stage_traces: traces,
    blocked_item_ids: [...state.blocked_item_ids],
    pushed_down_rule_ids: [...state.pushed_down_rule_ids],
    ...(state.es_sort_values ? { es_sort_values: state.es_sort_values } : {}),
    ...(state.pit_id ? { pit_id: state.pit_id } : {}),
    ...(state.parsed_query ? { parsed_query: state.parsed_query } : {}),
    ...(state.es_dsl_preview ? { es_dsl_preview: state.es_dsl_preview } : {}),
  };
}
