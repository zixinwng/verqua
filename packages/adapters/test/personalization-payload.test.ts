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
