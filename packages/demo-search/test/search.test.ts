import { beforeEach, describe, expect, it } from "vitest";
import {
  createDemoSearchEngine,
  getDemoCatalog,
  type DemoSearchEngine,
} from "../src/index.js";

let engine: DemoSearchEngine;

beforeEach(() => {
  engine = createDemoSearchEngine();
});

describe("demo search engine", () => {
  it("returns relevant products for a keyword query", async () => {
    const response = await engine.search({ query: "手机壳", top_k: 5 });

    expect(response.total).toBeGreaterThan(0);
    expect(response.items.length).toBeLessThanOrEqual(5);
    for (const item of response.items) {
      expect(item.category).toBe("配件");
      expect(item.title).toContain("手机壳");
    }
  });

  it("honours top_k and offset pagination", async () => {
    const first = await engine.search({ query: "手机", top_k: 5, offset: 0 });
    const second = await engine.search({ query: "手机", top_k: 5, offset: 2 });

    expect(first.total).toBe(second.total);
    expect(first.items.map((item) => item.item_id).slice(2)).toEqual(
      second.items.map((item) => item.item_id).slice(0, 3),
    );
  });

  it("filters by category", async () => {
    const response = await engine.search({ query: "防晒", filters: { category: ["美妆"] }, top_k: 20 });

    expect(response.items.length).toBeGreaterThan(0);
    for (const item of response.items) {
      expect(item.category).toBe("美妆");
      expect(item.title).toContain("防晒");
    }
  });

  it("returns zero results for an empty query", async () => {
    await expect(engine.search({ query: "   " })).resolves.toEqual({
      total: 0,
      took_ms: 0,
      items: [],
    });
  });

  it("returns exactly the same ordering on repeated calls", async () => {
    const first = await engine.search({ query: "手机壳", top_k: 20 });
    const second = await engine.search({ query: "手机壳", top_k: 20 });

    expect(second.items.map((item) => item.item_id)).toEqual(first.items.map((item) => item.item_id));
    expect(second.total).toBe(first.total);
  });

  it("fetches metadata by id in request order and ignores unknown ids", async () => {
    const catalog = getDemoCatalog();
    const ids = [catalog[5]!.item_id, "sku_missing", catalog[1]!.item_id];

    const items = await engine.fetchByIds(ids);

    expect(items.map((item) => item.item_id)).toEqual([ids[0], ids[2]]);
    expect(items[0]).toMatchObject({ title: catalog[5]!.title, score: 0, category: catalog[5]!.category });
  });

  it("reports catalog statistics", () => {
    const stats = engine.stats();

    expect(stats.catalog_version).toBe("demo-v2");
    expect(stats.total).toBe(getDemoCatalog().length);
    expect(stats.categories.find((entry) => entry.category === "手机")).toBeDefined();
  });
});
