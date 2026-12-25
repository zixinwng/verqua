import { SearchError } from "../errors.js";
import type { SearchItem } from "../types.js";
import {
  candidateFromItem,
  finalizeCandidates,
  mergeCandidateBatch,
  normalizeAdapterItem,
  toCandidateView,
} from "./candidate.js";
import {
  RULE_HOOK_FOR_TYPE,
  applyHook,
  isGloballyBlocked,
  type HookState,
} from "./hooks.js";
import { callAdapter, withPromiseTimeout } from "./providers.js";
import { stageParams } from "./definition.js";
import type {
  AdMixProvider,
  FailurePolicy,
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
  const recallTopK = Math.min(Math.max(topK * multiplier, 1), cap);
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

async function runRecallStage(
  stage: PipelineStageDefinition,
  state: HookState,
  providers: PipelineRunInput["providers"],
  input: PipelineRunInput,
): Promise<void> {
  const provider: RecallProvider | undefined = providers.recall?.[stage.provider ?? ""];
  if (!provider) {
    throw new SearchError(
      "PIPELINE_PROVIDER_MISSING",
      `recall provider not found: ${stage.provider ?? ""}`,
    );
  }
  const result = await provider.search({
    query: state.effective_query,
    expanded_queries: [...state.expanded_queries],
    top_k: state.recall_top_k,
    offset: input.request.offset ?? 0,
    request: input.request,
    stage,
  });
  const validated = validateRecallResult(result);
  const items: SearchItem[] = [];
  validated.items.forEach((raw, index) => {
    if (!raw || typeof raw !== "object") return;
    const itemId = (raw as { item_id?: unknown }).item_id;
    if (typeof itemId !== "string" || itemId === "") return;
    const item = normalizeAdapterItem(raw as never, index + 1);
    state.known_items.set(item.item_id, item);
    items.push(item);
  });
  const incoming = items.map((item) =>
    candidateFromItem(item, stage.provider ?? "recall", state.next_order++, "organic"),
  );
  state.candidates = mergeCandidateBatch(state.candidates, incoming);
}

async function runRankStage(
  stage: PipelineStageDefinition,
  state: HookState,
  input: PipelineRunInput,
  stageKind: "rank" | "rerank",
  invoke: (rankInput: RankProviderInput) => Promise<RankOutput>,
): Promise<void> {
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
  });
  const entries = validateRankOutput(output);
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

  for (const stage of definition.stages) {
    const inputCount = state.candidates.length;
    const startedAt = now();
    const candidatesSnapshot = state.candidates;
    const effectiveSnapshot = state.effective_query;
    const expandedSnapshot = [...state.expanded_queries];
    const orderSnapshot = state.next_order;
    const warningsLength = state.warnings.length;
    const appliedSnapshot = new Set(state.applied);
    let failedOpenWarning: string | undefined;
    let failed = false;

    try {
      const operation = (async () => {
        if (stage.kind === "rule_hook") {
          if (!stage.hook) throw new SearchError("PIPELINE_INVALID", "rule hook stage missing hook");
          await applyHook(stage.hook, state);
          return;
        }
        if (stage.kind === "recall") {
          await runRecallStage(stage, state, input.providers, input);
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
          await runRankStage(stage, state, input, "rerank", (rankInput) => provider.rerank(rankInput));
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

      if (stage.timeout_ms !== undefined) {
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

    const trace: StageTrace = {
      stage_id: stage.stage_id,
      kind: stage.kind,
      status: failed ? "failed_open" : "ok",
      duration_ms: Math.max(0, Math.round(now() - startedAt)),
      input_count: inputCount,
      output_count: state.candidates.length,
    };
    if (failedOpenWarning) trace.warning_code = failedOpenWarning;
    traces.push(trace);
  }

  const items = finalizeCandidates(state.candidates, state.top_k);
  return {
    items,
    total_candidates: state.candidates.length,
    effective_query: state.effective_query,
    expanded_queries: [...state.expanded_queries],
    pipeline_id: definition.pipeline_id,
    pipeline_version: definition.pipeline_version,
    stage_traces: traces,
    blocked_item_ids: [...state.blocked_item_ids],
  };
}
