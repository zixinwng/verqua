import { describe, expect, it } from "vitest";
import { AdapterError, createRestJsonAdapter, type RestJsonAdapterConfig } from "../src/index.js";

interface CapturedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function captureFetch(response: unknown, captured: CapturedRequest[], status = 200): typeof fetch {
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
    return new Response(JSON.stringify(response), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

const searchPayload = {
  data: {
    hits: [
      {
        product: {
          id: "sku_1",
          name: "Apple iPhone 16 Pro",
          score_value: 12.5,
          cat: "手机",
          brand: { name: "Apple" },
          shop: { id: "shop_official" },
          price: 7999,
          image: "https://img.test/1.png",
          attrs: { storage: "256G" },
        },
      },
      { product: { id: "sku_2", name: "华为 Mate 60", cat: "手机", brand: { name: "华为" } } },
    ],
    total: 128,
  },
};

const mappedConfig: RestJsonAdapterConfig = {
  request: {
    method: "POST",
    url: "https://search.test/v1/search",
    headers: { Authorization: "Bearer unit-token", "X-Client": "searchlab" },
    body: {
      keyword: "$.query",
      size: "$.top_k",
      from: "$.offset",
      filters: "$.filters",
      scope: "catalog",
    },
  },
  response: {
    items_path: "data.hits",
    total_path: "data.total",
    fields: {
      item_id: "product.id",
      title: "product.name",
      score: "product.score_value",
      category: "product.cat",
      brand: "product.brand.name",
      shop_id: "product.shop.id",
      price: "product.price",
      image_url: "product.image",
      attributes: "product.attrs",
    },
  },
};

describe("rest_json request mapping", () => {
  it("maps request fields onto JSON body paths and keeps literal values", async () => {
    const captured: CapturedRequest[] = [];
    const adapter = createRestJsonAdapter({
      ...mappedConfig,
      fetch: captureFetch(searchPayload, captured),
    });

    const response = await adapter.search({
      query: "iPhone 16 Pro",
      top_k: 20,
      offset: 40,
      filters: { category: ["手机"] },
    });

    expect(captured).toHaveLength(1);
    expect(captured[0]!.url).toBe("https://search.test/v1/search");
    expect(captured[0]!.method).toBe("POST");
    expect(captured[0]!.headers.authorization).toBe("Bearer unit-token");
    expect(captured[0]!.headers["x-client"]).toBe("searchlab");
    expect(captured[0]!.headers["content-type"]).toBe("application/json");
    expect(captured[0]!.body).toEqual({
      keyword: "iPhone 16 Pro",
      size: 20,
      from: 40,
      filters: { category: ["手机"] },
      scope: "catalog",
    });
    expect(response.total).toBe(128);
    expect(response.items).toHaveLength(2);
  });

  it("defaults top_k and offset when the caller omits them", async () => {
    const captured: CapturedRequest[] = [];
    const adapter = createRestJsonAdapter({
      ...mappedConfig,
      fetch: captureFetch(searchPayload, captured),
    });

    await adapter.search({ query: "手机" });

    expect(captured[0]!.body).toMatchObject({ size: 20, from: 0 });
  });

  it("supports GET query parameter mapping and URL placeholders", async () => {
    const captured: CapturedRequest[] = [];
    const adapter = createRestJsonAdapter({
      request: {
        method: "GET",
        url: "https://search.test/v1/search?q={query}",
        query: { limit: "$.top_k", start: "$.offset", locale: "$.user_context.locale" },
        body: { ignored: "$.query" },
      },
      response: {
        items_path: "hits",
        fields: { item_id: "id" },
      },
      fetch: captureFetch({ hits: [{ id: "sku_9" }] }, captured),
    });

    const response = await adapter.search({
      query: "手机 壳",
      top_k: 5,
      user_context: { locale: "zh-CN" },
    });

    expect(captured[0]!.method).toBe("GET");
    expect(captured[0]!.body).toBeUndefined();
    expect(captured[0]!.headers["content-type"]).toBeUndefined();
    const url = new URL(captured[0]!.url);
    expect(url.searchParams.get("q")).toBe("手机 壳");
    expect(url.searchParams.get("limit")).toBe("5");
    expect(url.searchParams.get("start")).toBe("0");
    expect(url.searchParams.get("locale")).toBe("zh-CN");
    expect(response.total).toBe(1);
  });
});

describe("rest_json response mapping", () => {
  it("extracts items and normalizes the standard fields", async () => {
    const captured: CapturedRequest[] = [];
    const adapter = createRestJsonAdapter({
      ...mappedConfig,
      fetch: captureFetch(searchPayload, captured),
    });

    const response = await adapter.search({ query: "手机" });
    const [first, second] = response.items;

    expect(first).toMatchObject({
      item_id: "sku_1",
      title: "Apple iPhone 16 Pro",
      score: 12.5,
      category: "手机",
      brand: "Apple",
      shop_id: "shop_official",
      price: 7999,
      image_url: "https://img.test/1.png",
      attributes: { storage: "256G" },
    });
    expect(first!.raw).toMatchObject({ product: expect.objectContaining({ id: "sku_1" }) });
    expect(second).toMatchObject({ item_id: "sku_2", title: "华为 Mate 60" });
    expect(second!.score).toBe(0);
    expect(response.took_ms).toBeGreaterThanOrEqual(0);
  });

  it("falls back to the item count when total_path is absent", async () => {
    const adapter = createRestJsonAdapter({
      request: { url: "https://search.test/search" },
      response: { items_path: "data.hits", fields: { item_id: "product.id" } },
      fetch: captureFetch(searchPayload, []),
    });

    await expect(adapter.search({ query: "手机" })).resolves.toMatchObject({ total: 2 });
  });

  it("skips rows without a resolvable item_id instead of leaking broken items", async () => {
    const adapter = createRestJsonAdapter({
      request: { url: "https://search.test/search" },
      response: { items_path: "hits", fields: { item_id: "id" } },
      fetch: captureFetch({ hits: [{ id: "sku_1" }, { title: "no id" }] }, []),
    });

    const response = await adapter.search({ query: "手机" });
    expect(response.items.map((item) => item.item_id)).toEqual(["sku_1"]);
  });

  it("rejects a non-array items_path as invalid_response", async () => {
    const adapter = createRestJsonAdapter({
      request: { url: "https://search.test/search" },
      response: { items_path: "data", fields: { item_id: "id" } },
      fetch: captureFetch({ data: { hits: [] } }, []),
    });

    const error = await adapter.search({ query: "手机" }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(AdapterError);
    expect((error as AdapterError).code).toBe("invalid_response");
    expect((error as AdapterError).details).toMatchObject({ items_path: "data" });
  });
});

describe("rest_json config validation", () => {
  function issuesOf(config: unknown): Array<{ path: string; message: string }> {
    try {
      createRestJsonAdapter(config as RestJsonAdapterConfig);
    } catch (error) {
      expect(error).toBeInstanceOf(AdapterError);
      expect((error as AdapterError).code).toBe("config_error");
      return ((error as AdapterError).details as { issues: Array<{ path: string; message: string }> })
        .issues;
    }
    throw new Error("expected createRestJsonAdapter to reject the configuration");
  }

  it("reports the missing items_path at field level", () => {
    const issues = issuesOf({
      request: { url: "https://search.test/search" },
      response: { fields: { item_id: "id" } },
    });

    expect(issues.map((issue) => issue.path)).toContain("response.items_path");
  });

  it("reports the missing item_id mapping at field level", () => {
    const issues = issuesOf({
      request: { url: "https://search.test/search" },
      response: { items_path: "hits" },
    });

    expect(issues.map((issue) => issue.path)).toContain("response.fields.item_id");
  });

  it("reports invalid dot paths", () => {
    const issues = issuesOf({
      request: { url: "https://search.test/search" },
      response: { items_path: "data..hits", fields: { item_id: "id" } },
    });

    expect(issues.map((issue) => issue.path)).toContain("response.items_path");
  });

  it("reports a missing request url", () => {
    const issues = issuesOf({
      request: {},
      response: { items_path: "hits", fields: { item_id: "id" } },
    });

    expect(issues.map((issue) => issue.path)).toContain("request.url");
  });
});
