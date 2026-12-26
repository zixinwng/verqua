import { describe, expect, it } from "vitest";
import {
  DEFAULT_PIPELINE,
  createDefaultProviders,
  executePipeline,
  type CompiledRuleset,
} from "@verqua/runtime";
import { createElasticsearchAdapter } from "../src/index.js";

interface Captured {
  url: string;
  body: Record<string, unknown>;
}

function captureFetch(
  responder: (url: string, body: Record<string, unknown>, callIndex: number) => unknown,
  captured: Captured[],
): typeof fetch {
  let idx = 0;
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    captured.push({ url, body });
    const data = responder(url, body, idx++);
    return new Response(JSON.stringify(data), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

const okHits = (hits: unknown[] = [], total = hits.length) => ({
  took: 3,
  hits: { total: { value: total }, hits },
});

describe("REQ-02/03/04: ES pushdown, search_after/PIT, QU bool & drop-term fallback", () => {
  it("pushes blocklist + block rules into bool.must_not and truncates >500 IDs with warning", async () => {
    const captured: Captured[] = [];
    const manyIds = Array.from({ length: 505 }, (_, i) => `sku_${i}`);
    const adapter = createElasticsearchAdapter({
      baseUrl: "https://es.test",
      index: "products",
      fetch: captureFetch(() => okHits(), captured),
    });

    const res = await adapter.search({
      query: "手机",
      exclude_filters: [
        {
          rule_id: "__blocklist__",
          item_ids: manyIds,
          conditions: [{ field: "shop_id", op: "in", values: ["bad_shop"] }],
        },
        {
          rule_id: "r_block_brand",
          conditions: [{ field: "brand", op: "in", values: ["FakeBrand"] }],
        },
      ],
    });

    const query = captured[0]!.body.query as { bool: { must_not: unknown[] } };
    expect(query.bool.must_not).toEqual([
      { terms: { "shop_id.keyword": ["bad_shop"] } },
      { terms: { "brand.keyword": ["FakeBrand"] } },
    ]);
    expect(res.warnings?.some((w) => w.code === "BLOCKLIST_IDS_PUSHDOWN_TRUNCATED")).toBe(true);
    expect(res.pushed_down_rule_ids).toContain("r_block_brand");
  });

  it("wraps query in function_score for boost/bury and returns pushed_down_rule_ids", async () => {
    const captured: Captured[] = [];
    const adapter = createElasticsearchAdapter({
      baseUrl: "https://es.test",
      index: "products",
      fetch: captureFetch(() => okHits(), captured),
    });

    const res = await adapter.search({
      query: "手机",
      score_boosts: [
        {
          rule_id: "r_boost_apple",
          conditions: [{ field: "brand", op: "in", values: ["Apple"] }],
          mode: "multiply",
          value: 2.0,
        },
        {
          rule_id: "r_bury_shop",
          conditions: [{ field: "shop_id", op: "in", values: ["shop_bad"] }],
          mode: "multiply",
          value: 0.3,
        },
      ],
    });

    expect(captured[0]!.body.query).toEqual({
      function_score: {
        query: expect.any(Object),
        functions: [
          { filter: { terms: { "brand.keyword": ["Apple"] } }, weight: 2.0 },
          { filter: { terms: { "shop_id.keyword": ["shop_bad"] } }, weight: 0.3 },
        ],
        score_mode: "multiply",
        boost_mode: "multiply",
        max_boost: 10.0,
      },
    });
    expect(res.pushed_down_rule_ids).toEqual(["r_boost_apple", "r_bury_shop"]);
  });

  it("uses search_after with from=0, deterministic tie-breaker sort, and optional PIT", async () => {
    const captured: Captured[] = [];
    const adapter = createElasticsearchAdapter({
      baseUrl: "https://es.test",
      index: "products",
      enable_pit: true,
      pit_keep_alive: "2m",
      fetch: captureFetch((url) => {
        if (url.includes("/_pit")) return { id: "pit-123" };
        return {
          took: 2,
          pit_id: "pit-123",
          hits: {
            total: { value: 500 },
            hits: [
              { _id: "sku_10", _score: 3.1, sort: [3.1, "sku_10"], _source: { title: "Item 10" } },
            ],
          },
        };
      }, captured),
    });

    const res = await adapter.search({
      query: "鞋",
      top_k: 10,
      offset: 200,
      search_after: [3.2, "sku_9"],
      extra: { cursor_pagination: true },
    });

    expect(captured[0]!.url).toContain("/products/_pit?keep_alive=2m");
    expect(captured[1]!.url).toBe("https://es.test/_search");
    expect(captured[1]!.body).toMatchObject({
      from: 0,
      size: 10,
      search_after: [3.2, "sku_9"],
      pit: { id: "pit-123", keep_alive: "2m" },
      sort: [{ _score: "desc" }, { _id: "asc" }],
    });
    expect(res.es_sort_values).toEqual([3.1, "sku_10"]);
    expect(res.pit_id).toBe("pit-123");
  });

  it("builds structured bool from QU parsed_query with term synonyms and performs single drop-term fallback", async () => {
    const captured: Captured[] = [];
    const adapter = createElasticsearchAdapter({
      baseUrl: "https://es.test",
      index: "products",
      min_recall_fallback: 1,
      fetch: captureFetch((_url, _body, callIdx) => {
        if (callIdx === 0) return okHits([], 0);
        return okHits([
          { _id: "sku_iphone", _score: 8.5, _source: { title: "Apple iPhone 16 Pro", brand: "Apple" } },
        ]);
      }, captured),
    });

    const res = await adapter.search({
      query: "苹果 黑色 16 pro 便宜",
      parsed_query: {
        raw_query: "平果 黑色 16pro 便宜",
        normalized_query: "苹果 黑色 16 pro 便宜",
        terms: [
          {
            text: "苹果",
            entity_type: "brand",
            required: true,
            weight: 3.0,
            target_fields: ["brand", "title"],
            synonyms: ["Apple"],
          },
          { text: "16 pro", entity_type: "model", required: true, weight: 3.5, target_fields: ["title"] },
          { text: "黑色", entity_type: "attribute", required: false, weight: 1.2, target_fields: ["title"] },
          { text: "便宜", entity_type: "modifier", required: false, weight: 0 },
          { text: "的", entity_type: "stopword", required: false, weight: 0 },
        ],
        extracted_sort: { field: "price", order: "asc" },
      },
    });

    expect(captured).toHaveLength(2);
    const firstBool = (captured[0]!.body.query as { bool: Record<string, unknown> }).bool;
    expect(firstBool.must).toHaveLength(2);
    expect(firstBool.should).toHaveLength(1);
    expect(captured[0]!.body.sort).toEqual([
      { price: "asc" },
      { _score: "desc" },
      { _id: "asc" },
    ]);
    // Verify synonym OR clause on "苹果"
    const brandClause = (firstBool.must as Array<{ bool: { should: unknown[]; minimum_should_match: number } }>)[0]!;
    expect(brandClause.bool.minimum_should_match).toBe(1);
    expect(brandClause.bool.should).toHaveLength(2);

    // Fallback demoted lowest-weight must term ("苹果", 3.0 < 3.5) to should
    const secondBool = (captured[1]!.body.query as { bool: Record<string, unknown> }).bool;
    expect(secondBool.must).toHaveLength(1);
    expect(secondBool.should).toHaveLength(2);
    expect(res.items).toHaveLength(1);
    expect(res.warnings?.some((w) => w.code === "QU_DROP_TERM_FALLBACK")).toBe(true);
  });

  it("end-to-end executes Rewrite -> QU -> term-level Synonym -> ES DSL for '平果 黑色 16pro 便宜'", async () => {
    const captured: Captured[] = [];
    const adapter = createElasticsearchAdapter({
      baseUrl: "https://es.test",
      index: "products",
      fetch: captureFetch(
        () =>
          okHits([
            { _id: "sku_16p", _score: 9.2, _source: { title: "Apple iPhone 16 Pro 黑色", brand: "Apple", price: 7999 } },
          ]),
        captured,
      ),
    });

    const ruleset: CompiledRuleset = {
      schema_version: "2.0",
      ruleset_id: "rs_e2e",
      ruleset_slug: "e2e",
      ruleset_version: "rp-e2e-v1",
      status: "active",
      compiled_at: "2026-12-25T00:00:00.000Z",
      rules: [
        {
          rule_id: "r_rw",
          type: "rewrite",
          match: { mode: "exact", pattern: "平果 黑色 16pro 便宜" },
          priority: 100,
          starts_at: null,
          expires_at: null,
          payload: { target_query: "苹果 黑色 16 pro 便宜" },
        },
        {
          rule_id: "r_syn_apple",
          type: "synonym",
          match: { mode: "exact", pattern: "苹果" },
          priority: 50,
          starts_at: null,
          expires_at: null,
          payload: { direction: "two_way", terms: ["Apple"] },
        },
      ],
    };

    const result = await executePipeline({
      definition: DEFAULT_PIPELINE,
      request: { query: "平果 黑色 16pro 便宜" },
      providers: createDefaultProviders(adapter),
      adapter,
      top_k: 10,
      normalized_query: "平果 黑色 16pro 便宜",
      trace_id: "t-e2e",
      query_hash: "h-e2e",
      assignment: null,
      ruleset,
      blocklist: null,
      warnings: [],
      applied: new Set(),
      qu_config: {
        project_id: "p1",
        enabled: true,
        mode: "builtin",
        timeout_ms: 150,
        min_recall_fallback: 1,
        dictionary: [
          { term: "苹果", entity_type: "brand", required: true, weight: 3.0, target_fields: ["brand", "title"] },
          { term: "16 pro", entity_type: "model", required: true, weight: 3.5, target_fields: ["title"] },
          { term: "黑色", entity_type: "attribute", required: false, weight: 1.2, target_fields: ["title"] },
        ],
      },
    });

    expect(result.effective_query).toBe("苹果 黑色 16 pro 便宜");
    expect(captured).toHaveLength(1);
    const dsl = captured[0]!.body;
    const bool = (dsl.query as { bool: Record<string, unknown> }).bool;
    const must = bool.must as Array<Record<string, unknown>>;
    const should = bool.should as Array<Record<string, unknown>>;
    expect(must).toHaveLength(2);
    expect(JSON.stringify(must[0])).toContain("苹果");
    expect(JSON.stringify(must[0])).toContain("Apple");
    expect(JSON.stringify(must[1])).toContain("16 pro");
    expect(should).toHaveLength(1);
    expect(JSON.stringify(should[0])).toContain("黑色");
    expect(dsl.sort).toEqual([{ price: "asc" }, { _score: "desc" }, { _id: "asc" }]);
    expect(result.es_dsl_preview).toEqual(dsl);
  });
});
