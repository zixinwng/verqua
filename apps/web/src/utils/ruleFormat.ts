/**
 * Formats structured rule payloads into concise readable summaries.
 */

export interface FormattableRule {
  type: string;
  payload?: Record<string, unknown> | null;
}

export interface FormatRulePayloadOptions {
  /** Resolves a shop ID to a readable shop name when catalog metadata is available. */
  resolveShopName?: (shopId: string) => string | undefined;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    : [];
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function formatShopTargets(
  values: string[],
  options: FormatRulePayloadOptions,
): string {
  return values
    .map((value) => {
      const resolved = options.resolveShopName?.(value)?.trim();
      return resolved || value;
    })
    .join(", ");
}

interface AdjustmentTarget {
  scope: string;
  values: string[];
  attrKey: string;
  parentCategory: string;
  subCategories: string[];
  listSeparator: string;
}

function resolveAdjustmentTarget(
  payload: Record<string, unknown>,
  translate: (key: string, params?: Record<string, unknown>) => string,
): AdjustmentTarget {
  let scope = asString(payload.scope);
  let values = asStringArray(payload.values);
  let attrKey = asString(payload.attr_key);
  const parentCategory = asString(payload.parent_category);
  const subCategories = asStringArray(payload.sub_categories);
  if (!scope) {
    if (asStringArray(payload.item_ids).length > 0) {
      scope = "items";
      values = asStringArray(payload.item_ids);
    } else if (asStringArray(payload.categories).length > 0) {
      scope = "categories";
      values = asStringArray(payload.categories);
    } else if (asStringArray(payload.brands).length > 0) {
      scope = "brands";
      values = asStringArray(payload.brands);
    } else if (asStringArray(payload.shops).length > 0) {
      scope = "shops";
      values = asStringArray(payload.shops);
    } else if (payload.attr_match && typeof payload.attr_match === "object" && !Array.isArray(payload.attr_match)) {
      const entries = Object.entries(payload.attr_match as Record<string, unknown>);
      if (entries.length > 0) {
        scope = "attr";
        attrKey = entries[0]![0];
        const raw = entries[0]![1];
        values = Array.isArray(raw)
          ? raw.filter((entry): entry is string => typeof entry === "string" || typeof entry === "number").map(String)
          : raw === undefined || raw === null
            ? []
            : [String(raw)];
      }
    }
  }
  return {
    scope: scope || "items",
    values,
    attrKey,
    parentCategory,
    subCategories,
    listSeparator: String(translate("ux.rules.preview.targetSeparator") || ", "),
  };
}

function formatAdjustmentTarget(
  target: AdjustmentTarget,
  _translate: (key: string, params?: Record<string, unknown>) => string,
  options: FormatRulePayloadOptions,
): string {
  const values =
    target.scope === "shops"
      ? formatShopTargets(target.values, options)
      : target.values.join(", ");
  if (target.scope === "attr") {
    return target.attrKey ? `${target.attrKey}: ${values}` : values;
  }
  return values;
}

export function formatRuleMatchCondition(
  match: { mode?: string | null; pattern?: string | null } | null | undefined,
  translate: (key: string, params?: Record<string, unknown>) => string,
): string {
  const mode = typeof match?.mode === "string" ? match.mode.trim() : "";
  const pattern = typeof match?.pattern === "string" ? match.pattern.trim() : "";
  if (mode === "any") {
    return translate("ux.autopilot.matchCondition.any");
  }
  if ((mode === "contains" || mode === "exact" || mode === "regex") && pattern) {
    return translate(`ux.autopilot.matchCondition.${mode}`, { pattern });
  }
  if (pattern) {
    return translate("ux.autopilot.matchCondition.contains", { pattern });
  }
  if (mode) {
    const modeKey = `rules.matchModes.${mode}`;
    const translated = translate(modeKey);
    return translated === modeKey ? "—" : translated;
  }
  return "—";
}

export function formatRulePayload(
  rule: FormattableRule,
  translate: (key: string, params?: Record<string, unknown>) => string,
  options: FormatRulePayloadOptions = {},
): string {
  const payload = rule.payload && typeof rule.payload === "object" ? rule.payload : {};
  switch (rule.type) {
    case "rewrite": {
      const target = asString(payload.target_query);
      return target ? translate("rules.payloadSummary.rewrite", { target }) : "—";
    }
    case "synonym": {
      const terms = asStringArray(payload.terms);
      if (terms.length === 0) return "—";
      const sep = payload.direction === "one_way" ? " → " : " ↔ ";
      return translate("rules.payloadSummary.synonym", {
        direction:
          payload.direction === "one_way"
            ? translate("rules.rulesets.directionOneWay")
            : translate("rules.rulesets.directionTwoWay"),
        terms: terms.join(sep),
      });
    }
    case "boost":
    case "bury": {
      const target = resolveAdjustmentTarget(payload, translate);
      const scopeLabel = translate(`rules.rulesets.scopes.${target.scope}`);
      const mode = asString(payload.mode) || "multiply";
      const weight =
        typeof payload.weight === "number"
          ? payload.weight
          : typeof payload.multiplier === "number"
            ? payload.multiplier
            : typeof payload.add === "number"
              ? payload.add
              : "";
      const hierarchy = target.parentCategory !== "" && target.subCategories.length > 0;
      if (hierarchy) {
        const key =
          mode === "demote_to_bottom"
            ? "ux.rules.payloadSummary.categoryHierarchyDemote"
            : mode === "add"
              ? "ux.rules.payloadSummary.categoryHierarchyAdd"
              : "ux.rules.payloadSummary.categoryHierarchyMultiply";
        const params: Record<string, unknown> = {
          parent: target.parentCategory,
          subcategories: target.subCategories.join(target.listSeparator),
        };
        if (mode === "add") {
          const sign =
            typeof weight === "number" && weight >= 0 ? `+${weight}` : String(weight);
          params.delta = sign;
        } else if (mode !== "demote_to_bottom") {
          params.weight = weight !== "" ? weight : "—";
        }
        return translate(key, params);
      }
      const targetText = formatAdjustmentTarget(target, translate, options);
      if (target.scope === "shops") {
        const key =
          mode === "demote_to_bottom"
            ? "ux.rules.payloadSummary.shopDemote"
            : mode === "add"
              ? "ux.rules.payloadSummary.shopAdd"
              : "ux.rules.payloadSummary.shopMultiply";
        const params: Record<string, unknown> = { target: targetText || "—" };
        if (mode === "add") {
          const sign =
            typeof weight === "number" && weight >= 0 ? `+${weight}` : String(weight);
          params.delta = sign;
        } else if (mode !== "demote_to_bottom") {
          params.weight = weight !== "" ? weight : "—";
        }
        return translate(key, params);
      }
      if (mode === "demote_to_bottom") {
        return translate("rules.payloadSummary.demoteBottom", {
          scope: scopeLabel,
          target: targetText || "—",
        });
      }
      if (mode === "add") {
        const sign = typeof weight === "number" && weight >= 0 ? `+${weight}` : String(weight);
        return translate("rules.payloadSummary.scoreAdd", {
          scope: scopeLabel,
          delta: sign,
          target: targetText || "—",
        });
      }
      return translate("rules.payloadSummary.scoreMultiply", {
        scope: scopeLabel,
        weight: weight !== "" ? weight : "—",
        target: targetText || "—",
      });
    }
    case "pin": {
      const rawPins = Array.isArray(payload.pins) ? payload.pins : [];
      const formatted = rawPins
        .map((entry) => {
          if (!entry || typeof entry !== "object") return "";
          const rec = entry as Record<string, unknown>;
          const id = asString(rec.item_id);
          const pos = typeof rec.position === "number" ? rec.position : "";
          return id && pos !== "" ? `#${pos} ${id}` : "";
        })
        .filter(Boolean);
      return formatted.length > 0
        ? translate("rules.payloadSummary.pin", { pins: formatted.join(" · ") })
        : "—";
    }
    case "block":
    case "filter": {
      const scope = asString(payload.scope) || (rule.type === "filter" ? "attr" : "items");
      const scopeLabel = translate(`rules.rulesets.scopes.${scope}`);
      let values = asStringArray(payload.values);
      let attrKey = asString(payload.attr_key);
      if (values.length === 0 && scope === "shops") values = asStringArray(payload.shops);
      if (values.length === 0 && scope === "items") values = asStringArray(payload.item_ids);
      if (values.length === 0 && scope === "categories") values = asStringArray(payload.categories);
      if (values.length === 0 && scope === "attr") {
        attrKey = asString(payload.attr_key);
      }
      const target =
        scope === "shops"
          ? formatShopTargets(values, options)
          : attrKey
            ? `${attrKey}: ${values.join(", ")}`
            : values.join(", ");
      return translate(
        rule.type === "block" ? "rules.payloadSummary.block" : "rules.payloadSummary.filter",
        {
          scope: scopeLabel,
          target: target || "—",
        },
      );
    }
    case "fallback": {
      const minResults = typeof payload.min_results === "number" ? payload.min_results : 1;
      if (payload.strategy === "inject_items") {
        const itemIds = asStringArray(payload.fallback_item_ids ?? payload.item_ids);
        return translate("rules.payloadSummary.fallbackInject", {
          min: minResults,
          items: itemIds.join(", ") || "—",
        });
      }
      return translate("rules.payloadSummary.fallbackQuery", {
        min: minResults,
        query: asString(payload.fallback_query) || "—",
      });
    }
    default:
      return JSON.stringify(payload);
  }
}
