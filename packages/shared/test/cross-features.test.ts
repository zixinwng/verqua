import { describe, expect, it } from "vitest";
import { computeUserItemCrossFeatures } from "../src/personalization.js";

describe("computeUserItemCrossFeatures", () => {
  it("computes brand/category normalized weights and zero-deviation price zscore", () => {
    const profile = {
      source: "request_inline" as const,
      preferred_brands: [{ key: "Asics", weight: 1 }],
      preferred_categories: [{ key: "running_shoes", weight: 0.8 }],
      price_band: { min: 400, max: 800, median: 600 },
      tags: [],
    };
    const res = computeUserItemCrossFeatures(profile, {
      brand: "asics",
      category: "running_shoes",
      price: 600,
    });
    expect(res).toEqual({
      brand_match_score: 1,
      category_match_score: 0.8,
      price_zscore_to_user: 0,
    });
  });

  it("uses preference weight directly, deviates price zscore and returns null when profile missing", () => {
    const profile = {
      source: "request_inline" as const,
      preferred_brands: [
        { key: "Asics", weight: 0.8 },
        { key: "Nike", weight: 0.4 },
      ],
      preferred_categories: [],
      price_band: { median: 600, p25: 500, p75: 700 },
      tags: [],
    };
    const res = computeUserItemCrossFeatures(profile, { brand: "Nike", price: 669 });
    expect(res.brand_match_score).toBe(0.4);
    expect(res.category_match_score).toBe(0);
    // scale = 200 / 1.349 ≈ 148.26, (669 - 600) / 148.26 ≈ 0.465
    expect(res.price_zscore_to_user).toBeCloseTo(0.465, 2);

    expect(computeUserItemCrossFeatures(null, { brand: "Asics", price: 100 })).toEqual({
      brand_match_score: 0,
      category_match_score: 0,
      price_zscore_to_user: null,
    });
  });
});
