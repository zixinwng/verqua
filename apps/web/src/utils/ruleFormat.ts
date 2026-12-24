/**
 * Formats structured rule payloads into concise readable Chinese summaries.
 */

export interface FormattableRule {
  type: string;
  payload?: Record<string, unknown> | null;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    : [];
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function formatRulePayload(
  rule: FormattableRule,
  translate: (key: string, params?: Record<string, unknown>) => string,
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
      const scope = asString(payload.scope) || "items";
      const scopeLabel = translate(`rules.rulesets.scopes.${scope}`);
      const values = asStringArray(payload.values);
      const attrKey = asString(payload.attr_key);
      const target = attrKey ? `${attrKey}: ${values.join(", ")}` : values.join(", ");
      const mode = asString(payload.mode) || "multiply";
      const weight = typeof payload.weight === "number" ? payload.weight : "";
      if (mode === "demote_to_bottom") {
        return translate("rules.payloadSummary.demoteBottom", {
          scope: scopeLabel,
          target: target || "—",
        });
      }
      if (mode === "add") {
        const sign = typeof weight === "number" && weight >= 0 ? `+${weight}` : String(weight);
        return translate("rules.payloadSummary.scoreAdd", {
          scope: scopeLabel,
          delta: sign,
          target: target || "—",
        });
      }
      return translate("rules.payloadSummary.scoreMultiply", {
        scope: scopeLabel,
        weight: weight !== "" ? weight : "—",
        target: target || "—",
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
      const values = asStringArray(payload.values);
      const attrKey = asString(payload.attr_key);
      const target = attrKey ? `${attrKey}: ${values.join(", ")}` : values.join(", ");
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
        const itemIds = asStringArray(payload.item_ids);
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
