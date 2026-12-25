import type {
  CompiledRule,
  CompiledRulesetEnvelope,
  RuleType,
} from "@verqua/shared";
import { normalizeQuery } from "@verqua/shared";
import { itemMatchesFields, ruleMatchesQuery } from "@verqua/runtime";
import type {
  RuntimeResult,
  SandboxSearchItem,
} from "@verqua/runtime";
import type { ConflictSummary } from "./rules/conflicts.js";

export type SerpMovement = "up" | "down" | "new" | "same" | "blocked";

export interface SerpRuleHit {
  rule_id: string;
  type: RuleType;
  match_mode: string;
  match_pattern: string;
  priority: number;
  scope: "query" | "item" | "warning";
  /** Compiled rule payload, used by the console to render readable scope labels. */
  payload?: Record<string, unknown>;
}

export interface SerpItemDiff {
  item_id: string;
  title: string;
  category: string;
  brand: string;
  shop_id: string;
  price: number;
  image_url: string;
  before_rank: number | null;
  after_rank: number | null;
  movement: SerpMovement;
  rank_delta: number | null;
  before_score: number | null;
  after_score: number | null;
  score_delta: number | null;
  sub_scores?: Record<string, number>;
  matched_rules: SerpRuleHit[];
}

export interface SerpQueryDiff {
  query: string;
  effective_query: string;
  expanded_queries: string[];
  items: SerpItemDiff[];
  blocked_items: SerpItemDiff[];
  matched_rules: SerpRuleHit[];
  conflicts: ConflictSummary;
  warnings: Array<Record<string, unknown>>;
  policy_blocked: boolean;
}

export interface BuildSerpDiffInput {
  query: string;
  before_items?: SandboxSearchItem[];
  result: RuntimeResult;
  ruleset?: CompiledRulesetEnvelope | null;
  conflicts?: ConflictSummary;
  now?: Date;
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function hitOf(rule: CompiledRule, scope: SerpRuleHit["scope"]): SerpRuleHit {
  return {
    rule_id: rule.rule_id,
    type: rule.type,
    match_mode: rule.match.mode,
    match_pattern: rule.match.pattern ?? "",
    priority: rule.priority,
    scope,
    ...(rule.payload && typeof rule.payload === "object"
      ? { payload: rule.payload as Record<string, unknown> }
      : {}),
  };
}

function isRuleActive(rule: CompiledRule, now: Date): boolean {
  const nowMs = now.getTime();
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

function queryMatchesRule(rule: CompiledRule, queries: string[]): boolean {
  if (rule.type !== "rewrite" && rule.type !== "synonym" && rule.type !== "fallback") {
    return false;
  }
  if (rule.match.mode === "any") return rule.type !== "rewrite" ? true : queries.length > 0;
  return queries.some((query) => ruleMatchesQuery(rule, normalizeQuery(query)));
}

function itemMatchesRule(rule: CompiledRule, item: SandboxSearchItem): boolean {
  const payload = rule.payload as Record<string, unknown>;
  switch (rule.type) {
    case "pin": {
      const pins = Array.isArray(payload.pins) ? payload.pins : [];
      return pins.some(
        (entry) =>
          Boolean(entry) &&
          typeof entry === "object" &&
          (entry as { item_id?: unknown }).item_id === item.item_id,
      );
    }
    case "block": {
      const fields = {
        item_ids: (payload.item_ids as string[] | undefined) ?? [],
        categories: (payload.categories as string[] | undefined) ?? [],
        shops: (payload.shops as string[] | undefined) ?? [],
        attr_match: (payload.attr_match as
          | Record<string, string | number | Array<string | number>>
          | undefined),
      };
      return itemMatchesFields(
        {
          item_id: item.item_id,
          category: item.category || null,
          brand: item.brand || null,
          shop_id: item.shop_id || null,
          attributes: item.attributes ?? {},
        },
        fields,
      );
    }
    case "boost":
    case "bury": {
      return itemMatchesFields(
        {
          item_id: item.item_id,
          category: item.category || null,
          brand: item.brand || null,
          shop_id: item.shop_id || null,
          attributes: item.attributes ?? {},
        },
        {
          item_ids: (payload.item_ids as string[] | undefined) ?? [],
          categories: (payload.categories as string[] | undefined) ?? [],
          brands: (payload.brands as string[] | undefined) ?? [],
          shops: (payload.shops as string[] | undefined) ?? [],
          attr_match: (payload.attr_match as
            | Record<string, string | number | Array<string | number>>
            | undefined),
          parent_category:
            typeof payload.parent_category === "string"
              ? payload.parent_category
              : undefined,
          sub_categories: Array.isArray(payload.sub_categories)
            ? payload.sub_categories.filter(
                (entry): entry is string => typeof entry === "string",
              )
            : undefined,
        },
      );
    }
    case "fallback": {
      const ids = Array.isArray(payload.fallback_item_ids)
        ? (payload.fallback_item_ids as string[])
        : [];
      return ids.includes(item.item_id);
    }
    default:
      return false;
  }
}

function dedupeHits(hits: SerpRuleHit[]): SerpRuleHit[] {
  const seen = new Set<string>();
  const out: SerpRuleHit[] = [];
  for (const hit of hits) {
    const key = `${hit.scope}:${hit.rule_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(hit);
  }
  return out;
}

export function buildSerpDiff(input: BuildSerpDiffInput): SerpQueryDiff {
  const now = input.now ?? new Date();
  const ruleset = input.ruleset ?? null;
  const activeRules = (ruleset?.rules ?? []).filter((rule) => isRuleActive(rule, now));
  const queryCandidates = [
    input.query,
    input.result.effective_query,
    ...(input.result.expanded_queries ?? []),
  ].filter((value): value is string => typeof value === "string" && value.trim().length > 0);
  const queryHits: SerpRuleHit[] = [];
  for (const rule of activeRules) {
    if (queryMatchesRule(rule, queryCandidates)) queryHits.push(hitOf(rule, "query"));
  }
  const warningHitsByItem = new Map<string, SerpRuleHit[]>();
  const warningHitsByRule = new Map<string, SerpRuleHit[]>();
  const ruleById = new Map(activeRules.map((rule) => [rule.rule_id, rule]));
  for (const warning of input.result.warnings ?? []) {
    const record = warning as unknown as Record<string, unknown>;
    const ruleId = typeof record.rule_id === "string" ? record.rule_id : "";
    const itemId = typeof record.item_id === "string" ? record.item_id : "";
    const rule = ruleId ? ruleById.get(ruleId) : undefined;
    if (!rule) continue;
    const hit = hitOf(rule, "warning");
    if (itemId) {
      const list = warningHitsByItem.get(itemId) ?? [];
      list.push(hit);
      warningHitsByItem.set(itemId, list);
    } else {
      const list = warningHitsByRule.get(rule.rule_id) ?? [];
      list.push(hit);
      warningHitsByRule.set(rule.rule_id, list);
    }
  }
  const beforeItems = input.before_items ?? [];
  const beforeById = new Map(beforeItems.map((item) => [item.item_id, item]));
  const blockedIds = new Set(input.result.blocked_item_ids ?? []);
  const afterItems = input.result.items ?? [];
  const afterById = new Map(afterItems.map((item) => [item.item_id, item]));
  const items: SerpItemDiff[] = [];
  const seen = new Set<string>();

  const hitsFor = (item: SandboxSearchItem): SerpRuleHit[] => {
    const hits: SerpRuleHit[] = [...queryHits];
    for (const rule of activeRules) {
      if (itemMatchesRule(rule, item)) hits.push(hitOf(rule, "item"));
    }
    hits.push(...(warningHitsByItem.get(item.item_id) ?? []));
    return dedupeHits(hits);
  };

  for (const after of afterItems) {
    if (seen.has(after.item_id)) continue;
    seen.add(after.item_id);
    const before = beforeById.get(after.item_id);
    const beforeRank = before?.rank ?? null;
    const afterRank = after.rank ?? null;
    let movement: SerpMovement = "new";
    if (blockedIds.has(after.item_id)) {
      movement = "blocked";
    } else if (beforeRank !== null && afterRank !== null) {
      if (afterRank < beforeRank) movement = "up";
      else if (afterRank > beforeRank) movement = "down";
      else movement = "same";
    }
    const beforeScore = typeof before?.score === "number" ? before.score : null;
    const afterScore = typeof after.score === "number" ? after.score : null;
    items.push({
      item_id: after.item_id,
      title: after.title || after.item_id,
      category: after.category ?? "",
      brand: after.brand ?? "",
      shop_id: after.shop_id ?? "",
      price: typeof after.price === "number" ? after.price : 0,
      image_url: after.image_url ?? "",
      before_rank: beforeRank,
      after_rank: afterRank,
      movement,
      rank_delta:
        beforeRank !== null && afterRank !== null ? beforeRank - afterRank : null,
      before_score: beforeScore,
      after_score: afterScore,
      score_delta:
        beforeScore !== null && afterScore !== null
          ? round6(afterScore - beforeScore)
          : null,
      ...(after.sub_scores ? { sub_scores: { ...after.sub_scores } } : {}),
      matched_rules: hitsFor(after),
    });
  }

  const blockedItems: SerpItemDiff[] = [];
  for (const blockedId of blockedIds) {
    if (afterById.has(blockedId)) continue;
    const before = beforeById.get(blockedId);
    const synthetic: SandboxSearchItem = before ?? {
      item_id: blockedId,
      title: blockedId,
      score: 0,
      rank: 0,
      category: "",
      brand: "",
      shop_id: "",
      price: 0,
      image_url: "",
      attributes: {},
      raw: {},
    };
    blockedItems.push({
      item_id: blockedId,
      title: synthetic.title || blockedId,
      category: synthetic.category ?? "",
      brand: synthetic.brand ?? "",
      shop_id: synthetic.shop_id ?? "",
      price: typeof synthetic.price === "number" ? synthetic.price : 0,
      image_url: synthetic.image_url ?? "",
      before_rank: before?.rank ?? null,
      after_rank: null,
      movement: "blocked",
      rank_delta: null,
      before_score: typeof before?.score === "number" ? before.score : null,
      after_score: null,
      score_delta: null,
      matched_rules: dedupeHits([
        ...queryHits,
        ...activeRules
          .filter((rule) => rule.type === "block" && itemMatchesRule(rule, synthetic))
          .map((rule) => hitOf(rule, "item")),
        ...(warningHitsByItem.get(blockedId) ?? []),
      ]),
    });
  }
  for (const before of beforeItems) {
    if (seen.has(before.item_id) || blockedIds.has(before.item_id)) continue;
    seen.add(before.item_id);
    items.push({
      item_id: before.item_id,
      title: before.title || before.item_id,
      category: before.category ?? "",
      brand: before.brand ?? "",
      shop_id: before.shop_id ?? "",
      price: typeof before.price === "number" ? before.price : 0,
      image_url: before.image_url ?? "",
      before_rank: before.rank ?? null,
      after_rank: null,
      movement: "blocked",
      rank_delta: null,
      before_score: typeof before.score === "number" ? before.score : null,
      after_score: null,
      score_delta: null,
      matched_rules: hitsFor(before),
    });
  }

  const allMatched = dedupeHits([
    ...queryHits,
    ...[...warningHitsByRule.values()].flatMap((list) => list),
  ]);
  const conflicts: ConflictSummary = input.conflicts ?? {
    blocking: [],
    warnings: [],
    conflicts: [],
  };
  return {
    query: input.query,
    effective_query: input.result.effective_query,
    expanded_queries: input.result.expanded_queries ?? [],
    items,
    blocked_items: blockedItems,
    matched_rules: allMatched,
    conflicts,
    warnings: (input.result.warnings ?? []).map(
      (warning) => warning as unknown as Record<string, unknown>,
    ),
    policy_blocked: input.result.policy_blocked,
  };
}
