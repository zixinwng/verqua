import { describe, expect, it } from "vitest";
import { createSearchLabRuntime } from "../src/index.js";
import {
  compiledBlocklistOf,
  compiledRulesetOf,
  createFixtureAdapter,
  createMockRulePilot,
  fixtureItem,
  jsonResponse,
  ruleOf,
} from "./helpers.js";

const candidates = [
  fixtureItem({ item_id: "a", score: 10 }),
  fixtureItem({ item_id: "b", score: 5 }),
];

describe("Fail-Open behaviour", () => {
  it("serves upstream results when RulePilot is unreachable and no cache exists", async () => {
    const adapter = createFixtureAdapter({ candidates });
    const runtime = createSearchLabRuntime({
      adapter,
      rulepilot: {
        baseUrl: "https://rulepilot.test",
        deliveryToken: "token",
        startPolling: false,
        fetch: (async () => {
          throw new TypeError("ECONNREFUSED");
        }) as typeof fetch,
      },
    });

    const response = await runtime.search({ query: "phone" });
    expect(response.items.map((item) => item.item_id)).toEqual(["a", "b"]);
    expect(response.meta.ruleset_version).toBeNull();
    expect(response.meta.blocklist_version).toBeNull();
    runtime.close();
  });

  it("keeps using the last valid ruleset and blocklist after a warm-up", async () => {
    const ruleset = compiledRulesetOf([
      ruleOf({
        rule_id: "rul_boost",
        type: "boost",
        priority: 100,
        payload: { item_ids: ["b"], mode: "multiply", multiplier: 4 },
      }),
    ]);
    const mock = createMockRulePilot({ ruleset, blocklist: compiledBlocklistOf() });
    const adapter = createFixtureAdapter({ candidates });
    const runtime = createSearchLabRuntime({
      adapter,
      rulepilot: {
        baseUrl: "https://rulepilot.test",
        deliveryToken: "token",
        startPolling: false,
        fetch: mock.fetch,
      },
    });

    await runtime.search({ query: "phone" });
    mock.state.fault = "unreachable";

    const response = await runtime.search({ query: "phone" });
    expect(response.meta.ruleset_version).toBe("rp-main-v1");
    expect(response.meta.blocklist_version).toBe("gb-v1");
    expect(response.items.map((item) => item.item_id)).toEqual(["b", "a"]);
    expect(response.items[0]?.score).toBe(20);
    runtime.close();
  });

  it("skips a ruleset with an invalid response payload", async () => {
    const adapter = createFixtureAdapter({ candidates });
    const runtime = createSearchLabRuntime({
      adapter,
      rulepilot: {
        baseUrl: "https://rulepilot.test",
        deliveryToken: "token",
        startPolling: false,
        fetch: (async () => new Response("{not-json", { status: 200 })) as typeof fetch,
      },
    });
    const response = await runtime.search({ query: "phone" });
    expect(response.items.map((item) => item.item_id)).toEqual(["a", "b"]);
    expect(response.meta.ruleset_version).toBeNull();
    runtime.close();
  });

  it("times out RulePilot requests without blocking the search", async () => {
    const adapter = createFixtureAdapter({ candidates });
    const runtime = createSearchLabRuntime({
      adapter,
      rulepilot: {
        baseUrl: "https://rulepilot.test",
        deliveryToken: "token",
        startPolling: false,
        requestTimeoutMs: 20,
        fetch: (async () => new Promise<Response>(() => undefined)) as typeof fetch,
      },
    });
    const response = await runtime.search({ query: "phone" });
    expect(response.items.map((item) => item.item_id)).toEqual(["a", "b"]);
    expect(response.meta.ruleset_version).toBeNull();
    runtime.close();
  });

  it("continues with the last valid TrafficLab snapshot after an outage", async () => {
    let healthy = true;
    const trafficlabFetch = (async () => {
      if (!healthy) return new Response("boom", { status: 500 });
      return jsonResponse({
        config_version: 3,
        experiments: [
          {
            experiment_id: "exp_cached",
            layer_id: "layer_search",
            salt: "salt",
            assignment_unit: "user",
            variants: [{ variant_key: "control", weight: 100, ruleset_version: null }],
          },
        ],
      });
    }) as typeof fetch;

    const adapter = createFixtureAdapter({ candidates });
    const runtime = createSearchLabRuntime({
      adapter,
      trafficlab: {
        baseUrl: "https://trafficlab.test",
        token: "token",
        startPolling: false,
        flushIntervalMs: 0,
        fetch: trafficlabFetch,
      },
    });
    await runtime.trafficlab?.refreshConfig();
    healthy = false;
    await expect(runtime.trafficlab?.refreshConfig()).resolves.toBe(false);
    await runtime.trafficlab?.flushEvents();

    const response = await runtime.search({
      query: "phone",
      user_context: { user_id: "u_1" },
    });
    expect(response.meta.experiment_id).toBe("exp_cached");
    expect(response.meta.variant_key).toBe("control");
    expect(response.items).toHaveLength(2);
    runtime.close();
  });

  it("degrades to the control group when TrafficLab is unreachable without cache", async () => {
    const adapter = createFixtureAdapter({ candidates });
    const runtime = createSearchLabRuntime({
      adapter,
      trafficlab: {
        baseUrl: "https://trafficlab.test",
        token: "token",
        startPolling: false,
        flushIntervalMs: 0,
        fetch: (async () => {
          throw new TypeError("fetch failed");
        }) as typeof fetch,
      },
    });
    const response = await runtime.search({ query: "phone" });
    expect(response.meta.experiment_id).toBeNull();
    expect(response.meta.variant_key).toBeNull();
    expect(response.items).toHaveLength(2);
    runtime.close();
  });

  it("never lets a Caseloop outage affect the search response", async () => {
    const adapter = createFixtureAdapter({ candidates: [] });
    const runtime = createSearchLabRuntime({
      adapter,
      caseloop: {
        baseUrl: "https://caseloop.test",
        ingestToken: "secret",
        zeroResultSampleRate: 1,
        startFlushTimer: false,
        flushIntervalMs: 0,
        random: () => 0,
        fetch: (async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          throw new TypeError("caseloop down");
        }) as typeof fetch,
      },
    });

    const response = await runtime.search({ query: "empty" });
    expect(response.items).toEqual([]);
    await runtime.caseloop?.flush();
    runtime.close();
  });

  it("serves results when all three sister services fail at once", async () => {
    const adapter = createFixtureAdapter({ candidates });
    const runtime = createSearchLabRuntime({
      adapter,
      rulepilot: {
        baseUrl: "https://rulepilot.test",
        deliveryToken: "token",
        startPolling: false,
        fetch: (async () => {
          throw new TypeError("down");
        }) as typeof fetch,
      },
      trafficlab: {
        baseUrl: "https://trafficlab.test",
        token: "token",
        startPolling: false,
        flushIntervalMs: 0,
        fetch: (async () => {
          throw new TypeError("down");
        }) as typeof fetch,
      },
      caseloop: {
        baseUrl: "https://caseloop.test",
        ingestToken: "secret",
        zeroResultSampleRate: 1,
        startFlushTimer: false,
        flushIntervalMs: 0,
        fetch: (async () => {
          throw new TypeError("down");
        }) as typeof fetch,
      },
    });
    const response = await runtime.search({ query: "phone" });
    expect(response.items.map((item) => item.item_id)).toEqual(["a", "b"]);
    expect(response.meta.ruleset_version).toBeNull();
    expect(response.meta.blocklist_version).toBeNull();
    runtime.close();
  });
});
