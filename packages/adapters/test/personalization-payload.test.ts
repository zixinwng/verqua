import { describe, expect, it, vi } from "vitest";
import { createHttpRerankProvider } from "../src/providers.js";

describe("Scoring Protocol v1 user_context passthrough", () => {
  it("sends full extended user_context to external personalized rerank endpoints", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(
        JSON.stringify({ order: [{ item_id: "i1", score: 1 }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const provider = createHttpRerankProvider({
      endpoint: "https://rerank.example.test/score",
      fetch: fetchMock as unknown as typeof fetch,
      timeoutMs: 100,
    });
    const userContext = {
      user_id_hash: "u_hash_1",
      session_id: "s_1",
      cohort: "warm",
      profile: {
        source: "request_inline",
        preferred_brands: [{ key: "Asics", weight: 0.8 }],
        preferred_categories: [],
        tags: ["marathon"],
      },
      realtime_events: [{ event: "click", item_id: "sku_1", ts: "2026-12-27T15:20:00Z" }],
    };
    await provider.rerank({
      query: "跑鞋",
      candidates: [
        {
          item_id: "i1",
          title: "Shoe",
          score: 1,
          category: "running_shoes",
          brand: "Asics",
          shop_id: null,
          price: 599,
          attributes: {},
          origin: "organic",
          source_order: 0,
        },
      ],
      params: {},
      stage: { stage_id: "rr", kind: "rerank", provider: "ext" },
      user_context: userContext,
    });
    expect(bodies[0]?.protocol_version).toBe("1.0");
    expect(bodies[0]?.user_context).toEqual(userContext);
  });
});

  async function capturePayload(configOverrides: Record<string, unknown>) {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchMock = async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response(JSON.stringify({ results: [{ index: 0, relevance_score: 1 }], order: [{ item_id: "i1", score: 1 }] }), { status: 200 });
    };
    const userContext = {
      user_id_hash: "u1",
      session_id: "s1",
      profile: {
        source: "request_inline",
        preferred_brands: [{ key: "Asics", weight: 1 }],
        price_band: { min: 400, max: 800, median: 600 },
      },
      realtime_events: [{ event: "click", item_id: "i1" }],
    };
    const provider = createHttpRerankProvider({
      endpoint: "https://r.example/score",
      fetch: fetchMock as unknown as typeof fetch,
      ...(configOverrides as never),
    });
    await provider.rerank({
      query: "跑鞋",
      candidates: [{ item_id: "i1", title: "Shoe", score: 1, category: null, brand: "Asics", shop_id: null, price: 600, attributes: {}, origin: "organic", source_order: 0 }],
      params: {},
      stage: { stage_id: "rr", kind: "rerank", provider: "ext" },
      user_context: userContext,
    });
    return bodies[0]!;
  }

  it("strips profile/realtime_events for non-personalization endpoints and filters whitelist for opt-in", async () => {
    const generic = await capturePayload({ providerMode: "external_http", supportsPersonalization: false });
    const gCtx = generic.user_context as Record<string, unknown>;
    expect(gCtx.user_id_hash).toBe("u1");
    expect(gCtx).not.toHaveProperty("profile");
    expect(gCtx).not.toHaveProperty("realtime_events");

    const wl = await capturePayload({
      providerMode: "external_http",
      supportsPersonalization: true,
      profileFields: ["preferred_brands"],
    });
    expect((wl.user_context as { profile: Record<string, unknown> }).profile).toEqual({
      source: "request_inline",
      preferred_brands: [{ key: "Asics", weight: 1 }],
    });

    const custom = await capturePayload({
      providerMode: "external_http",
      supportsPersonalization: true,
      transformConfig: { request_query_path: "q_text", request_candidates_path: "docs" },
      profileFields: ["preferred_brands"],
    });
    expect(custom.q_text).toBe("跑鞋");
    expect((custom.user_context as { profile: Record<string, unknown> }).profile.preferred_brands).toBeTruthy();

    const cohereGeneric = await capturePayload({ providerMode: "cohere_compatible", supportsPersonalization: false });
    expect(cohereGeneric).not.toHaveProperty("user_context");
  });

