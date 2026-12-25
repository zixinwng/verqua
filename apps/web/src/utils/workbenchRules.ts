import type {
  WorkbenchEngine,
  WorkbenchRuleDetail,
} from "../api/ux/workbench";
import { formatRulePayload } from "./ruleFormat";

export interface WorkbenchRuleLike {
  type: string;
  payload?: Record<string, unknown> | null;
  match_mode?: string;
  match_pattern?: string;
  priority?: number;
  ruleset_id?: string | null;
  ruleset_slug?: string | null;
  ruleset_version?: string | null;
  group_name?: string | null;
}

export interface WorkbenchSerpRuleDetail {
  rule_id: string;
  type: string;
  type_label: string;
  label: string;
  summary: string;
  match_mode: string;
  match_pattern: string;
  priority: number;
  ruleset_label: string;
  ruleset_id?: string;
  ruleset_version?: string;
  group_name?: string | null;
}

type Translate = (key: string, params?: Record<string, unknown>) => string;
type Exists = (key: string) => boolean;

export function workbenchRuleTypeLabel(
  type: string,
  t: Translate,
  te?: Exists,
): string {
  const uxKey = `ux.workbench.ruleTypes.${type}`;
  if (!te || te(uxKey)) return t(uxKey);
  const legacyKey = `rules.ruleTypes.${type}`;
  if (!te || te(legacyKey)) return t(legacyKey);
  return type;
}

/**
 * Compact rule chip / item tag labels used in the workbench SERP diff:
 * e.g. "同义词扩展", "加权 ×1.5", "置顶 #1", "屏蔽拦截".
 */
export function formatWorkbenchRuleTag(rule: WorkbenchRuleLike, t: Translate): string {
  const payload =
    rule.payload && typeof rule.payload === "object" ? rule.payload : {};
  switch (rule.type) {
    case "rewrite":
      return t("ux.workbench.ruleTags.rewrite");
    case "synonym":
      return t("ux.workbench.ruleTags.synonym");
    case "fallback":
      return t("ux.workbench.ruleTags.fallback");
    case "boost": {
      const weight = typeof payload.weight === "number" ? payload.weight : null;
      if (weight === null) return t("ux.workbench.ruleTags.boostPlain");
      if (payload.mode === "add") {
        const sign = weight >= 0 ? `+${weight}` : String(weight);
        return t("ux.workbench.ruleTags.boostAdd", { weight: sign });
      }
      return t("ux.workbench.ruleTags.boost", { weight });
    }
    case "bury": {
      const weight = typeof payload.weight === "number" ? payload.weight : null;
      return weight === null
        ? t("ux.workbench.ruleTags.buryPlain")
        : t("ux.workbench.ruleTags.bury", { weight });
    }
    case "pin": {
      const pins = Array.isArray(payload.pins) ? payload.pins : [];
      const positions = pins
        .map((entry) =>
          entry &&
          typeof entry === "object" &&
          typeof (entry as { position?: unknown }).position === "number"
            ? (entry as { position: number }).position
            : null,
        )
        .filter((value): value is number => value !== null);
      const position = positions.length > 0 ? Math.min(...positions) : null;
      return position === null
        ? t("ux.workbench.ruleTags.pinPlain")
        : t("ux.workbench.ruleTags.pin", { position });
    }
    case "block":
      return t("ux.workbench.ruleTags.block");
    case "filter":
      return t("ux.workbench.ruleTags.filter");
    default:
      return rule.type;
  }
}

export function buildWorkbenchRuleDetails(
  engine: WorkbenchEngine,
  t: Translate,
  te: Exists,
): { details: WorkbenchSerpRuleDetail[]; chipRules: WorkbenchSerpRuleDetail[] } {
  const detailSource: WorkbenchRuleDetail[] =
    engine.rule_details && engine.rule_details.length > 0
      ? engine.rule_details
      : (engine.matched_rules ?? []).map((rule) => ({
          rule_id: rule.id,
          type: rule.type,
          match_mode: rule.match_mode,
          match_pattern: rule.match_pattern,
          priority: rule.priority,
          payload: rule.payload ?? {},
          group_name: rule.group_name ?? null,
          ruleset_id: rule.ruleset_id ?? null,
          ruleset_slug: rule.ruleset_slug ?? null,
          ruleset_version: rule.ruleset_version ?? null,
        }));

  const details: WorkbenchSerpRuleDetail[] = detailSource.map((rule) => {
    const typeLabel = workbenchRuleTypeLabel(rule.type, t, te);
    const label = formatWorkbenchRuleTag(rule, t);
    const formatted = formatRulePayload(rule, t);
    const rulesetLabel = [rule.ruleset_slug, rule.ruleset_version]
      .filter((value): value is string => Boolean(value))
      .join(" · ");
    return {
      rule_id: rule.rule_id,
      type: rule.type,
      type_label: typeLabel,
      label,
      summary: formatted === "—" ? "" : formatted,
      match_mode: rule.match_mode,
      match_pattern: rule.match_pattern,
      priority: rule.priority,
      ruleset_label: rulesetLabel,
      ...(rule.ruleset_id ? { ruleset_id: rule.ruleset_id } : {}),
      ...(rule.ruleset_version ? { ruleset_version: rule.ruleset_version } : {}),
      group_name: rule.group_name ?? null,
    };
  });

  const matchedIds = new Set((engine.matched_rules ?? []).map((rule) => rule.id));
  const hitIds = new Set<string>();
  for (const hit of engine.serp_diff?.matched_rules ?? []) hitIds.add(hit.rule_id);
  for (const item of [
    ...(engine.serp_diff?.items ?? []),
    ...(engine.serp_diff?.blocked_items ?? []),
  ]) {
    for (const hit of item.matched_rules ?? []) hitIds.add(hit.rule_id);
  }
  const chipRules = details.filter(
    (rule) => matchedIds.has(rule.rule_id) || hitIds.has(rule.rule_id),
  );
  return { details, chipRules: chipRules.length > 0 ? chipRules : details };
}

export function workbenchInclinationToRuleCategory(
  diagnosis: {
    root_cause: string;
    root_cause_inclination: string;
  },
): string {
  if (diagnosis.root_cause === "zero_result") return "recall";
  if (diagnosis.root_cause === "ranking_anomaly") return "ranking";
  if (diagnosis.root_cause === "category_drift") return "ranking";
  if (diagnosis.root_cause === "rule_false_positive") return "ranking";
  if (diagnosis.root_cause === "relevance_drift") {
    return diagnosis.root_cause_inclination === "rule" ? "synonym" : "recall";
  }
  return "other";
}
