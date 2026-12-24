import { describe, expect, it } from "vitest";
import {
  executeRuleset,
  SearchError,
  validateRuleset,
  type SandboxSearchAdapter,
  type SandboxSearchItem,
} from "../src/index.js";
import type { CompiledGlobalBlocklistEnvelope } from "@verqua/shared";

const NOW = new Date("2026-12-24T00:00:00.000Z");

function item(
  item_id: string,
  partial: Partial<SandboxSearchItem> = {},
): SandboxSearchItem {
  return {
    item_id,
    title: item_id,
    score: 10,
    rank: 1,
    category: "家电",
    brand: "Demo",
    shop_id: "shop_default",
    price: 100,
    image_url: "",
    attributes: {},
    raw: {},
    ...partial,
  };
}

function adapterOf(items: SandboxSearchItem[]): SandboxSearchAdapter {
  return {
    async search() {
      return {
        total: items.length,
        took_ms: 1,
        items: items.map((entry, index) => ({ ...entry, rank: index + 1 })),
      };
    },
  };
}

const EMPTY_BLOCKLIST: CompiledGlobalBlocklistEnvelope = {
  schema_version: "2.0",
  blocklist_version: "gb-v1",
  compiled_at: NOW.toISOString(),
  blocked_queries: [],
  blocked_items: [],
  blocked_categories: [],
  blocked_shops: [],
};

function rawRuleset(rules: unknown[]) {
  return {
    schema_version: "2.0",
    ruleset_id: "rs_test",
    ruleset_slug: "test",
    ruleset_version: "rp-test-v1",
    status: "active",
    compiled_at: NOW.toISOString(),
    rules,
  };
}

describe("runtime scoped boost/bury for shops and hierarchical categories", () => {
  it("validates shop scope and category hierarchy on compiled payloads", () => {
    const validated = validateRuleset(
      rawRuleset([
        {
          rule_id: "r_shop",
          type: "boost",
          match: { mode: "contains", pattern: "咖啡机" },
          priority: 100,
          payload: {
            item_ids: [],
            categories: [],
            brands: [],
            shops: ["shop_vip"],
            attr_match: {},
            mode: "multiply",
            multiplier: 1.5,
          },
        },
        {
          rule_id: "r_hierarchy",
          type: "bury",
          match: { mode: "any" },
          priority: 90,
          payload: {
            item_ids: [],
            categories: [],
            brands: [],
            attr_match: {},
            parent_category: "配件",
            sub_categories: ["保护膜"],
            mode: "multiply",
            multiplier: 0.5,
          },
        },
        {
          rule_id: "r_legacy",
          type: "boost",
          match: { mode: "any" },
          priority: 80,
          payload: { item_ids: ["sku_1"], mode: "add", add: 2 },
        },
      ]),
      { nowMs: NOW.getTime() },
    );
    expect(validated.rules.map((rule) => rule.rule_id)).toEqual([
      "r_shop",
      "r_hierarchy",
      "r_legacy",
    ]);
    expect((validated.rules[0]!.payload as { shops?: string[] }).shops).toEqual(["shop_vip"]);
    expect(validated.rules[1]!.payload).toMatchObject({
      parent_category: "配件",
      sub_categories: ["保护膜"],
    });

    expect(() =>
      validateRuleset(
        rawRuleset([
          {
            rule_id: "r_bad",
            type: "boost",
            match: { mode: "any" },
            priority: 100,
            payload: {
              parent_category: "配件",
              mode: "multiply",
              multiplier: 1.5,
            },
          },
        ]),
        { nowMs: NOW.getTime() },
      ),
    ).toThrowError(SearchError);
    try {
      validateRuleset(
        rawRuleset([
          {
            rule_id: "r_bad",
            type: "boost",
            match: { mode: "any" },
            priority: 100,
            payload: {
              parent_category: "配件",
              mode: "multiply",
              multiplier: 1.5,
            },
          },
        ]),
        { nowMs: NOW.getTime() },
      );
    } catch (error) {
      expect((error as SearchError).code).toBe("RULESET_INVALID");
    }
  });

  it("scores shops and hierarchical subcategories without cross-parent leaks", async () => {
    const items = [
      item("shop_vip", { shop_id: "shop_vip", score: 10 }),
      item("shop_other", { shop_id: "shop_other", score: 10 }),
      item("cat_match", {
        category: "配件",
        attributes: { 子类: "保护膜" },
        score: 10,
      }),
      item("cat_other_parent", {
        category: "数码",
        attributes: { 子类: "保护膜" },
        score: 10,
      }),
      item("cat_other_sub", {
        category: "配件",
        attributes: { 子类: "支架" },
        score: 10,
      }),
      item("cat_path_match", {
        category: "配件/保护膜",
        attributes: {},
        score: 10,
      }),
      item("demote_shop", { shop_id: "shop_demote", score: 10 }),
    ];
    const ruleset = validateRuleset(
      rawRuleset([
        {
          rule_id: "r_shop_boost",
          type: "boost",
          match: { mode: "contains", pattern: "咖啡机" },
          priority: 100,
          payload: {
            item_ids: [],
            categories: [],
            brands: [],
            shops: ["shop_vip"],
            attr_match: {},
            mode: "multiply",
            multiplier: 1.5,
          },
        },
        {
          rule_id: "r_shop_bury",
          type: "bury",
          match: { mode: "contains", pattern: "咖啡机" },
          priority: 100,
          payload: {
            item_ids: [],
            categories: [],
            brands: [],
            shops: ["shop_other"],
            attr_match: {},
            mode: "multiply",
            multiplier: 0.5,
          },
        },
        {
          rule_id: "r_hierarchy_boost",
          type: "boost",
          match: { mode: "contains", pattern: "咖啡机" },
          priority: 100,
          payload: {
            item_ids: [],
            categories: [],
            brands: [],
            attr_match: {},
            parent_category: "配件",
            sub_categories: ["保护膜"],
            mode: "multiply",
            multiplier: 2,
          },
        },
        {
          rule_id: "r_shop_demote",
          type: "bury",
          match: { mode: "any" },
          priority: 50,
          payload: {
            item_ids: [],
            categories: [],
            brands: [],
            shops: ["shop_demote"],
            attr_match: {},
            mode: "demote_to_bottom",
          },
        },
      ]),
      { nowMs: NOW.getTime() },
    );
    const result = await executeRuleset({
      request: { query: "咖啡机", top_k: 10 },
      ruleset: ruleset as unknown as Parameters<typeof executeRuleset>[0]["ruleset"],
      blocklist: EMPTY_BLOCKLIST,
      adapter: adapterOf(items),
      now: NOW,
    });
    const scores = new Map(result.items.map((entry) => [entry.item_id, entry.score]));
    expect(scores.get("shop_vip")).toBe(15);
    expect(scores.get("shop_other")).toBe(5);
    expect(scores.get("cat_match")).toBe(20);
    expect(scores.get("cat_path_match")).toBe(20);
    expect(scores.get("cat_other_parent")).toBe(10);
    expect(scores.get("cat_other_sub")).toBe(10);
    expect(result.items[result.items.length - 1]?.item_id).toBe("demote_shop");
    expect([...result.applied_rule_ids].sort()).toEqual([
      "r_hierarchy_boost",
      "r_shop_boost",
      "r_shop_bury",
      "r_shop_demote",
    ]);
  });
});
