import { describe, expect, it } from "vitest";
import {
  DEFAULT_PIPELINE,
  clonePipelineDefinition,
  createRulePilotClient,
  createSearchLabRuntime,
  mergeCompiledRulesets,
  resolvePipelineForAssignment,
  validatePipelineDefinition,
  type CompiledBlocklist,
  type CompiledRuleset,
  type PipelineDefinition,
  type SearchAdapter,
} from "../src/index.js";

function makeRuleset(
  id: string,
  slug: string,
  version: string,
  rules: CompiledRuleset["rules"],
): CompiledRuleset {
  return {
    schema_version: "2.0",
    ruleset_id: id,
    ruleset_slug: slug,
    ruleset_version: version,
    status: "active",
    compiled_at: "2026-12-23T00:00:00.000Z",
    rules,
  };
}

function mockAdapter(items: Array<{ item_id: string; title: string; score: number }>): SearchAdapter {
  return {
    async search() {
      return {
        total: items.length,
        took_ms: 5,
        items: items.map((item, idx) => ({
          item_id: item.item_id,
          title: item.title,
          score: item.score,
          rank: idx + 1,
          category: "audio",
          brand: "demo",
          shop_id: "shop-1",
          price: 100,
          image_url: "",
          attributes: {},
        })),
      };
    },
  };
}

function jsonResponse(body: unknown, status = 200, etag?: string): Response {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (etag) headers.etag = etag;
  return new Response(JSON.stringify(body), { status, headers });
}

describe("pipeline ruleset_bindings validation", () => {
  it("accepts and clones valid ruleset_bindings and rejects invalid values", () => {
    const def = validatePipelineDefinition({
      ...DEFAULT_PIPELINE,
      ruleset_bindings: ["rs-a", "rs-b"],
    });
    expect(def.ruleset_bindings).toEqual(["rs-a", "rs-b"]);

    const cloned = clonePipelineDefinition(def);
    expect(cloned.ruleset_bindings).toEqual(["rs-a", "rs-b"]);
    cloned.ruleset_bindings!.push("rs-c");
    expect(def.ruleset_bindings).toEqual(["rs-a", "rs-b"]);

    expect(() =>
      validatePipelineDefinition({ ...DEFAULT_PIPELINE, ruleset_bindings: "rs-a" }),
    ).toThrow(/ruleset_bindings/);
    expect(() =>
      validatePipelineDefinition({ ...DEFAULT_PIPELINE, ruleset_bindings: ["rs-a", ""] }),
    ).toThrow(/ruleset_bindings/);
    expect(() =>
      validatePipelineDefinition({ ...DEFAULT_PIPELINE, ruleset_bindings: ["rs-a", "rs-a"] }),
    ).toThrow(/duplicate/i);
  });
});

describe("mergeCompiledRulesets", () => {
  it("merges deterministically by priority DESC, binding_order ASC, rule_id ASC and preserves source_ruleset_version", () => {
    const rsA = makeRuleset("rs-a", "base", "rp-base-v1", [
      {
        rule_id: "r2",
        type: "boost",
        match: { mode: "any", pattern: "" },
        priority: 10,
        starts_at: null,
        expires_at: null,
        payload: { item_ids: ["i1"], mode: "add", add: 1 },
      },
      {
        rule_id: "r1",
        type: "rewrite",
        match: { mode: "exact", pattern: "foo" },
        priority: 50,
        starts_at: null,
        expires_at: null,
        payload: { target_query: "bar" },
      },
    ]);
    const rsB = makeRuleset("rs-b", "promo", "rp-promo-v2", [
      {
        rule_id: "r0",
        type: "boost",
        match: { mode: "any", pattern: "" },
        priority: 10,
        starts_at: null,
        expires_at: null,
        payload: { item_ids: ["i2"], mode: "add", add: 2 },
      },
      {
        rule_id: "r9",
        type: "pin",
        match: { mode: "any", pattern: "" },
        priority: 100,
        starts_at: null,
        expires_at: null,
        payload: { pins: [{ item_id: "i2", position: 1 }] },
      },
    ]);

    const merged = mergeCompiledRulesets([
      { binding_order: 1, ruleset: rsB },
      { binding_order: 0, ruleset: rsA },
      { binding_order: 0, ruleset: rsA }, // duplicate should be deduped
    ]);
    expect(merged).not.toBeNull();
    expect(merged!.rules.map((r) => [r.rule_id, r.source_ruleset_version])).toEqual([
      ["r9", "rp-promo-v2"],
      ["r1", "rp-base-v1"],
      ["r2", "rp-base-v1"],
      ["r0", "rp-promo-v2"],
    ]);
  });

  it("returns null for empty input", () => {
    expect(mergeCompiledRulesets([])).toBeNull();
  });
});

describe("resolvePipelineForAssignment with experiment_versions", () => {
  it("resolves explicit pipeline.version from experiment_versions and warns when unknown", () => {
    const v1: PipelineDefinition = {
      ...DEFAULT_PIPELINE,
      pipeline_id: "default",
      pipeline_version: "pl-default-v1",
    };
    const v2: PipelineDefinition = {
      ...DEFAULT_PIPELINE,
      pipeline_id: "default",
      pipeline_version: "pl-default-v2",
      stages: DEFAULT_PIPELINE.stages.slice(0, 2),
    };

    const hit = resolvePipelineForAssignment(
      { default: v1 },
      "default",
      { pipeline: { profile: "default", version: "pl-default-v2" } },
      { "pl-default-v2": v2 },
    );
    expect(hit.effective_version).toBe("pl-default-v2");
    expect(hit.definition.stages).toHaveLength(2);
    expect(hit.warnings).toHaveLength(0);

    const miss = resolvePipelineForAssignment(
      { default: v1 },
      "default",
      { pipeline: { profile: "default", version: "pl-default-v99" } },
      { "pl-default-v2": v2 },
    );
    expect(miss.effective_version).toBe("pl-default-v1");
    expect(miss.warnings[0]?.code).toBe("PIPELINE_PROFILE_UNKNOWN");
  });
});

describe("createSearchLabRuntime multi-ruleset bindings & experiment_versions", () => {
  it("merges bound rulesets, allows variant replacement/append, respects blocklist, and delivers experiment_versions", async () => {
    const rsAV1 = makeRuleset("rs-a", "base", "rp-base-v1", [
      {
        rule_id: "pin-base",
        type: "pin",
        match: { mode: "exact", pattern: "耳机" },
        priority: 10,
        starts_at: null,
        expires_at: null,
        payload: { pins: [{ item_id: "item-1", position: 1 }] },
      },
    ]);
    const rsAV2 = makeRuleset("rs-a", "base", "rp-base-v2", [
      {
        rule_id: "pin-base-v2",
        type: "pin",
        match: { mode: "exact", pattern: "耳机" },
        priority: 10,
        starts_at: null,
        expires_at: null,
        payload: { pins: [{ item_id: "item-2", position: 1 }] },
      },
    ]);
    const rsBV1 = makeRuleset("rs-b", "promo", "rp-promo-v1", [
      {
        rule_id: "boost-promo",
        type: "boost",
        match: { mode: "exact", pattern: "耳机" },
        priority: 5,
        starts_at: null,
        expires_at: null,
        payload: { item_ids: ["item-3"], mode: "add", add: 50 },
      },
    ]);
    const rsCV1 = makeRuleset("rs-c", "extra", "rp-extra-v1", [
      {
        rule_id: "pin-extra",
        type: "pin",
        match: { mode: "exact", pattern: "耳机" },
        priority: 50,
        starts_at: null,
        expires_at: null,
        payload: { pins: [{ item_id: "item-3", position: 1 }] },
      },
    ]);
    const blocklist: CompiledBlocklist = {
      schema_version: "2.0",
      blocklist_version: "gb-v1",
      compiled_at: "2026-12-23T00:00:00.000Z",
      blocked_queries: [{ entry_id: "q1", mode: "exact", pattern: "违禁词" }],
      blocked_items: [],
      blocked_categories: [],
      blocked_shops: [],
    };
    const activeV1: PipelineDefinition = {
      ...DEFAULT_PIPELINE,
      pipeline_id: "default",
      pipeline_version: "pl-default-v1",
      ruleset_bindings: ["rs-a", "rs-b"],
    };
    const expV2: PipelineDefinition = {
      ...DEFAULT_PIPELINE,
      pipeline_id: "default",
      pipeline_version: "pl-default-v2",
      ruleset_bindings: ["rs-a"],
    };

    const byVersion: Record<string, CompiledRuleset> = {
      "rp-base-v1": rsAV1,
      "rp-base-v2": rsAV2,
      "rp-promo-v1": rsBV1,
      "rp-extra-v1": rsCV1,
    };
    const activeById: Record<string, string> = {
      "rs-a": "rp-base-v1",
      "rs-b": "rp-promo-v1",
      "rs-c": "rp-extra-v1",
    };

    const fetchMock = async (input: RequestInfo | URL): Promise<Response> => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      if (url.pathname.endsWith("/pipelines/active")) {
        return jsonResponse({
          profiles: [activeV1],
          experiment_versions: { "pl-default-v2": expV2 },
        }, 200, '"pls-1"');
      }
      if (url.pathname.endsWith("/blocklist/active")) {
        return jsonResponse(blocklist, 200, '"gb-1"');
      }
      if (url.pathname.endsWith("/rulesets/active")) {
        const rid = url.searchParams.get("ruleset_id") ?? "";
        const ver = activeById[rid];
        if (!ver) return jsonResponse({ error: "not_found" }, 404);
        return jsonResponse({ ruleset_version: ver }, 200, `"ptr-${ver}"`);
      }
      const match = url.pathname.match(/\/rulesets\/([^/]+)$/);
      if (match) {
        const ver = decodeURIComponent(match[1]!);
        const rs = byVersion[ver];
        if (!rs) return jsonResponse({ error: "not_found" }, 404);
        return jsonResponse(rs, 200, `"rs-${ver}"`);
      }
      return jsonResponse({}, 404);
    };

    const client = createRulePilotClient({
      baseUrl: "https://api.test",
      deliveryToken: "tok",
      startPolling: false,
      fetch: fetchMock,
    });
    const expPipelines = await client.getExperimentPipelines();
    expect(expPipelines?.["pl-default-v2"]?.pipeline_version).toBe("pl-default-v2");

    const runtime = createSearchLabRuntime({
      adapter: mockAdapter([
        { item_id: "item-1", title: "A", score: 10 },
        { item_id: "item-2", title: "B", score: 9 },
        { item_id: "item-3", title: "C", score: 8 },
      ]),
      rulepilot: {
        baseUrl: "https://api.test",
        deliveryToken: "tok",
        startPolling: false,
        fetch: fetchMock,
      },
      trafficlab: {
        baseUrl: "https://api.test",
        token: "tok",
        startPolling: false,
        fetch: async () => jsonResponse({ experiments: [] }),
      },
    });

    // Global blocklist wins before any pipeline or rule
    const blocked = await runtime.search({ query: "违禁词", top_k: 5 });
    expect(blocked.meta.policy_blocked).toBe(true);
    expect(blocked.items).toEqual([]);

    // Active pipeline binds rs-a (pins item-1) + rs-b (boosts item-3 by +50)
    const merged = await runtime.search({ query: "耳机", top_k: 5 });
    expect(merged.meta.pipeline_version).toBe("pl-default-v1");
    expect(merged.items[0]?.item_id).toBe("item-1");
    expect(merged.items[1]?.item_id).toBe("item-3");

    // Variant overriding rs-a with rp-base-v2 replaces rs-a in place (pins item-2)
    const replaced = await runtime.search({
      query: "耳机",
      top_k: 5,
      override_ruleset_version: "rp-base-v2",
    });
    expect(replaced.items[0]?.item_id).toBe("item-2");
    expect(replaced.items[1]?.item_id).toBe("item-3");

    // Variant overriding with unbound ruleset rp-extra-v1 appends it (priority 50 pin item-3 wins)
    const appended = await runtime.search({
      query: "耳机",
      top_k: 5,
      override_ruleset_version: "rp-extra-v1",
    });
    expect(appended.items[0]?.item_id).toBe("item-3");
  });
});
