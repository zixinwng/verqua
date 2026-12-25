import { describe, expect, it } from "vitest";
import {
  DEFAULT_PIPELINE,
  clonePipelineDefinition,
  composeMainWithOverlays,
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
  extra: Partial<CompiledRuleset> = {},
): CompiledRuleset {
  return {
    schema_version: "2.0",
    ruleset_id: id,
    ruleset_slug: slug,
    ruleset_version: version,
    status: "active",
    compiled_at: "2026-12-23T00:00:00.000Z",
    rules,
    ...extra,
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

describe("pipeline definition decoupling", () => {
  it("ignores legacy ruleset_bindings and omits it from normalized/cloned definitions", () => {
    const def = validatePipelineDefinition({
      ...DEFAULT_PIPELINE,
      ruleset_bindings: ["rs-legacy-a", "rs-legacy-b"],
    });
    expect("ruleset_bindings" in def).toBe(false);

    const cloned = clonePipelineDefinition(def);
    expect("ruleset_bindings" in cloned).toBe(false);
  });
});

describe("composeMainWithOverlays", () => {
  it("applies disable, override, and add patches deterministically and preserves source_ruleset_version", () => {
    const main = makeRuleset(
      "rs-main",
      "main",
      "rp-demo-main-v1",
      [
        {
          rule_id: "r1",
          type: "pin",
          match: { mode: "exact", pattern: "耳机" },
          priority: 100,
          starts_at: null,
          expires_at: null,
          payload: { pins: [{ item_id: "item-1", position: 1 }] },
        },
        {
          rule_id: "r2",
          type: "boost",
          match: { mode: "exact", pattern: "耳机" },
          priority: 50,
          starts_at: null,
          expires_at: null,
          payload: { item_ids: ["item-2"], mode: "add", add: 5 },
        },
      ],
      { ruleset_kind: "main" },
    );

    const overlay = makeRuleset(
      "rs-ov1",
      "ov-audio",
      "rp-demo-ov-audio-v1",
      [
        {
          rule_id: "ov-dis-1",
          op: "disable",
          target_main_rule_id: "r1",
          type: "pin",
          match: { mode: "exact", pattern: "耳机" },
          priority: 10,
          starts_at: null,
          expires_at: null,
          payload: { pins: [] },
        },
        {
          rule_id: "ov-ovr-2",
          op: "override",
          target_main_rule_id: "r2",
          type: "boost",
          match: { mode: "exact", pattern: "耳机" },
          priority: 80,
          starts_at: null,
          expires_at: null,
          payload: { item_ids: ["item-2"], mode: "add", add: 50 },
        },
        {
          rule_id: "ov-add-3",
          op: "add",
          type: "pin",
          match: { mode: "exact", pattern: "耳机" },
          priority: 90,
          starts_at: null,
          expires_at: null,
          payload: { pins: [{ item_id: "item-3", position: 1 }] },
        },
      ],
      { ruleset_kind: "overlay", base_main_version: "rp-demo-main-v1" },
    );

    const composed = composeMainWithOverlays(main, [overlay]);
    expect(composed).not.toBeNull();
    expect(composed!.main_version).toBe("rp-demo-main-v1");
    expect(composed!.overlay_versions).toEqual(["rp-demo-ov-audio-v1"]);
    expect(composed!.ruleset_version).toBe("rp-demo-main-v1+rp-demo-ov-audio-v1");
    expect(composed!.rules.map((r) => [r.rule_id, r.source_ruleset_version, r.priority])).toEqual([
      ["ov-add-3", "rp-demo-ov-audio-v1", 90],
      ["r2", "rp-demo-ov-audio-v1", 80],
    ]);
    expect((composed!.rules[1]!.payload as { add: number }).add).toBe(50);
  });

  it("keeps mergeCompiledRulesets compatible for existing callers", () => {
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
    ]);
    const merged = mergeCompiledRulesets([
      { binding_order: 1, ruleset: rsB },
      { binding_order: 0, ruleset: rsA },
    ]);
    expect(merged!.rules.map((r) => [r.rule_id, r.source_ruleset_version])).toEqual([
      ["r2", "rp-base-v1"],
      ["r0", "rp-promo-v2"],
    ]);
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

describe("createSearchLabRuntime decoupled Main + Overlay", () => {
  it("ignores legacy pipeline bindings, composes Main + Overlay explicitly, auto-composes overlay override, and preserves blocklist precedence", async () => {
    const mainV1 = makeRuleset(
      "rs-main",
      "main",
      "rp-main-v1",
      [
        {
          rule_id: "pin-main",
          type: "pin",
          match: { mode: "exact", pattern: "耳机" },
          priority: 10,
          starts_at: null,
          expires_at: null,
          payload: { pins: [{ item_id: "item-1", position: 1 }] },
        },
      ],
      { ruleset_kind: "main" },
    );
    const overlayV1 = makeRuleset(
      "rs-ov",
      "ov-audio",
      "rp-ov-audio-v1",
      [
        {
          rule_id: "disable-pin-main",
          op: "disable",
          target_main_rule_id: "pin-main",
          type: "pin",
          match: { mode: "exact", pattern: "耳机" },
          priority: 10,
          starts_at: null,
          expires_at: null,
          payload: { pins: [] },
        },
        {
          rule_id: "pin-overlay",
          op: "add",
          type: "pin",
          match: { mode: "exact", pattern: "耳机" },
          priority: 50,
          starts_at: null,
          expires_at: null,
          payload: { pins: [{ item_id: "item-3", position: 1 }] },
        },
      ],
      { ruleset_kind: "overlay", base_main_version: "rp-main-v1" },
    );
    const legacyBoundRuleset = makeRuleset("rs-legacy", "legacy", "rp-legacy-v1", [
      {
        rule_id: "pin-legacy",
        type: "pin",
        match: { mode: "exact", pattern: "耳机" },
        priority: 999,
        starts_at: null,
        expires_at: null,
        payload: { pins: [{ item_id: "item-2", position: 1 }] },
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
    const activePipelineWithLegacyBinding = {
      ...DEFAULT_PIPELINE,
      pipeline_id: "default",
      pipeline_version: "pl-default-v1",
      ruleset_bindings: ["rs-legacy"],
    };
    const expV2: PipelineDefinition = {
      ...DEFAULT_PIPELINE,
      pipeline_id: "default",
      pipeline_version: "pl-default-v2",
    };

    const byVersion: Record<string, CompiledRuleset> = {
      "rp-main-v1": mainV1,
      "rp-ov-audio-v1": overlayV1,
      "rp-legacy-v1": legacyBoundRuleset,
    };

    const fetchMock = async (input: RequestInfo | URL): Promise<Response> => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      if (url.pathname.endsWith("/pipelines/active")) {
        return jsonResponse(
          {
            profiles: [activePipelineWithLegacyBinding],
            experiment_versions: { "pl-default-v2": expV2 },
          },
          200,
          '"pls-1"',
        );
      }
      if (url.pathname.endsWith("/blocklist/active")) {
        return jsonResponse(blocklist, 200, '"gb-1"');
      }
      if (url.pathname.endsWith("/rulesets/active")) {
        return jsonResponse({ ruleset_version: "rp-main-v1" }, 200, '"ptr-main"');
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

    // Default traffic ignores legacy pipeline ruleset_bindings and uses active Main
    const baseline = await runtime.search({ query: "耳机", top_k: 5 });
    expect(baseline.meta.pipeline_version).toBe("pl-default-v1");
    expect(baseline.meta.main_ruleset_version).toBe("rp-main-v1");
    expect(baseline.meta.overlay_ruleset_versions).toEqual([]);
    expect(baseline.items[0]?.item_id).toBe("item-1");

    // Explicit Main + Overlay composition applies disable + add
    const composed = await runtime.search({
      query: "耳机",
      top_k: 5,
      override_ruleset_version: "rp-main-v1",
      override_overlay_ruleset_version: "rp-ov-audio-v1",
    });
    expect(composed.meta.main_ruleset_version).toBe("rp-main-v1");
    expect(composed.meta.overlay_ruleset_versions).toEqual(["rp-ov-audio-v1"]);
    expect(composed.items[0]?.item_id).toBe("item-3");

    // Passing an overlay directly auto-composes over active Main
    const autoComposed = await runtime.search({
      query: "耳机",
      top_k: 5,
      override_ruleset_version: "rp-ov-audio-v1",
    });
    expect(autoComposed.meta.main_ruleset_version).toBe("rp-main-v1");
    expect(autoComposed.meta.overlay_ruleset_versions).toEqual(["rp-ov-audio-v1"]);
    expect(autoComposed.items[0]?.item_id).toBe("item-3");
  });
});
