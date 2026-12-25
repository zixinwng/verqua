import { afterEach, describe, expect, it } from "vitest";
import {
  DEMO_RANKER_LOADED_MODELS,
  DEMO_RANKER_RUNTIME,
  rerankDemoRanking,
  scoreDemoRanking,
} from "../src/ranker.js";
import { startDemoSearchServer, type DemoSearchServer } from "../src/server.js";

let server: DemoSearchServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function start(): Promise<string> {
  server = await startDemoSearchServer({ port: 0 });
  return server.url;
}

const SCORE_CANDIDATES = [
  {
    item_id: "sku_digital_011",
    title: "索尼 WH-1000XM5 无线降噪耳机",
    score: 5,
    base_score: 5,
    source_order: 0,
    category: "数码",
    brand: "索尼",
    shop_id: "shop_official_sony",
    price: 2299,
    attributes: { sales_30d: 2400, ctr_7d: 0.16, cvr_7d: 0.042, rating: 4.8, shop_type: "official_flagship" },
  },
  {
    item_id: "sku_accessory_023",
    title: "无线降噪耳机 耳塞配件",
    score: 5,
    base_score: 5,
    source_order: 1,
    category: "配件",
    brand: "通用",
    shop_id: "shop_third_party",
    price: 29,
    attributes: { sales_30d: 300, ctr_7d: 0.05, cvr_7d: 0.012, rating: 4.2, shop_type: "third_party" },
  },
];

describe("demo-search built-in ranking endpoints", () => {
  it("answers GET /ranking/healthz with runtime and loaded models", async () => {
    const base = await start();
    const response = await fetch(`${base}/ranking/healthz`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      runtime: DEMO_RANKER_RUNTIME,
      loaded_models: [...DEMO_RANKER_LOADED_MODELS],
    });
  });

  it("scores candidates over POST /ranking/v1/score with readable sub_scores", async () => {
    const base = await start();
    const response = await fetch(`${base}/ranking/v1/score`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "无线降噪耳机", candidates: SCORE_CANDIDATES }),
    });
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      model_version: string;
      took_ms: number;
      order: Array<{ item_id: string; score: number; sub_scores: Record<string, number> }>;
    };
    expect(payload.model_version).toBe("main-gmv-ltr:v3");
    expect(payload.took_ms).toBe(11.4);
    expect(payload.order.map((entry) => entry.item_id).sort()).toEqual([
      "sku_accessory_023",
      "sku_digital_011",
    ]);
    expect(payload.order[0]!.item_id).toBe("sku_digital_011");
    for (let index = 1; index < payload.order.length; index += 1) {
      expect(payload.order[index - 1]!.score).toBeGreaterThanOrEqual(payload.order[index]!.score);
    }
    for (const entry of payload.order) {
      expect(typeof entry.sub_scores.ctr).toBe("number");
      expect(typeof entry.sub_scores.cvr).toBe("number");
      expect(typeof entry.sub_scores.gmv).toBe("number");
    }
  });

  it("reranks candidates over POST /ranking/v1/rerank and suppresses accessory noise", async () => {
    const base = await start();
    const response = await fetch(`${base}/ranking/v1/rerank`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: "机械键盘",
        candidates: [
          {
            item_id: "sku_accessory_039",
            title: "机械键盘 键帽 复古配色 PBT 热升华",
            score: 5,
            base_score: 5,
            source_order: 0,
            category: "配件",
            price: 129,
          },
          {
            item_id: "sku_digital_022",
            title: "Keychron K8 机械键盘 热插拔 87键",
            score: 5,
            base_score: 5,
            source_order: 1,
            category: "数码",
            price: 699,
          },
        ],
      }),
    });
    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      model_version: string;
      took_ms: number;
      order: Array<{ item_id: string; sub_scores: Record<string, number> }>;
    };
    expect(payload.model_version).toBe("bge-semantic-reranker:v2");
    expect(payload.took_ms).toBe(29.6);
    expect(payload.order[0]!.item_id).toBe("sku_digital_022");
    for (const entry of payload.order) {
      expect(typeof entry.sub_scores.semantic).toBe("number");
      expect(typeof entry.sub_scores.ctr).toBe("number");
      expect(typeof entry.sub_scores.cvr).toBe("number");
    }
  });

  it("returns deterministic scores and validates malformed ranking payloads", async () => {
    const input = { query: "无线降噪耳机", candidates: SCORE_CANDIDATES };
    expect(scoreDemoRanking(input)).toEqual(scoreDemoRanking(input));
    expect(rerankDemoRanking(input).order).toHaveLength(2);

    const base = await start();
    const missingQuery = await fetch(`${base}/ranking/v1/score`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ candidates: SCORE_CANDIDATES }),
    });
    expect(missingQuery.status).toBe(400);
    const badCandidate = await fetch(`${base}/ranking/v1/rerank`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "耳机", candidates: [{ title: "missing id" }] }),
    });
    expect(badCandidate.status).toBe(400);
  });
});
