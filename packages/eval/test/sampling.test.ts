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
});
