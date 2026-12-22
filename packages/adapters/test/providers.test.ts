import { describe, expect, it } from "vitest";
import {
  AdapterError,
  createHttpAdMixProvider,
  createHttpRankProvider,
  createHttpRerankProvider,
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
});
