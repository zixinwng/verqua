import { describe, expect, it } from "vitest";
import { sha256Hex } from "../src/hash.js";
import {
  DEFAULT_PERSONALIZATION_CONFIG,
  PERSONALIZATION_PRESETS,
  computeUserIdHash,
  mergeUserProfiles,
  resolveUserIdHash,
  sanitizeUserProfile,
} from "../src/personalization.js";
import type { UserContext } from "../src/types.js";

describe("personalization shared contracts", () => {
  it("exports default config and three business presets with expected blend weights", () => {
    expect(DEFAULT_PERSONALIZATION_CONFIG.mode).toBe("off");
    expect(DEFAULT_PERSONALIZATION_CONFIG.blend_weight).toBe(0.3);
    expect(DEFAULT_PERSONALIZATION_CONFIG.min_base_score_ratio).toBe(0.55);
    expect(DEFAULT_PERSONALIZATION_CONFIG.max_rank_boost).toBe(10);
    expect(DEFAULT_PERSONALIZATION_CONFIG.exact_intent_guard).toBe(true);
    expect(DEFAULT_PERSONALIZATION_CONFIG.exact_intent_factor).toBe(0.25);
    expect(PERSONALIZATION_PRESETS.conservative.blend_weight).toBe(0.2);
    expect(PERSONALIZATION_PRESETS.balanced.blend_weight).toBe(0.35);
    expect(PERSONALIZATION_PRESETS.exploratory.blend_weight).toBe(0.5);
  });

  it("computeUserIdHash is sha256 of raw id and idempotent for 64-char hex hashes", () => {
    const raw = "user-13800001111@example.com";
    const digest = sha256Hex(raw);
    expect(computeUserIdHash(raw)).toBe(digest);
    expect(computeUserIdHash(digest)).toBe(digest);
    expect(computeUserIdHash(digest.toUpperCase())).toBe(digest);
    expect(computeUserIdHash("")).not.toBe("");
  });

  it("resolveUserIdHash prefers user_id_hash and hashes user_id fallback", () => {
    const ctx: UserContext = { user_id: "alice", device: "mobile" };
    expect(resolveUserIdHash(ctx)).toBe(sha256Hex("alice"));
    expect(resolveUserIdHash({ user_id_hash: sha256Hex("bob").toUpperCase(), user_id: "alice" })).toBe(
      sha256Hex("bob"),
    );
    expect(resolveUserIdHash(undefined)).toBeNull();
  });

  it("sanitizeUserProfile clamps weights, dedupes keys and strips PII custom fields", () => {
    const profile = sanitizeUserProfile({
      source: "request_inline",
      preferred_brands: [
        { key: "Nike", weight: 1.5 },
        { key: "Nike", weight: 0.4 },
        { key: "Asics", weight: -2 },
        { key: "", weight: 0.5 },
      ],
      preferred_categories: [{ key: "running_shoes", weight: 0.85 }],
      price_band: { min: 400, max: 900, median: 620, p25: 480, p75: 780 },
      tags: ["marathon", "", 123],
      interaction_count: 12.4,
      cohort: "warm",
      custom_features: {
        vip_level: 3,
        phone: "13800138000",
        email: "alice@example.com",
        full_name: "Alice Wang",
        user_id: "alice",
      },
    });
    expect(profile).not.toBeNull();
    expect(profile!.preferred_brands).toEqual([
      { key: "Nike", weight: 1 },
      { key: "Asics", weight: 0 },
    ]);
    expect(profile!.price_band).toEqual({
      min: 400,
      max: 900,
      median: 620,
      p25: 480,
      p75: 780,
    });
    expect(profile!.tags).toEqual(["marathon"]);
    expect(profile!.interaction_count).toBe(12);
    expect(profile!.custom_features).toEqual({ vip_level: 3 });
    expect(JSON.stringify(profile)).not.toContain("13800138000");
    expect(sanitizeUserProfile("not-an-object")).toBeNull();
  });

  it("mergeUserProfiles merges weights by inline priority or replaces them by override mode", () => {
    const base = sanitizeUserProfile({
      preferred_brands: [{ key: "Nike", weight: 0.8 }],
      preferred_categories: [{ key: "shoes", weight: 0.6 }],
      price_band: { min: 300, max: 800, median: 500 },
      tags: ["sport"],
    })!;
    const inline = sanitizeUserProfile({
      source: "request_inline",
      preferred_brands: [{ key: "Asics", weight: 0.7 }],
      tags: ["runner"],
    })!;
    const merged = mergeUserProfiles(base, inline, "merge");
    expect(merged.preferred_brands.map((b) => b.key).sort()).toEqual(["Asics", "Nike"]);
    expect(merged.preferred_categories).toEqual([{ key: "shoes", weight: 0.6 }]);
    expect(merged.price_band?.median).toBe(500);
    expect(merged.tags).toEqual(expect.arrayContaining(["sport", "runner"]));
    expect(merged.source).toBe("request_inline");

    const overridden = mergeUserProfiles(base, inline, "override");
    expect(overridden.preferred_brands).toEqual([{ key: "Asics", weight: 0.7 }]);
    expect(overridden.price_band).toBeUndefined();
  });
});
