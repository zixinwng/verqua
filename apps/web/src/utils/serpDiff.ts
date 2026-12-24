import type { SandboxPreviewResult, SerpItemDiff, SerpQueryDiff, SerpRuleHit } from "../api/types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function deriveSerpQuery(input: {
  query: string;
  beforeItems?: unknown;
  resultItems?: unknown;
  blockedItemIds?: unknown;
  effectiveQuery?: string;
  expandedQueries?: unknown;
  conflicts?: unknown;
  warnings?: unknown;
}): SerpQueryDiff {
  const before = (Array.isArray(input.beforeItems) ? input.beforeItems : []).filter(isRecord);
  const after = (Array.isArray(input.resultItems) ? input.resultItems : []).filter(isRecord);
  const blockedIds = new Set(
    (Array.isArray(input.blockedItemIds) ? input.blockedItemIds : []).filter(
      (entry): entry is string => typeof entry === "string",
    ),
  );
  const beforeById = new Map(before.map((item) => [asString(item.item_id), item]));
  const afterById = new Map(after.map((item) => [asString(item.item_id), item]));
  const seen = new Set<string>();
  const items: SerpItemDiff[] = [];
  const rowOf = (
    item: Record<string, unknown>,
    beforeRow: Record<string, unknown> | undefined,
    movement: SerpItemDiff["movement"],
  ): SerpItemDiff => {
    const beforeRank = asNumber(beforeRow?.rank);
    const afterRank = asNumber(item.rank);
    const beforeScore = asNumber(beforeRow?.score);
    const afterScore = asNumber(item.score);
    return {
      item_id: asString(item.item_id),
      title: asString(item.title) || asString(item.item_id) || "—",
      category: asString(item.category),
      brand: asString(item.brand),
      shop_id: asString(item.shop_id),
      price: asNumber(item.price) ?? 0,
      image_url: asString(item.image_url),
      before_rank: beforeRank,
      after_rank: afterRank,
      movement,
      rank_delta:
        beforeRank !== null && afterRank !== null ? beforeRank - afterRank : null,
      before_score: beforeScore,
      after_score: afterScore,
      score_delta:
        beforeScore !== null && afterScore !== null
          ? Math.round((afterScore - beforeScore) * 1_000_000) / 1_000_000
          : null,
      matched_rules: [],
    };
  };
  for (const item of after) {
    const id = asString(item.item_id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const beforeRow = beforeById.get(id);
    const beforeRank = asNumber(beforeRow?.rank);
    const afterRank = asNumber(item.rank);
    const movement: SerpItemDiff["movement"] = blockedIds.has(id)
      ? "blocked"
      : beforeRank === null || afterRank === null
        ? "new"
        : afterRank < beforeRank
          ? "up"
          : afterRank > beforeRank
            ? "down"
            : "same";
    items.push(rowOf(item, beforeRow, movement));
  }
  const blocked_items: SerpItemDiff[] = [];
  for (const id of blockedIds) {
    if (afterById.has(id)) continue;
    const beforeRow = beforeById.get(id) ?? { item_id: id, title: id };
    blocked_items.push(rowOf(beforeRow, beforeRow, "blocked"));
  }
  for (const beforeRow of before) {
    const id = asString(beforeRow.item_id);
    if (!id || seen.has(id) || blockedIds.has(id)) continue;
    seen.add(id);
    items.push(rowOf(beforeRow, beforeRow, "blocked"));
  }
  const conflictsSource = isRecord(input.conflicts) ? input.conflicts : {};
  const conflicts = {
    blocking: Array.isArray(conflictsSource.blocking) ? conflictsSource.blocking : [],
    warnings: Array.isArray(conflictsSource.warnings) ? conflictsSource.warnings : [],
    conflicts: Array.isArray(conflictsSource.conflicts) ? conflictsSource.conflicts : [],
  };
  return {
    query: input.query,
    effective_query: input.effectiveQuery || input.query,
    expanded_queries: (Array.isArray(input.expandedQueries) ? input.expandedQueries : []).filter(
      (entry): entry is string => typeof entry === "string",
    ),
    items,
    blocked_items,
    matched_rules: [],
    conflicts,
    warnings: (Array.isArray(input.warnings) ? input.warnings : []).filter(isRecord),
    policy_blocked: Boolean(
      (input as { policyBlocked?: boolean }).policyBlocked,
    ),
  };
}

export function serpQueriesFromSandboxPreview(
  preview: SandboxPreviewResult | null,
  query: string,
): SerpQueryDiff[] {
  if (!preview) return [];
  if (preview.serp_diff) return [preview.serp_diff];
  const result = isRecord(preview.result) ? preview.result : {};
  return [
    deriveSerpQuery({
      query,
      beforeItems: preview.before_items,
      resultItems: Array.isArray(result.items) ? result.items : [],
      blockedItemIds: result.blocked_item_ids,
      effectiveQuery: asString(result.effective_query),
      expandedQueries: Array.isArray(result.expanded_queries)
        ? result.expanded_queries
        : [],
      conflicts: preview.conflicts,
      warnings: Array.isArray(result.warnings) ? result.warnings : [],
    }),
  ];
}

export function serpQueriesFromSnapshot(
  snapshot: Record<string, unknown> | null | undefined,
  fallbackQuery = "",
): SerpQueryDiff[] {
  if (!snapshot) return [];
  const queriesRaw = snapshot.queries;
  if (Array.isArray(queriesRaw)) {
    const valid = queriesRaw.filter(
      (entry): entry is SerpQueryDiff =>
        isRecord(entry) && Array.isArray(entry.items) && typeof entry.query === "string",
    );
    if (valid.length > 0) return valid;
  }
  const result = isRecord(snapshot.result) ? snapshot.result : {};
  const query = asString(snapshot.query) || fallbackQuery;
  return [
    deriveSerpQuery({
      query,
      beforeItems: Array.isArray(snapshot.before_items) ? snapshot.before_items : [],
      resultItems: Array.isArray(result.items) ? result.items : [],
      blockedItemIds: result.blocked_item_ids,
      effectiveQuery: asString(result.effective_query),
      expandedQueries: Array.isArray(result.expanded_queries)
        ? result.expanded_queries
        : [],
      conflicts: snapshot.conflicts,
      warnings: Array.isArray(result.warnings) ? result.warnings : [],
    }),
  ];
}

export function serpQueriesFromWorkbench(
  engine: {
    serp_diff?: SerpQueryDiff | null;
    before_items?: unknown;
    after_items?: unknown;
    blocked_item_ids?: unknown;
    effective_query?: string;
    expanded_queries?: unknown;
    warnings?: unknown;
    blocklist_blocked?: boolean;
    matched_rules?: Array<{
      id: string;
      type: string;
      match_mode: string;
      match_pattern: string;
      priority: number;
    }>;
  },
  query: string,
): SerpQueryDiff[] {
  if (engine.serp_diff) return [engine.serp_diff];
  const derived = deriveSerpQuery({
    query,
    beforeItems: engine.before_items ?? [],
    resultItems: engine.after_items ?? [],
    blockedItemIds: engine.blocked_item_ids ?? [],
    effectiveQuery: engine.effective_query ?? query,
    expandedQueries: engine.expanded_queries ?? [],
    warnings: engine.warnings ?? [],
  });
  derived.policy_blocked = Boolean(engine.blocklist_blocked);
  const hits: SerpRuleHit[] = (engine.matched_rules ?? []).map((rule) => ({
    rule_id: rule.id,
    type: rule.type as SerpRuleHit["type"],
    match_mode: rule.match_mode,
    match_pattern: rule.match_pattern,
    priority: rule.priority,
    scope: "query",
  }));
  if (hits.length > 0) {
    for (const item of [...derived.items, ...derived.blocked_items]) {
      if (item.matched_rules.length === 0) item.matched_rules = hits;
    }
    derived.matched_rules = hits;
  }
  return [derived];
}
