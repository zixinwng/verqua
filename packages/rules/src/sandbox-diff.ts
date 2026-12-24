import { normalizeQuery } from "@verqua/shared";
import { matchQuery, type RuntimeResult, type RuntimeWarning, type SandboxSearchItem } from "@verqua/runtime";
import type { ConflictEntry, ConflictSummary } from "./rules/conflicts.js";

export type SandboxOutcome = "improved" | "unchanged" | "regressed";
export type SandboxItemMovement = "up" | "down" | "new" | "blocked" | "dropped" | "same";

export interface SandboxAppliedRule {
  rule_id: string;
  type: string;
  match: { mode: string; pattern: string };
  priority: number;
  group_name: string | null;
  ruleset_id?: string;
  ruleset_slug?: string;
  ruleset_version?: string;
}

export interface SandboxDiffItem {
  item_id: string;
  title: string;
  before_title?: string;
  after_title?: string;
  category: string;
  brand: string;
  price: number;
  before_rank: number | null;
  after_rank: number | null;
  rank_delta: number | null;
  before_score: number | null;
  after_score: number | null;
  score_delta: number | null;
  movement: SandboxItemMovement;
}

export interface SandboxQueryCounts {
  up: number;
  down: number;
  new: number;
  dropped: number;
  blocked: number;
}

export interface SandboxQueryCoverage {
  rewritten: boolean;
  expanded: boolean;
  applied_rules_count: number;
}

export interface SandboxQueryDiff {
  index: number;
  query: string;
  effective_query: string;
  expanded_queries: string[];
  outcome: SandboxOutcome;
  has_conflict: boolean;
  conflict_codes: string[];
  counts: SandboxQueryCounts;
  coverage: SandboxQueryCoverage;
  applied_rules: SandboxAppliedRule[];
  items: SandboxDiffItem[];
  blocked_item_ids: string[];
  warnings: RuntimeWarning[];
}

export interface SandboxBatchSummary {
  total: number;
  improved: number;
  unchanged: number;
  regressed: number;
  conflict_queries: number;
  coverage: {
    changed_queries: number;
    rewritten_queries: number;
    matched_queries: number;
    expanded_queries: number;
  };
  totals: SandboxQueryCounts;
}

export interface BuildQueryDiffInput {
  index: number;
  query: string;
  beforeItems: SandboxSearchItem[];
  result: Pick<
    RuntimeResult,
    | "items"
    | "effective_query"
    | "expanded_queries"
    | "policy_blocked"
    | "blocked_item_ids"
    | "warnings"
  >;
  appliedRules?: SandboxAppliedRule[];
  conflicts?: ConflictSummary;
}

const RISK_WARNING_CODES = new Set([
  "pin_globally_blocked",
  "pin_missing",
  "fallback_item_missing",
  "GLOBAL_BLOCKLIST_OVERRIDES_PIN",
  "STAGE_FAILED_OPEN",
  "RULE_HOOK_OMITTED",
  "PIN_POSITION_CLAMPED",
]);

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function conflictEntryMatches(entry: ConflictEntry, input: BuildQueryDiffInput): boolean {
  const appliedIds = new Set((input.appliedRules ?? []).map((rule) => rule.rule_id));
  if (entry.rule_ids.some((id) => appliedIds.has(id))) return true;
  const match = entry.match;
  if (!match) return false;
  if (match.mode === "any") return true;
  const normalized = normalizeQuery(input.query);
  const effective = normalizeQuery(input.result.effective_query ?? input.query);
  try {
    return (
      matchQuery(match as never, normalized) ||
      (effective !== normalized && matchQuery(match as never, effective))
    );
  } catch {
    return false;
  }
}

export function collectQueryConflictCodes(input: BuildQueryDiffInput): string[] {
  const codes: string[] = [];
  const seen = new Set<string>();
  const push = (code: string) => {
    if (!code || seen.has(code)) return;
    seen.add(code);
    codes.push(code);
  };
  const summary = input.conflicts;
  if (summary) {
    const seenEntries = new Set<string>();
    for (const entry of [...(summary.blocking ?? []), ...(summary.warnings ?? [])]) {
      const key = `${entry.severity}:${entry.code}:${entry.match?.mode ?? ""}:${entry.match?.pattern ?? ""}`;
      if (seenEntries.has(key)) continue;
      seenEntries.add(key);
      if (conflictEntryMatches(entry, input)) push(entry.code);
    }
  }
  for (const warning of input.result.warnings ?? []) {
    if (RISK_WARNING_CODES.has(warning.code)) push(warning.code);
  }
  return codes;
}

export function buildSandboxQueryDiff(input: BuildQueryDiffInput): SandboxQueryDiff {
  const beforeMap = new Map<string, SandboxSearchItem>();
  for (const item of input.beforeItems) {
    if (item && typeof item.item_id === "string" && !beforeMap.has(item.item_id)) {
      beforeMap.set(item.item_id, item);
    }
  }
  const afterMap = new Map<string, SandboxSearchItem>();
  for (const item of input.result.items) {
    if (item && typeof item.item_id === "string" && !afterMap.has(item.item_id)) {
      afterMap.set(item.item_id, item);
    }
  }
  const blockedIds = new Set(input.result.blocked_item_ids ?? []);
  const policyBlocked = Boolean(input.result.policy_blocked);

  const orderedIds: string[] = [];
  const seen = new Set<string>();
  for (const item of input.result.items) {
    if (item && !seen.has(item.item_id)) {
      seen.add(item.item_id);
      orderedIds.push(item.item_id);
    }
  }
  const beforeOnly = [...beforeMap.values()]
    .filter((item) => !seen.has(item.item_id))
    .sort((a, b) => (numberOrNull(a.rank) ?? 0) - (numberOrNull(b.rank) ?? 0));
  for (const item of beforeOnly) orderedIds.push(item.item_id);

  const counts: SandboxQueryCounts = { up: 0, down: 0, new: 0, dropped: 0, blocked: 0 };
  const items: SandboxDiffItem[] = [];
  for (const id of orderedIds) {
    const before = beforeMap.get(id);
    const after = afterMap.get(id);
    const beforeRank = numberOrNull(before?.rank);
    const afterRank = numberOrNull(after?.rank);
    const beforeScore = numberOrNull(before?.score);
    const afterScore = numberOrNull(after?.score);
    const isBlocked = policyBlocked || blockedIds.has(id);
    let movement: SandboxItemMovement;
    if (isBlocked && (beforeRank !== null || afterRank === null)) {
      movement = "blocked";
    } else if (beforeRank === null) {
      movement = "new";
    } else if (afterRank === null) {
      movement = "dropped";
    } else if (afterRank < beforeRank) {
      movement = "up";
    } else if (afterRank > beforeRank) {
      movement = "down";
    } else {
      movement = "same";
    }
    if (movement !== "same") counts[movement] += 1;
    const source = after ?? before;
    items.push({
      item_id: id,
      title: source?.title ?? "",
      ...(before ? { before_title: before.title ?? "" } : {}),
      ...(after ? { after_title: after.title ?? "" } : {}),
      category: source?.category ?? "",
      brand: source?.brand ?? "",
      price: typeof source?.price === "number" ? source.price : 0,
      before_rank: beforeRank,
      after_rank: afterRank,
      rank_delta:
        beforeRank !== null && afterRank !== null ? beforeRank - afterRank : null,
      before_score: beforeScore,
      after_score: afterScore,
      score_delta:
        beforeScore !== null && afterScore !== null ? round6(afterScore - beforeScore) : null,
      movement,
    });
  }

  const effectiveQuery = input.result.effective_query ?? input.query;
  const expandedQueries = Array.isArray(input.result.expanded_queries)
    ? input.result.expanded_queries
    : [];
  const rewritten = effectiveQuery !== input.query;
  const regressed =
    policyBlocked ||
    counts.blocked > 0 ||
    ((counts.down + counts.dropped) > 0 && counts.up === 0 && counts.new === 0);
  const improved =
    !regressed &&
    (counts.up > 0 || counts.new > 0 || rewritten || expandedQueries.length > 0);
  const outcome: SandboxOutcome = regressed ? "regressed" : improved ? "improved" : "unchanged";
  const conflictCodes = collectQueryConflictCodes(input);
  const appliedRules = input.appliedRules ?? [];

  return {
    index: input.index,
    query: input.query,
    effective_query: effectiveQuery,
    expanded_queries: [...expandedQueries],
    outcome,
    has_conflict: conflictCodes.length > 0,
    conflict_codes: conflictCodes,
    counts,
    coverage: {
      rewritten,
      expanded: expandedQueries.length > 0,
      applied_rules_count: appliedRules.length,
    },
    applied_rules: appliedRules,
    items,
    blocked_item_ids: [...(input.result.blocked_item_ids ?? [])],
    warnings: [...(input.result.warnings ?? [])],
  };
}

export function summarizeSandboxQueries(diffs: SandboxQueryDiff[]): SandboxBatchSummary {
  const summary: SandboxBatchSummary = {
    total: diffs.length,
    improved: 0,
    unchanged: 0,
    regressed: 0,
    conflict_queries: 0,
    coverage: {
      changed_queries: 0,
      rewritten_queries: 0,
      matched_queries: 0,
      expanded_queries: 0,
    },
    totals: { up: 0, down: 0, new: 0, dropped: 0, blocked: 0 },
  };
  for (const diff of diffs) {
    summary[diff.outcome] += 1;
    if (diff.has_conflict) summary.conflict_queries += 1;
    if (diff.outcome !== "unchanged" || diff.items.some((item) => item.movement !== "same")) {
      summary.coverage.changed_queries += 1;
    }
    if (diff.coverage.rewritten) summary.coverage.rewritten_queries += 1;
    if (diff.coverage.expanded) summary.coverage.expanded_queries += 1;
    if (diff.applied_rules.length > 0) summary.coverage.matched_queries += 1;
    summary.totals.up += diff.counts.up;
    summary.totals.down += diff.counts.down;
    summary.totals.new += diff.counts.new;
    summary.totals.dropped += diff.counts.dropped;
    summary.totals.blocked += diff.counts.blocked;
  }
  return summary;
}
