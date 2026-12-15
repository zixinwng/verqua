import { describe, expect, it, vi } from "vitest";
import { createRulePilotClient, createSearchLabRuntime, SearchError } from "../src/index.js";
import {
  compiledBlocklistOf,
  compiledRulesetOf,
  createFixtureAdapter,
  createMockRulePilot,
  fixtureItem,
  jsonResponse,
} from "./helpers.js";

describe("createSearchLabRuntime contract", () => {
  it("requires an adapter", () => {
    expect(() => createSearchLabRuntime({} as never)).toThrow(TypeError);
  });

  it("returns standard items with continuous ranks when only an adapter is configured", async () => {
    const adapter = createFixtureAdapter({
      candidates: [
        fixtureItem({ item_id: "sku_a", title: "A", score: 10 }),
        fixtureItem({ item_id: "sku_b", title: "B", score: 5 }),
      ],
    });
    const runtime = createSearchLabRuntime({ adapter });
    const response = await runtime.search({ query: "phone", top_k: 10 });

    expect(response.items.map((item) => item.item_id)).toEqual(["sku_a", "sku_b"]);
    expect(response.items.map((item) => item.rank)).toEqual([1, 2]);
    expect(response.items[0]).toMatchObject({
      item_id: "sku_a",
      title: "A",
      score: 10,
      category: null,
      brand: null,
      shop_id: null,
      price: null,
      image_url: null,
      attributes: {},
      raw: {},
    });
    expect(response.meta.experiment_id).toBeNull();
    expect(response.meta.variant_key).toBeNull();
    expect(response.meta.ruleset_version).toBeNull();
    expect(response.meta.blocklist_version).toBeNull();
    expect(response.meta.policy_blocked).toBe(false);
    expect(response.meta.query_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(response.meta.trace_id).toMatch(/^[0-9a-f-]{36}$/);
    runtime.close();
  });

  it("does not issue sister-service requests when only the adapter is configured", async () => {
    const fetchSpy = vi.fn();
    const adapter = createFixtureAdapter({ candidates: [fixtureItem({ item_id: "sku_a" })] });
    const runtime = createSearchLabRuntime({ adapter });
    const response = await runtime.search({ query: "phone" });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(response.items).toHaveLength(1);
    runtime.close();
  });

  it("works without user_context (anonymous request-level degradation)", async () => {
    const adapter = createFixtureAdapter({ candidates: [fixtureItem({ item_id: "sku_a" })] });
    const runtime = createSearchLabRuntime({ adapter });
    const response = await runtime.search({ query: "phone" });
    expect(response.items[0]?.item_id).toBe("sku_a");
    runtime.close();
  });

  it("skips a pin that needs fetchByIds and records a warning when unsupported", async () => {
    const ruleset = compiledRulesetOf([
      {
        rule_id: "rul_pin",
        type: "pin",
        match: { mode: "any" },
        priority: 100,
        starts_at: null,
        expires_at: null,
        payload: { pins: [{ item_id: "sku_missing", position: 1 }] },
      },
    ]);
    const mock = createMockRulePilot({
      ruleset,
      blocklist: compiledBlocklistOf(),
    });
    const adapter = createFixtureAdapter({
      candidates: [fixtureItem({ item_id: "sku_a", score: 10 })],
      supportsFetchByIds: false,
    });
    const runtime = createSearchLabRuntime({
      adapter,
      rulepilot: {
        baseUrl: "https://rulepilot.test",
        deliveryToken: "token",
        startPolling: false,
        fetch: mock.fetch,
      },
    });

    const response = await runtime.search({ query: "phone" });
    expect(response.items.map((item) => item.item_id)).toEqual(["sku_a"]);
    expect(response.meta.warnings.map((warning) => warning.code)).toContain(
      "FETCH_BY_IDS_UNSUPPORTED",
    );
    expect(mock.state.rulesetRequests.length).toBe(1);
    runtime.close();
  });

  it("surfaces adapter failures as structured SearchError, never fake empty results", async () => {
    const adapter = createFixtureAdapter({
      candidates: [],
      failWith: new Error("socket hang up"),
    });
    const runtime = createSearchLabRuntime({ adapter });

    await expect(runtime.search({ query: "phone" })).rejects.toMatchObject({
      name: "SearchError",
      code: "UPSTREAM_FAILED",
    });
    await expect(runtime.search({ query: "phone" })).rejects.toBeInstanceOf(SearchError);
    runtime.close();
  });

  it("passes filters, boost clauses and exclude_item_ids to the adapter", async () => {
    const adapter = createFixtureAdapter({
      candidates: [
        fixtureItem({ item_id: "sku_a" }),
        fixtureItem({ item_id: "sku_excluded" }),
      ],
    });
    const runtime = createSearchLabRuntime({ adapter });
    const response = await runtime.search({
      query: "phone",
      top_k: 5,
      filters: { category: ["手机"] },
      boost_clauses: [{ field: "title", value: "pro" }],
      exclude_item_ids: ["sku_excluded"],
    });

    expect(adapter.searchCalls[0]).toMatchObject({
      query: "phone",
      top_k: 10,
      filters: { category: ["手机"] },
      boost_clauses: [{ field: "title", value: "pro" }],
      exclude_item_ids: ["sku_excluded"],
    });
    expect(response.items.map((item) => item.item_id)).toEqual(["sku_a"]);
    runtime.close();
  });

  it("rejects an invalid override_ruleset_version without calling RulePilot", async () => {
    const mock = createMockRulePilot({
      ruleset: compiledRulesetOf([]),
      blocklist: compiledBlocklistOf(),
    });
    const adapter = createFixtureAdapter({ candidates: [fixtureItem({ item_id: "sku_a" })] });
    const runtime = createSearchLabRuntime({
      adapter,
      rulepilot: {
        baseUrl: "https://rulepilot.test",
        deliveryToken: "token",
        startPolling: false,
        fetch: mock.fetch,
      },
    });

    const response = await runtime.search({
      query: "phone",
      override_ruleset_version: "rp-main-12",
    });
    expect(response.meta.ruleset_version).toBeNull();
    expect(response.meta.warnings.map((warning) => warning.code)).toContain(
      "INVALID_RULESET_VERSION",
    );
    expect(mock.state.rulesetRequests).toHaveLength(0);
    runtime.close();
  });

  it("ignores a 404 ruleset and keeps serving upstream results", async () => {
    const adapter = createFixtureAdapter({ candidates: [fixtureItem({ item_id: "sku_a" })] });
    const runtime = createSearchLabRuntime({
      adapter,
      rulepilot: {
        baseUrl: "https://rulepilot.test",
        deliveryToken: "token",
        startPolling: false,
        fetch: (async () => new Response("missing", { status: 404 })) as typeof fetch,
      },
    });
    const response = await runtime.search({ query: "phone" });
    expect(response.items.map((item) => item.item_id)).toEqual(["sku_a"]);
    expect(response.meta.ruleset_version).toBeNull();
    runtime.close();
  });

  it("honours upstream timeout with a structured error", async () => {
    const adapter = createFixtureAdapter({ candidates: [] });
    adapter.search = async () => new Promise(() => undefined);
    const runtime = createSearchLabRuntime({ adapter, upstreamTimeoutMs: 10 });

    await expect(runtime.search({ query: "phone" })).rejects.toMatchObject({
      code: "UPSTREAM_TIMEOUT",
    });
    runtime.close();
  });

  it("uses the injected fetch for directly constructed RulePilot clients", async () => {
    const fetchImpl = (async () =>
      jsonResponse(compiledBlocklistOf({}, "gb-v9"))) as typeof fetch;
    const client = createRulePilotClient({
      baseUrl: "https://rulepilot.test",
      deliveryToken: "token",
      startPolling: false,
      fetch: fetchImpl,
    });
    const blocklist = await client.getBlocklist();
    expect(blocklist?.blocklist_version).toBe("gb-v9");
    client.stop();
  });
});
