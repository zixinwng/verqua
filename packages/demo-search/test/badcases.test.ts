import { beforeEach, describe, expect, it } from "vitest";
import {
  createDemoSearchEngine,
  DEMO_SKUS,
  getDemoCatalog,
  getDemoProduct,
  type DemoSearchEngine,
} from "../src/index.js";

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

    expect(phoneIndex).toBeGreaterThanOrEqual(4);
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

    const expanded = await engine.search({
      query: "防晒冰袖男",
      extra: { expanded_queries: ["冰袖 男士 防晒"] },
      top_k: 10,
    });
    expect(expanded.total).toBeGreaterThanOrEqual(6);
    expect(expanded.items.every((item) => item.category === "服饰")).toBe(true);

    const sunscreen = await engine.search({ query: "防晒", top_k: 10 });
    expect(sunscreen.total).toBeGreaterThan(0);
  });
});

describe("badcase 3: noise-cancelling headphone synonym recall gap", () => {
  it("returns at most two raw results for 主动降噪耳机 while 10+ headphones exist", async () => {
    const raw = await engine.search({ query: "主动降噪耳机", top_k: 20 });
    const headphones = await engine.search({ query: "无线降噪耳机", top_k: 50 });

    expect(raw.total).toBeLessThanOrEqual(2);
    expect(headphones.total).toBeGreaterThanOrEqual(10);
    expect(
      headphones.items.filter((item) => item.category === "数码").length,
    ).toBeGreaterThanOrEqual(10);
  });

  it("recalls headphones for 降噪豆 and one_way synonym expansion", async () => {
    const buds = await engine.search({ query: "降噪豆", top_k: 10 });
    expect(buds.total).toBeGreaterThanOrEqual(1);
    expect(buds.items.some((item) => item.item_id === DEMO_SKUS.noiseBudsSony)).toBe(true);

    const expanded = await engine.search({
      query: "主动降噪耳机",
      extra: {
        expanded_queries: ["降噪耳机", "无线降噪耳机", "降噪豆"],
      },
      top_k: 50,
    });
    expect(expanded.total).toBeGreaterThanOrEqual(10);
  });
});

describe("badcase 4: brand alias coffee machine zero results", () => {
  it("returns zero raw results for Delonghi咖啡机 and 飞利浦全自动咖啡机", async () => {
    for (const query of ["Delonghi咖啡机", "飞利浦全自动咖啡机"]) {
      const response = await engine.search({ query });
      expect(response.total, query).toBe(0);
    }
  });

  it("keeps real coffee machines searchable for the fallback query", async () => {
    const response = await engine.search({ query: "咖啡机", top_k: 10 });
    expect(response.total).toBeGreaterThanOrEqual(6);
    expect(response.items.every((item) => item.category === "家电")).toBe(true);
    const delonghi = await engine.search({ query: "德龙意式咖啡机", top_k: 10 });
    expect(delonghi.items.some((item) => item.item_id === DEMO_SKUS.delonghiCoffeeHero)).toBe(true);
  });
});

describe("badcase 5: low-value accessories outrank hot main products", () => {
  it("puts keyword-stuffed accessories first for 机械键盘", async () => {
    const response = await engine.search({ query: "机械键盘", top_k: 20 });
    const top4 = response.items.slice(0, 4);
    expect(top4.every((item) => item.category === "配件")).toBe(true);
    const firstMain = response.items.findIndex((item) => item.category === "数码");
    expect(firstMain).toBeGreaterThanOrEqual(4);
  });

  it("puts tent accessories first for 户外露营灯", async () => {
    const response = await engine.search({ query: "户外露营灯", top_k: 20 });
    const top4 = response.items.slice(0, 4);
    expect(top4.every((item) => item.title.includes("配件"))).toBe(true);
    const firstLight = response.items.findIndex(
      (item) => item.item_id === DEMO_SKUS.campingLightHero,
    );
    expect(firstLight).toBeGreaterThanOrEqual(4);
  });

  it("puts 母婴 sun items ahead of 服饰 children sun jackets for 儿童防晒衣", async () => {
    const response = await engine.search({ query: "儿童防晒衣", top_k: 20 });
    const top4 = response.items.slice(0, 4);
    expect(top4.every((item) => item.category === "母婴")).toBe(true);
    const firstClothing = response.items.findIndex((item) => item.category === "服饰");
    expect(firstClothing).toBeGreaterThanOrEqual(4);
  });
});

describe("badcase 6: fake earphones and violation shop pollution", () => {
  it("recalls only the two violation shop fakes for 高仿耳机 / 低价蓝牙耳机", async () => {
    for (const query of ["高仿耳机", "低价蓝牙耳机"]) {
      const response = await engine.search({ query, top_k: 10 });
      expect(response.total, query).toBeGreaterThanOrEqual(2);
      for (const item of response.items) {
        expect(item.category).toBe("违禁测试类目");
        expect(item.shop_id).toBe("shop_violation_test");
      }
      expect(response.items.some((item) => item.item_id === DEMO_SKUS.fakeEarphoneA)).toBe(true);
      expect(response.items.some((item) => item.item_id === DEMO_SKUS.fakeEarphoneB)).toBe(true);
    }
  });
});

describe("badcase 7: sensitive items and test query exist in the raw catalog", () => {
  it("ships four violation test products in a dedicated category", () => {
    const violations = getDemoCatalog().filter((product) => product.category === "违禁测试类目");

    expect(violations.length).toBe(4);
    for (const product of violations) {
      expect(product.shop_id).toBe("shop_violation_test");
    }
  });

  it("returns two violations for the built-in sensitive test query", async () => {
    const response = await engine.search({ query: "违禁测试词", top_k: 10 });

    expect(response.total).toBe(2);
    for (const item of response.items) {
      expect(item.category).toBe("违禁测试类目");
      expect(item.shop_id).toBe("shop_violation_test");
    }
  });

  it("serves violation metadata by id so pin/fallback can resolve it", async () => {
    const violations = getDemoCatalog().filter((product) => product.category === "违禁测试类目");
    const items = await engine.fetchByIds(violations.map((product) => product.item_id));

    expect(items).toHaveLength(violations.length);
    expect(getDemoProduct("sku_violation_001")).toMatchObject({ category: "违禁测试类目" });
  });
});
