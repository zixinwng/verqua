import { describe, expect, it, vi } from "vitest";
import {
  createDefaultProviders,
  createSearchLabRuntime,
  executePipeline,
  mergeProviderRegistries,
  type PipelineDefinition,
  type PipelineRunInput,
  type RerankProvider,
} from "../src/index.js";
import { createUserProfileResolver } from "../src/personalization/profile-resolver.js";
import { isExactIntentQuery } from "../src/personalization/guard.js";
import { createFixtureAdapter, fixtureItem } from "./helpers.js";

function personalizationPipeline(
  config: Record<string, unknown> = {},
  extraStages: PipelineDefinition["stages"] = [],
): PipelineDefinition {
  return {
    schema_version: "1.0",
    pipeline_id: "pers-test",
    pipeline_version: "pl-pers-test-v1",
    stages: [
      { stage_id: "primary_recall", kind: "recall", provider: "adapter" },
      { stage_id: "baseline_rank", kind: "rank", provider: "baseline" },
      {
        stage_id: "personalize",
        kind: "rerank",
        provider: "builtin_lightweight",
        failure_policy: "fail_open",
        config: {
          personalization_mode: "builtin_lightweight",
          blend_weight: 0.5,
          min_base_score_ratio: 0.55,
          max_rank_boost: 10,
          exact_intent_guard: false,
          ...config,
        },
      },
      ...extraStages,
      { stage_id: "finalize_rules", kind: "rule_hook", hook: "finalize" },
    ],
  };
}

function runInput(
  candidates: ReturnType<typeof fixtureItem>[],
  config: Record<string, unknown> = {},
  overrides: Partial<PipelineRunInput> = {},
): PipelineRunInput {
  const adapter = createFixtureAdapter({ candidates });
  const definition = personalizationPipeline(config, overrides.definition?.stages?.filter((s) => s.stage_id !== "primary_recall" && s.stage_id !== "baseline_rank" && s.stage_id !== "personalize" && s.hook !== "finalize") ?? []);
  return {
    definition: overrides.definition ?? definition,
    request: {
      query: "跑鞋",
      top_k: 10,
      user_context: {
        cohort: "active",
        profile: {
          source: "request_inline",
          preferred_brands: [{ key: "Asics", weight: 1 }],
          preferred_categories: [{ key: "running_shoes", weight: 0.9 }],
          price_band: { min: 400, max: 800, median: 600 },
          tags: [],
        },
      },
      ...overrides.request,
    },
    adapter,
    top_k: 10,
    normalized_query: "跑鞋",
    trace_id: "t",
    query_hash: "h",
    assignment: null,
    ruleset: null,
    blocklist: null,
    warnings: [],
    applied: new Set<string>(),
    ...overrides,
    providers: mergeProviderRegistries(createDefaultProviders(adapter), overrides.providers),
  };
}

describe("builtin_lightweight reranker and guardrails", () => {
  it("promotes preferred brand on broad query and emits per-item stage_traces explainability", async () => {
    const items = [
      fixtureItem({ item_id: "nike_1", brand: "Nike", category: "running_shoes", price: 600, score: 100 }),
      fixtureItem({ item_id: "asics_1", brand: "Asics", category: "running_shoes", price: 600, score: 90 }),
      fixtureItem({ item_id: "nike_2", brand: "Nike", category: "running_shoes", price: 600, score: 80 }),
    ];
    const result = await executePipeline(runInput(items, {}, {
      profileStatus: "hit",
    } as Partial<PipelineRunInput>));
    expect(result.items[0]?.item_id).toBe("asics_1");
    const trace = result.stage_traces.find((t) => t.stage_id === "personalize");
    expect(trace?.profile_status).toBe("hit");
    expect(trace?.personalization_items?.length).toBe(3);
    const asicsTrace = trace?.personalization_items?.find((t) => t.item_id === "asics_1");
    expect(asicsTrace).toMatchObject({
      base_rank: 2,
      final_rank: 1,
      rank_delta: 1,
      base_score: 90,
    });
    expect(typeof asicsTrace?.personalization_score).toBe("number");
    expect(typeof asicsTrace?.personalization_delta).toBe("number");
    expect(asicsTrace?.personalization_reasons.some((r) => r.startsWith("brand_affinity:Asics"))).toBe(true);
  });

  it("skips cold_start users and keeps generic order without personalization_items", async () => {
    const items = [
      fixtureItem({ item_id: "nike_1", brand: "Nike", category: "running_shoes", score: 100 }),
      fixtureItem({ item_id: "asics_1", brand: "Asics", category: "running_shoes", score: 90 }),
    ];
    const input = runInput(items);
    input.request.user_context = {
      ...input.request.user_context,
      cohort: "cold_start",
      profile: { ...input.request.user_context!.profile!, cohort: "cold_start" },
    };
    const result = await executePipeline(input);
    expect(result.items.map((i) => i.item_id)).toEqual(["nike_1", "asics_1"]);
    const trace = result.stage_traces.find((t) => t.stage_id === "personalize");
    expect(trace?.skipped_reason).toBe("cold_start");
    expect(trace?.personalization_items).toBeUndefined();
  });

  it("blocks low relevance brand-favorite items from Top 5 and marks relevance_floor_blocked", async () => {
    const items = [
      ...Array.from({ length: 8 }, (_, i) =>
        fixtureItem({ item_id: `top_${i}`, brand: "Other", category: "other", score: 100 - i }),
      ),
      fixtureItem({ item_id: "trap_low_score", brand: "Asics", category: "pillow", price: 20, score: 10 }),
    ];
    const result = await executePipeline(runInput(items, { blend_weight: 0.9, min_base_score_ratio: 0.55 }));
    expect(result.items.slice(0, 5).map((i) => i.item_id)).not.toContain("trap_low_score");
    expect(result.items.slice(0, 5).every((i) => i.item_id.startsWith("top_"))).toBe(true);
    const trace = result.stage_traces.find((t) => t.stage_id === "personalize");
    const trapTrace = trace?.personalization_items?.find((t) => t.item_id === "trap_low_score");
    expect(trapTrace?.floor_blocked).toBe(true);
    expect(trapTrace?.personalization_reasons).toContain("relevance_floor_blocked");
  });

  it("caps rank improvement by max_rank_boost", async () => {
    const items = [
      ...Array.from({ length: 14 }, (_, i) =>
        fixtureItem({ item_id: `item_${i}`, brand: "Nike", category: "cat", price: 100, score: 100 - i }),
      ),
      fixtureItem({ item_id: "target_15", brand: "Asics", category: "running_shoes", price: 600, score: 50 }),
    ];
    const result = await executePipeline(runInput(items, { blend_weight: 1, max_rank_boost: 3, min_base_score_ratio: 0.4 }));
    const trace = result.stage_traces.find((t) => t.stage_id === "personalize");
    const targetTrace = trace?.personalization_items?.find((t) => t.item_id === "target_15");
    expect(targetTrace?.base_rank).toBe(15);
    expect(targetTrace!.final_rank).toBeGreaterThanOrEqual(15 - 3);
    expect(targetTrace!.rank_delta).toBeLessThanOrEqual(3);
  });

  it("attenuates blend weight on exact brand/model queries when exact_intent_guard is on", () => {
    expect(isExactIntentQuery("iPhone 16 Pro 256G", null)).toBe(true);
    expect(isExactIntentQuery("跑鞋", { raw_query: "跑鞋", normalized_query: "跑鞋", terms: [{ text: "跑鞋", entity_type: "category", required: true, weight: 1 }] })).toBe(false);
    expect(
      isExactIntentQuery("耐克", {
        raw_query: "耐克",
        normalized_query: "耐克",
        terms: [{ text: "耐克", entity_type: "brand", required: true, weight: 2 }],
      }),
    ).toBe(true);
  });

  it("omits personalization_items and preserves order when mode is off", async () => {
    const items = [
      fixtureItem({ item_id: "nike_1", brand: "Nike", score: 100 }),
      fixtureItem({ item_id: "asics_1", brand: "Asics", score: 90 }),
    ];
    const result = await executePipeline(runInput(items, { personalization_mode: "off" }));
    expect(result.items.map((i) => i.item_id)).toEqual(["nike_1", "asics_1"]);
    const trace = result.stage_traces.find((t) => t.stage_id === "personalize");
    expect(trace?.personalization_items).toBeUndefined();
  });

  it("lets finalize pin rules and blocklist rules override personalization", async () => {
    const items = [
      fixtureItem({ item_id: "nike_1", brand: "Nike", category: "running_shoes", score: 100 }),
      fixtureItem({ item_id: "asics_1", brand: "Asics", category: "running_shoes", score: 90 }),
      fixtureItem({ item_id: "pinned_manual", brand: "Other", category: "other", score: 50 }),
    ];
    const definition = personalizationPipeline({}, [
      {
        stage_id: "finalize_rules",
        kind: "rule_hook",
        hook: "finalize",
      },
    ]);
    const input = runInput(items, {}, { definition });
    input.ruleset = {
      schema_version: "2.0",
      ruleset_id: "rs_test",
      ruleset_slug: "test",
      ruleset_version: "rp-test-v1",
      status: "active",
      compiled_at: "2026-12-23T00:00:00.000Z",
      rules: [
        {
          rule_id: "pin_1",
          type: "pin",
          match: { mode: "any", pattern: "" },
          priority: 1,
          payload: { pins: [{ item_id: "pinned_manual", position: 1 }] },
          enabled: true,
        } as never,
      ],
    } as never;
    const result = await executePipeline(input);
    expect(result.items[0]?.item_id).toBe("pinned_manual");
  });

  it("applies relevance floor to external personalized rerank models too", async () => {
    const items = [
      fixtureItem({ item_id: "good_1", brand: "Nike", score: 100 }),
      fixtureItem({ item_id: "good_2", brand: "Nike", score: 95 }),
      fixtureItem({ item_id: "good_3", brand: "Nike", score: 90 }),
      fixtureItem({ item_id: "good_4", brand: "Nike", score: 85 }),
      fixtureItem({ item_id: "good_5", brand: "Nike", score: 80 }),
      fixtureItem({ item_id: "low_rel", brand: "Asics", score: 5 }),
    ];
    const extProvider: RerankProvider = {
      async rerank(inputR) {
        return {
          order: [
            { item_id: "low_rel", score: 999 },
            ...inputR.candidates
              .filter((c) => c.item_id !== "low_rel")
              .map((c, idx) => ({ item_id: c.item_id, score: 10 - idx })),
          ],
        };
      },
    };
    const adapter = createFixtureAdapter({ candidates: items });
    const result = await executePipeline({
      definition: {
        schema_version: "1.0",
        pipeline_id: "ext-pers",
        pipeline_version: "pl-ext-pers-v1",
        stages: [
          { stage_id: "primary_recall", kind: "recall", provider: "adapter" },
          { stage_id: "baseline_rank", kind: "rank", provider: "baseline" },
          {
            stage_id: "ext_rerank",
            kind: "rerank",
            provider: "ext_personal",
            failure_policy: "fail_open",
            config: {
              personalization_mode: "external_model",
              min_base_score_ratio: 0.55,
              blend_weight: 0.8,
            },
          },
        ],
      },
      request: { query: "跑鞋", top_k: 5 },
      adapter,
      top_k: 5,
      normalized_query: "跑鞋",
      trace_id: "t",
      query_hash: "h",
      assignment: null,
      ruleset: null,
      blocklist: null,
      warnings: [],
      applied: new Set<string>(),
      providers: mergeProviderRegistries(createDefaultProviders(adapter), {
        rerank: { ext_personal: extProvider },
      }),
    });
    expect(result.items.map((i) => i.item_id)).not.toContain("low_rel");
    const trace = result.stage_traces.find((t) => t.stage_id === "ext_rerank");
    expect(trace?.personalization_items?.find((i) => i.item_id === "low_rel")?.floor_blocked).toBe(true);
  });
});

describe("profile resolver", () => {
  const externalProfile = {
    source: "external_http",
    preferred_brands: [{ key: "Asics", weight: 0.9 }],
    preferred_categories: [],
    tags: [],
  };

  it("calls external HTTP provider once within TTL and returns hit", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ profile: externalProfile }), { status: 200 }),
    );
    let nowMs = 1_000_000;
    const resolver = createUserProfileResolver({
      fetch: fetchMock as unknown as typeof fetch,
      now: () => nowMs,
      config: {
        project_id: "p1",
        enabled: true,
        profile_merge_mode: "merge",
        builtin_enabled: false,
        builtin_fallback: false,
        version: "v1",
        providers: [
          {
            id: "prov1",
            mode: "external_http",
            endpoint_url: "https://profile.example.test/lookup",
            timeout_ms: 40,
            cache_ttl_sec: 60,
            failure_policy: "fail_open",
            status: "active",
          },
        ],
      },
    });
    const first = await resolver.resolve({ user_id_hash: "u_hash_1" });
    const second = await resolver.resolve({ user_id_hash: "u_hash_1" });
    expect(first.profile_status).toBe("hit");
    expect(first.user_context?.profile?.preferred_brands[0]?.key).toBe("Asics");
    expect(second.profile_status).toBe("hit");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to telemetry builtin profile with timeout_fallback status on external timeout", async () => {
    const slowFetch = vi.fn(
      (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("aborted")), 200);
          init?.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    );
    const resolver = createUserProfileResolver({
      fetch: slowFetch as unknown as typeof fetch,
      builtinProfileLoader: async () => ({
        profile: {
          source: "telemetry_builtin",
          cohort: "warm",
          interaction_count: 5,
          preferred_categories: [{ key: "coffee", weight: 1 }],
          preferred_brands: [],
          tags: [],
        },
        realtime_events: [{ event: "click", item_id: "x", category: "coffee" }],
      }),
      config: {
        project_id: "p1",
        enabled: true,
        profile_merge_mode: "merge",
        builtin_enabled: true,
        builtin_fallback: true,
        version: "v1",
        providers: [
          {
            id: "prov_slow",
            mode: "external_http",
            endpoint_url: "https://profile.example.test/slow",
            timeout_ms: 20,
            cache_ttl_sec: 60,
            failure_policy: "fail_open",
            status: "active",
          },
        ],
      },
    });
    const outcome = await resolver.resolve({ user_id: "alice" });
    expect(outcome.profile_status).toBe("timeout_fallback");
    expect(outcome.user_context?.profile?.source).toBe("telemetry_builtin");
    expect(outcome.user_context?.profile?.preferred_categories[0]?.key).toBe("coffee");
    expect(outcome.user_context?.user_id_hash).toHaveLength(64);
    expect(outcome.user_context?.realtime_events?.[0]?.category).toBe("coffee");
  });

  it("returns miss on anonymous request without inline profile and does not call external provider", async () => {
    const fetchMock = vi.fn();
    const resolver = createUserProfileResolver({
      fetch: fetchMock as unknown as typeof fetch,
      config: {
        project_id: "p1",
        enabled: true,
        profile_merge_mode: "merge",
        builtin_enabled: false,
        builtin_fallback: false,
        version: "v1",
        providers: [
          {
            id: "prov1",
            mode: "external_http",
            endpoint_url: "https://profile.example.test/p",
            timeout_ms: 40,
            cache_ttl_sec: 60,
            failure_policy: "fail_open",
            status: "active",
          },
        ],
      },
    });
    const outcome = await resolver.resolve({ device: "mobile" });
    expect(outcome.profile_status).toBe("miss");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uses inline profile directly in override mode without remote fetch", async () => {
    const fetchMock = vi.fn();
    const resolver = createUserProfileResolver({
      fetch: fetchMock as unknown as typeof fetch,
      config: {
        project_id: "p1",
        enabled: true,
        profile_merge_mode: "override",
        builtin_enabled: true,
        builtin_fallback: true,
        version: "v1",
        providers: [
          {
            id: "prov1",
            mode: "external_http",
            endpoint_url: "https://profile.example.test/p",
            timeout_ms: 40,
            cache_ttl_sec: 60,
            failure_policy: "fail_open",
            status: "active",
          },
        ],
      },
    });
    const outcome = await resolver.resolve({
      user_id_hash: "u1",
      profile: {
        source: "request_inline",
        preferred_brands: [{ key: "Nike", weight: 1 }],
        preferred_categories: [],
        tags: [],
      },
    });
    expect(outcome.profile_status).toBe("hit");
    expect(outcome.user_context?.profile?.source).toBe("request_inline");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("online search() personalization integration", () => {
  it("runs builtin rerank with inline profile through createSearchLabRuntime", async () => {
    const adapter = createFixtureAdapter({
      candidates: [
        fixtureItem({ item_id: "nike_1", brand: "Nike", category: "running_shoes", score: 100 }),
        fixtureItem({ item_id: "asics_1", brand: "Asics", category: "running_shoes", score: 90 }),
      ],
    });
    const runtime = createSearchLabRuntime({
      adapter,
      startPolling: false,
      pipeline: {
        profiles: {
          default: personalizationPipeline({ personalization_mode: "builtin_lightweight", blend_weight: 0.65 }),
        },
        defaultProfile: "default",
      },
    } as never);
    const response = await runtime.search({
      query: "跑鞋",
      top_k: 10,
      user_context: {
        cohort: "active",
        profile: {
          source: "request_inline",
          preferred_brands: [{ key: "Asics", weight: 1 }],
          preferred_categories: [],
          tags: [],
        },
      },
    });
    expect(response.items[0]?.item_id).toBe("asics_1");
    const trace = response.meta.stage_traces.find((t) => t.stage_id === "personalize");
    expect(trace?.personalization_items).toBeDefined();
    expect(trace?.profile_status).toBe("hit");
    runtime.close();
  });
});
