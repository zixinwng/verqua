import { describe, expect, it } from "vitest";
import {
  AdapterError,
  createElasticsearchAdapter,
  createOpenSearchAdapter,
  type SearchEngineAdapterConfig,
} from "../src/index.js";

interface Captured {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

const searchResponse = {
  took: 7,
  hits: {
    total: { value: 128, relation: "eq" },
    hits: [
      {
        _id: "sku_phone",
        _score: 9.5,
        _source: {
          title: "Apple iPhone 16 Pro",
          category: "手机",
          brand: "Apple",
          shop_id: "shop_official",
          price: 7999,
          image_url: "https://img.test/phone.png",
        },
      },
      {
        _id: "sku_case",
        _score: 4.25,
        _source: { title: "适用 iPhone 16 Pro 手机壳", category: "配件", brand: "品胜" },
      },
    ],
  },
};

function captureFetch(body: unknown, captured: Captured[], status = 200): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers: Record<string, string> = {};
    new Headers(init?.headers ?? {}).forEach((value, key) => {
      headers[key] = value;
    });
    captured.push({
      url,
      method: init?.method ?? "GET",
      headers,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

const baseConfig: SearchEngineAdapterConfig = {
  baseUrl: "https://es.test/",
  index: "products",
};

function searchBody(captured: Captured[]): Record<string, unknown> {
  return captured[0]!.body as Record<string, unknown>;
}

function boolOf(captured: Captured[]): Record<string, unknown> {
  const query = searchBody(captured).query as { bool: Record<string, unknown> };
  return query.bool;
}

describe("Elasticsearch / OpenSearch adapter", () => {
  it("authenticates with Basic auth", async () => {
    const captured: Captured[] = [];
    const adapter = createElasticsearchAdapter({
      ...baseConfig,
      auth: { type: "basic", username: "elastic", password: "changeme" },
      fetch: captureFetch(searchResponse, captured),
    });

    await adapter.search({ query: "手机" });

    expect(captured[0]!.headers.authorization).toBe(
      `Basic ${Buffer.from("elastic:changeme").toString("base64")}`,
    );
  });

  it("authenticates with an API key", async () => {
    const captured: Captured[] = [];
    const adapter = createElasticsearchAdapter({
      ...baseConfig,
      auth: { type: "api_key", apiKey: "abc123" },
      fetch: captureFetch(searchResponse, captured),
    });

    await adapter.search({ query: "手机" });

    expect(captured[0]!.headers.authorization).toBe("ApiKey abc123");
  });

  it("builds a multi_match query with pagination", async () => {
    const captured: Captured[] = [];
    const adapter = createElasticsearchAdapter({
      ...baseConfig,
      search_fields: ["title^3", "keywords", "brand"],
      fetch: captureFetch(searchResponse, captured),
    });

    const response = await adapter.search({ query: "手机", top_k: 40, offset: 20 });

    expect(captured[0]!.url).toBe("https://es.test/products/_search");
    expect(captured[0]!.method).toBe("POST");
    expect(searchBody(captured)).toMatchObject({ size: 40, from: 20 });
    const must = boolOf(captured).must as Array<Record<string, unknown>>;
    expect(must[0]).toEqual({
      multi_match: { query: "手机", fields: ["title^3", "keywords", "brand"], type: "best_fields" },
    });
    expect(response.total).toBe(128);
    expect(response.took_ms).toBe(7);
    expect(response.items).toHaveLength(2);
    expect(response.items[0]).toMatchObject({
      item_id: "sku_phone",
      title: "Apple iPhone 16 Pro",
      score: 9.5,
      category: "手机",
      brand: "Apple",
      shop_id: "shop_official",
      price: 7999,
      image_url: "https://img.test/phone.png",
    });
  });

  it("pushes exclude_item_ids down as must_not ids", async () => {
    const captured: Captured[] = [];
    const adapter = createElasticsearchAdapter({
      ...baseConfig,
      fetch: captureFetch(searchResponse, captured),
    });

    await adapter.search({ query: "手机", exclude_item_ids: ["sku_x", "sku_y"] });

    expect(boolOf(captured).must_not).toEqual([{ ids: { values: ["sku_x", "sku_y"] } }]);
  });

  it("omits must_not when nothing is excluded", async () => {
    const captured: Captured[] = [];
    const adapter = createElasticsearchAdapter({
      ...baseConfig,
      fetch: captureFetch(searchResponse, captured),
    });

    await adapter.search({ query: "手机" });

    expect(boolOf(captured).must_not).toBeUndefined();
  });

  it("expands expanded queries into multiple should clauses and dedupes merged hits", async () => {
    const captured: Captured[] = [];
    const deduped = {
      took: 3,
      hits: {
        total: { value: 3, relation: "eq" },
        hits: [
          { _id: "sku_phone", _score: 6.1, _source: { title: "iPhone 16 Pro", category: "手机" } },
          { _id: "sku_case", _score: 8.2, _source: { title: "手机壳", category: "配件" } },
          { _id: "sku_phone", _score: 9.4, _source: { title: "iPhone 16 Pro", category: "手机" } },
        ],
      },
    };
    const adapter = createElasticsearchAdapter({
      ...baseConfig,
      fetch: captureFetch(deduped, captured),
    });

    const response = await adapter.search({
      query: "iphone16pro",
      extra: { expanded_queries: ["iphone 16 pro", "苹果 16 pro"] },
    });

    const bool = boolOf(captured);
    expect(bool.must).toBeUndefined();
    expect(bool.should).toEqual([
      { multi_match: { query: "iphone16pro", fields: expect.any(Array), type: "best_fields" } },
      { multi_match: { query: "iphone 16 pro", fields: expect.any(Array), type: "best_fields" } },
      { multi_match: { query: "苹果 16 pro", fields: expect.any(Array), type: "best_fields" } },
    ]);
    expect(bool.minimum_should_match).toBe(1);
    expect(response.items.map((item) => item.item_id)).toEqual(["sku_phone", "sku_case"]);
    expect(response.items[0]!.score).toBe(9.4);
  });

  it("lowers the category filter into a terms filter", async () => {
    const captured: Captured[] = [];
    const adapter = createElasticsearchAdapter({
      ...baseConfig,
      fetch: captureFetch(searchResponse, captured),
    });

    await adapter.search({ query: "手机", filters: { category: ["手机", "数码"] } });

    expect(boolOf(captured).filter).toEqual([{ terms: { "category.keyword": ["手机", "数码"] } }]);
  });

  it("fetches metadata through _mget", async () => {
    const captured: Captured[] = [];
    const adapter = createElasticsearchAdapter({
      ...baseConfig,
      fetch: captureFetch(
        {
          docs: [
            { _id: "sku_a", found: true, _source: { title: "A", category: "手机" } },
            { _id: "sku_missing", found: false },
            { _id: "sku_b", found: true, _source: { title: "B" } },
          ],
        },
        captured,
      ),
    });

    const items = await adapter.fetchByIds!(["sku_a", "sku_missing", "sku_b"]);

    expect(captured[0]!.url).toBe("https://es.test/products/_mget");
    expect(captured[0]!.body).toEqual({ ids: ["sku_a", "sku_missing", "sku_b"] });
    expect(items.map((item) => item.item_id)).toEqual(["sku_a", "sku_b"]);
    expect(items[0]).toMatchObject({ title: "A", score: 0, category: "手机" });
  });

  it("declares every push-down capability", () => {
    const adapter = createElasticsearchAdapter(baseConfig);
    expect(adapter.capabilities).toMatchObject({
      fetchByIds: true,
      exclude_item_ids: true,
      synonym_expansion: true,
      category_filter: true,
    });
    expect(typeof adapter.fetchByIds).toBe("function");
  });

  it("exposes the same DSL through the OpenSearch factory", async () => {
    const captured: Captured[] = [];
    const adapter = createOpenSearchAdapter({
      ...baseConfig,
      baseUrl: "https://opensearch.test",
      fetch: captureFetch(searchResponse, captured),
    });

    const response = await adapter.search({ query: "手机", top_k: 5 });

    expect(captured[0]!.url).toBe("https://opensearch.test/products/_search");
    expect(searchBody(captured)).toMatchObject({ size: 5 });
    expect(response.items).toHaveLength(2);
    await expect(adapter.healthCheck!()).resolves.toMatchObject({ healthy: true });
  });

  it("maps a 5xx response to a structured http_error", async () => {
    const adapter = createElasticsearchAdapter({
      ...baseConfig,
      fetch: captureFetch("cluster unavailable", [], 503),
    });

    const error = await adapter.search({ query: "手机" }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(AdapterError);
    expect((error as AdapterError).code).toBe("http_error");
    expect((error as AdapterError).status).toBe(503);
  });

  it("rejects an invalid configuration at construction time", () => {
    expect(() =>
      createElasticsearchAdapter({ baseUrl: "", index: "" } as SearchEngineAdapterConfig),
    ).toThrowError(AdapterError);
  });
});
