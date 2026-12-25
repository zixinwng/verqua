import type {
  FieldCondition,
  PushdownExcludeFilter,
  PushdownScoreBoost,
  RuleApplyStage,
} from "@verqua/shared";
import type {
  BlockPayload,
  BoostPayload,
  BuryPayload,
  CompiledRule,
  SearchAdapter,
} from "../types.js";
import type { HookState } from "./hooks.js";
import type { PipelineDefinition } from "./types.js";

export const BLOCKLIST_PUSHDOWN_RULE_ID = "__blocklist__";

function conditionsFromFields(payload: {
  categories?: string[];
  brands?: string[];
  shops?: string[];
  attr_match?: Record<string, string | number | Array<string | number>>;
  field_conditions?: FieldCondition[];
}): FieldCondition[] {
  const conditions: FieldCondition[] = [];
  if (payload.categories && payload.categories.length > 0) {
    conditions.push({ field: "category", op: "in", values: [...payload.categories] });
  }
  if (payload.brands && payload.brands.length > 0) {
    conditions.push({ field: "brand", op: "in", values: [...payload.brands] });
  }
  if (payload.shops && payload.shops.length > 0) {
    conditions.push({ field: "shop_id", op: "in", values: [...payload.shops] });
  }
  if (payload.attr_match) {
    for (const [key, expected] of Object.entries(payload.attr_match)) {
      const values = Array.isArray(expected) ? expected : [expected];
      if (values.length > 0) {
        conditions.push({ field: key, op: values.length === 1 ? "eq" : "in", values: [...values] });
      }
    }
  }
  if (payload.field_conditions && payload.field_conditions.length > 0) {
    conditions.push(...payload.field_conditions);
  }
  return conditions;
}

export interface CompiledPushdown {
  exclude_filters: PushdownExcludeFilter[];
  score_boosts: PushdownScoreBoost[];
  warnings: Array<{ code: string; message: string; rule_id?: string }>;
}

export function hasExternalRankStage(definition?: PipelineDefinition): boolean {
  if (!definition) return false;
  return definition.stages.some(
    (stage) =>
      (stage.kind === "rank" && stage.provider !== "baseline") ||
      stage.kind === "rerank",
  );
}

/**
 * Compiles engine-agnostic pushdown instructions for adapters declaring
 * `pushdown_block_filters` / `pushdown_boost_bury`. Respects `apply_stage`
 * (`auto` | `recall_pushdown` | `post_rank`).
 */
export function compilePushdownInstructions(
  state: HookState,
  activeRulesForQuery: (types: readonly CompiledRule["type"][]) => CompiledRule[],
  adapter: SearchAdapter,
  definition?: PipelineDefinition,
): CompiledPushdown {
  const exclude_filters: PushdownExcludeFilter[] = [];
  const score_boosts: PushdownScoreBoost[] = [];
  const warnings: CompiledPushdown["warnings"] = [];

  if (adapter.capabilities?.pushdown_block_filters === true) {
    const blocklist = state.blocklist;
    if (blocklist) {
      const conditions: FieldCondition[] = [];
      if (blocklist.blocked_categories.length > 0) {
        conditions.push({
          field: "category",
          op: "in",
          values: [...blocklist.blocked_categories],
        });
      }
      if (blocklist.blocked_shops.length > 0) {
        conditions.push({
          field: "shop_id",
          op: "in",
          values: [...blocklist.blocked_shops],
        });
      }
      if (blocklist.blocked_items.length > 0 || conditions.length > 0) {
        exclude_filters.push({
          rule_id: BLOCKLIST_PUSHDOWN_RULE_ID,
          ...(blocklist.blocked_items.length > 0
            ? { item_ids: [...blocklist.blocked_items] }
            : {}),
          ...(conditions.length > 0 ? { conditions } : {}),
        });
      }
    }

    for (const rule of activeRulesForQuery(["block"])) {
      const payload = rule.payload as BlockPayload;
      const conditions = conditionsFromFields(payload);
      const itemIds = payload.item_ids ?? [];
      if (itemIds.length > 0 || conditions.length > 0) {
        exclude_filters.push({
          rule_id: rule.rule_id,
          ...(itemIds.length > 0 ? { item_ids: [...itemIds] } : {}),
          ...(conditions.length > 0 ? { conditions } : {}),
        });
      }
    }
  }

  if (adapter.capabilities?.pushdown_boost_bury === true) {
    const externalRank = hasExternalRankStage(definition);
    for (const rule of activeRulesForQuery(["boost", "bury"])) {
      const payload = rule.payload as BoostPayload | BuryPayload;
      const applyStage: RuleApplyStage = payload.apply_stage ?? "auto";
      if (applyStage === "post_rank") continue;
      // Rules with hierarchical parent_category/sub_categories run in memory
      // because itemCategoryHierarchy splits delimited strings and alias keys.
      if (payload.parent_category) continue;

      const conditions = conditionsFromFields(payload);
      const itemIds = payload.item_ids ?? [];
      if (itemIds.length === 0 && conditions.length === 0) continue;

      if (rule.type === "boost") {
        const boost = payload as BoostPayload;
        const mode = boost.mode;
        const value = mode === "multiply" ? (boost.multiplier ?? 1) : (boost.add ?? 0);
        if (!Number.isFinite(value)) continue;
        score_boosts.push({
          rule_id: rule.rule_id,
          ...(itemIds.length > 0 ? { item_ids: [...itemIds] } : {}),
          ...(conditions.length > 0 ? { conditions } : {}),
          mode,
          value,
        });
      } else {
        const bury = payload as BuryPayload;
        const value = bury.mode === "demote_to_bottom" ? 0.01 : (bury.multiplier ?? 1);
        if (!Number.isFinite(value)) continue;
        score_boosts.push({
          rule_id: rule.rule_id,
          ...(itemIds.length > 0 ? { item_ids: [...itemIds] } : {}),
          ...(conditions.length > 0 ? { conditions } : {}),
          mode: "multiply",
          value,
        });
      }

      if (applyStage === "auto" && externalRank) {
        warnings.push({
          code: "BOOST_PUSHDOWN_BEFORE_EXTERNAL_RANK",
          message: `rule ${rule.rule_id} pushed down to recall with external ranking stage enabled; consider setting apply_stage="post_rank" if strict post-rank ordering is required`,
          rule_id: rule.rule_id,
        });
      }
    }
  }

  return { exclude_filters, score_boosts, warnings };
}
