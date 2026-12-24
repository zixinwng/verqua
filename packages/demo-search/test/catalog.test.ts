import { beforeEach, describe, expect, it } from "vitest";
import {
  createDemoSearchEngine,
  DEMO_CATALOG_VERSION,
  DEMO_SKUS,
  getDemoCatalog,
  getDemoProduct,
  type DemoSearchEngine,
} from "../src/index.js";

const EXPECTED_CATEGORY_COUNTS: Record<string, number> = {
  手机: 24,
  配件: 72,
  服饰: 64,
  美妆: 48,
  数码: 42,
  家电: 32,
  户外: 26,
  家居: 24,
  运动: 20,
  食品: 16,
  母婴: 14,
  箱包: 10,
  违禁测试类目: 4,
};

let engine: DemoSearchEngine;

beforeEach(() => {
  engine = createDemoSearchEngine();
});

describe("demo catalog v2", () => {
  it("ships 396 realistic products across the 13 target categories", () => {
    const catalog = getDemoCatalog();
    expect(catalog).toHaveLength(396);
    expect(DEMO_CATALOG_VERSION).toBe("demo-v2");
    const counts: Record<string, number> = {};
    for (const product of catalog) {
      counts[product.category] = (counts[product.category] ?? 0) + 1;
    }
    expect(counts).toEqual(EXPECTED_CATEGORY_COUNTS);
  });

  it("exposes a fixed catalog version", () => {
    expect(DEMO_CATALOG_VERSION).toMatch(/^demo-v\d+$/u);
  });

  it("keeps item ids unique", () => {
    const ids = getDemoCatalog().map((product) => product.item_id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("fills every standard field and structured shop metadata", () => {
    for (const product of getDemoCatalog()) {
      expect(product.item_id).toMatch(/^sku_[a-z0-9_]+$/u);
      expect(product.title.length).toBeGreaterThan(0);
      expect(product.category.length).toBeGreaterThan(0);
      expect(product.brand.length).toBeGreaterThan(0);
      expect(product.shop_id.length).toBeGreaterThan(0);
      expect(product.price).toBeGreaterThan(0);
      expect(product.image_url.startsWith("https://")).toBe(true);
      expect(product.attributes).toBeTypeOf("object");
      expect(product.attributes.shop_name).toBeTruthy();
      expect(["official_flagship", "third_party"]).toContain(product.attributes.shop_type);
      expect(Array.isArray(product.keywords)).toBe(true);
    }
  });

  it("distinguishes official flagship, third-party and violation test shops", () => {
    const shopTypes = new Set(getDemoCatalog().map((product) => product.attributes.shop_type));
    expect(shopTypes).toEqual(new Set(["official_flagship", "third_party"]));
    expect(getDemoCatalog().some((product) => product.shop_id === "shop_violation_test")).toBe(true);
    expect(getDemoCatalog().some((product) => product.shop_id === "shop_sports_specialty")).toBe(true);
  });

  it("recalls real products for representative shop queries", async () => {
    for (const query of [
      "苹果官方旗舰店",
      "索尼旗舰店",
      "德龙官方店",
      "蕉下防晒旗舰店",
      "官方旗舰店",
      "运动鞋专营店",
    ]) {
      const response = await engine.search({ query, top_k: 20 });
      expect(response.total, query).toBeGreaterThan(0);
    }
    const apple = await engine.search({ query: "苹果官方旗舰店", top_k: 20 });
    expect(apple.items[0]?.attributes.shop_type).toBe("official_flagship");
    const specialty = await engine.search({ query: "运动鞋专营店", top_k: 20 });
    expect(specialty.items.every((item) => item.shop_id === "shop_sports_specialty")).toBe(true);
  });

  it("exports featured SKU constants that resolve to catalog products", () => {
    for (const [name, id] of Object.entries(DEMO_SKUS)) {
      expect(getDemoProduct(id), name).toBeDefined();
    }
    expect(getDemoProduct(DEMO_SKUS.phone16Pro)?.title).toContain("iPhone 16 Pro");
    expect(getDemoProduct(DEMO_SKUS.noiseHeadphoneHero)?.title).toContain("无线降噪耳机");
    expect(getDemoProduct(DEMO_SKUS.campingLightHero)?.title).toContain("户外露营灯");
    expect(getDemoProduct(DEMO_SKUS.delonghiCoffeeHero)?.title).toContain("咖啡机");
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
