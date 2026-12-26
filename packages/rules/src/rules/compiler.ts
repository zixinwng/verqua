import type {
  CompiledRule,
  CompiledRulesetEnvelope,
  MatchMode,
  RuleConditions,
  RulePatchOp,
  RulePayload,
  RuleType,
  RulesetKind,
} from "@verqua/shared";
import type {
  AuthoringPayload,
  BlockPayload,
  BoostPayload,
  BuryPayload,
  FallbackPayload,
  PinPayload,
  RewritePayload,
  SynonymPayload,
} from "./schemas.js";

export interface RuleSource {
  id: string;
  type: RuleType;
  match_mode: MatchMode;
  match_pattern: string;
  priority: number;
  payload: AuthoringPayload;
  starts_at: string | null;
  expires_at: string | null;
  enabled: boolean;
  conditions?: RuleConditions | null;
  op?: RulePatchOp;
  target_main_rule_id?: string | null;
}

function unique(values: readonly string[] | undefined): string[] {
  return [...new Set(values ?? [])];
}

function attrMatch(
  attrKey: string | undefined,
  values: readonly string[] | undefined,
): Record<string, string | string[]> {
  if (!attrKey) return {};
  const uniqueValues = unique(values);
  if (uniqueValues.length === 0) return {};
  return {
    [attrKey]: uniqueValues.length === 1 ? uniqueValues[0]! : uniqueValues,
  };
}

function directMutableFields(payload: {
  item_ids?: string[];
  categories?: string[];
  brands?: string[];
  shops?: string[];
  attr_match?: Record<string, string | number | Array<string | number>>;
}): Record<string, unknown> {
  return {
    item_ids: unique(payload.item_ids),
    categories: unique(payload.categories),
    brands: unique(payload.brands),
    ...(payload.shops !== undefined ? { shops: unique(payload.shops) } : {}),
    attr_match: payload.attr_match ?? {},
  };
}

function hasCategoryHierarchy(payload: {
  parent_category?: string;
  sub_categories?: string[];
}): boolean {
  return Boolean(
    (typeof payload.parent_category === "string" && payload.parent_category.trim() !== "") ||
      (payload.sub_categories && payload.sub_categories.length > 0),
  );
}

function hierarchyFields(payload: {
  parent_category?: string;
  sub_categories?: string[];
}): Record<string, unknown> {
  if (!hasCategoryHierarchy(payload)) return {};
  return {
    parent_category: payload.parent_category ?? "",
    sub_categories: unique(payload.sub_categories),
  };
}

export function compilePayload(
  type: RuleType,
  payload: AuthoringPayload,
): Record<string, unknown> {
  switch (type) {
    case "rewrite": {
      const rewrite = payload as RewritePayload;
      return { target_query: rewrite.target_query };
    }
    case "synonym": {
      const synonym = payload as SynonymPayload;
      return { direction: synonym.direction, terms: unique(synonym.terms) };
    }
    case "fallback": {
      const fallback = payload as FallbackPayload;
      if (fallback.strategy === "inject_items") {
        return {
          min_results: fallback.min_results,
          strategy: fallback.strategy,
          fallback_item_ids: unique(
            fallback.item_ids ?? fallback.fallback_item_ids,
          ),
        };
      }
      return {
        min_results: fallback.min_results,
        strategy: fallback.strategy,
        fallback_query: fallback.fallback_query ?? null,
      };
    }
    case "boost": {
      const boost = payload as BoostPayload;
      const boostHierarchy = hasCategoryHierarchy(boost);
      const extraBoostFields: Record<string, unknown> = {
        ...(boost.apply_stage ? { apply_stage: boost.apply_stage } : {}),
        ...(boost.field_conditions && boost.field_conditions.length > 0
          ? { field_conditions: boost.field_conditions }
          : {}),
      };
      if (
        boost.scope !== undefined &&
        (boost.values !== undefined || boostHierarchy) &&
        boost.item_ids === undefined &&
        boost.categories === undefined &&
        boost.brands === undefined &&
        boost.shops === undefined &&
        boost.attr_match === undefined
      ) {
        const compiled: Record<string, unknown> = {
          item_ids: boost.scope === "items" ? unique(boost.values) : [],
          categories:
            boost.scope === "categories" && !boostHierarchy ? unique(boost.values) : [],
          brands: boost.scope === "brands" ? unique(boost.values) : [],
          ...(boost.scope === "shops" ? { shops: unique(boost.values) } : {}),
          attr_match:
            boost.scope === "attr" ? attrMatch(boost.attr_key, boost.values) : {},
          mode: boost.mode,
          ...(boostHierarchy ? hierarchyFields(boost) : {}),
          ...extraBoostFields,
        };
        if (boost.mode === "multiply") {
          compiled.multiplier = boost.weight ?? boost.multiplier;
        } else {
          compiled.add = boost.weight ?? boost.add;
        }
        return compiled;
      }
      const compiled: Record<string, unknown> = {
        ...directMutableFields(boost),
        mode: boost.mode,
        ...(boostHierarchy ? hierarchyFields(boost) : {}),
        ...extraBoostFields,
      };
      if (boost.mode === "multiply") {
        compiled.multiplier = boost.multiplier ?? boost.weight;
      } else {
        compiled.add = boost.add ?? boost.weight;
      }
      return compiled;
    }
    case "bury": {
      const bury = payload as BuryPayload;
      const buryHierarchy = hasCategoryHierarchy(bury);
      const extraBuryFields: Record<string, unknown> = {
        ...(bury.apply_stage ? { apply_stage: bury.apply_stage } : {}),
        ...(bury.field_conditions && bury.field_conditions.length > 0
          ? { field_conditions: bury.field_conditions }
          : {}),
      };
      if (
        bury.scope !== undefined &&
        (bury.values !== undefined || buryHierarchy) &&
        bury.item_ids === undefined &&
        bury.categories === undefined &&
        bury.brands === undefined &&
        bury.shops === undefined &&
        bury.attr_match === undefined
      ) {
        const compiled: Record<string, unknown> = {
          item_ids: bury.scope === "items" ? unique(bury.values) : [],
          categories:
            bury.scope === "categories" && !buryHierarchy ? unique(bury.values) : [],
          brands: bury.scope === "brands" ? unique(bury.values) : [],
          ...(bury.scope === "shops" ? { shops: unique(bury.values) } : {}),
          attr_match:
            bury.scope === "attr" ? attrMatch(bury.attr_key, bury.values) : {},
          mode: bury.mode,
          ...(buryHierarchy ? hierarchyFields(bury) : {}),
          ...extraBuryFields,
        };
        if (bury.mode === "multiply") {
          compiled.multiplier = bury.weight ?? bury.multiplier;
        }
        return compiled;
      }
      const compiled: Record<string, unknown> = {
        ...directMutableFields(bury),
        mode: bury.mode,
        ...(buryHierarchy ? hierarchyFields(bury) : {}),
        ...extraBuryFields,
      };
      if (bury.mode === "multiply") {
        compiled.multiplier = bury.multiplier ?? bury.weight;
      }
      return compiled;
    }
    case "pin": {
      const pin = payload as PinPayload;
      return {
        pins: pin.pins.map((entry) => ({
          item_id: entry.item_id,
          position: entry.position,
        })),
      };
    }
    case "block": {
      const block = payload as BlockPayload;
      const extraBlockFields: Record<string, unknown> = {
        ...(block.field_conditions && block.field_conditions.length > 0
          ? { field_conditions: block.field_conditions }
          : {}),
      };
      if (
        block.scope !== undefined &&
        block.values !== undefined &&
        block.item_ids === undefined &&
        block.categories === undefined &&
        block.brands === undefined &&
        block.shops === undefined &&
        block.attr_match === undefined
      ) {
        return {
          item_ids: block.scope === "items" ? unique(block.values) : [],
          categories: block.scope === "categories" ? unique(block.values) : [],
          ...(block.scope === "brands" ? { brands: unique(block.values) } : {}),
          shops: block.scope === "shops" ? unique(block.values) : [],
          attr_match:
            block.scope === "attr" ? attrMatch(block.attr_key, block.values) : {},
          ...extraBlockFields,
        };
      }
      return {
        item_ids: unique(block.item_ids),
        categories: unique(block.categories),
        ...(block.brands !== undefined ? { brands: unique(block.brands) } : {}),
        shops: unique(block.shops),
        attr_match: block.attr_match ?? {},
        ...extraBlockFields,
      };
    }
  }
}

export function compileRule(source: RuleSource): CompiledRule {
  const payload =
    source.op === "disable"
      ? ((source.payload ?? {}) as RulePayload)
      : (compilePayload(source.type, source.payload) as RulePayload);
  return {
    rule_id: source.id,
    type: source.type,
    match: { mode: source.match_mode, pattern: source.match_pattern },
    priority: source.priority,
    starts_at: source.starts_at,
    expires_at: source.expires_at,
    payload,
    ...(source.conditions && Object.keys(source.conditions).length > 0
      ? { conditions: source.conditions }
      : {}),
    ...(source.op && source.op !== "add" ? { op: source.op } : {}),
    ...(source.target_main_rule_id
      ? { target_main_rule_id: source.target_main_rule_id }
      : {}),
  };
}

export interface CompileRulesetInput {
  ruleset_id: string;
  ruleset_slug: string;
  ruleset_version: string;
  status: string;
  compiled_at: string;
  rules: RuleSource[];
  ruleset_kind?: RulesetKind;
  base_main_version?: string | null;
}

/** Stable order is priority desc, rule_id asc. Disabled rules never ship. */
export function compileRuleset(input: CompileRulesetInput): CompiledRulesetEnvelope {
  const rules = input.rules
    .filter((rule) => rule.enabled)
    .sort(
      (left, right) =>
        right.priority - left.priority || left.id.localeCompare(right.id),
    )
    .map((rule) => compileRule(rule));
  return {
    schema_version: "2.0",
    ruleset_id: input.ruleset_id,
    ruleset_slug: input.ruleset_slug,
    ruleset_version: input.ruleset_version,
    status: input.status,
    compiled_at: input.compiled_at,
    rules,
    ...(input.ruleset_kind ? { ruleset_kind: input.ruleset_kind } : {}),
    ...(input.base_main_version ? { base_main_version: input.base_main_version } : {}),
  };
}
