import { normalizeQuery } from "@verqua/shared";
import { RulesError } from "./errors.js";
import {
  rulesNow,
  type RuleItemRow,
  type RulesRuntime,
} from "./model.js";
import {
  getActiveBlocklistEnvelope,
  getMainRulesetRow,
  getRulesetRow,
  loadRulesetItemRows,
} from "./rulesets.js";
import { applyOverlayPatchToMainItems, snapshotToConflictRule } from "./merge.js";
import { detectConflicts, type ConflictSummary } from "./rules/conflicts.js";
import { BLOCKLIST_DIMENSIONS, type BlocklistDimension } from "./db/schema.shared.js";

export interface RuleDiagnosticItem {
  id: string;
  rule_id: string;
  type: string;
  match_mode: string;
  match_pattern: string;
  priority: number;
  group_name: string | null;
  expires_at?: string | null;
  reason?: string;
  shadowed_by?: string;
}

export interface RulesetDiagnostics {
  ruleset_id: string;
  expired_rules: RuleDiagnosticItem[];
  shadowed_rules: RuleDiagnosticItem[];
  disabled_rules: RuleDiagnosticItem[];
  conflicts?: ConflictSummary;
  summary: {
    total_rules: number;
    expired_count: number;
    shadowed_count: number;
    disabled_count: number;
    blocking_conflict_count?: number;
    warning_conflict_count?: number;
    healthy: boolean;
  };
}

function toDiagnosticItem(row: RuleItemRow): RuleDiagnosticItem {
  return {
    id: row.id,
    rule_id: row.id,
    type: row.type,
    match_mode: row.match_mode,
    match_pattern: row.match_pattern,
    priority: Number(row.priority ?? 0),
    group_name: row.group_name ?? null,
  };
}

export async function diagnoseRuleset(
  runtime: RulesRuntime,
  tenantId: string,
  rulesetId: string,
): Promise<RulesetDiagnostics> {
  const ruleset = await getRulesetRow(runtime, tenantId, rulesetId);
  const rows = await loadRulesetItemRows(runtime, tenantId, rulesetId);
  const now = rulesNow(runtime);
  const nowMs = now.getTime();
  const expired: RuleDiagnosticItem[] = [];
  const disabled: RuleDiagnosticItem[] = [];
  const shadowed: RuleDiagnosticItem[] = [];

  const ordered = [...rows].sort(
    (left, right) =>
      Number(right.priority ?? 0) - Number(left.priority ?? 0) ||
      left.id.localeCompare(right.id),
  );
  const seen = new Map<string, RuleItemRow>();
  for (const row of ordered) {
    if (!row.enabled) {
      disabled.push({ ...toDiagnosticItem(row), reason: "disabled" });
      continue;
    }
    if (row.expires_at) {
      const expiry = Date.parse(row.expires_at);
      if (Number.isFinite(expiry) && expiry <= nowMs) {
        expired.push({
          ...toDiagnosticItem(row),
          expires_at: row.expires_at,
          reason: "expired",
        });
      }
    }
    if ((row.op ?? "add") !== "add") continue;
    const key = `${row.type}\u0000${row.match_mode}\u0000${row.match_pattern}`;
    const previous = seen.get(key);
    if (previous) {
      shadowed.push({
        ...toDiagnosticItem(row),
        reason: "shadowed_by_higher_priority_rule",
        shadowed_by: previous.id,
      });
    } else {
      seen.set(key, row);
    }
  }

  let conflicts: ConflictSummary | undefined;
  const blocklist = await getActiveBlocklistEnvelope(runtime, tenantId, ruleset.project_id);
  if ((ruleset.kind ?? "overlay") === "overlay") {
    const main = await getMainRulesetRow(runtime, tenantId, ruleset.project_id);
    if (main) {
      const mainRows = await loadRulesetItemRows(runtime, tenantId, main.id);
      const { nextItems } = applyOverlayPatchToMainItems(mainRows, rows, {
        ruleset_id: ruleset.id,
      });
      conflicts = detectConflicts(nextItems.map(snapshotToConflictRule), { now, blocklist });
    }
  }
  if (!conflicts) {
    conflicts = detectConflicts(
      rows.map((row) => ({
        id: row.id,
        type: row.type,
        match_mode: row.match_mode,
        match_pattern: row.match_pattern,
        priority: Number(row.priority ?? 0),
        payload: JSON.parse(row.payload_json || "{}"),
        starts_at: row.starts_at,
        expires_at: row.expires_at,
        enabled: Boolean(row.enabled),
      })),
      { now, blocklist },
    );
  }

  return {
    ruleset_id: rulesetId,
    expired_rules: expired,
    shadowed_rules: shadowed,
    disabled_rules: disabled,
    conflicts,
    summary: {
      total_rules: rows.length,
      expired_count: expired.length,
      shadowed_count: shadowed.length,
      disabled_count: disabled.length,
      blocking_conflict_count: conflicts.blocking.length,
      warning_conflict_count: conflicts.warnings.length,
      healthy:
        expired.length === 0 &&
        shadowed.length === 0 &&
        disabled.length === 0 &&
        conflicts.blocking.length === 0,
    },
  };
}

export interface BlocklistImpactInput {
  project_id?: string | null;
  dimension: BlocklistDimension | string;
  value: string;
  match_mode?: "exact" | "contains";
}

export interface BlocklistImpactResult {
  project_id: string | null;
  dimension: string;
  value: string;
  match_mode: "exact" | "contains";
  matched_queries: number;
  estimated_daily_pv: number;
  sample_queries: string[];
}

function matchesValue(query: string, expected: string, mode: "exact" | "contains"): boolean {
  const normalizedQuery = normalizeQuery(query);
  const normalizedValue = normalizeQuery(expected);
  return mode === "exact"
    ? normalizedQuery === normalizedValue
    : normalizedQuery.includes(normalizedValue);
}

export async function estimateBlocklistImpact(
  runtime: RulesRuntime,
  tenantId: string,
  input: BlocklistImpactInput,
): Promise<BlocklistImpactResult> {
  if (!BLOCKLIST_DIMENSIONS.includes(input.dimension as BlocklistDimension)) {
    throw new RulesError(422, "invalid_params", `Invalid blocklist dimension: ${input.dimension}`);
  }
  const value = typeof input.value === "string" ? input.value.trim() : "";
  if (!value) throw new RulesError(422, "invalid_params", "value is required");
  const matchMode = input.match_mode === "exact" ? "exact" : "contains";
  const projectId =
    input.project_id === null || input.project_id === undefined
      ? null
      : input.project_id;

  if (input.dimension !== "blocked_query") {
    return {
      project_id: projectId,
      dimension: input.dimension,
      value,
      match_mode: matchMode,
      matched_queries: 0,
      estimated_daily_pv: 0,
      sample_queries: [],
    };
  }

  const pvByQuery = new Map<string, number>();
  try {
    const evalRows = projectId
      ? await runtime.db.all<{ text: string; daily_pv: number | null }>(
          `SELECT text, daily_pv FROM eval_queries WHERE tenant_id = ? AND project_id = ?`,
          [tenantId, projectId],
        )
      : await runtime.db.all<{ text: string; daily_pv: number | null }>(
          `SELECT text, daily_pv FROM eval_queries WHERE tenant_id = ?`,
          [tenantId],
        );
    for (const row of evalRows) {
      if (!row.text || !matchesValue(row.text, value, matchMode)) continue;
      const pv = Number(row.daily_pv ?? 0);
      const existing = pvByQuery.get(row.text) ?? 0;
      pvByQuery.set(row.text, Math.max(existing, Number.isFinite(pv) ? pv : 0));
    }
  } catch {
    // eval_queries table may be absent in isolated rules databases.
  }
  try {
    const caseRows = projectId
      ? await runtime.db.all<{ query: string; affected_pv: number | null }>(
          `SELECT query, affected_pv FROM case_items WHERE tenant_id = ? AND project_id = ?`,
          [tenantId, projectId],
        )
      : await runtime.db.all<{ query: string; affected_pv: number | null }>(
          `SELECT query, affected_pv FROM case_items WHERE tenant_id = ?`,
          [tenantId],
        );
    for (const row of caseRows) {
      if (!row.query || !matchesValue(row.query, value, matchMode)) continue;
      const pv = Number(row.affected_pv ?? 0);
      if (!pvByQuery.has(row.query)) {
        pvByQuery.set(row.query, Number.isFinite(pv) ? pv : 0);
      }
    }
  } catch {
    // case_items table may be absent in isolated rules databases.
  }

  const queries = [...pvByQuery.keys()];
  const estimatedDailyPv = [...pvByQuery.values()].reduce(
    (sum, value) => sum + (Number.isFinite(value) ? value : 0),
    0,
  );
  return {
    project_id: projectId,
    dimension: input.dimension,
    value,
    match_mode: matchMode,
    matched_queries: queries.length,
    estimated_daily_pv: estimatedDailyPv,
    sample_queries: queries.slice(0, 10),
  };
}
