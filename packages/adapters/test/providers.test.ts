import { describe, expect, it } from "vitest";
import {
  AdapterError,
  createHttpAdMixProvider,
  createHttpRankProvider,
  createHttpRerankProvider,
  probeRankingEndpointHealth,
} from "../src/index.js";

const candidates = [
  {
    item_id: "a",
    title: "A",
    score: 10,
    category: null,
    brand: null,
    shop_id: null,
    price: null,
    attributes: {},
    origin: "organic" as const,
    source_order: 0,
  },
  {
    item_id: "b",
    title: "B",
    score: 5,
    category: null,
    brand: null,
    shop_id: null,
    price: null,
    attributes: {},
    origin: "organic" as const,
    source_order: 1,
  },
];

function jsonFetch(body: unknown, status = 200): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
}

describe("HTTP model providers", () => {
  it("posts candidates and parses a rank order", async () => {
    let captured: RequestInit | undefined;
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      captured = init;
      return new Response(JSON.stringify({ order: [{ item_id: "b", score: 99 }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    const provider = createHttpRankProvider({
      endpoint: "https://rank.test/rank",
      token: "secret",
      fetch: fetchImpl,
    });
    const output = await provider.rank({
      query: "phone",
      candidates,
      top_n: 2,
      params: { variant: "v2" },
      stage: { stage_id: "rank", kind: "rank", provider: "ltr" },
    });
    expect(output).toEqual({ order: [{ item_id: "b", score: 99 }] });
    expect(captured?.headers).toMatchObject({ authorization: "Bearer secret" });
    expect(JSON.parse(String(captured?.body))).toMatchObject({
      query: "phone",
      top_n: 2,
      params: { variant: "v2" },
    });
  });

  it("rejects malformed payloads, unknown item ids and non-finite scores", async () => {
    const request = {
      query: "phone",
      candidates,
      params: {},
      stage: { stage_id: "rank", kind: "rank" as const, provider: "ltr" },
    };
    for (const body of [
      {},
      { order: [{ item_id: "unknown", score: 1 }] },
      { order: [{ item_id: "b", score: "NaN" }] },
      { order: [{ item_id: "b", score: null }] },
    ]) {
      const provider = createHttpRankProvider({
        endpoint: "https://rank.test/rank",
        fetch: jsonFetch(body),
      });
      await expect(provider.rank(request)).rejects.toBeInstanceOf(AdapterError);
    }
  });

  it("rejects timeouts with a typed AdapterError", async () => {
    const provider = createHttpRerankProvider({
      endpoint: "https://rerank.test/rerank",
      timeoutMs: 5,
      fetch: (() => new Promise(() => {})) as typeof fetch,
    });
    await expect(
      provider.rerank({
        query: "phone",
        candidates,
        params: {},
        stage: { stage_id: "rerank", kind: "rerank", provider: "ce" },
      }),
    ).rejects.toMatchObject({ name: "AdapterError", code: "timeout" });
  });

  it("parses rerank and ad-mix provider responses", async () => {
    const rerank = createHttpRerankProvider({
      endpoint: "https://rerank.test/rerank",
      fetch: jsonFetch({ order: [{ item_id: "b", score: 2 }] }),
    });
    await expect(
      rerank.rerank({
        query: "phone",
        candidates,
        params: {},
        stage: { stage_id: "rerank", kind: "rerank", provider: "ce" },
      }),
    ).resolves.toEqual({ order: [{ item_id: "b", score: 2 }] });

    const ad = createHttpAdMixProvider({
      endpoint: "https://ads.test/ads",
      fetch: jsonFetch({ items: [{ item_id: "ad_1", title: "Ad" }] }),
    });
    await expect(
      ad.fetchAds({
        query: "phone",
        slots: 2,
        max_ads: 2,
        params: {},
        stage: { stage_id: "ads", kind: "ad_mix", provider: "ads" },
      }),
    ).resolves.toEqual({ items: [{ item_id: "ad_1", title: "Ad" }] });
  });

  it("rejects invalid ad-mix responses", async () => {
    const ad = createHttpAdMixProvider({
      endpoint: "https://ads.test/ads",
      fetch: jsonFetch({ items: [{ title: "missing id" }] }),
    });
    await expect(
      ad.fetchAds({
        query: "phone",
        slots: 1,
        max_ads: 1,
        params: {},
        stage: { stage_id: "ads", kind: "ad_mix", provider: "ads" },
      }),
    ).rejects.toMatchObject({ name: "AdapterError", code: "invalid_response" });
  });

  it("supports Verqua Scoring Protocol v1 sub_scores and feature whitelist filtering", async () => {
    let sentBody: Record<string, unknown> | undefined;
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          model_version: "mdl_v3",
          took_ms: 4.2,
          order: [
            { item_id: "b", score: 0.91, sub_scores: { ctr: 0.18, cvr: 0.05, gmv: 109.9 } },
            { item_id: "a", score: 0.44 },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;

    const provider = createHttpRankProvider({
      endpoint: "https://rank.test/v1/score",
      providerMode: "verqua_ranker",
      featureFields: ["sales_30d", "ctr_7d"],
      modelVersion: "mdl_v3",
      projectId: "proj_1",
      fetch: fetchImpl,
    });
    const output = await provider.rank({
      query: "headphones",
      trace_id: "trc_1",
      stage_kind: "rank",
      candidates: [
        { ...candidates[0]!, attributes: { sales_30d: 100, ctr_7d: 0.12, long_html: "<p>huge</p>" } },
        { ...candidates[1]!, attributes: { sales_30d: 200, ctr_7d: 0.25, long_html: "<p>drop</p>" } },
      ],
      params: { blend: 0.7 },
      stage: { stage_id: "rank", kind: "rank", provider: "ltr" },
    });

    expect(sentBody).toMatchObject({
      protocol_version: "1.0",
      trace_id: "trc_1",
      project_id: "proj_1",
      stage_kind: "rank",
      model_version: "mdl_v3",
    });
    const sentCandidates = sentBody?.candidates as Array<Record<string, unknown>>;
    expect(sentCandidates[0]?.base_score).toBe(10);
    expect(sentCandidates[0]?.attributes).toEqual({ sales_30d: 100, ctr_7d: 0.12 });
    expect(output).toEqual({
      model_version: "mdl_v3",
      took_ms: 4.2,
      order: [
        { item_id: "b", score: 0.91, sub_scores: { ctr: 0.18, cvr: 0.05, gmv: 109.9 } },
        { item_id: "a", score: 0.44 },
      ],
    });
  });

  it("supports cohere_compatible, triton_v2, custom transformConfig and health probes", async () => {
    const cohere = createHttpRerankProvider({
      endpoint: "https://cohere.test/v1/rerank",
      providerMode: "cohere_compatible",
      modelVersion: "bge-reranker",
      fetch: jsonFetch({
        model: "bge-reranker",
        results: [
          { index: 1, relevance_score: 0.95 },
          { index: 0, relevance_score: 0.41 },
        ],
      }),
    });
    await expect(
      cohere.rerank({
        query: "phone",
        candidates,
        params: {},
        stage: { stage_id: "rerank", kind: "rerank", provider: "cohere" },
      }),
    ).resolves.toEqual({
      model_version: "bge-reranker",
      order: [
        { item_id: "b", score: 0.95 },
        { item_id: "a", score: 0.41 },
      ],
    });

    const triton = createHttpRankProvider({
      endpoint: "https://triton.test/v2/models/ltr/infer",
      providerMode: "triton_v2",
      fetch: jsonFetch({
        model_version: "2",
        outputs: [
          { name: "item_ids", data: ["a", "b"] },
          { name: "scores", data: [0.3, 0.88] },
        ],
      }),
    });
    await expect(
      triton.rank({
        query: "phone",
        candidates,
        params: {},
        stage: { stage_id: "rank", kind: "rank", provider: "triton" },
      }),
    ).resolves.toEqual({
      model_version: "2",
      order: [
        { item_id: "b", score: 0.88 },
        { item_id: "a", score: 0.3 },
      ],
    });

    const custom = createHttpRankProvider({
      endpoint: "https://custom.test/score",
      transformConfig: {
        request_query_path: "q",
        request_candidates_path: "docs",
        response_order_path: "data.ranked",
        response_item_id_field: "sku",
        response_score_field: "val",
      },
      fetch: jsonFetch({ data: { ranked: [{ sku: "b", val: 7.5 }] } }),
    });
    await expect(
      custom.rank({
        query: "phone",
        candidates,
        params: {},
        stage: { stage_id: "rank", kind: "rank", provider: "custom" },
      }),
    ).resolves.toEqual({ order: [{ item_id: "b", score: 7.5 }] });

    const health = await probeRankingEndpointHealth({
      endpoint: "https://rank.test/v1/score",
      fetch: jsonFetch({ ok: true, runtime: "onnx", loaded_models: ["v3"] }),
    });
    expect(health).toMatchObject({ ok: true, status: 200, runtime: "onnx", loaded_models: ["v3"] });
  });
});
