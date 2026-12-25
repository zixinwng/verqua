import { normalizeQuery } from "@verqua/shared";
import type { DeliveredQuConfig, ParsedQuery } from "@verqua/shared";
import { runBuiltinQu } from "../qu/engine.js";
import type { QuProvider } from "../qu/external.js";
import { itemMatchesFields, matchQuery } from "../rules.js";
import type {
  BlockPayload,
  BoostPayload,
  BuryPayload,
  CompiledBlocklist,
  CompiledRuleset,
  FallbackPayload,
  PinPayload,
  RuleType,
  RuntimeSearchRequest,
  SearchItem,
  SearchWarning,
  SynonymPayload,
} from "../types.js";
import { candidateFromItem } from "./candidate.js";
import type { Candidate, RuleHookName } from "./types.js";

export const RULE_HOOK_FOR_TYPE: Record<RuleType, RuleHookName> = {
  rewrite: "pre_recall",
  synonym: "pre_recall",
  block: "post_recall",
  fallback: "post_recall",
  boost: "score_adjust",
  bury: "score_adjust",
  pin: "finalize",
};

export interface HookState {
  request: RuntimeSearchRequest;
  normalized_query: string;
  effective_query: string;
  expanded_queries: string[];
  ruleset: CompiledRuleset | null;
  blocklist: CompiledBlocklist | null;
  candidates: Candidate[];
  next_order: number;
  warnings: SearchWarning[];
  applied: Set<string>;
  top_k: number;
  recall_top_k: number;
  now_ms: number;
  known_items: Map<string, SearchItem>;
  excluded: Set<string>;
  blocked_item_ids: Set<string>;
  /** Rule IDs pushed down into the search adapter (prevents double-boosting). */
  pushed_down_rule_ids: Set<string>;
  /** QU config & optional external provider. */
  qu_config?: DeliveredQuConfig | null;
  qu_provider?: QuProvider | null;
  /** Result of Step 2 QU execution. */
  parsed_query?: ParsedQuery | null;
  /** Last ES sort values returned by recall for `search_after` pagination. */
  es_sort_values?: unknown[];
  /** ES PIT handle returned by recall. */
  pit_id?: string;
  /** ES DSL preview returned by recall. */
  es_dsl_preview?: Record<string, unknown> | null;
  /** Upstream total reported by recall provider. */
  upstream_total?: number;
  /** True when executing Tier 2 `search_after` deep pagination. */
  deep_page?: boolean;
  /** Seen item IDs from Tier 1 rank window for deep-page dedup. */
  seen_ids?: Set<string>;
  /** Runs a secondary query against the primary recall adapter. */
  recall_query(query: string): Promise<SearchItem[]>;
  /** Resolves missing item metadata via adapter fetchByIds. */
  fetch_by_ids(ids: string[]): Promise<SearchItem[]>;
}

function warn(
  state: HookState,
  code: string,
  message: string,
  extra: { item_id?: string; rule_id?: string } = {},
): void {
  state.warnings.push({ code, message, ...extra });
}

export function isBlockedQuery(
  blocklist: CompiledBlocklist | null,
  normalizedQuery: string,
): boolean {
  if (!blocklist) return false;
  return blocklist.blocked_queries.some((entry) => {
    const pattern = normalizeQuery(entry.pattern);
    return entry.mode === "exact"
      ? normalizedQuery === pattern
      : normalizedQuery.includes(pattern);
  });
}

export function isGloballyBlocked(
  item: SearchItem,
  blocklist: CompiledBlocklist | null,
): boolean {
  if (!blocklist) return false;
  if (blocklist.blocked_items.includes(item.item_id)) return true;
  if (item.category !== null && blocklist.blocked_categories.includes(item.category)) return true;
  if (item.shop_id !== null && blocklist.blocked_shops.includes(item.shop_id)) return true;
  return false;
}

function isRuleActive(rule: CompiledRuleset["rules"][number], nowMs: number): boolean {
  if (rule.starts_at) {
    const start = Date.parse(rule.starts_at);
    if (Number.isFinite(start) && start > nowMs) return false;
  }
  if (rule.expires_at) {
    const expiry = Date.parse(rule.expires_at);
    if (Number.isFinite(expiry) && expiry <= nowMs) return false;
  }
  return true;
}

function conditionsMatch(
  conditions: CompiledRuleset["rules"][number]["conditions"],
  request: RuntimeSearchRequest,
): boolean {
  if (!conditions) return true;
  for (const field of ["device", "category_l1", "user_segment"] as const) {
    const expected = conditions[field];
    if (!expected || expected.length === 0) continue;
    const actual = new Set<string>();
    const fromFilters = request.filters?.[field];
    if (typeof fromFilters === "string") actual.add(fromFilters);
    else if (Array.isArray(fromFilters)) {
      for (const value of fromFilters) if (typeof value === "string") actual.add(value);
    }
    const fromContext = (request.user_context as Record<string, unknown> | undefined)?.[field];
    if (typeof fromContext === "string") actual.add(fromContext);
    else if (Array.isArray(fromContext)) {
      for (const value of fromContext) if (typeof value === "string") actual.add(value);
    }
    if (!expected.some((value) => actual.has(value))) return false;
  }
  return true;
}

function activeRules(
  state: HookState,
  query: string | null,
  types?: readonly RuleType[],
): CompiledRuleset["rules"] {
  if (!state.ruleset) return [];
  return state.ruleset.rules
    .filter(
      (rule) =>
        isRuleActive(rule, state.now_ms) &&
        conditionsMatch(rule.conditions, state.request) &&
        (!types || types.includes(rule.type)) &&
        (query === null || matchQuery(rule.match, query)),
    )
    .sort(
      (left, right) =>
        right.priority - left.priority || left.rule_id.localeCompare(right.rule_id),
    );
}

export function activeRulesForState(
  state: HookState,
  query: string | null,
  types?: readonly RuleType[],
): CompiledRuleset["rules"] {
  return activeRules(state, query, types);
}

function matchSynonymCandidatesForText(
  rule: CompiledRuleset["rules"][number],
  text: string,
  exactTermOnly: boolean,
): string[] {
  const payload = rule.payload as SynonymPayload;
  const direction = payload.direction === "two_way" ? "two_way" : "one_way";
  const terms = payload.terms ?? [];
  if (rule.match.mode === "any") {
    const normalizedTerms = terms.map((term) => normalizeQuery(term)).filter(Boolean);
    if (normalizedTerms.length < 2) return [];
    if (direction === "one_way") {
      const source = normalizedTerms[0]!;
      const matched = exactTermOnly ? text === source : text.includes(source);
      if (!matched) return [];
      return normalizedTerms.slice(1);
    }
    const matched = normalizedTerms.some((term) =>
      exactTermOnly ? text === term : text === term || text.includes(term),
    );
    if (!matched) return [];
    return normalizedTerms.filter((term) => term !== text);
  }
  const direct = exactTermOnly
    ? rule.match.mode === "exact"
      ? normalizeQuery(rule.match.pattern ?? "") === text
      : matchQuery(rule.match, text)
    : matchQuery(rule.match, text);
  const reversed =
    direction === "two_way" &&
    terms.some((term) => normalizeQuery(term) === text);
  if (!direct && !reversed) return [];
  return direct ? terms : [rule.match.pattern ?? "", ...terms];
}

async function runQueryUnderstanding(state: HookState): Promise<void> {
  if (state.parsed_query) return;
  const quConfig = state.qu_config;
  const provider = state.qu_provider;
  const quEnabled = Boolean(provider) || quConfig?.enabled === true;
  if (!quEnabled) return;

  const mode = quConfig?.mode ?? (provider ? "external" : "builtin");
  if ((mode === "external" || mode === "hybrid") && provider) {
    try {
      state.parsed_query = await provider.parse({
        query: state.effective_query,
        raw_query: state.request.query,
        ...(state.request.user_context ? { user_context: state.request.user_context } : {}),
      });
      return;
    } catch (error) {
      warn(
        state,
        "QU_PROVIDER_FAILED_OPEN",
        `external QU failed open: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (mode === "external") return;
    }
  }

  state.parsed_query = runBuiltinQu(
    state.request.query,
    state.effective_query,
    quConfig,
  );
}

async function applyPreRecall(state: HookState): Promise<void> {
  // Step 1: Rule-based Rewrite (highest priority text normalization before QU)
  const rewrite = activeRules(state, state.effective_query, ["rewrite"])[0];
  if (rewrite) {
    const target = normalizeQuery((rewrite.payload as { target_query: string }).target_query);
    if (target && target !== state.effective_query) {
      state.effective_query = target;
      state.applied.add(rewrite.rule_id);
    }
  }

  // Step 2: QU (generic entity recognition, stopwords, modifiers, BM25 term weights)
  await runQueryUnderstanding(state);

  // Step 3: Rule-based Synonym (term-level attachment when QU parsed terms exist,
  // preserving backward-compatible whole-phrase expansion)
  const synonymRules = activeRules(state, null, ["synonym"]);
  const seenExpanded = new Set<string>([state.effective_query]);

  if (state.parsed_query && state.parsed_query.terms.length > 0) {
    // 3a. Backward-compatible whole-phrase synonyms
    for (const rule of synonymRules) {
      const payload = rule.payload as SynonymPayload;
      const isWholePhrase =
        (rule.match.mode === "exact" &&
          normalizeQuery(rule.match.pattern ?? "") === state.effective_query) ||
        (payload.direction === "two_way" &&
          (payload.terms ?? []).some(
            (term) => normalizeQuery(term) === state.effective_query,
          ));
      if (!isWholePhrase) continue;
      const rawCandidates = matchSynonymCandidatesForText(rule, state.effective_query, true);
      let touched = false;
      for (const candidate of rawCandidates) {
        const normalizedTerm = normalizeQuery(candidate);
        if (!normalizedTerm || seenExpanded.has(normalizedTerm)) continue;
        seenExpanded.add(normalizedTerm);
        state.expanded_queries.push(normalizedTerm);
        touched = true;
      }
      if (touched) state.applied.add(rule.rule_id);
    }

    // 3b. Term-level synonym attachment to each non-stopword/non-modifier term
    for (const term of state.parsed_query.terms) {
      if (term.entity_type === "stopword" || term.entity_type === "modifier") continue;
      const normalizedTermText = normalizeQuery(term.text);
      if (!normalizedTermText) continue;
      const termSeen = new Set<string>([
        normalizedTermText,
        ...(term.synonyms ?? []).map((syn) => normalizeQuery(syn)).filter(Boolean),
      ]);
      const attached: string[] = [...(term.synonyms ?? [])];
      for (const rule of synonymRules) {
        const rawCandidates = matchSynonymCandidatesForText(rule, normalizedTermText, true);
        let touched = false;
        for (const candidate of rawCandidates) {
          const trimmed = candidate.trim();
          const normCandidate = normalizeQuery(trimmed);
          if (!normCandidate || termSeen.has(normCandidate)) continue;
          termSeen.add(normCandidate);
          attached.push(trimmed);
          touched = true;
        }
        if (touched) state.applied.add(rule.rule_id);
      }
      if (attached.length > 0) {
        term.synonyms = attached;
      }
    }
    return;
  }

  // Legacy path when QU is disabled
  for (const rule of synonymRules) {
    const rawCandidates = matchSynonymCandidatesForText(rule, state.effective_query, false);
    let touched = false;
    for (const candidate of rawCandidates) {
      const normalizedTerm = normalizeQuery(candidate);
      if (!normalizedTerm || seenExpanded.has(normalizedTerm)) continue;
      seenExpanded.add(normalizedTerm);
      state.expanded_queries.push(normalizedTerm);
      touched = true;
    }
    if (touched) state.applied.add(rule.rule_id);
  }
}

function isBlockedByRules(
  item: SearchItem,
  blockRules: CompiledRuleset["rules"],
): boolean {
  return blockRules.some((rule) =>
    itemMatchesFields(item, rule.payload as BlockPayload),
  );
}

function isCandidateBlockedByRules(
  candidate: Candidate,
  blockRules: CompiledRuleset["rules"],
): boolean {
  return isBlockedByRules(candidate.item, blockRules);
}

async function applyPostRecall(state: HookState): Promise<void> {
  const blocklist = state.blocklist;
  const blockRules = activeRules(state, state.effective_query, ["block"]);
  const beforeCount = state.candidates.length;

  const filtered: Candidate[] = [];
  for (const candidate of state.candidates) {
    const item = candidate.item;
    if (isGloballyBlocked(item, blocklist)) {
      state.blocked_item_ids.add(item.item_id);
      continue;
    }
    if (state.excluded.has(item.item_id)) continue;
    if (state.seen_ids?.has(item.item_id)) continue;
    if (isCandidateBlockedByRules(candidate, blockRules)) continue;
    filtered.push(candidate);
  }
  state.candidates = filtered;
  if (blockRules.length > 0 && state.candidates.length < beforeCount) {
    for (const rule of blockRules) state.applied.add(rule.rule_id);
  }
  if (state.deep_page) return;

  const fallbackRules = activeRules(state, state.effective_query, ["fallback"]);
  for (const rule of fallbackRules) {
    const payload = rule.payload as FallbackPayload;
    if (state.candidates.length >= payload.min_results) continue;
    const before = state.candidates.length;
    let changed = false;
    const fallbackIds = payload.fallback_item_ids ?? [];

    if (fallbackIds.length > 0) {
      const additions: Candidate[] = [];
      const missing: string[] = [];
      for (const id of fallbackIds) {
        if (state.candidates.some((candidate) => candidate.item.item_id === id)) continue;
        if (additions.some((candidate) => candidate.item.item_id === id)) continue;
        if (state.excluded.has(id)) continue;
        if (state.blocked_item_ids.has(id)) continue;
        if (blocklist?.blocked_items.includes(id)) continue;
        const known = state.known_items.get(id);
        if (known) {
          if (isGloballyBlocked(known, blocklist)) continue;
          if (isBlockedByRules(known, blockRules)) continue;
          additions.push(
            candidateFromItem(known, "fallback", state.next_order, "organic"),
          );
          state.next_order += 1;
        } else {
          missing.push(id);
        }
      }
      if (missing.length > 0) {
        const fetched = await state.fetch_by_ids(missing);
        const fetchedById = new Map(fetched.map((item) => [item.item_id, item] as const));
        for (const id of missing) {
          const item = fetchedById.get(id) ?? state.known_items.get(id);
          if (!item) continue;
          if (isGloballyBlocked(item, blocklist)) {
            state.blocked_item_ids.add(id);
            continue;
          }
          if (state.excluded.has(id)) continue;
          if (isBlockedByRules(item, blockRules)) continue;
          additions.push(candidateFromItem(item, "fallback", state.next_order, "organic"));
          state.next_order += 1;
        }
      }
      if (additions.length > 0) {
        state.candidates = [...state.candidates, ...additions];
        changed = true;
      }
    }

    if (
      payload.strategy === "fallback_query" &&
      state.candidates.length < payload.min_results &&
      payload.fallback_query
    ) {
      const recalled = await state.recall_query(payload.fallback_query);
      const extra: Candidate[] = [];
      for (const item of recalled) {
        if (state.candidates.some((candidate) => candidate.item.item_id === item.item_id)) {
          continue;
        }
        if (extra.some((candidate) => candidate.item.item_id === item.item_id)) continue;
        if (state.excluded.has(item.item_id)) continue;
        if (isGloballyBlocked(item, blocklist)) {
          state.blocked_item_ids.add(item.item_id);
          continue;
        }
        if (isBlockedByRules(item, blockRules)) continue;
        extra.push(candidateFromItem(item, "fallback_query", state.next_order, "organic"));
        state.next_order += 1;
      }
      if (extra.length > 0) {
        state.candidates = [...state.candidates, ...extra];
        changed = true;
      }
    }

    if (changed && state.candidates.length > before) state.applied.add(rule.rule_id);
  }
}

function applyScoreAdjust(state: HookState): void {
  const boostRules = activeRules(state, state.effective_query, ["boost"]);
  for (const rule of boostRules) {
    // Anti-double-boost: skip score adjustment if the adapter already pushed it down
    if (state.pushed_down_rule_ids.has(rule.rule_id)) {
      continue;
    }
    const payload = rule.payload as BoostPayload;
    let touched = false;
    state.candidates = state.candidates.map((candidate) => {
      if (!itemMatchesFields(candidate.item, payload)) return candidate;
      touched = true;
      const score =
        payload.mode === "multiply"
          ? candidate.score * (payload.multiplier ?? 1)
          : candidate.score + (payload.add ?? 0);
      return { ...candidate, score };
    });
    if (touched) state.applied.add(rule.rule_id);
  }

  const buryRules = activeRules(state, state.effective_query, ["bury"]);
  for (const rule of buryRules) {
    const payload = rule.payload as BuryPayload;
    const alreadyPushedDown = state.pushed_down_rule_ids.has(rule.rule_id);
    if (alreadyPushedDown && payload.mode !== "demote_to_bottom") {
      continue;
    }
    let touched = false;
    state.candidates = state.candidates.map((candidate) => {
      if (!itemMatchesFields(candidate.item, payload)) return candidate;
      touched = true;
      if (payload.mode === "demote_to_bottom") {
        return { ...candidate, demoted: true };
      }
      return { ...candidate, score: candidate.score * (payload.multiplier ?? 1) };
    });
    if (touched) state.applied.add(rule.rule_id);
  }
}

async function applyFinalize(state: HookState): Promise<void> {
  const pinRules = activeRules(state, state.effective_query, ["pin"]);
  if (pinRules.length === 0) return;

  const pins = pinRules.flatMap((rule) =>
    ((rule.payload as PinPayload).pins ?? []).map((pin) => ({
      item_id: pin.item_id,
      position: pin.position,
      rule_id: rule.rule_id,
    })),
  );
  if (pins.length === 0) return;

  // REQ-03.1: Pin rules only insert on the first page; subsequent pages skip
  // pin insertion and deduplicate already-pinned items so they never repeat.
  const isFirstPage = (state.request.offset ?? 0) === 0 && !state.request.cursor;
  if (!isFirstPage) {
    const pinnedIds = new Set(pins.map((pin) => pin.item_id));
    state.candidates = state.candidates.filter(
      (candidate) => !pinnedIds.has(candidate.item.item_id),
    );
    return;
  }

  const missingIds = [
    ...new Set(
      pins
        .map((pin) => pin.item_id)
        .filter(
          (id) =>
            !state.candidates.some((candidate) => candidate.item.item_id === id) &&
            !state.known_items.has(id) &&
            !state.excluded.has(id),
        ),
    ),
  ];
  if (missingIds.length > 0) {
    const fetched = await state.fetch_by_ids(missingIds);
    for (const item of fetched) state.known_items.set(item.item_id, item);
  }

  pins.sort(
    (left, right) =>
      left.position - right.position ||
      left.rule_id.localeCompare(right.rule_id) ||
      left.item_id.localeCompare(right.item_id),
  );

  const handledPins = new Set<string>();
  for (const pin of pins) {
    if (handledPins.has(pin.item_id)) continue;
    handledPins.add(pin.item_id);
    const existing = state.candidates.find(
      (candidate) => candidate.item.item_id === pin.item_id,
    );
    const known = state.known_items.get(pin.item_id);
    const sourceItem = existing?.item ?? known;
    if (
      state.blocklist?.blocked_items.includes(pin.item_id) ||
      (sourceItem && isGloballyBlocked(sourceItem, state.blocklist))
    ) {
      warn(
        state,
        "GLOBAL_BLOCKLIST_OVERRIDES_PIN",
        "global blocklist wins over pin; item was not placed",
        { item_id: pin.item_id, rule_id: pin.rule_id },
      );
      continue;
    }
    if (!sourceItem) {
      warn(state, "PIN_ITEM_NOT_FOUND", "pinned item metadata is unavailable", {
        item_id: pin.item_id,
        rule_id: pin.rule_id,
      });
      continue;
    }
    const without = state.candidates.filter(
      (candidate) => candidate.item.item_id !== pin.item_id,
    );
    const itemToPlace: Candidate =
      existing ??
      candidateFromItem(sourceItem, "pin", state.next_order++, "organic");
    let targetIndex = pin.position - 1;
    if (targetIndex > without.length) {
      warn(
        state,
        "PIN_POSITION_CLAMPED",
        `pin position ${pin.position} exceeds result length; clamped to the end`,
        { item_id: pin.item_id, rule_id: pin.rule_id },
      );
      targetIndex = without.length;
    }
    without.splice(targetIndex, 0, itemToPlace);
    state.candidates = without;
    state.applied.add(pin.rule_id);
  }
}

export async function applyHook(hook: RuleHookName, state: HookState): Promise<void> {
  switch (hook) {
    case "pre_recall":
      await applyPreRecall(state);
      return;
    case "post_recall":
      await applyPostRecall(state);
      return;
    case "score_adjust":
      applyScoreAdjust(state);
      return;
    case "finalize":
      await applyFinalize(state);
      return;
  }
}
