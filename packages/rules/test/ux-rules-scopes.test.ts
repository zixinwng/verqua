import { describe, expect, it } from "vitest";
import {
  buildRuleScopeOptions,
  compileRuleset,
  detectConflicts,
  parseRuleInput,
  previewRuleset,
  type RuleSource,
  type RulesRuntime,
} from "../src/index.js";
import type { SearchAdapter } from "@verqua/runtime";

function source(
  id: string,
  type: RuleSource["type"],
  payload: RuleSource["payload"],
  overrides: Partial<RuleSource> = {},
): RuleSource {
  return {
    id,
    type,
    match_mode: "contains",
    match_pattern: "咖啡机",
    priority: 100,
    payload,
    starts_at: null,
    expires_at: null,
    enabled: true,
    ...overrides,
  };
}

function fixtureAdapter() {
  const items = [
    {
      item_id: "shop_vip_item",
      title: "德龙咖啡机",
      score: 10,
      rank: 1,
      category: "家电",
      brand: "De'Longhi",
      shop_id: "shop_official_delonghi",
      price: 3299,
      image_url: "",
      attributes: { 子类: "咖啡机", shop_name: "德龙官方旗舰店" },
      raw: {},
    },
    {
      item_id: "shop_other_item",
      title: "其他咖啡机",
      score: 10,
      rank: 2,
      category: "家电",
      brand: "Other",
      shop_id: "shop_other",
      price: 999,
      image_url: "",
      attributes: { 子类: "咖啡机" },
      raw: {},
    },
    {
      item_id: "cat_match_item",
      title: "咖啡机保护膜",
      score: 10,
      rank: 3,
      category: "配件",
      brand: "Other",
      shop_id: "shop_other",
      price: 29,
      image_url: "",
      attributes: { 子类: "保护膜" },
      raw: {},
    },
    {
      item_id: "cat_other_parent_item",
      title: "数码保护膜",
      score: 10,
      rank: 4,
      category: "数码",
      brand: "Other",
      shop_id: "shop_other",
      price: 39,
      image_url: "",
      attributes: { 子类: "保护膜" },
      raw: {},
    },
  ];
  const adapter: SearchAdapter = {
    async search(request) {
      const itemsSlice = items.slice(0, request.top_k ?? 10);
      return {
        total: items.length,
        took_ms: 1,
        items: itemsSlice.map((item) => ({ ...item })),
      };
    },
  };
  return adapter;
}

describe("rules schema, compiler and conflicts for new boost/bury scopes", () => {
  it("accepts shop scope and hierarchical categories and rejects invalid hierarchy", () => {
    const shopRule = parseRuleInput({
      type: "boost",
      match: { mode: "contains", pattern: "咖啡机" },
      priority: 100,
      payload: {
        scope: "shops",
        values: ["shop_official_delonghi"],
        mode: "multiply",
        weight: 1.5,
      },
    });
    expect(shopRule.payload).toEqual({
      scope: "shops",
      values: ["shop_official_delonghi"],
      mode: "multiply",
      weight: 1.5,
    });

    const hierarchyRule = parseRuleInput({
      type: "bury",
      match: { mode: "contains", pattern: "咖啡机" },
      priority: 90,
      payload: {
        scope: "categories",
        parent_category: "配件",
        sub_categories: ["保护膜", "保护膜", "支架"],
        mode: "multiply",
        weight: 0.5,
      },
    });
    expect(hierarchyRule.payload).toEqual({
      scope: "categories",
      parent_category: "配件",
      sub_categories: ["保护膜", "支架"],
      mode: "multiply",
      weight: 0.5,
    });

    expect(() =>
      parseRuleInput({
        type: "boost",
        match: { mode: "any", pattern: "" },
        priority: 100,
        payload: {
          scope: "categories",
          parent_category: "配件",
          mode: "multiply",
          weight: 1.5,
        },
      }),
    ).toThrow(/sub_categories/);

    expect(() =>
      parseRuleInput({
        type: "boost",
        match: { mode: "any", pattern: "" },
        priority: 100,
        payload: {
          scope: "items",
          parent_category: "配件",
          sub_categories: ["保护膜"],
          mode: "multiply",
          weight: 1.5,
        },
      }),
    ).toThrow(/parent_category/);

    expect(() =>
      parseRuleInput({
        type: "boost",
        match: { mode: "any", pattern: "" },
        priority: 100,
        payload: {
          scope: "shops",
          values: [],
          mode: "multiply",
          weight: 1.5,
        },
      }),
    ).toThrow(/payload.values/);
  });

  it("compiles flat legacy categories, shop scope and hierarchy payloads deterministically", () => {
    const compiled = compileRuleset({
      ruleset_id: "rs_main",
      ruleset_slug: "main",
      ruleset_version: "rp-main-v1",
      status: "draft",
      compiled_at: "2026-12-24T00:00:00.000Z",
      rules: [
        source("r_flat", "boost", {
          scope: "categories",
          values: ["手机"],
          mode: "multiply",
          weight: 2,
        }),
        source("r_shop", "boost", {
          scope: "shops",
          values: ["shop_official_delonghi", "shop_other"],
          mode: "multiply",
          weight: 1.5,
        }),
        source("r_hierarchy", "bury", {
          scope: "categories",
          parent_category: "配件",
          sub_categories: ["保护膜", "支架", "保护膜"],
          mode: "multiply",
          weight: 0.5,
        }),
      ],
    });
    const byId = new Map(compiled.rules.map((rule) => [rule.rule_id, rule]));
    expect(byId.get("r_flat")!.payload).toEqual({
      item_ids: [],
      categories: ["手机"],
      brands: [],
      attr_match: {},
      mode: "multiply",
      multiplier: 2,
    });
    expect(byId.get("r_shop")!.payload).toEqual({
      item_ids: [],
      categories: [],
      brands: [],
      shops: ["shop_official_delonghi", "shop_other"],
      attr_match: {},
      mode: "multiply",
      multiplier: 1.5,
    });
    expect(byId.get("r_hierarchy")!.payload).toEqual({
      item_ids: [],
      categories: [],
      brands: [],
      attr_match: {},
      parent_category: "配件",
      sub_categories: ["保护膜", "支架"],
      mode: "multiply",
      multiplier: 0.5,
    });
  });

  it("detects stacking conflicts for shop and hierarchical category boost/bury", () => {
    const summary = detectConflicts(
      [
        source("b_shop", "boost", {
          scope: "shops",
          values: ["shop_vip"],
          mode: "multiply",
          weight: 1.5,
        }),
        source("y_shop", "bury", {
          scope: "shops",
          values: ["shop_vip"],
          mode: "multiply",
          weight: 0.5,
        }),
        source("b_hierarchy", "boost", {
          scope: "categories",
          parent_category: "配件",
          sub_categories: ["保护膜"],
          mode: "multiply",
          weight: 2,
        }),
        source("y_hierarchy", "bury", {
          scope: "categories",
          parent_category: "配件",
          sub_categories: ["保护膜"],
          mode: "multiply",
          weight: 0.5,
        }),
      ],
      { now: new Date("2026-12-24T00:00:00.000Z") },
    );
    const stacking = summary.warnings.filter((entry) => entry.code === "boost_bury_stacking");
    expect(stacking).toHaveLength(2);
    expect(stacking.map((entry) => entry.detail)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ dimension: "shops", value: "shop_vip", composite_multiplier: 0.75 }),
        expect.objectContaining({
          dimension: "categories",
          value: "配件/保护膜",
          composite_multiplier: 1,
        }),
      ]),
    );
  });

  it("previews shop and hierarchical category rules end-to-end with readable SERP provenance", async () => {
    const runtime: RulesRuntime = {
      db: {} as RulesRuntime["db"],
    };
    const preview = await previewRuleset(runtime, {
      query: "咖啡机",
      top_k: 10,
      adapter: fixtureAdapter(),
      now: new Date("2026-12-24T00:00:00.000Z"),
      rules: [
        source("r_shop", "boost", {
          scope: "shops",
          values: ["shop_official_delonghi"],
          mode: "multiply",
          weight: 1.5,
        }),
        source("r_hierarchy", "boost", {
          scope: "categories",
          parent_category: "配件",
          sub_categories: ["保护膜"],
          mode: "multiply",
          weight: 2,
        }),
      ],
    });
    const byId = new Map(preview.result.items.map((item) => [item.item_id, item]));
    expect(byId.get("shop_vip_item")?.score).toBe(15);
    expect(byId.get("shop_other_item")?.score).toBe(10);
    expect(byId.get("cat_match_item")?.score).toBe(20);
    expect(byId.get("cat_other_parent_item")?.score).toBe(10);

    expect(preview.applied_rules.map((rule) => rule.rule_id).sort()).toEqual([
      "r_hierarchy",
      "r_shop",
    ]);
    const shopApplied = preview.applied_rules.find((rule) => rule.rule_id === "r_shop");
    expect(shopApplied?.payload).toMatchObject({
      shops: ["shop_official_delonghi"],
      mode: "multiply",
      multiplier: 1.5,
    });
    const hierarchyApplied = preview.applied_rules.find(
      (rule) => rule.rule_id === "r_hierarchy",
    );
    expect(hierarchyApplied?.payload).toMatchObject({
      parent_category: "配件",
      sub_categories: ["保护膜"],
      mode: "multiply",
      multiplier: 2,
    });

    const diffById = new Map(preview.serp_diff.items.map((item) => [item.item_id, item]));
    const shopDiff = diffById.get("shop_vip_item");
    expect(shopDiff?.after_score).toBe(15);
    expect(shopDiff?.score_delta).toBe(5);
    const shopHit = shopDiff?.matched_rules.find((hit) => hit.rule_id === "r_shop");
    expect(shopHit?.payload).toMatchObject({ shops: ["shop_official_delonghi"] });
    const hierarchyHit = diffById
      .get("cat_match_item")
      ?.matched_rules.find((hit) => hit.rule_id === "r_hierarchy");
    expect(hierarchyHit?.payload).toMatchObject({
      parent_category: "配件",
      sub_categories: ["保护膜"],
    });
    expect(
      diffById
        .get("cat_other_parent_item")
        ?.matched_rules.some((hit) => hit.rule_id === "r_hierarchy"),
    ).toBe(false);
  });
});

describe("rule scope option catalog builder", () => {
  it("derives sorted shops and category trees from catalog products", () => {
    const options = buildRuleScopeOptions([
      {
        category: "配件",
        shop_id: "shop_b",
        attributes: { shop_name: "乙店", shop_type: "third_party", 子类: "支架" },
      },
      {
        category: "配件",
        shop_id: "shop_a",
        attributes: { shop_name: "甲店", shop_type: "official_flagship", 子类: "保护膜" },
      },
      {
        category: "配件",
        shop_id: "shop_a",
        attributes: { shop_name: "甲店", shop_type: "official_flagship", 子类: "支架" },
      },
      {
        category: "家电",
        shop_id: "shop_a",
        attributes: { shop_name: "甲店", 子类: "咖啡机" },
      },
    ]);
    expect(options.shops.map((shop) => shop.id)).toEqual(["shop_b", "shop_a"]);
    expect(options.shops[0]).toEqual({
      id: "shop_b",
      name: "乙店",
      type: "third_party",
    });
    const accessories = options.categories.find((entry) => entry.name === "配件");
    expect(accessories?.sub_categories).toEqual(["保护膜", "支架"]);
    const appliances = options.categories.find((entry) => entry.name === "家电");
    expect(appliances?.sub_categories).toEqual(["咖啡机"]);
  });
});
