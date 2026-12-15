import { beforeEach, describe, expect, it } from "vitest";
import { createDemoSearchEngine, getDemoCatalog, type DemoSearchEngine } from "../src/index.js";

let engine: DemoSearchEngine;

beforeEach(() => {
  engine = createDemoSearchEngine();
});

const ACCESSORY_CATEGORIES = new Set(["配件"]);

describe("badcase 1: missing synonym for iphone16pro", () => {
  it("ranks accessory phone cases in the raw top 3", async () => {
    const response = await engine.search({ query: "iphone16pro", top_k: 10 });

    expect(response.total).toBeGreaterThanOrEqual(3);
    const top3 = response.items.slice(0, 3);
    for (const item of top3) {
      expect(ACCESSORY_CATEGORIES.has(item.category ?? "")).toBe(true);
      expect(item.title).toContain("手机壳");
    }
  });

  it("still recalls the phone body below the accessories", async () => {
    const response = await engine.search({ query: "iphone16pro", top_k: 50 });
    const phoneIndex = response.items.findIndex((item) => item.category === "手机");

    expect(phoneIndex).toBeGreaterThanOrEqual(3);
  });

  it("never expands the raw engine query by itself", async () => {
    const raw = await engine.search({ query: "iphone16pro", top_k: 20 });
    const expanded = await engine.search({
      query: "iphone 16 pro",
      top_k: 20,
    });

    expect(expanded.items[0]!.category).toBe("手机");
    expect(raw.items[0]!.category).toBe("配件");
  });
});

describe("badcase 2: zero results for an unmapped long query", () => {
  it("returns nothing for 防晒冰袖男", async () => {
    const response = await engine.search({ query: "防晒冰袖男" });

    expect(response.total).toBe(0);
    expect(response.items).toEqual([]);
  });

  it("keeps the rewritten tokens searchable", async () => {
    for (const query of ["冰袖", "冰袖 男士 防晒"]) {
      const response = await engine.search({ query, top_k: 10 });
      expect(response.total, query).toBeGreaterThan(0);
      expect(response.items[0]!.category, query).toBe("服饰");
    }

    const sunscreen = await engine.search({ query: "防晒", top_k: 10 });
    expect(sunscreen.total).toBeGreaterThan(0);
  });
});

describe("badcase 3: sensitive items and test query exist in the raw catalog", () => {
  it("ships at least two violation test products in a dedicated category", () => {
    const violations = getDemoCatalog().filter((product) => product.category === "违禁测试类目");

    expect(violations.length).toBeGreaterThanOrEqual(2);
    for (const product of violations) {
      expect(product.shop_id).toBe("shop_violation_test");
    }
  });

  it("returns violations for the built-in sensitive test query", async () => {
    const response = await engine.search({ query: "违禁测试词", top_k: 10 });

    expect(response.total).toBeGreaterThanOrEqual(2);
    for (const item of response.items) {
      expect(item.category).toBe("违禁测试类目");
    }
  });

  it("serves violation metadata by id so pin/fallback can resolve it", async () => {
    const violations = getDemoCatalog().filter((product) => product.category === "违禁测试类目");
    const items = await engine.fetchByIds(violations.map((product) => product.item_id));

    expect(items).toHaveLength(violations.length);
  });
});
