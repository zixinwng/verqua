import { afterEach, describe, expect, it } from "vitest";
import { createEvalTestEnv } from "./helpers.js";
import { importProjectQueries, listProjectQueries } from "../src/queries.js";
import { drawQuerySetSample, previewQuerySetSampling } from "../src/sampling.js";

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
  if (cleanup) {
    await cleanup();
    cleanup = null;
  }
});

describe("deterministic query set sampling", () => {
  it("draws reproducible random, stratified (auto & manual), and PPS samples", async () => {
    const env = await createEvalTestEnv();
    cleanup = env.close;
    const rows = Array.from({ length: 20 }, (_, idx) => ({
      query: `query_${String(idx + 1).padStart(2, "0")}`,
      category: idx < 12 ? "audio" : "keyboard",
      query_type: idx % 2 === 0 ? "product" : "brand",
      daily_pv: idx === 19 ? null : (20 - idx) * 100,
    }));
    await importProjectQueries(env.db, env.tenantId, env.projectId, { queries: rows });
    const lib = await listProjectQueries(env.db, env.tenantId, env.projectId, {});
    expect(lib.total).toBe(20);

    // Random deterministic sampling
    const r1 = await drawQuerySetSample(env.db, env.tenantId, env.projectId, {
      method: "random",
      size: 5,
      seed: 42,
      filters: { category: "audio" },
    });
    const r2 = await drawQuerySetSample(env.db, env.tenantId, env.projectId, {
      method: "random",
      size: 5,
      seed: 42,
      filters: { category: "audio" },
    });
    expect(r1.stats.frameSize).toBe(12);
    expect(r1.sampled).toHaveLength(5);
    expect(r1.sampled.map((s) => s.query)).toEqual(r2.sampled.map((s) => s.query));
    expect(r1.sampled[0]!.inclusion_prob).toBeCloseTo(5 / 12, 5);

    // Stratified auto_quantile
    const preview = await previewQuerySetSampling(env.db, env.tenantId, env.projectId, {
      method: "stratified",
      seed: 7,
      strata: { mode: "auto_quantile", quota: { head: 2, mid: 2, tail: 2 } },
    });
    expect(preview.estimated_size).toBe(6);
    expect(preview.stats.excludedNullFrequency).toBe(1);
    const autoDraw = await drawQuerySetSample(env.db, env.tenantId, env.projectId, {
      method: "stratified",
      seed: 7,
      strata: { mode: "auto_quantile", quota: { head: 2, mid: 2, tail: 2 } },
    });
    expect(autoDraw.sampled).toHaveLength(6);
    expect(autoDraw.sampled.filter((s) => s.stratum === "head")).toHaveLength(2);

    // Quota overflow rejected
    await expect(
      drawQuerySetSample(env.db, env.tenantId, env.projectId, {
        method: "stratified",
        seed: 7,
        strata: { mode: "auto_quantile", quota: { head: 99 } },
      }),
    ).rejects.toMatchObject({ code: "quota_exceeds_population" });

    // Stratified manual boundaries
    const manualDraw = await drawQuerySetSample(env.db, env.tenantId, env.projectId, {
      method: "stratified",
      seed: 9,
      strata: {
        mode: "manual",
        boundaries: [
          { key: "high", min_freq: 1500 },
          { key: "low", min_freq: 0 },
        ],
        quota: { high: 2, low: 2 },
      },
    });
    expect(manualDraw.sampled).toHaveLength(4);

    // PPS excludes null PV
    const pps = await drawQuerySetSample(env.db, env.tenantId, env.projectId, {
      method: "pps",
      size: 4,
      seed: 123,
    });
    expect(pps.stats.excludedNullFrequency).toBe(1);
    expect(pps.sampled).toHaveLength(4);
    expect(pps.sampled.every((s) => (s.daily_pv ?? 0) > 0)).toBe(true);
  });

  it("clamps oversized stratified quotas and returns empty frame gracefully in preview mode", async () => {
    const env = await createEvalTestEnv();
    cleanup = env.close;
    await importProjectQueries(env.db, env.tenantId, env.projectId, {
      queries: [
        { query: "single_a", category: "rare", daily_pv: 500 },
        { query: "single_b", category: "rare", daily_pv: 100 },
      ],
    });

    // Preview clamps quota to actual stratum population instead of throwing 400
    const clampedPreview = await previewQuerySetSampling(env.db, env.tenantId, env.projectId, {
      method: "stratified",
      seed: 42,
      filters: { category: "rare" },
      strata: { mode: "auto_quantile", quota: { head: 2, mid: 2, tail: 2 } },
    });
    expect(clampedPreview.stats.frameSize).toBe(2);
    expect(clampedPreview.estimated_size).toBe(2);
    expect(clampedPreview.stats.strata.find((s) => s.key === "head")).toMatchObject({
      population: 1,
      quota: 1,
    });
    expect(clampedPreview.normalized_spec.strata?.quota?.head).toBe(1);

    // Draw still rejects quota_exceeds_population
    await expect(
      drawQuerySetSample(env.db, env.tenantId, env.projectId, {
        method: "stratified",
        seed: 42,
        filters: { category: "rare" },
        strata: { mode: "auto_quantile", quota: { head: 2, mid: 2, tail: 2 } },
      }),
    ).rejects.toMatchObject({ code: "quota_exceeds_population" });

    // Empty filter frame returns 0-size preview instead of throwing 400
    const emptyPreview = await previewQuerySetSampling(env.db, env.tenantId, env.projectId, {
      method: "stratified",
      seed: 42,
      filters: { category: "nonexistent" },
      strata: { mode: "auto_quantile", quota: { head: 2, mid: 2, tail: 2 } },
    });
    expect(emptyPreview.stats.frameSize).toBe(0);
    expect(emptyPreview.estimated_size).toBe(0);
    expect(emptyPreview.stats.strata).toEqual([]);

    // Draw still rejects empty_frame
    await expect(
      drawQuerySetSample(env.db, env.tenantId, env.projectId, {
        method: "stratified",
        seed: 42,
        filters: { category: "nonexistent" },
        strata: { mode: "auto_quantile", quota: { head: 2, mid: 2, tail: 2 } },
      }),
    ).rejects.toMatchObject({ code: "empty_frame" });

    // PPS with no positive PV returns 0-size preview instead of throwing 400
    await importProjectQueries(env.db, env.tenantId, env.projectId, {
      queries: [{ query: "no_pv", category: "zero_pv", daily_pv: null }],
    });
    const ppsEmptyPreview = await previewQuerySetSampling(env.db, env.tenantId, env.projectId, {
      method: "pps",
      size: 5,
      seed: 1,
      filters: { category: "zero_pv" },
    });
    expect(ppsEmptyPreview.stats.frameSize).toBe(1);
    expect(ppsEmptyPreview.stats.excludedNullFrequency).toBe(1);
    expect(ppsEmptyPreview.estimated_size).toBe(0);
    await expect(
      drawQuerySetSample(env.db, env.tenantId, env.projectId, {
        method: "pps",
        size: 5,
        seed: 1,
        filters: { category: "zero_pv" },
      }),
    ).rejects.toMatchObject({ code: "empty_frame" });

    // Empty quotas object in preview mode auto-populates default per-stratum quota
    const defaultQuotaPreview = await previewQuerySetSampling(env.db, env.tenantId, env.projectId, {
      method: "stratified",
      seed: 42,
      strata: { mode: "auto_quantile", quota: {} },
    });
    expect(defaultQuotaPreview.stats.frameSize).toBe(3);
    expect(defaultQuotaPreview.estimated_size).toBeGreaterThan(0);

    // Multi-select category and query_type filters
    await importProjectQueries(env.db, env.tenantId, env.projectId, {
      queries: [
        { query: "cat_b_1", category: "cat_b", query_type: "brand", daily_pv: 300 },
        { query: "cat_c_1", category: "cat_c", query_type: "head", daily_pv: 400 },
        { query: "cat_d_1", category: "cat_d", query_type: "tail", daily_pv: 200 },
      ],
    });
    const multiFilterPreview = await previewQuerySetSampling(env.db, env.tenantId, env.projectId, {
      method: "stratified",
      seed: 42,
      filters: { category: ["cat_b", "cat_c"], query_type: ["brand", "head"] },
      strata: { mode: "auto_quantile", quota: {} },
    });
    expect(multiFilterPreview.stats.frameSize).toBe(2);
    expect(multiFilterPreview.estimated_size).toBe(2);
    const multiFilterDraw = await drawQuerySetSample(env.db, env.tenantId, env.projectId, {
      method: "random",
      size: 5,
      seed: 7,
      filters: { category: ["rare", "cat_b"] },
    });
    expect(multiFilterDraw.stats.frameSize).toBe(3);
  });
});
