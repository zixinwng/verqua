import { describe, expect, it } from "vitest";
import { filterUserContextForRankingEndpoint } from "../src/personalization/context-filter.js";

describe("filterUserContextForRankingEndpoint", () => {
  const ctx = {
    user_id: "raw-id",
    user_id_hash: "h".repeat(64),
    session_id: "s_1",
    device: "mobile",
    locale: "zh-CN",
    cohort: "active",
    extra: { arbitrary: "x" },
    profile: {
      source: "request_inline" as const,
      preferred_brands: [{ key: "Asics", weight: 1 }],
      preferred_categories: [{ key: "running_shoes", weight: 0.8 }],
      price_band: { min: 400, max: 800, median: 600 },
      tags: ["run"],
    },
    realtime_events: [{ event: "click", item_id: "i1" }],
  };

  it("strips profile, realtime_events and extra when personalization not supported", () => {
    const filtered = filterUserContextForRankingEndpoint(ctx, { supports_personalization: false });
    expect(filtered).toMatchObject({
      user_id: "raw-id",
      user_id_hash: ctx.user_id_hash,
      session_id: "s_1",
      device: "mobile",
      locale: "zh-CN",
      cohort: "active",
    });
    expect(filtered).not.toHaveProperty("profile");
    expect(filtered).not.toHaveProperty("realtime_events");
    expect(filtered).not.toHaveProperty("extra");
  });

  it("keeps only whitelisted profile keys plus source when whitelist non-empty", () => {
    const filtered = filterUserContextForRankingEndpoint(ctx, {
      supports_personalization: true,
      profile_fields: ["preferred_brands"],
    });
    expect(filtered?.profile).toEqual({
      source: "request_inline",
      preferred_brands: [{ key: "Asics", weight: 1 }],
    });
    expect(filtered?.realtime_events).toEqual(ctx.realtime_events);
  });

  it("passes full profile when supports_personalization true with empty whitelist and handles undefined ctx", () => {
    const full = filterUserContextForRankingEndpoint(ctx, { supports_personalization: true, profile_fields: [] });
    expect(full?.profile).toEqual(ctx.profile);
    expect(filterUserContextForRankingEndpoint(undefined, { supports_personalization: false })).toBeUndefined();
  });
});
