import { describe, expect, it } from "vitest";
import { DEMO_CATALOG_VERSION, getDemoCatalog } from "../src/index.js";

const REQUIRED_CATEGORIES = ["手机", "配件", "服饰", "美妆"];

describe("demo catalog", () => {
  it("ships at least 200 realistic products across the required categories", () => {
    const catalog = getDemoCatalog();

    expect(catalog.length).toBeGreaterThanOrEqual(200);
    const categories = new Set(catalog.map((product) => product.category));
    for (const category of REQUIRED_CATEGORIES) {
      expect(categories).toContain(category);
    }
  });

  it("exposes a fixed catalog version", () => {
    expect(DEMO_CATALOG_VERSION).toMatch(/^demo-v\d+$/u);
  });

  it("keeps item ids unique", () => {
    const ids = getDemoCatalog().map((product) => product.item_id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("fills every standard field", () => {
    for (const product of getDemoCatalog()) {
      expect(product.item_id).toMatch(/^sku_[a-z0-9_]+$/u);
      expect(product.title.length).toBeGreaterThan(0);
      expect(product.category.length).toBeGreaterThan(0);
      expect(product.brand.length).toBeGreaterThan(0);
      expect(product.shop_id.length).toBeGreaterThan(0);
      expect(product.price).toBeGreaterThan(0);
      expect(product.image_url.startsWith("https://")).toBe(true);
      expect(product.attributes).toBeTypeOf("object");
      expect(Array.isArray(product.keywords)).toBe(true);
    }
  });

  it("is deterministic and stable across loads", () => {
    const first = getDemoCatalog();
    const second = getDemoCatalog();

    expect(second).toBe(first);
    expect(second.map((product) => product.item_id)).toEqual(first.map((product) => product.item_id));
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });

  it("is immutable so no caller can mutate the shared catalog", () => {
    const catalog = getDemoCatalog();
    expect(Object.isFrozen(catalog)).toBe(true);
    expect(Object.isFrozen(catalog[0])).toBe(true);
  });
});
