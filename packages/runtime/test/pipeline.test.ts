import { describe, expect, it } from "vitest";
import {
  createRulePilotClient,
  createSearchLabRuntime,
  SearchError,
  type CompiledBlocklist,
  type CompiledRuleset,
  type SearchAdapter,
  type SearchResponse,
} from "../src/index.js";
import {
  compiledBlocklistOf,
  compiledRulesetOf,
  createFixtureAdapter,
  createMockRulePilot,
  fixtureItem,
  ruleOf,
} from "./helpers.js";

interface ScenarioOptions {
  rules?: CompiledRuleset["rules"];
  blocklist?: Partial<CompiledBlocklist>;
  adapter: SearchAdapter;
  rulepilot?: Record<string, unknown>;
}

function scenario(options: ScenarioOptions) {
  const ruleset = compiledRulesetOf(options.rules ?? []);
  const blocklist = compiledBlocklistOf(options.blocklist ?? {});
  const mock = createMockRulePilot({ ruleset, blocklist });
  const runtime = createSearchLabRuntime({
    adapter: options.adapter,
    rulepilot: {
      baseUrl: "https://rulepilot.test",
      deliveryToken: "token",
      startPolling: false,
      fetch: mock.fetch,
      ...options.rulepilot,
    },
  });
  return { runtime, mock, ruleset, blocklist };
}

async function run(
  options: ScenarioOptions,
  request: { query: string; top_k?: number },
): Promise<SearchResponse> {
  const { runtime } = scenario(options);
  try {
    return await runtime.search(request);
  } finally {
    runtime.close();
  }
}

describe("8-step deterministic pipeline", () => {
  it("short-circuits blocked queries without calling the upstream adapter", async () => {
    const adapter = createFixtureAdapter({ candidates: [fixtureItem({ item_id: "sku_a" })] });
    const { runtime } = scenario({
      adapter,
      blocklist: {
        blocked_queries: [{ entry_id: "gbe_1", mode: "exact", pattern: "违禁测试词" }],
      },
    });
    const response = await runtime.search({ query: "  违禁测试词 " });
    expect(response.items).toEqual([]);
    expect(response.total).toBe(0);
    expect(response.meta.policy_blocked).toBe(true);
    expect(adapter.searchCalls).toHaveLength(0);
    runtime.close();
  });

  it("applies rewrite before synonym and publishes expanded queries", async () => {
    const adapter = createFixtureAdapter({ candidates: [fixtureItem({ item_id: "sku_a" })] });
    const response = await run(
      {
        adapter,
        rules: [
          ruleOf({
            rule_id: "rul_rewrite",
            type: "rewrite",
            match: { mode: "exact", pattern: "iphone16pro" },
            priority: 200,
            payload: { target_query: "iphone 16 pro" },
          }),
          ruleOf({
            rule_id: "rul_synonym",
            type: "synonym",
            match: { mode: "exact", pattern: "iphone 16 pro" },
            priority: 100,
            payload: { direction: "one_way", terms: ["苹果16 pro"] },
          }),
        ],
      },
      { query: "iPhone16Pro", top_k: 5 },
    );

    expect(adapter.searchCalls[0]?.query).toBe("iphone 16 pro");
    expect(adapter.searchCalls[0]?.extra).toMatchObject({
      expanded_queries: ["苹果16 pro"],
    });
    expect(response.meta.expanded_queries).toEqual(["苹果16 pro"]);
    expect(response.meta.applied_rules_count).toBe(2);
  });

  it("treats two_way synonyms as reversible", async () => {
    const adapter = createFixtureAdapter({ candidates: [fixtureItem({ item_id: "sku_a" })] });
    await run(
      {
        adapter,
        rules: [
          ruleOf({
            rule_id: "rul_synonym",
            type: "synonym",
            match: { mode: "exact", pattern: "蓝牙耳机" },
            priority: 100,
            payload: { direction: "two_way", terms: ["wireless earbuds"] },
          }),
        ],
      },
      { query: "wireless earbuds" },
    );
    expect(adapter.searchCalls[0]?.extra).toMatchObject({
      expanded_queries: ["蓝牙耳机"],
    });
  });

  it("applies the global blocklist before block, fallback and boost", async () => {
    const adapter = createFixtureAdapter({
      candidates: [
        fixtureItem({ item_id: "sku_a", score: 10 }),
        fixtureItem({ item_id: "sku_bad", score: 100, category: "手机" }),
      ],
      byId: {
        sku_bad: fixtureItem({ item_id: "sku_bad", score: 1, category: "手机" }),
        sku_ok: fixtureItem({ item_id: "sku_ok", score: 1, category: "配件" }),
      },
    });
    const response = await run(
      {
        adapter,
        blocklist: { blocked_items: ["sku_bad"] },
        rules: [
          ruleOf({
            rule_id: "rul_fallback",
            type: "fallback",
            priority: 100,
            payload: {
              min_results: 6,
              strategy: "inject_items",
              fallback_item_ids: ["sku_bad", "sku_ok"],
            },
          }),
          ruleOf({
            rule_id: "rul_boost",
            type: "boost",
            priority: 100,
            payload: {
              item_ids: ["sku_a", "sku_bad", "sku_ok"],
              mode: "multiply",
              multiplier: 2,
            },
          }),
        ],
      },
      { query: "phone", top_k: 10 },
    );

    expect(response.items.map((item) => item.item_id)).toEqual(["sku_a", "sku_ok"]);
    expect(response.items.find((item) => item.item_id === "sku_a")?.score).toBe(20);
    expect(response.meta.applied_rules_count).toBe(2);
  });

  it("filters block rules by item, category, shop and attribute", async () => {
    const adapter = createFixtureAdapter({
      candidates: [
        fixtureItem({ item_id: "keep", category: "手机", shop_id: "s1", attributes: { color: "红" } }),
        fixtureItem({ item_id: "by_id", category: "手机", shop_id: "s1", attributes: { color: "红" } }),
        fixtureItem({ item_id: "by_cat", category: "配件", shop_id: "s1", attributes: { color: "红" } }),
        fixtureItem({ item_id: "by_shop", category: "手机", shop_id: "bad_shop", attributes: { color: "红" } }),
        fixtureItem({ item_id: "by_attr", category: "手机", shop_id: "s1", attributes: { color: "蓝" } }),
      ],
    });
    const response = await run(
      {
        adapter,
        rules: [
          ruleOf({
            rule_id: "rul_block",
            type: "block",
            priority: 100,
            payload: {
              item_ids: ["by_id"],
              categories: ["配件"],
              shops: ["bad_shop"],
              attr_match: { color: "蓝" },
            },
          }),
        ],
      },
      { query: "phone", top_k: 10 },
    );

    expect(response.items.map((item) => item.item_id)).toEqual(["keep"]);
    expect(response.meta.applied_rules_count).toBe(1);
  });

  it("injects fallback items through fetchByIds when the candidate set is short", async () => {
    const adapter = createFixtureAdapter({
      candidates: [fixtureItem({ item_id: "sku_a", score: 10 })],
      byId: { sku_fb: fixtureItem({ item_id: "sku_fb", score: 1 }) },
    });
    const response = await run(
      {
        adapter,
        rules: [
          ruleOf({
            rule_id: "rul_fallback",
            type: "fallback",
            priority: 100,
            payload: { min_results: 2, strategy: "inject_items", fallback_item_ids: ["sku_fb"] },
          }),
        ],
      },
      { query: "phone", top_k: 10 },
    );

    expect(response.items.map((item) => item.item_id)).toEqual(["sku_a", "sku_fb"]);
    expect(adapter.fetchCalls).toEqual([["sku_fb"]]);
    expect(response.meta.applied_rules_count).toBe(1);
  });

  it("runs fallback query recall when inject_items cannot reach min_results", async () => {
    const adapter = createFixtureAdapter({
      candidates: [fixtureItem({ item_id: "sku_a", score: 10 })],
      resultsByQuery: {
        "fallback query": [fixtureItem({ item_id: "sku_f", score: 3 })],
      },
    });
    const response = await run(
      {
        adapter,
        rules: [
          ruleOf({
            rule_id: "rul_fallback",
            type: "fallback",
            priority: 100,
            payload: { min_results: 2, strategy: "fallback_query", fallback_query: "fallback query" },
          }),
        ],
      },
      { query: "phone", top_k: 10 },
    );

    expect(adapter.searchCalls.map((call) => call.query)).toEqual(["phone", "fallback query"]);
    expect(response.items.map((item) => item.item_id)).toEqual(["sku_a", "sku_f"]);
  });

  it("applies multiply/add boosts and multiply/demote buries with stable sorting", async () => {
    const adapter = createFixtureAdapter({
      candidates: [
        fixtureItem({ item_id: "a", score: 10, brand: "X" }),
        fixtureItem({ item_id: "b", score: 10, brand: "Y" }),
        fixtureItem({ item_id: "c", score: 10, brand: "Y" }),
      ],
    });
    const response = await run(
      {
        adapter,
        rules: [
          ruleOf({
            rule_id: "rul_boost",
            type: "boost",
            priority: 100,
            payload: { brands: ["X"], mode: "add", add: 1 },
          }),
          ruleOf({
            rule_id: "rul_bury",
            type: "bury",
            priority: 100,
            payload: { item_ids: ["c"], mode: "multiply", multiplier: 0.5 },
          }),
        ],
      },
      { query: "phone", top_k: 10 },
    );

    expect(response.items.map((item) => item.item_id)).toEqual(["a", "b", "c"]);
    expect(response.items.map((item) => item.score)).toEqual([11, 10, 5]);
    expect(response.meta.applied_rules_count).toBe(2);
  });

  it("demotes bury-to-bottom items after all other items while keeping relative order", async () => {
    const adapter = createFixtureAdapter({
      candidates: [
        fixtureItem({ item_id: "a", score: 10 }),
        fixtureItem({ item_id: "b", score: 9 }),
        fixtureItem({ item_id: "c", score: 20, brand: "C" }),
      ],
    });
    const response = await run(
      {
        adapter,
        rules: [
          ruleOf({
            rule_id: "rul_bury",
            type: "bury",
            priority: 100,
            payload: { brands: ["C"], mode: "demote_to_bottom" },
          }),
        ],
      },
      { query: "phone", top_k: 10 },
    );

    expect(response.items.map((item) => item.item_id)).toEqual(["a", "b", "c"]);
  });

  it("pins items to 1-based absolute positions and clamps out-of-range positions", async () => {
    const adapter = createFixtureAdapter({
      candidates: [
        fixtureItem({ item_id: "a", score: 10 }),
        fixtureItem({ item_id: "b", score: 9 }),
        fixtureItem({ item_id: "c", score: 8 }),
      ],
    });
    const response = await run(
      {
        adapter,
        rules: [
          ruleOf({
            rule_id: "rul_pin",
            type: "pin",
            priority: 100,
            payload: {
              pins: [
                { item_id: "c", position: 1 },
                { item_id: "b", position: 99 },
              ],
            },
          }),
        ],
      },
      { query: "phone", top_k: 10 },
    );

    expect(response.items.map((item) => item.item_id)).toEqual(["c", "a", "b"]);
    expect(response.meta.warnings.map((warning) => warning.code)).toContain(
      "PIN_POSITION_CLAMPED",
    );
  });

  it("lets the global blocklist win over pin and records a warning", async () => {
    const adapter = createFixtureAdapter({
      candidates: [
        fixtureItem({ item_id: "a", score: 10 }),
        fixtureItem({ item_id: "sku_bad", score: 9 }),
      ],
    });
    const response = await run(
      {
        adapter,
        blocklist: { blocked_items: ["sku_bad"] },
        rules: [
          ruleOf({
            rule_id: "rul_pin",
            type: "pin",
            priority: 100,
            payload: { pins: [{ item_id: "sku_bad", position: 1 }] },
          }),
        ],
      },
      { query: "phone", top_k: 10 },
    );

    expect(response.items.map((item) => item.item_id)).toEqual(["a"]);
    expect(response.meta.warnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "GLOBAL_BLOCKLIST_OVERRIDES_PIN", item_id: "sku_bad" }),
      ]),
    );
  });

  it("skips expired rules and does not count them as applied", async () => {
    const adapter = createFixtureAdapter({
      candidates: [fixtureItem({ item_id: "a", score: 10 })],
    });
    const response = await run(
      {
        adapter,
        rules: [
          ruleOf({
            rule_id: "rul_expired",
            type: "rewrite",
            match: { mode: "any" },
            priority: 100,
            expires_at: "2020-01-01T00:00:00Z",
            payload: { target_query: "expired" },
          }),
          ruleOf({
            rule_id: "rul_boost",
            type: "boost",
            priority: 100,
            payload: { item_ids: ["a"], mode: "multiply", multiplier: 2 },
          }),
        ],
      },
      { query: "phone", top_k: 10 },
    );

    expect(adapter.searchCalls[0]?.query).toBe("phone");
    expect(response.meta.applied_rules_count).toBe(1);
  });

  it("expands the upstream candidate set to min(top_k * 2, 100)", async () => {
    const adapter = createFixtureAdapter({ candidates: [fixtureItem({ item_id: "a" })] });
    await run({ adapter }, { query: "phone", top_k: 20 });
    expect(adapter.searchCalls[0]?.top_k).toBe(40);

    adapter.searchCalls.length = 0;
    await run({ adapter }, { query: "phone", top_k: 80 });
    expect(adapter.searchCalls[0]?.top_k).toBe(100);
  });

  it("rejects boost multipliers outside (1.0, 10.0]", async () => {
    const mock = createMockRulePilot({
      ruleset: compiledRulesetOf([
        ruleOf({
          rule_id: "rul_boost",
          type: "boost",
          payload: { item_ids: ["a"], mode: "multiply", multiplier: 1 },
        }),
      ]),
      blocklist: compiledBlocklistOf(),
    });
    const client = createRulePilotClient({
      baseUrl: "https://rulepilot.test",
      deliveryToken: "token",
      startPolling: false,
      fetch: mock.fetch,
    });

    await expect(client.getRuleset("rp-main-v1")).rejects.toMatchObject({
      name: "SearchError",
      code: "RULESET_INVALID",
    });
    client.stop();
  });

  it("rejects same-priority conflicting rewrite rules as blocking", async () => {
    const mock = createMockRulePilot({
      ruleset: compiledRulesetOf([
        ruleOf({
          rule_id: "rul_r1",
          type: "rewrite",
          match: { mode: "exact", pattern: "phone" },
          priority: 100,
          payload: { target_query: "one" },
        }),
        ruleOf({
          rule_id: "rul_r2",
          type: "rewrite",
          match: { mode: "exact", pattern: "phone" },
          priority: 100,
          payload: { target_query: "two" },
        }),
      ]),
      blocklist: compiledBlocklistOf(),
    });
    const client = createRulePilotClient({
      baseUrl: "https://rulepilot.test",
      deliveryToken: "token",
      startPolling: false,
      fetch: mock.fetch,
    });

    await expect(client.getRuleset("rp-main-v1")).rejects.toBeInstanceOf(SearchError);
    client.stop();
  });

  it("assigns continuous ranks after every pipeline stage", async () => {
    const adapter = createFixtureAdapter({
      candidates: [
        fixtureItem({ item_id: "a", score: 1 }),
        fixtureItem({ item_id: "b", score: 3 }),
        fixtureItem({ item_id: "c", score: 2 }),
      ],
    });
    const response = await run({ adapter }, { query: "phone", top_k: 10 });
    expect(response.items.map((item) => item.rank)).toEqual([1, 2, 3]);
    expect(response.items.map((item) => item.item_id)).toEqual(["b", "c", "a"]);
  });
});
