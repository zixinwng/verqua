import { describe, expect, it, vi } from "vitest";
import {
  createInMemorySessionCache,
  createSearchLabRuntime,
  executePipeline,
  DEFAULT_PIPELINE,
  createDefaultProviders,
  mergeProviderRegistries,
  type CompiledRuleset,
  type SearchAdapter,
  type SearchRequest,
} from "../src/index.js";

function makeItems(count: number, prefix = "sku") {
  return Array.from({ length: count }, (_, i) => ({
    item_id: `${prefix}_${i + 1}`,
    title: `Product ${i + 1}`,
    score: 100 - i,
    rank: i + 1,
    category: "手机",
    brand: i % 2 === 0 ? "Apple" : "Other",
    shop_id: "shop_1",
    price: 1000 + i * 100,
    image_url: null,
    attributes: {},
    raw: {},
  }));
}

describe("REQ-02/03/04 runtime: anti-double-boost, pin guard, tiered pagination & 3-step pre_recall", () => {
  it("prevents double-boosting for pushed-down rules and skips pushdown for apply_stage=post_rank", async () => {
    const capturedRequests: SearchRequest[] = [];
    const adapter: SearchAdapter = {
      capabilities: {
        fetchByIds: true,
        exclude_item_ids: true,
        synonym_expansion: true,
        category_filter: true,
        pushdown_block_filters: true,
        pushdown_boost_bury: true,
      },
      async search(req) {
        capturedRequests.push(req);
        return {
          total: 2,
          took_ms: 1,
          pushed_down_rule_ids: (req.score_boosts ?? []).map((b) => b.rule_id),
          items: [
            { item_id: "a", title: "A", score: 20, rank: 1, category: "手机", brand: "Apple", shop_id: "s1", price: 100, image_url: null, attributes: {}, raw: {} },
            { item_id: "b", title: "B", score: 10, rank: 2, category: "手机", brand: "Other", shop_id: "s1", price: 100, image_url: null, attributes: {}, raw: {} },
          ],
        };
      },
    };

    const ruleset: CompiledRuleset = {
      schema_version: "2.0",
      ruleset_id: "rs_1",
      ruleset_slug: "main",
      ruleset_version: "rp-main-v1",
      status: "active",
      compiled_at: "2026-12-25T00:00:00.000Z",
      rules: [
        {
          rule_id: "r_push",
          type: "boost",
          match: { mode: "any" },
          priority: 10,
          starts_at: null,
          expires_at: null,
          payload: { brands: ["Apple"], mode: "multiply", multiplier: 2.0, apply_stage: "recall_pushdown" },
        },
        {
          rule_id: "r_post",
          type: "boost",
          match: { mode: "any" },
          priority: 5,
          starts_at: null,
          expires_at: null,
          payload: { brands: ["Other"], mode: "multiply", multiplier: 3.0, apply_stage: "post_rank" },
        },
      ],
    };

    const result = await executePipeline({
      definition: DEFAULT_PIPELINE,
      request: { query: "手机" },
      providers: createDefaultProviders(adapter),
      adapter,
      top_k: 10,
      normalized_query: "手机",
      trace_id: "t1",
      query_hash: "h1",
      assignment: null,
      ruleset,
      blocklist: null,
      warnings: [],
      applied: new Set(),
    });

    // Only r_push was pushed down; r_post stayed in memory
    expect(capturedRequests[0]!.score_boosts?.map((b) => b.rule_id)).toEqual(["r_push"]);
    // Apple stayed at 20 (NOT multiplied again to 40); Other was multiplied in memory 10 * 3 = 30
    expect(result.items[0]).toMatchObject({ item_id: "b", score: 30 });
    expect(result.items[1]).toMatchObject({ item_id: "a", score: 20 });
  });

  it("applies pin rules only on page 1 and deduplicates pinned items on page 2+", async () => {
    const items = makeItems(6);
    const adapter: SearchAdapter = {
      capabilities: { fetchByIds: true },
      async search() {
        return { total: 6, took_ms: 1, items };
      },
      async fetchByIds(ids) {
        return items.filter((it) => ids.includes(it.item_id));
      },
    };
    const ruleset: CompiledRuleset = {
      schema_version: "2.0",
      ruleset_id: "rs_pin",
      ruleset_slug: "pin",
      ruleset_version: "rp-pin-v1",
      status: "active",
      compiled_at: "2026-12-25T00:00:00.000Z",
      rules: [
        {
          rule_id: "r_pin",
          type: "pin",
          match: { mode: "any" },
          priority: 10,
          starts_at: null,
          expires_at: null,
          payload: { pins: [{ item_id: "sku_5", position: 1 }] },
        },
      ],
    };

    const page1 = await executePipeline({
      definition: DEFAULT_PIPELINE,
      request: { query: "test", offset: 0 },
      providers: createDefaultProviders(adapter),
      adapter,
      top_k: 3,
      normalized_query: "test",
      trace_id: "t1",
      query_hash: "h1",
      assignment: null,
      ruleset,
      blocklist: null,
      warnings: [],
      applied: new Set(),
    });
    expect(page1.items.map((i) => i.item_id)).toEqual(["sku_5", "sku_1", "sku_2"]);

    const page2 = await executePipeline({
      definition: DEFAULT_PIPELINE,
      request: { query: "test", offset: 3 },
      providers: createDefaultProviders(adapter),
      adapter,
      top_k: 3,
      normalized_query: "test",
      trace_id: "t2",
      query_hash: "h1",
      assignment: null,
      ruleset,
      blocklist: null,
      warnings: [],
      applied: new Set(),
    });
    expect(page2.items.map((i) => i.item_id)).not.toContain("sku_5");
  });

  it("supports Tier 1 session-cache pagination and Tier 2 search_after deep pagination skipping ranker", async () => {
    const searchSpy = vi.fn(async (req: SearchRequest) => {
      if (req.search_after) {
        return {
          total: 20,
          took_ms: 1,
          es_sort_values: [50, "sku_10"],
          items: makeItems(2, "deep"),
        };
      }
      return {
        total: 20,
        took_ms: 1,
        es_sort_values: [95, "sku_6"],
        items: makeItems(6),
      };
    });
    const rankSpy = vi.fn(async ({ candidates }: { candidates: Array<{ item_id: string; score: number }> }) => ({
      order: candidates.map((c) => ({ item_id: c.item_id, score: c.score })),
    }));
    const adapter: SearchAdapter = {
      capabilities: { cursor_pagination: true },
      search: searchSpy,
    };
    const runtime = createSearchLabRuntime({
      adapter,
      sessionCache: createInMemorySessionCache(),
      pipeline: {
        providers: mergeProviderRegistries({}, { rank: { baseline: { rank: rankSpy } } }),
      },
    });

    // Page 1: builds cache
    const p1 = await runtime.search({ query: "shoe", top_k: 3 });
    expect(p1.meta.pagination_mode).toBe("rank_window_cache");
    expect(p1.meta.has_more).toBe(true);
    expect(p1.meta.next_cursor).toBeTruthy();
    expect(p1.items.map((i) => i.item_id)).toEqual(["sku_1", "sku_2", "sku_3"]);
    expect(searchSpy).toHaveBeenCalledTimes(1);
    expect(rankSpy).toHaveBeenCalledTimes(1);

    // Page 2: served from Tier 1 cache (zero ES/rank calls, zero duplicates)
    const p2 = await runtime.search({ query: "shoe", top_k: 3, cursor: p1.meta.next_cursor! });
    expect(p2.meta.pagination_mode).toBe("rank_window_cache");
    expect(p2.items.map((i) => i.item_id)).toEqual(["sku_4", "sku_5", "sku_6"]);
    expect(p2.items.map((i) => i.rank)).toEqual([4, 5, 6]);
    expect(searchSpy).toHaveBeenCalledTimes(1);
    expect(rankSpy).toHaveBeenCalledTimes(1);

    // Page 3: crosses into Tier 2 search_after deep page (skips heavy ranker)
    expect(p2.meta.has_more).toBe(true);
    const p3 = await runtime.search({ query: "shoe", top_k: 2, cursor: p2.meta.next_cursor! });
    expect(p3.meta.pagination_mode).toBe("cursor_deep_page");
    expect(p3.items.map((i) => i.item_id)).toEqual(["deep_1", "deep_2"]);
    expect(searchSpy).toHaveBeenCalledTimes(2);
    expect(searchSpy.mock.calls[1]![0].search_after).toEqual([95, "sku_6"]);
    expect(rankSpy).toHaveBeenCalledTimes(1);
    runtime.close();
  });

  it("executes 3-step Rewrite -> QU -> term-level Synonym for '平果 黑色 16pro 便宜'", async () => {
    let capturedReq: SearchRequest | null = null;
    const adapter: SearchAdapter = {
      capabilities: {
        synonym_expansion: true,
        structured_query_terms: true,
      },
      async search(req) {
        capturedReq = req;
        return { total: 1, took_ms: 1, items: makeItems(1) };
      },
    };
    const ruleset: CompiledRuleset = {
      schema_version: "2.0",
      ruleset_id: "rs_qu",
      ruleset_slug: "qu",
      ruleset_version: "rp-qu-v1",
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
      trace_id: "t-qu",
      query_hash: "h-qu",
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
    expect(result.parsed_query).toBeTruthy();
    const byText = new Map(result.parsed_query!.terms.map((t) => [t.text, t]));
    expect(byText.get("苹果")).toMatchObject({
      entity_type: "brand",
      required: true,
      synonyms: ["Apple"],
    });
    expect(byText.get("16 pro")).toMatchObject({ entity_type: "model", required: true });
    expect(byText.get("黑色")).toMatchObject({ entity_type: "attribute", required: false });
    expect(byText.get("便宜")).toMatchObject({ entity_type: "modifier", required: false });
    expect(result.parsed_query!.extracted_sort).toEqual({ field: "price", order: "asc" });
    expect(capturedReq!.parsed_query?.terms.find((t) => t.text === "苹果")?.synonyms).toEqual([
      "Apple",
    ]);
  });

  it("falls back to in-memory post_recall and score_adjust when adapter lacks pushdown capabilities (e.g. rest_json)", async () => {
    const adapter: SearchAdapter = {
      capabilities: {
        fetchByIds: false,
        exclude_item_ids: false,
        synonym_expansion: false,
        category_filter: false,
      },
      async search(req) {
        expect(req.exclude_filters).toBeUndefined();
        expect(req.score_boosts).toBeUndefined();
        return {
          total: 3,
          took_ms: 1,
          items: [
            { item_id: "blocked", title: "Bad", score: 50, rank: 1, category: "禁售", brand: "X", shop_id: "s1", price: 10, image_url: null, attributes: {}, raw: {} },
            { item_id: "low", title: "Low", score: 10, rank: 2, category: "手机", brand: "Apple", shop_id: "s1", price: 100, image_url: null, attributes: {}, raw: {} },
            { item_id: "mid", title: "Mid", score: 15, rank: 3, category: "手机", brand: "Other", shop_id: "s1", price: 100, image_url: null, attributes: {}, raw: {} },
          ],
        };
      },
    };

    const ruleset: CompiledRuleset = {
      schema_version: "2.0",
      ruleset_id: "rs_mem",
      ruleset_slug: "mem",
      ruleset_version: "rp-mem-v1",
      status: "active",
      compiled_at: "2026-12-25T00:00:00.000Z",
      rules: [
        {
          rule_id: "r_block",
          type: "block",
          match: { mode: "any" },
          priority: 20,
          starts_at: null,
          expires_at: null,
          payload: { categories: ["禁售"] },
        },
        {
          rule_id: "r_boost",
          type: "boost",
          match: { mode: "any" },
          priority: 10,
          starts_at: null,
          expires_at: null,
          payload: { brands: ["Apple"], mode: "multiply", multiplier: 3.0 },
        },
      ],
    };

    const result = await executePipeline({
      definition: DEFAULT_PIPELINE,
      request: { query: "手机" },
      providers: createDefaultProviders(adapter),
      adapter,
      top_k: 10,
      normalized_query: "手机",
      trace_id: "t-mem",
      query_hash: "h-mem",
      assignment: null,
      ruleset,
      blocklist: null,
      warnings: [],
      applied: new Set(),
    });

    expect(result.items.map((i) => i.item_id)).toEqual(["low", "mid"]);
    expect(result.items[0]!.score).toBe(30);
    expect(result.pushed_down_rule_ids).toEqual([]);
  });

  it("gracefully degrades on SessionCache TTL expiry for both non-ES (re-slice at offset) and ES (search_after)", async () => {
    let clock = 1_000_000;
    const items = makeItems(8, "item");

    // Non-ES adapter (no cursor_pagination): cache expires -> re-runs and slices at next_offset
    const nonEsRuntime = createSearchLabRuntime({
      adapter: {
        capabilities: { fetchByIds: false },
        async search() {
          return { total: 8, took_ms: 1, items };
        },
      },
      sessionCache: createInMemorySessionCache({ now: () => clock }),
      now: () => clock,
      pipeline: {
        profiles: {
          default: {
            ...DEFAULT_PIPELINE,
            budget: { session_cache_ttl_sec: 10 },
          },
        },
      },
    });
    const p1 = await nonEsRuntime.search({ query: "bag", top_k: 3 });
    expect(p1.items.map((i) => i.item_id)).toEqual(["item_1", "item_2", "item_3"]);
    clock += 15_000; // expire TTL
    const p2 = await nonEsRuntime.search({ query: "bag", top_k: 3, cursor: p1.meta.next_cursor! });
    expect(p2.meta.pagination_mode).toBe("rank_window_cache");
    expect(p2.items.map((i) => i.item_id)).toEqual(["item_4", "item_5", "item_6"]);
    expect(p2.items.map((i) => i.rank)).toEqual([4, 5, 6]);
    nonEsRuntime.close();

    // ES adapter (cursor_pagination: true): cache expires -> degrades to search_after
    let sawSearchAfter = false;
    const esRuntime = createSearchLabRuntime({
      adapter: {
        capabilities: { cursor_pagination: true },
        async search(req) {
          if (req.search_after) {
            sawSearchAfter = true;
            return { total: 20, took_ms: 1, es_sort_values: [40, "d_2"], items: makeItems(2, "d") };
          }
          return { total: 20, took_ms: 1, es_sort_values: [90, "item_6"], items: items.slice(0, 6) };
        },
      },
      sessionCache: createInMemorySessionCache({ now: () => clock }),
      now: () => clock,
      pipeline: {
        profiles: {
          default: {
            ...DEFAULT_PIPELINE,
            budget: { session_cache_ttl_sec: 10 },
          },
        },
      },
    });
    const ep1 = await esRuntime.search({ query: "bag", top_k: 3 });
    clock += 15_000; // expire TTL
    const ep2 = await esRuntime.search({ query: "bag", top_k: 3, cursor: ep1.meta.next_cursor! });
    expect(sawSearchAfter).toBe(true);
    expect(ep2.meta.pagination_mode).toBe("cursor_deep_page");
    expect(ep2.items.map((i) => i.item_id)).toEqual(["d_1", "d_2"]);
    esRuntime.close();
  });

  it("preserves whole-phrase synonym compatibility alongside QU term-level synonyms", async () => {
    const adapter: SearchAdapter = {
      capabilities: { synonym_expansion: true, structured_query_terms: true },
      async search() {
        return { total: 1, took_ms: 1, items: makeItems(1) };
      },
    };
    const ruleset: CompiledRuleset = {
      schema_version: "2.0",
      ruleset_id: "rs_phrase",
      ruleset_slug: "phrase",
      ruleset_version: "rp-phrase-v1",
      status: "active",
      compiled_at: "2026-12-25T00:00:00.000Z",
      rules: [
        {
          rule_id: "r_phrase",
          type: "synonym",
          match: { mode: "exact", pattern: "苹果手机" },
          priority: 50,
          starts_at: null,
          expires_at: null,
          payload: { direction: "two_way", terms: ["iPhone"] },
        },
      ],
    };
    const result = await executePipeline({
      definition: DEFAULT_PIPELINE,
      request: { query: "苹果手机" },
      providers: createDefaultProviders(adapter),
      adapter,
      top_k: 5,
      normalized_query: "苹果手机",
      trace_id: "t-phrase",
      query_hash: "h-phrase",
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
          { term: "手机", entity_type: "category", required: true, weight: 4.0, target_fields: ["title", "category"] },
        ],
      },
    });

    expect(result.expanded_queries).toContain("iphone");
    expect(result.parsed_query?.terms.map((t) => t.text)).toEqual(["苹果", "手机"]);
  });
});
