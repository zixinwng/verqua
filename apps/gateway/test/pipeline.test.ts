import { describe, expect, it } from "vitest";
import { createTestApp, baseConfig, stubAdapter } from "./helpers.js";
import { createGateway, type GatewayConfig } from "../src/index.js";

const UUID = /^[0-9a-f-]{36}$/u;

function assignmentFetch(variant: Record<string, unknown>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/v1/assignment/config")) {
      return new Response(
        JSON.stringify({
          config_version: 1,
          salt: "a".repeat(16),
          experiments: [
            {
              experiment_id: "exp_pipeline",
              layer_id: "layer_search",
              salt: "a".repeat(16),
              assignment_unit: "query",
              status: "running",
              range_start: 0,
              range_end: 10_000,
              variants: [
                {
                  variant_key: "treatment",
                  sub_start: 0,
                  sub_end: 10_000,
                  ruleset_version: null,
                  algorithm_params: { pipeline: variant },
                },
              ],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("/v1/events")) {
      return new Response(JSON.stringify({ accepted: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ error: "not_found" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

function pipelineConfig(profiles: NonNullable<GatewayConfig["pipeline"]>["profiles"]): GatewayConfig {
  return baseConfig({
    trafficlab: {
      baseUrl: "https://trafficlab.test",
      token: "tl-token",
      startPolling: false,
      flushIntervalMs: 0,
    },
    pipeline: {
      default: "default",
      profiles,
    },
  });
}

const defaultProfile = {
  schema_version: "1.0" as const,
  pipeline_id: "default",
  pipeline_version: "pl-default-v1",
  stages: [
    { stage_id: "q", kind: "rule_hook" as const, hook: "pre_recall" as const },
    { stage_id: "recall", kind: "recall" as const, provider: "adapter" },
    { stage_id: "rank", kind: "rank" as const, provider: "baseline" },
    { stage_id: "fin", kind: "rule_hook" as const, hook: "finalize" as const },
  ],
};

const altProfile = {
  schema_version: "1.0" as const,
  pipeline_id: "alt",
  pipeline_version: "pl-alt-v1",
  stages: [
    { stage_id: "recall", kind: "recall" as const, provider: "adapter" },
    {
      stage_id: "rank",
      kind: "rank" as const,
      provider: "baseline",
      tunables: { top_n: { type: "number" as const, default: 10, min: 1, max: 50 } },
    },
  ],
};

async function postSearch(
  app: { request(path: string, init?: RequestInit): Promise<Response> },
  body: unknown,
) {
  return app.request("/v1/search", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("gateway pipeline metadata and experiment binding", () => {
  it("returns default pipeline metadata and stage traces on /v1/search", async () => {
    const { app } = createTestApp();
    const response = await postSearch(app as never, { query: "phone", top_k: 5 });
    const body = (await response.json()) as any;
    expect(response.status).toBe(200);
    expect(body.meta.pipeline_id).toBe("default");
    expect(body.meta.pipeline_version).toBe("pl-default-v1");
    expect(Array.isArray(body.meta.stage_traces)).toBe(true);
    expect(body.meta.stage_traces.map((trace: any) => trace.stage_id)).toEqual([
      "query_rules",
      "primary_recall",
      "recall_rules",
      "score_rules",
      "baseline_rank",
      "finalize_rules",
    ]);
    expect(body.meta.stage_traces[0]).toMatchObject({
      stage_id: "query_rules",
      kind: "rule_hook",
      status: "ok",
      input_count: 0,
      output_count: 0,
    });
  });

  it("selects a pipeline profile and applies allowlisted tunables from variant algorithm_params", async () => {
    const config = pipelineConfig({ default: defaultProfile, alt: altProfile });
    const gateway = createGateway(config, {
      startPolling: false,
      adapter: stubAdapter(),
      fetch: assignmentFetch({
        profile: "alt",
        tunables: { rank: { top_n: 5 } },
      }),
    });
    const response = await postSearch(gateway.app, { query: "phone", top_k: 5 });
    const body = (await response.json()) as any;
    expect(response.status).toBe(200);
    expect(body.meta.pipeline_id).toBe("alt");
    expect(body.meta.pipeline_version).toMatch(/^pl-alt-v1@[0-9a-f]{8}$/);
    expect(body.meta.stage_traces.map((trace: any) => trace.stage_id)).toEqual([
      "recall",
      "rank",
    ]);
    expect(body.meta.variant_key).toBe("treatment");
    expect(body.meta.experiment_id).toBe("exp_pipeline");
  });

  it("falls back to default on unknown profiles and invalid tunables with warnings", async () => {
    const config = pipelineConfig({ default: defaultProfile, alt: altProfile });
    const unknown = createGateway(config, {
      startPolling: false,
      adapter: stubAdapter(),
      fetch: assignmentFetch({ profile: "missing" }),
    });
    const unknownBody = (await (
      await postSearch(unknown.app, { query: "phone" })
    ).json()) as any;
    expect(unknownBody.meta.pipeline_id).toBe("default");
    expect(unknownBody.meta.pipeline_version).toBe("pl-default-v1");
    expect(unknownBody.meta.warnings.map((warning: any) => warning.code)).toContain(
      "PIPELINE_PROFILE_UNKNOWN",
    );

    const invalid = createGateway(config, {
      startPolling: false,
      adapter: stubAdapter(),
      fetch: assignmentFetch({
        profile: "alt",
        tunables: { rank: { top_n: 999 }, nope: { x: 1 } },
      }),
    });
    const invalidRes = await postSearch(invalid.app, { query: "phone" });
    expect(invalidRes.status).toBe(200);
    const invalidBody = (await invalidRes.json()) as any;
    expect(invalidBody.meta.pipeline_id).toBe("alt");
    expect(invalidBody.meta.pipeline_version).toBe("pl-alt-v1");
    expect(
      invalidBody.meta.warnings.filter(
        (warning: any) => warning.code === "PIPELINE_TUNABLE_INVALID",
      ).length,
    ).toBeGreaterThanOrEqual(2);
  });

  it("runs a configured HTTP ad-mix provider and fails open on provider errors", async () => {
    const adapter = stubAdapter(
      {},
      {
        total: 2,
        took_ms: 2,
        items: [
          { item_id: "a", title: "A", score: 10 },
          { item_id: "b", title: "B", score: 5 },
        ],
      },
    );
    const config = baseConfig({
      pipeline: {
        default: "ads",
        providers: {
          ad_mix: {
            ads: {
              type: "rest_json",
              endpoint: "https://ads.example.test/ads",
              token: "ad-token",
            },
          },
        },
        profiles: {
          ads: {
            schema_version: "1.0",
            pipeline_id: "ads",
            pipeline_version: "pl-ads-v1",
            stages: [
              { stage_id: "recall", kind: "recall", provider: "adapter" },
              {
                stage_id: "ads",
                kind: "ad_mix",
                provider: "ads",
                config: { slots: [2], max_ads: 1 },
              },
            ],
          },
        },
      },
    });
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://ads.example.test/ads") {
        return new Response(
          JSON.stringify({ items: [{ item_id: "ad_1", title: "Ad", score: 1 }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const gateway = createGateway(config, { startPolling: false, adapter, fetch: fetchImpl });
    const ok = (await (await postSearch(gateway.app, { query: "phone", top_k: 5 })).json()) as any;
    expect(ok.items.map((item: any) => [item.item_id, item.source ?? null])).toEqual([
      ["a", null],
      ["ad_1", "ad"],
      ["b", null],
    ]);

    const failing = createGateway(config, {
      startPolling: false,
      adapter,
      fetch: (async () => new Response("down", { status: 500 })) as typeof fetch,
    });
    const degraded = (await (
      await postSearch(failing.app, { query: "phone", top_k: 5 })
    ).json()) as any;
    expect(degraded.items.map((item: any) => item.item_id)).toEqual(["a", "b"]);
    expect(degraded.meta.warnings.map((warning: any) => warning.code)).toContain(
      "STAGE_FAILED_OPEN",
    );
  });

  it("uses a control-plane delivered pipeline profile and falls back on delivery errors", async () => {
    const adapter = stubAdapter();
    const config = baseConfig({
      rulepilot: {
        baseUrl: "https://rulepilot.test",
        deliveryToken: "delivery-token",
        startPolling: false,
      },
    });
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/delivery/pipelines/active")) {
        return new Response(
          JSON.stringify({
            profiles: [
              {
                schema_version: "1.0",
                pipeline_id: "default",
                pipeline_version: "pl-delivered-v1",
                stages: [
                  { stage_id: "primary_recall", kind: "recall", provider: "adapter" },
                ],
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json", etag: '"pls-test"' } },
        );
      }
      if (url.includes("/delivery/blocklist/active")) {
        return new Response(
          JSON.stringify({
            schema_version: "2.0",
            blocklist_version: "gb-v1",
            compiled_at: "2026-12-13T06:00:00Z",
            blocked_queries: [],
            blocked_items: [],
            blocked_categories: [],
            blocked_shops: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/delivery/rulesets/active")) {
        return new Response(JSON.stringify({ ruleset_version: "rp-main-v1" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/delivery/rulesets/rp-main-v1")) {
        return new Response(
          JSON.stringify({
            schema_version: "2.0",
            ruleset_id: "rs_main",
            ruleset_slug: "main",
            ruleset_version: "rp-main-v1",
            status: "active",
            compiled_at: "2026-12-13T06:00:00Z",
            rules: [],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const gateway = createGateway(config, {
      startPolling: false,
      adapter,
      fetch: fetchImpl,
    });
    const response = await postSearch(gateway.app, { query: "phone", top_k: 5 });
    const body = (await response.json()) as any;
    expect(response.status).toBe(200);
    expect(body.meta.pipeline_id).toBe("default");
    expect(body.meta.pipeline_version).toBe("pl-delivered-v1");
    expect(body.meta.stage_traces.map((trace: any) => trace.stage_id)).toEqual([
      "primary_recall",
    ]);
  });

  it("runs a configured HTTP rank provider and fails open when it errors", async () => {
    const adapter = stubAdapter(
      {},
      {
        total: 2,
        took_ms: 2,
        items: [
          { item_id: "a", title: "A", score: 10 },
          { item_id: "b", title: "B", score: 5 },
        ],
      },
    );
    const config = baseConfig({
      pipeline: {
        default: "piped",
        providers: {
          rank: {
            ltr: {
              type: "rest_json",
              endpoint: "https://rank.example.test/rank",
              token: "rank-token",
            },
          },
        },
        profiles: {
          piped: {
            schema_version: "1.0",
            pipeline_id: "piped",
            pipeline_version: "pl-piped-v1",
            stages: [
              { stage_id: "recall", kind: "recall", provider: "adapter" },
              { stage_id: "rank", kind: "rank", provider: "ltr", timeout_ms: 100 },
            ],
          },
        },
      },
    });
    let rankCalls = 0;
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://rank.example.test/rank") {
        rankCalls += 1;
        return new Response(JSON.stringify({ order: [{ item_id: "b", score: 99 }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("{}", { status: 404, headers: { "content-type": "application/json" } });
    }) as typeof fetch;

    const gateway = createGateway(config, {
      startPolling: false,
      adapter,
      fetch: fetchImpl,
    });
    const ok = (await (await postSearch(gateway.app, { query: "phone", top_k: 5 })).json()) as any;
    expect(ok.items.map((item: any) => item.item_id)).toEqual(["b", "a"]);
    expect(rankCalls).toBe(1);
    expect(ok.meta.stage_traces.find((trace: any) => trace.stage_id === "rank")?.status).toBe("ok");

    const failing = createGateway(config, {
      startPolling: false,
      adapter,
      fetch: (async () =>
        new Response("boom", { status: 500 })) as typeof fetch,
    });
    const degradedRes = await postSearch(failing.app, { query: "phone", top_k: 5 });
    expect(degradedRes.status).toBe(200);
    const degraded = (await degradedRes.json()) as any;
    expect(degraded.items.map((item: any) => item.item_id)).toEqual(["a", "b"]);
    expect(degraded.meta.warnings.map((warning: any) => warning.code)).toContain(
      "STAGE_FAILED_OPEN",
    );
    expect(
      degraded.meta.stage_traces.find((trace: any) => trace.stage_id === "rank"),
    ).toMatchObject({ status: "failed_open", warning_code: "STAGE_FAILED_OPEN" });
  });

  it("accepts built-in adapter_broad recall and fusion strategies without remote provider config", async () => {
    const adapter = stubAdapter({
      items: [
        { item_id: "a", title: "Alpha", score: 10, rank: 1 },
        { item_id: "b", title: "Beta", score: 8, rank: 2 },
      ],
    });
    const config = baseConfig({
      pipeline: {
        default: "multi",
        profiles: {
          multi: {
            schema_version: "1.0",
            pipeline_id: "multi",
            pipeline_version: "pl-multi-v1",
            stages: [
              { stage_id: "query_rules", kind: "rule_hook", hook: "pre_recall" },
              {
                stage_id: "primary_recall",
                kind: "recall",
                provider: "adapter",
                parallel_group: "main_recall",
                failure_policy: "required",
              },
              {
                stage_id: "broad_recall",
                kind: "recall",
                provider: "adapter_broad",
                parallel_group: "main_recall",
                failure_policy: "fail_open",
                config: { score_scale: 0.85 },
              },
              {
                stage_id: "recall_fusion",
                kind: "fusion",
                provider: "rrf",
                config: { rrf_k: 60 },
              },
              { stage_id: "baseline_rank", kind: "rank", provider: "baseline" },
            ],
          },
        },
      },
    });
    const gateway = createGateway(config, { startPolling: false, adapter });
    const res = await postSearch(gateway.app, { query: "无线降噪耳机", top_k: 5 });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.meta.pipeline_id).toBe("multi");
    const traces = body.meta.stage_traces as Array<{
      stage_id: string;
      kind: string;
      parallel_group?: string;
    }>;
    expect(traces.find((t) => t.stage_id === "primary_recall")?.parallel_group).toBe("main_recall");
    expect(traces.find((t) => t.stage_id === "broad_recall")?.parallel_group).toBe("main_recall");
    expect(traces.find((t) => t.stage_id === "recall_fusion")?.kind).toBe("fusion");
  });
});

void UUID;
