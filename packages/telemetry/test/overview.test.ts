import { beforeEach, describe, expect, it } from "vitest";
import type { PlatformDatabase } from "@verqua/platform";
import { queryHash } from "@verqua/shared";
import { getProjectMetricsSummary } from "../src/overview.js";
import { createEmbeddedMetricsReader } from "../src/metrics.js";
import { ingestTelemetryEvents } from "../src/ingest.js";
import { TelemetryError } from "../src/errors.js";
import { PROJECT_ID, TENANT_ID, OTHER_PROJECT_ID, setupTelemetryDb } from "./helpers.js";

const NOW = new Date("2026-12-24T12:00:00.000Z");

async function insertRollup(
  db: PlatformDatabase,
  input: {
    projectId?: string;
    query?: string;
    bucket: string;
    source?: string;
    pv: number;
    zero?: number;
    clicks?: number;
    conversions?: number;
    updatedAt?: string;
  },
) {
  const query = input.query ?? "降噪耳机";
  await db.run(
    `INSERT INTO tel_query_metrics_daily (
       id, tenant_id, project_id, env, query_hash, query, bucket_start, source,
       pv, zero_result_count, clicks, conversions, updated_at
     ) VALUES (?, ?, ?, 'production', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      `tqm_${Math.random().toString(36).slice(2)}`,
      TENANT_ID,
      input.projectId ?? PROJECT_ID,
      queryHash(query),
      query,
      input.bucket,
      input.source ?? "embedded",
      input.pv,
      input.zero ?? 0,
      input.clicks ?? 0,
      input.conversions ?? 0,
      input.updatedAt ?? "2026-12-24T12:00:00.000Z",
    ],
  );
}

describe("telemetry project metrics summary", () => {
  let db: PlatformDatabase;

  beforeEach(async () => {
    db = await setupTelemetryDb();
  });

  it("aggregates current and previous UTC windows with deltas and provenance", async () => {
    await insertRollup(db, { bucket: "2026-12-20T00:00:00.000Z", pv: 100, zero: 10, clicks: 20, conversions: 2, updatedAt: "2026-12-20T01:00:00.000Z" });
    await insertRollup(db, { bucket: "2026-12-22T00:00:00.000Z", query: "机械键盘", pv: 50, zero: 5, clicks: 5, conversions: 1, updatedAt: "2026-12-22T02:00:00.000Z" });
    await insertRollup(db, { bucket: "2026-12-12T00:00:00.000Z", pv: 100, zero: 20, clicks: 10, conversions: 1, updatedAt: "2026-12-12T01:00:00.000Z" });
    const summary = await getProjectMetricsSummary(
      { db, now: () => NOW },
      { tenantId: TENANT_ID, projectId: PROJECT_ID },
    );
    expect(summary.window).toMatchObject({ from: "2026-12-18T00:00:00.000Z", to: "2026-12-25T00:00:00.000Z", days: 7 });
    expect(summary.previous_window).toMatchObject({ from: "2026-12-11T00:00:00.000Z", to: "2026-12-18T00:00:00.000Z" });
    expect(summary.known).toBe(true);
    expect(summary.current).toMatchObject({
      known: true,
      pv: 150,
      zero_results: 15,
      clicks: 25,
      conversions: 3,
      latency_known: false,
      p95_latency_ms: null,
    });
    expect(summary.current.ctr).toBeCloseTo(25 / 150);
    expect(summary.current.cvr).toBeCloseTo(3 / 150);
    expect(summary.current.zero_result_rate).toBeCloseTo(15 / 150);
    expect(summary.previous?.pv).toBe(100);
    expect(summary.deltas.pv).toEqual({ absolute: 50, percent: 0.5 });
    expect(summary.deltas.zero_result_rate.absolute).toBeLessThan(0);
    expect(summary.sources).toContain("embedded");
    expect(summary.updated_at).toBe("2026-12-22T02:00:00.000Z");
  });

  it("picks the best source per query hash to avoid double counting", async () => {
    await insertRollup(db, { bucket: "2026-12-22T00:00:00.000Z", source: "embedded", pv: 100, clicks: 10 });
    await insertRollup(db, { bucket: "2026-12-22T00:00:00.000Z", source: "pull:src1", pv: 40, clicks: 20 });
    const summary = await getProjectMetricsSummary(
      { db, now: () => NOW },
      { tenantId: TENANT_ID, projectId: PROJECT_ID },
    );
    expect(summary.current.pv).toBe(100);
    expect(summary.current.clicks).toBe(10);
    expect(summary.sources).toEqual(["embedded"]);
  });

  it("returns known false without fabricating zeros when telemetry is absent", async () => {
    const summary = await getProjectMetricsSummary(
      { db, now: () => NOW },
      { tenantId: TENANT_ID, projectId: PROJECT_ID },
    );
    expect(summary.known).toBe(false);
    expect(summary.metrics_known).toBe(false);
    expect(summary.current).toMatchObject({
      known: false,
      pv: null,
      ctr: null,
      cvr: null,
      zero_result_rate: null,
      p95_latency_ms: null,
    });
    expect(summary.reason).toBe("no_data");
  });

  it("computes P95 latency from latency-bearing events and marks latency_known", async () => {
    await insertRollup(db, { bucket: "2026-12-22T00:00:00.000Z", pv: 10 });
    const latencies = [100, 120, 130, 140, 150, 160, 170, 180, 190, 500];
    await ingestTelemetryEvents(
      { db, now: () => NOW },
      {
        tenantId: TENANT_ID,
        projectId: PROJECT_ID,
        body: {
          events: latencies.map((latency, index) => ({
            event_id: `lat_${index}`,
            event_name: "search",
            occurred_at: "2026-12-22T10:00:00.000Z",
            unit_id: `u_${index}`,
            query: "降噪耳机",
            result_count: 5,
            latency_ms: latency,
          })),
        },
      },
    );
    const summary = await getProjectMetricsSummary(
      { db, now: () => NOW },
      { tenantId: TENANT_ID, projectId: PROJECT_ID },
    );
    expect(summary.latency_known).toBe(true);
    expect(summary.current.latency_known).toBe(true);
    expect(summary.current.latency_samples).toBe(10);
    expect(summary.current.p95_latency_ms).toBe(500);
  });

  it("rejects invalid latency values and scopes results by tenant/project", async () => {
    const invalid = await ingestTelemetryEvents(
      { db, now: () => NOW },
      {
        tenantId: TENANT_ID,
        projectId: PROJECT_ID,
        body: {
          events: [
            {
              event_id: "bad_lat",
              event_name: "search",
              occurred_at: "2026-12-22T10:00:00.000Z",
              unit_id: "u1",
              latency_ms: -1,
            },
          ],
        },
      },
    );
    expect(invalid.invalid).toBe(1);
    await insertRollup(db, { bucket: "2026-12-22T00:00:00.000Z", pv: 20 });
    const other = await getProjectMetricsSummary(
      { db, now: () => NOW },
      { tenantId: TENANT_ID, projectId: OTHER_PROJECT_ID },
    );
    expect(other.known).toBe(false);
    await expect(
      getProjectMetricsSummary(
        { db, now: () => NOW },
        { tenantId: TENANT_ID, projectId: PROJECT_ID, days: 0 },
      ),
    ).rejects.toBeInstanceOf(TelemetryError);
  });

  it("is implemented by the embedded MetricsReader", async () => {
    await insertRollup(db, { bucket: "2026-12-22T00:00:00.000Z", pv: 20 });
    const reader = createEmbeddedMetricsReader({ db, now: () => NOW });
    expect(typeof reader.getProjectMetricsSummary).toBe("function");
    const summary = await reader.getProjectMetricsSummary!({
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
    });
    expect(summary.current.pv).toBe(20);
  });
});
