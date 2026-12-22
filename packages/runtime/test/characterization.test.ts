import { describe, expect, it } from "vitest";
import { createSearchLabRuntime } from "../src/index.js";
import {
  compiledBlocklistOf,
  compiledRulesetOf,
  createFixtureAdapter,
  createMockRulePilot,
  fixtureItem,
  ruleOf,
} from "./helpers.js";

function runtimeWith(options: {
  adapter: ReturnType<typeof createFixtureAdapter>;
  ruleset?: ReturnType<typeof compiledRulesetOf>;
  blocklist?: ReturnType<typeof compiledBlocklistOf>;
}) {
  const mock = createMockRulePilot({
    ruleset: options.ruleset ?? compiledRulesetOf([]),
    blocklist: options.blocklist ?? compiledBlocklistOf(),
  });
  return createSearchLabRuntime({
    adapter: options.adapter,
    rulepilot: {
      baseUrl: "https://rulepilot.test",
      deliveryToken: "token",
      startPolling: false,
      fetch: mock.fetch,
    },
  });
}

describe("characterization: current online default pipeline", () => {
  it("applies rewrite before synonym and exposes expanded queries", async () => {
    const adapter = createFixtureAdapter({ candidates: [fixtureItem({ item_id: "sku_a" })] });
    const runtime = runtimeWith({
      adapter,
      ruleset: compiledRulesetOf([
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
      ]),
    });

    const response = await runtime.search({ query: "iPhone16Pro", top_k: 5 });
    runtime.close();

    expect(adapter.searchCalls[0]?.query).toBe("iphone 16 pro");
    expect(adapter.searchCalls[0]?.extra).toMatchObject({ expanded_queries: ["苹果16 pro"] });
    expect(response.meta.expanded_queries).toEqual(["苹果16 pro"]);
    expect(response.meta.applied_rules_count).toBe(2);
  });

  it("runs filter, fallback, boost/bury and pin in the legacy order", async () => {
    const adapter = createFixtureAdapter({
      candidates: [
        fixtureItem({ item_id: "a", score: 10 }),
        fixtureItem({ item_id: "b", score: 5, category: "bad" }),
      ],
      byId: { pinned: fixtureItem({ item_id: "pinned", score: 1 }) },
    });
    const runtime = runtimeWith({
      adapter,
      ruleset: compiledRulesetOf([
        ruleOf({
          rule_id: "rul_block",
          type: "block",
          priority: 100,
          payload: { categories: ["bad"] },
        }),
        ruleOf({
          rule_id: "rul_boost",
          type: "boost",
          priority: 100,
          payload: { item_ids: ["a"], mode: "add", add: 2 },
        }),
        ruleOf({
          rule_id: "rul_pin",
          type: "pin",
          priority: 100,
          payload: { pins: [{ item_id: "pinned", position: 1 }] },
        }),
      ]),
    });

    const response = await runtime.search({ query: "phone", top_k: 5 });
    runtime.close();

    expect(response.items.map((item) => item.item_id)).toEqual(["pinned", "a"]);
    expect(response.items.map((item) => item.rank)).toEqual([1, 2]);
    expect(response.meta.applied_rules_count).toBe(3);
  });

  it("short-circuits globally blocked queries without calling the adapter", async () => {
    const adapter = createFixtureAdapter({ candidates: [fixtureItem({ item_id: "a" })] });
    const runtime = runtimeWith({
      adapter,
      blocklist: compiledBlocklistOf({
        blocked_queries: [{ entry_id: "q1", mode: "exact", pattern: "bad word" }],
      }),
    });

    const response = await runtime.search({ query: "bad word" });
    runtime.close();

    expect(response.meta.policy_blocked).toBe(true);
    expect(adapter.searchCalls).toHaveLength(0);
  });
});
