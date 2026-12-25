import { describe, expect, it } from "vitest";
import { createI18n } from "vue-i18n";
import enUS from "../locales/en-US";
import zhCN from "../locales/zh-CN";
import { formatRulePayload } from "./ruleFormat";

function translator(locale: "zh-CN" | "en-US" = "zh-CN") {
  const i18n = createI18n({
    legacy: false,
    locale,
    messages: { "zh-CN": zhCN, "en-US": enUS },
  });
  return (key: string, params?: Record<string, unknown>) =>
    i18n.global.t(key, params ?? {});
}

describe("formatRulePayload for new boost/bury scopes", () => {
  it("formats shop scope with resolved shop names and fallback ids", () => {
    const t = translator();
    const rule = {
      type: "boost",
      payload: { scope: "shops", values: ["shop_vip"], mode: "multiply", weight: 1.5 },
    };
    expect(
      formatRulePayload(rule, t, {
        resolveShopName: (id) => (id === "shop_vip" ? "德龙官方旗舰店" : undefined),
      }),
    ).toBe("商家「德龙官方旗舰店」×1.5");
    expect(formatRulePayload(rule, t)).toBe("商家「shop_vip」×1.5");
    expect(
      formatRulePayload(
        {
          type: "bury",
          payload: { scope: "shops", values: ["shop_a", "shop_b"], mode: "demote_to_bottom" },
        },
        t,
      ),
    ).toBe("商家「shop_a, shop_b」沉底");
  });

  it("formats hierarchical category rules and keeps legacy flat categories unchanged", () => {
    const t = translator();
    expect(
      formatRulePayload(
        {
          type: "boost",
          payload: {
            scope: "categories",
            parent_category: "配件",
            sub_categories: ["保护膜", "支架"],
            mode: "multiply",
            weight: 2,
          },
        },
        t,
      ),
    ).toBe("类目「配件」下 保护膜、支架 ×2");
    expect(
      formatRulePayload(
        {
          type: "bury",
          payload: {
            scope: "categories",
            parent_category: "配件",
            sub_categories: ["保护膜"],
            mode: "demote_to_bottom",
          },
        },
        t,
      ),
    ).toBe("类目「配件」下 保护膜 沉底");
    expect(
      formatRulePayload(
        {
          type: "boost",
          payload: { scope: "categories", values: ["手机"], mode: "multiply", weight: 2 },
        },
        t,
      ),
    ).toBe("类目 ×2：手机");
    expect(
      formatRulePayload(
        {
          type: "boost",
          payload: { item_ids: ["b"], mode: "multiply", multiplier: 1.2 },
        },
        t,
      ),
    ).toBe("商品 ×1.2：b");
  });

  it("formats new scope labels in en-US without CJK", () => {
    const t = translator("en-US");
    const output = formatRulePayload(
      {
        type: "bury",
        payload: {
          scope: "categories",
          parent_category: "Accessories",
          sub_categories: ["Film", "Stand"],
          mode: "add",
          weight: 2,
        },
      },
      t,
    );
    expect(output).toBe('under category "Accessories" Film, Stand +2');
    expect(/[\u3400-\u9fff]/u.test(output)).toBe(false);
  });
});
