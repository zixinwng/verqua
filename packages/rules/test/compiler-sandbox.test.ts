import { describe, expect, it } from "vitest";
import type { CompiledGlobalBlocklistEnvelope, CompiledRulesetEnvelope } from "@verqua/shared";
import { executeRuleset, type SearchAdapter, type SandboxSearchItem } from "@verqua/runtime";
import {
  compileBlocklistEnvelope,
  compileRuleset,
  detectConflicts,
  emptyBlocklistEnvelope,
  previewRuleset,
  type RuleSource,
} from "../src/index.js";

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
    match_pattern: "iphone16pro",
    priority: 100,
    payload,
    starts_at: null,
    expires_at: null,
    enabled: true,
    ...overrides,
  };
}

const ALL_RULES: RuleSource[] = [
  source("rul_rewrite", "rewrite", { target_query: "苹果16 pro" }, { priority: 200 }),
  source("rul_synonym", "synonym", { direction: "two_way", terms: ["iphone16pro", "iphone 16 pro"] }),
  source("rul_fallback", "fallback", {
    min_results: 1,
    strategy: "inject_items",
    item_ids: ["sku_1"],
  }),
  source("rul_boost", "boost", { scope: "categories", values: ["手机"], mode: "multiply", weight: 2 }),
  source("rul_bury", "bury", { scope: "items", values: ["sku_bad"], mode: "multiply", weight: 0.2 }),
  source("rul_pin", "pin", { pins: [{ item_id: "sku_1", position: 1 }] }),
  source("rul_block", "block", { scope: "items", values: ["sku_blocked"] }),
  source("rul_disabled", "rewrite", { target_query: "ignored" }, { enabled: false }),
];

describe("rule compiler and conflict detection", () => {
  it("compiles all 7 primitives to CONTRACTS v2.0.1 envelopes", () => {
    const compiled = compileRuleset({
      ruleset_id: "rs_main",
      ruleset_slug: "main",
      ruleset_version: "rp-main-v1",
      status: "draft",
      compiled_at: "2026-12-15T00:00:00.000Z",
      rules: ALL_RULES,
    });
    expect(compiled.schema_version).toBe("2.0");
    expect(compiled.rules).toHaveLength(7);
    expect(compiled.rules[0]!.rule_id).toBe("rul_rewrite");
    const byId = new Map(compiled.rules.map((rule) => [rule.rule_id, rule]));
    expect(byId.get("rul_rewrite")!.payload).toEqual({ target_query: "苹果16 pro" });
    expect(byId.get("rul_synonym")!.payload).toEqual({
      direction: "two_way",
      terms: ["iphone16pro", "iphone 16 pro"],
    });
    expect(byId.get("rul_fallback")!.payload).toEqual({
      min_results: 1,
      strategy: "inject_items",
      fallback_item_ids: ["sku_1"],
    });
    expect(byId.get("rul_boost")!.payload).toEqual({
      item_ids: [],
      categories: ["手机"],
      brands: [],
      attr_match: {},
      mode: "multiply",
      multiplier: 2,
    });
    expect(byId.get("rul_bury")!.payload).toMatchObject({
      item_ids: ["sku_bad"],
      mode: "multiply",
      multiplier: 0.2,
    });
    expect(byId.get("rul_pin")!.payload).toEqual({ pins: [{ item_id: "sku_1", position: 1 }] });
    expect(byId.get("rul_block")!.payload).toEqual({
      item_ids: ["sku_blocked"],
      categories: [],
      shops: [],
      attr_match: {},
    });
  });

  it("detects blocking and warning conflicts", () => {
    const rules: RuleSource[] = [
      source("r1", "rewrite", { target_query: "a" }, { match_mode: "exact", match_pattern: "foo" }),
      source("r2", "rewrite", { target_query: "b" }, { match_mode: "exact", match_pattern: "foo" }),
      source("p1", "pin", { pins: [{ item_id: "sku_1", position: 1 }, { item_id: "sku_2", position: 2 }] }),
      source("p2", "pin", { pins: [{ item_id: "sku_3", position: 2 }] }),
      source("b1", "block", { scope: "items", values: ["sku_1"] }),
      source("bad_regex", "block", { scope: "items", values: ["x"] }, {
        match_mode: "regex",
        match_pattern: "(a+)+$",
      }),
      source("boost1", "boost", { scope: "categories", values: ["手机"], mode: "multiply", weight: 2 }, {
        expires_at: "2026-12-15T00:30:00.000Z",
      }),
      source("bury1", "bury", { scope: "categories", values: ["手机"], mode: "multiply", weight: 0.5 }),
    ];
    const blocklist = compileBlocklistEnvelope({
      blocklist_version: "gb-v1",
      compiled_at: "2026-12-15T00:00:00.000Z",
      entries: [
        {
          id: "gbe_1",
          dimension: "blocked_item",
          value: "sku_1",
          match_mode: "exact",
          reason: "test",
          created_by: "usr",
          created_at: "2026-12-15T00:00:00.000Z",
        },
      ],
    });
    const summary = detectConflicts(rules, {
      now: new Date("2026-12-15T00:00:00.000Z"),
      blocklist,
    });
    const codes = (entries: typeof summary.conflicts) => entries.map((entry) => entry.code);
    expect(codes(summary.blocking)).toEqual(
      expect.arrayContaining([
        "rewrite_target_conflict",
        "pin_block_conflict",
        "pin_position_conflict",
        "redos_risk",
      ]),
    );
    expect(codes(summary.warnings)).toEqual(
      expect.arrayContaining([
        "pin_globally_blocked",
        "boost_bury_stacking",
        "rule_expiring_soon",
      ]),
    );
    expect(summary.conflicts).toHaveLength(
      summary.blocking.length + summary.warnings.length,
    );
  });

  it("compiles global blocklist versions into the frozen envelope", () => {
    const envelope = compileBlocklistEnvelope({
      blocklist_version: "gb-v2",
      compiled_at: "2026-12-15T00:00:00.000Z",
      entries: [
        {
          id: "gbe_q",
          dimension: "blocked_query",
          value: "违禁词",
          match_mode: "contains",
          reason: "policy",
          created_by: "usr",
          created_at: "2026-12-15T00:00:00.000Z",
        },
        {
          id: "gbe_i",
          dimension: "blocked_item",
          value: "sku_bad",
          match_mode: "exact",
          reason: "policy",
          created_by: "usr",
          created_at: "2026-12-15T00:00:00.000Z",
        },
        {
          id: "gbe_c",
          dimension: "blocked_category",
          value: "违禁类目",
          match_mode: "exact",
          reason: "policy",
          created_by: "usr",
          created_at: "2026-12-15T00:00:00.000Z",
        },
        {
          id: "gbe_s",
          dimension: "blocked_shop",
          value: "shop_bad",
          match_mode: "exact",
          reason: "policy",
          created_by: "usr",
          created_at: "2026-12-15T00:00:00.000Z",
        },
      ],
    });
    expect(envelope.schema_version).toBe("2.0");
    expect(envelope.blocklist_version).toBe("gb-v2");
    expect(envelope.blocked_queries).toEqual([
      { entry_id: "gbe_q", mode: "contains", pattern: "违禁词" },
    ]);
    expect(envelope.blocked_items).toEqual(["sku_bad"]);
    expect(envelope.blocked_categories).toEqual(["违禁类目"]);
    expect(envelope.blocked_shops).toEqual(["shop_bad"]);
    expect(emptyBlocklistEnvelope("2026-12-15T00:00:00.000Z").blocklist_version).toBe("gb-v0");
  });
});

describe("sandbox preview reuses @verqua/runtime executeRuleset", () => {
  it("produces the same result as direct executeRuleset with the same envelope", async () => {
    const items: SandboxSearchItem[] = [
      {
        item_id: "sku_case",
        title: "适用苹果16手机壳",
        score: 10,
        rank: 1,
        category: "配件",
        brand: "Generic",
        shop_id: "shop_1",
        price: 29,
        image_url: "",
        attributes: {},
        raw: {},
      },
      {
        item_id: "sku_phone",
        title: "Apple iPhone 16 Pro 256G",
        score: 5,
        rank: 2,
        category: "手机",
        brand: "Apple",
        shop_id: "shop_2",
        price: 7999,
        image_url: "",
        attributes: {},
        raw: {},
      },
    ];
    const adapter: SearchAdapter = {
      async search() {
        return { total: items.length, took_ms: 1, items };
      },
    };
    const rules: RuleSource[] = [
      source("rul_synonym", "synonym", {
        direction: "two_way",
        terms: ["iphone16pro", "iphone 16 pro"],
      }),
      source("rul_boost", "boost", {
        scope: "categories",
        values: ["手机"],
        mode: "multiply",
        weight: 3,
      }),
      source("rul_pin", "pin", { pins: [{ item_id: "sku_case", position: 2 }] }),
    ];
    const blocklist: CompiledGlobalBlocklistEnvelope = emptyBlocklistEnvelope(
      "2026-12-15T00:00:00.000Z",
    );
    const preview = await previewRuleset(
      { db: undefined as never },
      {
        rules,
        query: "iphone16pro",
        top_k: 5,
        adapter,
        blocklist,
        ruleset_version: "rp-main-v1",
        ruleset_id: "rs_main",
        ruleset_slug: "main",
        now: new Date("2026-12-15T00:00:00.000Z"),
      },
    );
    const direct = await executeRuleset({
      request: { query: "iphone16pro", top_k: 5 },
      ruleset: preview.ruleset as unknown as Parameters<typeof executeRuleset>[0]["ruleset"],
      blocklist,
      adapter: {
        async search(request) {
          const response = await adapter.search({
            query: request.query,
            top_k: request.top_k,
          });
          return {
            total: response.total,
            took_ms: response.took_ms,
            items: response.items.map((item, index) => ({
              item_id: item.item_id,
              title: item.title ?? "",
              score: item.score ?? 0,
              rank: item.rank ?? index + 1,
              category: item.category ?? "",
              brand: item.brand ?? "",
              shop_id: item.shop_id ?? "",
              price: item.price ?? 0,
              image_url: item.image_url ?? "",
              attributes: item.attributes ? { ...item.attributes } : {},
              raw: item.raw ? { ...item.raw } : {},
            })),
          };
        },
      },
      now: new Date("2026-12-15T00:00:00.000Z"),
    });
    expect(preview.result).toEqual(direct);
    expect(preview.result.items.map((item) => item.item_id)).toEqual([
      "sku_phone",
      "sku_case",
    ]);
    expect(preview.ruleset).toMatchObject({
      schema_version: "2.0",
      ruleset_version: "rp-main-v1",
    });
  });
});
