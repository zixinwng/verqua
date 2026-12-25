import { describe, expect, it } from "vitest";
import { createSearchLabRuntime, type SearchAdapter } from "@verqua/runtime";
import { createApp } from "../src/app.js";
import type { GatewayConfig } from "../src/config.js";

function stubAdapter(): SearchAdapter {
  return {
    async search(req) {
      return {
        took_ms: 4,
        total: 2,
        items: [
          {
            item_id: "sku_1",
            title: "Sony WH-1000XM5 降噪耳机",
            score: 0.94,
            rank: 1,
            category: "耳机",
            brand: "Sony",
            price: 2499,
          },
          {
            item_id: "sku_2",
            title: "Bose QC Ultra 降噪耳机",
            score: 0.89,
            rank: 2,
            category: "耳机",
            brand: "Bose",
            price: 2799,
          },
        ],
      };
    },
    async healthCheck() {
      return { healthy: true };
    },
  };
}

const baseConfig: GatewayConfig = {
  server: {
    host: "127.0.0.1",
    port: 0,
    internalToken: "int-tok",
    allowOverrideRulesetVersion: false,
  },
  adapter: { type: "demo" },
};

describe("gateway Search AI Answer zero-blocking two-phase SSE", () => {
  it("keeps /v1/search completely untouched when opt-in AI Answer is disabled", async () => {
    const adapter = stubAdapter();
    const runtime = createSearchLabRuntime({ adapter });
    const app = createApp({ config: baseConfig, runtime, adapter });

    const res = await app.request("/v1/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "XM5 对比 QC Ultra" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { meta: Record<string, unknown> };
    expect(body.meta.ai_answer).toBeUndefined();

    const streamRes = await app.request("/v1/ai-answer/stream", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "XM5 对比 QC Ultra" }),
    });
    expect(streamRes.status).toBe(200);
    const sseText = await streamRes.text();
    expect(sseText).toContain("event: abstain");
    expect(sseText).toContain('"reason":"disabled"');
  });

  it("issues an answer_token ticket in /v1/search and streams SSE on /v1/ai-answer/stream when enabled", async () => {
    const adapter = stubAdapter();
    const runtime = createSearchLabRuntime({
      adapter,
      aiAnswer: {
        enabled: true,
        version: "ap-main-v1",
        profile: {
          id: "prof_1",
          slug: "main-answer",
          name: "Main Answer",
          mode: "builtin_rag",
          active_version: "ap-main-v1",
          trigger_policy: { rollout_pct: 100 },
          guardrails: { verify_citations: true },
          enabled: true,
        },
        knowledge_sources: [
          {
            id: "ks_1",
            slug: "serp-top-k",
            name: "SERP",
            source_type: "serp_top_k",
            enabled: true,
            config: { top_k: 2 },
          },
        ],
      },
    });
    const app = createApp({ config: baseConfig, runtime, adapter });

    const searchRes = await app.request("/v1/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "XM5 对比 QC Ultra" }),
    });
    expect(searchRes.status).toBe(200);
    const searchBody = (await searchRes.json()) as {
      meta: { ai_answer?: { eligible: boolean; answer_token?: string; trigger_reason: string } };
    };
    expect(searchBody.meta.ai_answer?.eligible).toBe(true);
    expect(searchBody.meta.ai_answer?.answer_token?.startsWith("aat_")).toBe(true);

    const streamRes = await app.request("/v1/ai-answer/stream", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ answer_token: searchBody.meta.ai_answer!.answer_token }),
    });
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get("content-type")).toContain("text/event-stream");
    const sse = await streamRes.text();
    expect(sse).toContain("event: meta");
    expect(sse).toContain("event: delta");
    expect(sse).toContain("event: citations");
    expect(sse).toContain("event: done");
    expect(sse).toContain('"abstained":false');
  });
});
