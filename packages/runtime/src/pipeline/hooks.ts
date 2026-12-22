import { normalizeQuery } from "@verqua/shared";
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

function applyPreRecall(state: HookState): void {
  const rewrite = activeRules(state, state.effective_query, ["rewrite"])[0];
  if (rewrite) {
    const target = normalizeQuery((rewrite.payload as { target_query: string }).target_query);
    if (target && target !== state.effective_query) {
      state.effective_query = target;
      state.applied.add(rewrite.rule_id);
    }
  }

  const seen = new Set<string>([state.effective_query]);
  for (const rule of activeRules(state, null, ["synonym"])) {
    const payload = rule.payload as SynonymPayload;
    const direction = payload.direction === "two_way" ? "two_way" : "one_way";
    const terms = payload.terms ?? [];
    let rawCandidates: string[] = [];
    if (rule.match.mode === "any") {
      const normalizedTerms = terms.map((term) => normalizeQuery(term)).filter(Boolean);
      if (normalizedTerms.length < 2) continue;
      if (direction === "one_way") {
        const source = normalizedTerms[0]!;
        if (!state.effective_query.includes(source)) continue;
        rawCandidates = normalizedTerms.slice(1);
      } else {
        if (
          !normalizedTerms.some(
            (term) =>
              state.effective_query === term || state.effective_query.includes(term),
          )
        ) {
          continue;
        }
        rawCandidates = normalizedTerms.filter((term) => term !== state.effective_query);
      }
    } else {
      const direct = matchQuery(rule.match, state.effective_query);
      const reversed =
        direction === "two_way" &&
        terms.some((term) => normalizeQuery(term) === state.effective_query);
      if (!direct && !reversed) continue;
      rawCandidates = direct
        ? terms
        : [rule.match.pattern ?? "", ...terms];
    }
    let touched = false;
    for (const candidate of rawCandidates) {
      const normalizedTerm = normalizeQuery(candidate);
      if (!normalizedTerm || seen.has(normalizedTerm)) continue;
      seen.add(normalizedTerm);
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
    if (isCandidateBlockedByRules(candidate, blockRules)) continue;
    filtered.push(candidate);
  }
  state.candidates = filtered;
  if (blockRules.length > 0 && state.candidates.length < beforeCount) {
    for (const rule of blockRules) state.applied.add(rule.rule_id);
  }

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
      applyPreRecall(state);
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
