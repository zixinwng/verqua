import { describe, expect, it } from "vitest";
import {
  createSearchLabRuntime,
  type CompiledBlocklist,
  type CompiledRuleset,
  type SearchAdapter,
  type SearchRequest,
  type SearchResponse,
} from "@verqua/runtime";
import { createDemoAdapter } from "../src/index.js";

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function mockDelivery(ruleset: CompiledRuleset, blocklist: CompiledBlocklist): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/v1/delivery/blocklist/active")) return json(blocklist);
    return json(ruleset);
  }) as typeof fetch;
}

function rulesetOf(rules: CompiledRuleset["rules"], version = "rp-main-v2"): CompiledRuleset {
  return {
    schema_version: "2.0",
    ruleset_id: "rs_main",
    ruleset_slug: "main",
    ruleset_version: version,
    status: "active",
    compiled_at: "2026-12-13T06:00:00Z",
    rules,
  };
}

function blocklistOf(partial: Partial<CompiledBlocklist> = {}): CompiledBlocklist {
  return {
    schema_version: "2.0",
    blocklist_version: "gb-v1",
    compiled_at: "2026-12-13T06:00:00Z",
    blocked_queries: [],
    blocked_items: [],
    blocked_categories: [],
    blocked_shops: [],
    ...partial,
  };
}

function rule(partial: Partial<CompiledRuleset["rules"][number]> & {
  rule_id: string;
  type: CompiledRuleset["rules"][number]["type"];
}): CompiledRuleset["rules"][number] {
  return {
    match: { mode: "any" },
    priority: 100,
    starts_at: null,
    expires_at: null,
    payload: {},
    ...partial,
  } as CompiledRuleset["rules"][number];
}

interface Harness {
  search(request: SearchRequest): Promise<SearchResponse>;
  upstreamCalls: SearchRequest[];
  close(): void;
}

function harnessWith(
  demo: SearchAdapter,
  delivery?: { ruleset: CompiledRuleset; blocklist: CompiledBlocklist },
): Harness {
  const upstreamCalls: SearchRequest[] = [];
  const adapter: SearchAdapter = {
    ...demo,
    async search(request: SearchRequest) {
      upstreamCalls.push(request);
      return demo.search(request);
    },
  };
  const runtime = createSearchLabRuntime({
    adapter,
    ...(delivery
      ? {
          rulepilot: {
            baseUrl: "https://rulepilot.test",
            deliveryToken: "test-token",
            startPolling: false,
            fetch: mockDelivery(delivery.ruleset, delivery.blocklist),
          },
        }
      : {}),
  });
  return {
    search: (request) => runtime.search(request),
    upstreamCalls,
    close: () => runtime.close(),
  };
}

const synonymRules = rulesetOf([
  rule({
    rule_id: "rule_synonym",
    type: "synonym",
    match: { mode: "exact", pattern: "iphone16pro" },
    payload: { direction: "one_way", terms: ["iphone 16 pro", "苹果 16 pro"] },
  }),
  rule({
    rule_id: "rule_bury_accessory",
    type: "bury",
    match: { mode: "exact", pattern: "iphone16pro" },
    priority: 90,
    payload: { categories: ["配件"], mode: "demote_to_bottom" },
  }),
]);

const rewriteRuleset = rulesetOf([
  rule({
    rule_id: "rule_rewrite_sleeve",
    type: "rewrite",
    match: { mode: "exact", pattern: "防晒冰袖男" },
    payload: { target_query: "冰袖 男士 防晒" },
  }),
]);

const blocklist = blocklistOf({
  blocked_queries: [{ entry_id: "gbe_query_1", mode: "exact", pattern: "违禁测试词" }],
  blocked_items: ["sku_violation_001", "sku_violation_002"],
});

const pinRuleset = rulesetOf([
  rule({
    rule_id: "rule_pin_violation",
    type: "pin",
    match: { mode: "exact", pattern: "测试商品" },
    payload: { pins: [{ item_id: "sku_violation_001", position: 1 }] },
  }),
]);

describe("demo badcases through the runtime", () => {
  it("badcase 1: accessories dominate before the ruleset and the phone wins after it", async () => {
    const demo = createDemoAdapter();

    const raw = harnessWith(demo);
    try {
      const before = await raw.search({ query: "iphone16pro", top_k: 10 });
      expect(before.items.slice(0, 3).every((item) => item.category === "配件")).toBe(true);
      expect(before.meta.expanded_queries).toEqual([]);
    } finally {
      raw.close();
    }

    const intervened = harnessWith(demo, { ruleset: synonymRules, blocklist: blocklistOf() });
    try {
      const after = await intervened.search({ query: "iphone16pro", top_k: 10 });
      expect(after.items[0]!.category).toBe("手机");
      expect(after.items.slice(0, 3).some((item) => item.category === "手机")).toBe(true);
      expect(after.meta.expanded_queries).toEqual(["iphone 16 pro", "苹果 16 pro"]);
      expect(after.meta.applied_rules_count).toBeGreaterThan(0);
      expect(after.meta.ruleset_version).toBe("rp-main-v2");
    } finally {
      intervened.close();
    }
  });

  it("badcase 2: zero results before rewrite and recall after it", async () => {
    const demo = createDemoAdapter();

    const raw = harnessWith(demo);
    try {
      const before = await raw.search({ query: "防晒冰袖男" });
      expect(before.total).toBe(0);
      expect(before.items).toEqual([]);
    } finally {
      raw.close();
    }

    const intervened = harnessWith(demo, { ruleset: rewriteRuleset, blocklist: blocklistOf() });
    try {
      const after = await intervened.search({ query: "防晒冰袖男", top_k: 10 });
      expect(after.total).toBeGreaterThan(0);
      expect(after.items[0]!.category).toBe("服饰");
      expect(after.meta.applied_rules_count).toBeGreaterThan(0);
    } finally {
      intervened.close();
    }
  });

  it("badcase 3a: the global blocklist short-circuits the sensitive query", async () => {
    const demo = createDemoAdapter();

    const raw = harnessWith(demo);
    try {
      const before = await raw.search({ query: "违禁测试词" });
      expect(before.total).toBeGreaterThan(0);
    } finally {
      raw.close();
    }

    const intervened = harnessWith(demo, { ruleset: rulesetOf([]), blocklist });
    try {
      const after = await intervened.search({ query: "违禁测试词" });
      expect(after.total).toBe(0);
      expect(after.items).toEqual([]);
      expect(after.meta.policy_blocked).toBe(true);
      expect(after.meta.blocklist_version).toBe("gb-v1");
      expect(intervened.upstreamCalls).toHaveLength(0);
    } finally {
      intervened.close();
    }
  });

  it("badcase 3b: the global blocklist wins over pin and emits a warning", async () => {
    const demo = createDemoAdapter();
    const intervened = harnessWith(demo, { ruleset: pinRuleset, blocklist });

    try {
      const after = await intervened.search({ query: "测试商品", top_k: 10 });

      expect(after.items).toEqual([]);
      expect(after.meta.warnings.some((warning) => warning.code === "GLOBAL_BLOCKLIST_OVERRIDES_PIN")).toBe(
        true,
      );
      expect(after.items.some((item) => item.item_id.startsWith("sku_violation"))).toBe(false);
    } finally {
      intervened.close();
    }
  });
});
