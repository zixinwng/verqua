import { describe, expect, it } from "vitest";
import { createSearchLabRuntime, executeRuleset, normalizeQuery } from "../src/index.js";
import type { CompiledBlocklist, CompiledRuleset, SearchAdapter, SearchItem } from "../src/index.js";
import {
  compiledBlocklistOf,
  compiledRulesetOf,
  createFixtureAdapter,
  createMockRulePilot,
  fixtureItem,
  ruleOf,
} from "./helpers.js";

function item(partial: Partial<SearchItem> & { item_id: string }): SearchItem {
  return {
    title: partial.item_id,
    score: 1,
    rank: 0,
    category: null,
    brand: null,
    shop_id: null,
    price: null,
    image_url: null,
    attributes: {},
    raw: {},
    ...partial,
  };
}

async function runOnline(input: {
  adapter: SearchAdapter;
  ruleset: CompiledRuleset;
  blocklist?: CompiledBlocklist;
  request: { query: string; top_k?: number; user_context?: Record<string, string> };
}) {
  const mock = createMockRulePilot({
    ruleset: input.ruleset,
    blocklist: input.blocklist ?? compiledBlocklistOf(),
  });
  const runtime = createSearchLabRuntime({
    adapter: input.adapter,
    rulepilot: {
      baseUrl: "https://rulepilot.test",
      deliveryToken: "token",
      startPolling: false,
      fetch: mock.fetch,
    },
  });
  try {
    return await runtime.search(input.request);
  } finally {
    runtime.close();
  }
}

async function runSandbox(input: {
  adapter: SearchAdapter;
  ruleset: CompiledRuleset;
  blocklist?: CompiledBlocklist;
  request: { query: string; top_k?: number; user_context?: Record<string, string> };
}) {
  return executeRuleset({
    request: {
      query: input.request.query,
      top_k: input.request.top_k ?? 10,
      user_context: input.request.user_context,
    },
    ruleset: input.ruleset as never,
    blocklist: input.blocklist ?? compiledBlocklistOf(),
    adapter: {
      async search(request) {
        const result = await input.adapter.search({
          query: request.query,
          top_k: request.top_k,
          offset: request.offset,
          filters: request.filters as never,
          boost_clauses: request.boost_clauses,
          exclude_item_ids: request.exclude_item_ids,
          user_context: request.user_context as never,
          extra: request.extra,
        });
        return { ...result, items: result.items as never };
      },
    },
    now: new Date("2026-12-13T00:00:00.000Z"),
  });
}

describe("online/sandbox parity", () => {
  it("evaluates rule conditions identically", async () => {
    const adapter = createFixtureAdapter({
      candidates: [fixtureItem({ item_id: "a", score: 1 })],
    });
    const ruleset = compiledRulesetOf([
      ruleOf({
        rule_id: "rul_ios_only",
        type: "boost",
        match: { mode: "any" },
        priority: 100,
        payload: { item_ids: ["a"], mode: "add", add: 10 },
        conditions: { device: ["ios"] },
      }),
    ]);

    const onlineIos = await runOnline({
      adapter,
      ruleset,
      request: { query: "phone", user_context: { device: "ios" } },
    });
    const sandboxIos = await runSandbox({
      adapter,
      ruleset,
      request: { query: "phone", user_context: { device: "ios" } },
    });
    expect(onlineIos.items[0]?.score).toBe(sandboxIos.items[0]?.score);

    const onlineAndroid = await runOnline({
      adapter,
      ruleset,
      request: { query: "phone", user_context: { device: "android" } },
    });
    const sandboxAndroid = await runSandbox({
      adapter,
      ruleset,
      request: { query: "phone", user_context: { device: "android" } },
    });
    expect(onlineAndroid.items[0]?.score).toBe(sandboxAndroid.items[0]?.score);
    expect(onlineAndroid.items[0]?.score).toBe(1);
  });

  it("uses the same synonym expansion strategy for adapters without synonym_expansion", async () => {
    const resultsByQuery: Record<string, ReturnType<typeof fixtureItem>[]> = {
      phone: [fixtureItem({ item_id: "a" })],
      "phone case": [fixtureItem({ item_id: "b" })],
    };
    const adapter: SearchAdapter = {
      async search(request) {
        const items = resultsByQuery[request.query ?? ""] ?? [];
        return { total: items.length, took_ms: 1, items };
      },
    };
    const ruleset = compiledRulesetOf([
      ruleOf({
        rule_id: "rul_synonym",
        type: "synonym",
        match: { mode: "exact", pattern: "phone" },
        priority: 100,
        payload: { direction: "one_way", terms: ["phone case"] },
      }),
    ]);

    const online = await runOnline({ adapter, ruleset, request: { query: "phone", top_k: 5 } });
    const sandbox = await runSandbox({ adapter, ruleset, request: { query: "phone", top_k: 5 } });

    expect(online.items.map((i) => i.item_id)).toEqual(["a", "b"]);
    expect(sandbox.items.map((i) => i.item_id)).toEqual(["a", "b"]);
  });

  it("lets the global blocklist win over pin and fallback in both paths", async () => {
    const adapter = createFixtureAdapter({
      candidates: [fixtureItem({ item_id: "ok", score: 5 })],
      byId: { blocked: fixtureItem({ item_id: "blocked", score: 100 }) },
    });
    const ruleset = compiledRulesetOf([
      ruleOf({
        rule_id: "rul_pin",
        type: "pin",
        priority: 100,
        payload: { pins: [{ item_id: "blocked", position: 1 }] },
      }),
      ruleOf({
        rule_id: "rul_fallback",
        type: "fallback",
        priority: 100,
        payload: { min_results: 2, strategy: "inject_items", fallback_item_ids: ["blocked"] },
      }),
    ]);
    const blocklist = compiledBlocklistOf({ blocked_items: ["blocked"] });

    const online = await runOnline({ adapter, ruleset, blocklist, request: { query: "phone" } });
    const sandbox = await runSandbox({ adapter, ruleset, blocklist, request: { query: "phone" } });

    expect(online.items.map((i) => i.item_id)).toEqual(["ok"]);
    expect(sandbox.items.map((i) => i.item_id)).toEqual(["ok"]);
  });
});

// Keep normalizeQuery import used for parity assertions if adapters normalize queries later.
void normalizeQuery;
void item;
