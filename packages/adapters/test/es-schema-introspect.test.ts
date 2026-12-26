import { describe, expect, it } from "vitest";
import {
  applyReadTransform,
  applyWriteTransform,
  compileConditionToEsClause,
  createElasticsearchAdapter,
  dryRunSearchEngine,
  introspectSearchEngine,
} from "../src/index.js";

function mockFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return handler(url, init);
  }) as typeof fetch;
}

describe("REQ-01: Connector field schema transforms, introspection & dry-run", () => {
  it("applies bidirectional transforms: scale cent<->yuan, array_index, split, value_map", () => {
    expect(applyReadTransform(1999, { scale: 0.01 })).toBe(19.99);
    expect(applyWriteTransform(19.99, { scale: 0.01 })).toBe(1999);

    expect(applyReadTransform(["https://a/1.png", "https://a/2.png"], { array_index: 0 })).toBe(
      "https://a/1.png",
    );
    expect(applyReadTransform("电子/手机", { split: "/" })).toEqual(["电子", "手机"]);
    expect(applyReadTransform("1", { value_map: { "1": true, "0": false } })).toBe(true);
    expect(applyWriteTransform(true, { value_map: { "1": true, "0": false } })).toBe(1);
  });

  it("compiles nested field conditions and reverse-scales range filters", () => {
    const schema = [
      {
        logical_name: "price",
        source_path: "price_info.sale_cent",
        query_field: "price_info.sale_cent",
        es_type: "number" as const,
        filterable: true,
        transform: { scale: 0.01 },
      },
      {
        logical_name: "color",
        source_path: "attrs.color",
        query_field: "attrs.color.keyword",
        es_type: "nested" as const,
        nested_path: "attrs",
        filterable: true,
      },
    ];

    expect(
      compileConditionToEsClause({ field: "price", op: "range", gte: 100, lte: 500 }, schema),
    ).toEqual({
      range: { "price_info.sale_cent": { gte: 10000, lte: 50000 } },
    });

    expect(
      compileConditionToEsClause({ field: "color", op: "in", values: ["黑色"] }, schema),
    ).toEqual({
      nested: {
        path: "attrs",
        query: { terms: { "attrs.color.keyword": ["黑色"] } },
      },
    });
  });

  it("introspects ES _mapping + _search samples and derives .keyword & cent-to-yuan hints", async () => {
    const fetch = mockFetch((url) => {
      if (url.endsWith("/products/_mapping")) {
        return new Response(
          JSON.stringify({
            products: {
              mappings: {
                properties: {
                  sku_id: { type: "keyword" },
                  goods_name: { type: "text", fields: { keyword: { type: "keyword" } } },
                  brand: { type: "text", fields: { keyword: { type: "keyword" } } },
                  cate_name: { type: "text", fields: { keyword: { type: "keyword" } } },
                  price_cent: { type: "long" },
                  sales_30d: { type: "integer" },
                  attrs: {
                    type: "nested",
                    properties: {
                      color: { type: "keyword" },
                    },
                  },
                },
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/products/_search")) {
        return new Response(
          JSON.stringify({
            hits: {
              hits: [
                {
                  _source: {
                    sku_id: "SKU-1",
                    goods_name: "Apple iPhone 16 Pro",
                    brand: "Apple",
                    cate_name: "手机",
                    price_cent: 799900,
                    sales_30d: 1200,
                  },
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    });

    const result = await introspectSearchEngine({
      flavor: "elasticsearch",
      baseUrl: "https://es.test",
      index: "products",
      fetch,
    });

    const byName = new Map(result.recommended_schema.map((f) => [f.logical_name, f]));
    expect(byName.get("item_id")?.source_path).toBe("sku_id");
    expect(byName.get("title")?.source_path).toBe("goods_name");
    expect(byName.get("brand")).toMatchObject({
      source_path: "brand",
      query_field: "brand.keyword",
      es_type: "keyword",
    });
    expect(byName.get("price")).toMatchObject({
      source_path: "price_cent",
      transform: { scale: 0.01 },
      hint: "scale_cent_to_yuan",
    });
    expect(byName.get("attrs_color")?.nested_path).toBe("attrs");
    expect(byName.get("sales_30d")?.feature_eligible).toBe(true);
  });

  it("maps custom fields into item.attributes and supports dryRunSearchEngine", async () => {
    const fetch = mockFetch(() =>
      new Response(
        JSON.stringify({
          took: 4,
          hits: {
            total: { value: 1 },
            hits: [
              {
                _id: "doc_1",
                _score: 5.5,
                _source: {
                  sku_id: "SKU-1",
                  goods_name: "iPhone 16 Pro",
                  price_info: { sale_cent: 799900 },
                  sales_30d: 880,
                },
              },
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const schema = [
      { logical_name: "item_id", source_path: "sku_id", query_field: "sku_id", es_type: "keyword" as const },
      { logical_name: "title", source_path: "goods_name", es_type: "text" as const, searchable: true, search_weight: 3 },
      {
        logical_name: "price",
        source_path: "price_info.sale_cent",
        query_field: "price_info.sale_cent",
        es_type: "number" as const,
        transform: { scale: 0.01 },
      },
      { logical_name: "sales_30d", source_path: "sales_30d", query_field: "sales_30d", es_type: "number" as const, feature_eligible: true },
    ];

    const dry = await dryRunSearchEngine(
      "elasticsearch",
      { baseUrl: "https://es.test", index: "products", schema, fetch },
      { query: "iphone", top_k: 5 },
    );
    expect(dry.dsl).toBeDefined();
    expect(dry.raw_hits).toHaveLength(1);
    expect(dry.mapped_items[0]).toMatchObject({
      item_id: "SKU-1",
      title: "iPhone 16 Pro",
      price: 7999,
      attributes: { sales_30d: 880 },
    });

    const adapter = createElasticsearchAdapter({
      baseUrl: "https://es.test",
      index: "products",
      schema,
      fetch,
    });
    const res = await adapter.search({ query: "iphone" });
    expect(res.items[0]?.price).toBe(7999);
    expect(res.items[0]?.attributes?.sales_30d).toBe(880);
  });
});
