import type {
  CompiledGlobalBlocklistEnvelope,
  MatchMode,
  RuleType,
} from "@verqua/shared";
import { normalizeQuery } from "@verqua/shared";
import { inspectRegex } from "@verqua/runtime";
import { compilePayload } from "./compiler.js";
import type { AuthoringPayload } from "./schemas.js";

export interface ConflictRule {
  id: string;
  type: RuleType;
  match_mode: MatchMode;
  match_pattern: string;
  priority: number;
  payload: AuthoringPayload;
  starts_at: string | null;
  expires_at: string | null;
  enabled: boolean;
}

export interface ConflictEntry {
  severity: "blocking" | "warning";
  code: string;
  rule_ids: string[];
  match: { mode: MatchMode; pattern: string };
  detail: Record<string, unknown>;
}

export interface ConflictSummary {
  blocking: ConflictEntry[];
  warnings: ConflictEntry[];
  conflicts: ConflictEntry[];
}

function matchKey(rule: ConflictRule): string {
  if (rule.match_mode === "any") return "any:";
  if (rule.match_mode === "regex") return `regex:${rule.match_pattern}`;
  return `${rule.match_mode}:${normalizeQuery(rule.match_pattern)}`;
}

function compiled(rule: ConflictRule): Record<string, unknown> {
  return compilePayload(rule.type, rule.payload);
}

function pinItems(rule: ConflictRule): Array<{ item_id: string; position: number }> {
  if (rule.type !== "pin") return [];
  const value = compiled(rule).pins;
  return Array.isArray(value)
    ? (value as Array<{ item_id: string; position: number }>)
    : [];
}

function blockItemIds(rule: ConflictRule): string[] {
  if (rule.type !== "block") return [];
  const value = compiled(rule).item_ids;
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function adjustmentTargets(rule: ConflictRule): string[] {
  if (rule.type !== "boost" && rule.type !== "bury") return [];
  const payload = compiled(rule);
  const targets: string[] = [];
  for (const key of ["item_ids", "categories", "brands", "shops"] as const) {
    const values = payload[key];
    if (!Array.isArray(values)) continue;
    for (const value of values) {
      if (typeof value === "string") targets.push(`${key}:${value}`);
    }
  }
  const parentCategory =
    typeof payload.parent_category === "string" ? payload.parent_category : "";
  const subCategories = Array.isArray(payload.sub_categories)
    ? payload.sub_categories.filter((entry): entry is string => typeof entry === "string")
    : [];
  if (parentCategory) {
    if (subCategories.length === 0) targets.push(`categories:${parentCategory}`);
    for (const sub of subCategories) {
      targets.push(`categories:${parentCategory}/${sub}`);
    }
  }
  const attrMatch = payload.attr_match;
  if (attrMatch && typeof attrMatch === "object" && !Array.isArray(attrMatch)) {
    for (const [key, value] of Object.entries(attrMatch as Record<string, unknown>)) {
      const list = Array.isArray(value) ? value : [value];
      for (const entry of list) targets.push(`attr:${key}=${String(entry)}`);
    }
  }
  return targets;
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function detectConflicts(
  rules: ConflictRule[],
  options: { now: Date; blocklist?: CompiledGlobalBlocklistEnvelope },
): ConflictSummary {
  const enabled = rules.filter((rule) => rule.enabled);
  const blocking: ConflictEntry[] = [];
  const warnings: ConflictEntry[] = [];
  const groups = new Map<string, ConflictRule[]>();
  for (const rule of enabled) {
    const key = matchKey(rule);
    const bucket = groups.get(key);
    if (bucket) bucket.push(rule);
    else groups.set(key, [rule]);
  }
  const matchOf = (rule: ConflictRule) => ({
    mode: rule.match_mode,
    pattern: rule.match_pattern,
  });

  for (const bucket of groups.values()) {
    const writes = bucket.filter((rule) => rule.type === "rewrite");
    if (writes.length > 1) {
      const targets = [
        ...new Set(
          writes.map((rule) => String(compiled(rule).target_query ?? "")),
        ),
      ];
      if (targets.length > 1) {
        blocking.push({
          severity: "blocking",
          code: "rewrite_target_conflict",
          rule_ids: writes.map((rule) => rule.id),
          match: matchOf(writes[0]!),
          detail: { targets: targets.sort() },
        });
      }
    }

    const pins = bucket.filter((rule) => rule.type === "pin");
    const blocks = bucket.filter((rule) => rule.type === "block");
    for (const pin of pins) {
      for (const pinned of pinItems(pin)) {
        const blockers = blocks.filter((block) =>
          blockItemIds(block).includes(pinned.item_id),
        );
        if (blockers.length > 0) {
          blocking.push({
            severity: "blocking",
            code: "pin_block_conflict",
            rule_ids: [pin.id, ...blockers.map((block) => block.id)],
            match: matchOf(pin),
            detail: { item_id: pinned.item_id },
          });
        }
      }
    }

    const positions = new Map<number, Map<string, Set<string>>>();
    for (const pin of pins) {
      for (const pinned of pinItems(pin)) {
        const byItem = positions.get(pinned.position) ?? new Map<string, Set<string>>();
        const owners = byItem.get(pinned.item_id) ?? new Set<string>();
        owners.add(pin.id);
        byItem.set(pinned.item_id, owners);
        positions.set(pinned.position, byItem);
      }
    }
    for (const [position, byItem] of positions) {
      if (byItem.size < 2) continue;
      const ruleIds = [...byItem.values()].flatMap((owners) => [...owners]);
      blocking.push({
        severity: "blocking",
        code: "pin_position_conflict",
        rule_ids: [...new Set(ruleIds)],
        match: matchOf(pins[0]!),
        detail: { position, item_ids: [...byItem.keys()].sort() },
      });
    }
  }

  for (const rule of enabled) {
    if (rule.match_mode !== "regex") continue;
    const inspection = inspectRegex(rule.match_pattern);
    if (inspection.safe) continue;
    blocking.push({
      severity: "blocking",
      code: inspection.code,
      rule_ids: [rule.id],
      match: matchOf(rule),
      detail: { reason: inspection.reason },
    });
  }

  const blockedItems = new Set(options.blocklist?.blocked_items ?? []);
  if (blockedItems.size > 0) {
    for (const rule of enabled) {
      if (rule.type !== "pin") continue;
      for (const pinned of pinItems(rule)) {
        if (!blockedItems.has(pinned.item_id)) continue;
        warnings.push({
          severity: "warning",
          code: "pin_globally_blocked",
          rule_ids: [rule.id],
          match: matchOf(rule),
          detail: {
            item_id: pinned.item_id,
            message: "The active global blocklist overrides this pin",
          },
        });
      }
    }
  }

  const stacking = new Map<
    string,
    { rules: Set<string>; multiplier: number; add: number }
  >();
  for (const rule of enabled) {
    if (rule.type !== "boost" && rule.type !== "bury") continue;
    for (const target of adjustmentTargets(rule)) {
      const bucket =
        stacking.get(target) ?? { rules: new Set<string>(), multiplier: 1, add: 0 };
      bucket.rules.add(rule.id);
      const payload = compiled(rule);
      if (payload.mode === "multiply" && typeof payload.multiplier === "number") {
        bucket.multiplier *= payload.multiplier;
      }
      if (rule.type === "boost" && payload.mode === "add" && typeof payload.add === "number") {
        bucket.add += payload.add;
      }
      stacking.set(target, bucket);
    }
  }
  for (const [target, bucket] of stacking) {
    if (bucket.rules.size < 2) continue;
    const index = target.indexOf(":");
    const dimension = index === -1 ? target : target.slice(0, index);
    const value = index === -1 ? "" : target.slice(index + 1);
    warnings.push({
      severity: "warning",
      code: "boost_bury_stacking",
      rule_ids: [...bucket.rules],
      match: { mode: "any", pattern: "" },
      detail: {
        dimension,
        value,
        composite_multiplier: round6(bucket.multiplier),
        composite_add: round6(bucket.add),
      },
    });
  }

  const expiring = enabled.filter((rule) => {
    if (!rule.expires_at) return false;
    const expiry = Date.parse(rule.expires_at);
    return (
      Number.isFinite(expiry) &&
      expiry <= options.now.getTime() + 60 * 60 * 1000
    );
  });
  if (expiring.length > 0) {
    warnings.push({
      severity: "warning",
      code: "rule_expiring_soon",
      rule_ids: expiring.map((rule) => rule.id),
      match: { mode: "any", pattern: "" },
      detail: { now: options.now.toISOString() },
    });
  }

  return { blocking, warnings, conflicts: [...blocking, ...warnings] };
}
