import { beforeEach, describe, expect, it } from "vitest";
import type { MetricsReader, QueryMetricsItem } from "@verqua/shared";
import { DomainEventBus, type PlatformDatabase } from "@verqua/platform";
import { CasesService, createCasesRoutes } from "../src/index.js";
import {
  PROJECT_ID,
  TENANT_ID,
  TEST_SESSION_SECRET,
  ownerToken,
  postJson,
  setupCasesDb,
} from "./helpers.js";

function bucket(input: {
  pv: number;
  clicks?: number;
  zero?: number;
  rewrite?: number;
  source?: string;
  bucket_start?: string;
}): QueryMetricsItem["buckets"][number] {
  const clicks = input.clicks ?? 0;
  const zero = input.zero ?? 0;
  const rewrite = input.rewrite ?? 0;
  const pv = input.pv;
  return {
    bucket_start: input.bucket_start ?? "2026-12-23T00:00:00.000Z",
    pv,
    zero_result_count: zero,
    clicks,
    conversions: 0,
    ctr: pv > 0 ? clicks / pv : 0,
    cvr: 0,
    zero_result_rate: pv > 0 ? zero / pv : 0,
    rewrite_count: rewrite,
    rewrite_rate: pv > 0 ? rewrite / pv : 0,
    source: input.source ?? "embedded",
    updated_at: "2026-12-23T12:00:00.000Z",
  };
}

function item(
  query: string | null,
  hash: string,
  buckets: QueryMetricsItem["buckets"],
  known = true,
): QueryMetricsItem {
  return {
    query_hash: hash,
    query,
    granularity: "day",
    known,
    buckets: known ? buckets : [],
    provenance: { sources: known ? ["embedded"] : [], updated_at: known ? "2026-12-23T12:00:00.000Z" : null },
  };
}

const readerItems: QueryMetricsItem[] = [
  item("零结果词", "a".repeat(64), [bucket({ pv: 1000, clicks: 10, zero: 400 })]),
  item("低点击词", "b".repeat(64), [bucket({ pv: 500, clicks: 5, zero: 0 })]),
  item("高改写词", "c".repeat(64), [bucket({ pv: 500, clicks: 100, zero: 0, rewrite: 150 })]),
  item("正常词", "d".repeat(64), [bucket({ pv: 1000, clicks: 85, zero: 0 })]),
  item("低流量词", "e".repeat(64), [bucket({ pv: 50, clicks: 0, zero: 30 })]),
  item(null, "f".repeat(64), [bucket({ pv: 500, clicks: 10, zero: 300 })]),
  item("未知词", "0".repeat(64), [], false),
];

function makeReader(calls: Array<Record<string, unknown>> = []): MetricsReader {
  return {
    async getQueryMetrics(input) {
      calls.push(input as unknown as Record<string, unknown>);
      return { items: readerItems };
    },
  };
}

describe("telemetry anomaly badcase scan", () => {
  let db: PlatformDatabase;
  let service: CasesService;

  beforeEach(async () => {
    db = await setupCasesDb();
    service = new CasesService({ db, eventBus: new DomainEventBus({ db }) });
  });

  it("detects zero-result, low-CTR and high-rewrite anomalies with thresholds and known:false handling", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const dry = await service.scanTelemetry(
      TENANT_ID,
      { project_id: PROJECT_ID, days: 7, dry_run: true },
      { type: "user", id: "u1", userId: "u1" },
      { metricsReader: makeReader(calls) },
    );
    expect(calls[0]).toMatchObject({
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      granularity: "day",
    });
    expect(dry.dry_run).toBe(true);
    expect(dry.scan).toMatchObject({
      scanned: 7,
      known: 6,
      unknown: 1,
      skipped_no_query: 1,
      eligible: 3,
    });
    expect(dry.skipped_unknown).toBe(1);
    expect(dry.candidates.map((candidate) => candidate.query)).toEqual([
      "零结果词",
      "低点击词",
      "高改写词",
    ]);
    const zero = dry.candidates.find((candidate) => candidate.query === "零结果词")!;
    expect(zero.signal_type).toBe("zero_result");
    expect(zero.severity).toBe("high");
    expect(zero.anomaly_flags.map((flag) => flag.code)).toEqual([
      "zero_result_rate",
      "low_ctr_ratio",
    ]);
    const lowCtr = dry.candidates.find((candidate) => candidate.query === "低点击词")!;
    expect(lowCtr.signal_type).toBe("low_ctr");
    expect(lowCtr.severity).toBe("medium");
    const rewrite = dry.candidates.find((candidate) => candidate.query === "高改写词")!;
    expect(rewrite.signal_type).toBe("low_relevance");
    expect(rewrite.anomaly_flags).toEqual([
      { code: "high_rewrite_rate", value: 0.3, threshold: 0.2 },
    ]);
    expect((await db.get<{ count: number }>("SELECT COUNT(*) AS count FROM case_items"))?.count).toBe(0);

    const result = await service.scanTelemetry(
      TENANT_ID,
      { project_id: PROJECT_ID, days: 7 },
      { type: "user", id: "u1", userId: "u1" },
      { metricsReader: makeReader() },
    );
    expect(result.ingested).toBe(3);
    expect(result.skipped_unknown).toBe(1);
    expect(result.cluster_ids.length).toBeGreaterThan(0);
    const rows = await db.all<{
      query: string;
      source: string;
      signal_type: string;
      severity: string;
      affected_pv: number;
      metadata_json: string;
    }>(
      "SELECT query, source, signal_type, severity, affected_pv, metadata_json FROM case_items ORDER BY query",
    );
    expect(rows).toHaveLength(3);
    const storedZero = rows.find((row) => row.query === "零结果词")!;
    expect(storedZero).toMatchObject({
      source: "online_signal",
      signal_type: "zero_result",
      severity: "high",
      affected_pv: 1000,
    });
    const metadata = JSON.parse(storedZero.metadata_json) as {
      telemetry_scan: boolean;
      scan_key: string;
      scan: { baseline_ctr: number; sources: string[]; metrics: { pv: number } };
      anomaly_flags: Array<{ code: string }>;
    };
    expect(metadata.telemetry_scan).toBe(true);
    expect(metadata.scan_key).toBe(result.scan_key);
    expect(metadata.scan.metrics.pv).toBe(1000);
    expect(metadata.scan.sources).toEqual(["embedded"]);
    expect(metadata.anomaly_flags.map((flag) => flag.code)).toContain("zero_result_rate");
  });

  it("deduplicates the same scan and validates input parameters", async () => {
    const first = await service.scanTelemetry(
      TENANT_ID,
      { project_id: PROJECT_ID },
      { type: "user", id: "u1", userId: "u1" },
      { metricsReader: makeReader() },
    );
    expect(first.ingested).toBe(3);
    const pvBefore = await db.get<{ pv: number }>(
      "SELECT SUM(affected_pv) AS pv FROM case_items WHERE query = ?",
      ["零结果词"],
    );
    const second = await service.scanTelemetry(
      TENANT_ID,
      { project_id: PROJECT_ID },
      { type: "user", id: "u1", userId: "u1" },
      { metricsReader: makeReader() },
    );
    expect(second.ingested).toBe(0);
    expect(second.deduplicated).toBe(0);
    expect(second.skipped_duplicates).toBe(3);
    expect(second.scan_key).toBe(first.scan_key);
    expect(
      (await db.get<{ pv: number }>("SELECT SUM(affected_pv) AS pv FROM case_items WHERE query = ?", [
        "零结果词",
      ]))?.pv,
    ).toBe(pvBefore?.pv);

    await expect(
      service.scanTelemetry(TENANT_ID, { days: 0 }, undefined, { metricsReader: makeReader() }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      service.scanTelemetry(
        TENANT_ID,
        { thresholds: { zero_result_rate: 1.5 } },
        undefined,
        { metricsReader: makeReader() },
      ),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      service.scanTelemetry(
        TENANT_ID,
        { thresholds: { high_rewrite_rate: -0.1 } },
        undefined,
        { metricsReader: makeReader() },
      ),
    ).rejects.toMatchObject({ status: 422 });
  });

  it("reports unavailable metrics explicitly and exposes the authenticated route", async () => {
    const noReader = await service.scanTelemetry(TENANT_ID, { project_id: PROJECT_ID });
    expect(noReader.scan).toMatchObject({ scanned: 0, reason: "no_metrics_reader" });
    expect(noReader.candidates).toEqual([]);

    const failing: MetricsReader = {
      async getQueryMetrics() {
        throw new Error("boom");
      },
    };
    const failed = await service.scanTelemetry(
      TENANT_ID,
      { project_id: PROJECT_ID },
      undefined,
      { metricsReader: failing },
    );
    expect(failed.scan.reason).toBe("metrics_unavailable");

    const app = createCasesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      service,
      metricsReader: makeReader(),
    });
    const response = await app.request(
      "/scan/telemetry",
      postJson({ project_id: PROJECT_ID, threshold: { zero_result_rate: 0.3 } }, ownerToken()),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { dry_run: boolean; ingested: number };
    expect(body.dry_run).toBe(false);
    expect(body.ingested).toBe(3);

    const invalid = await app.request(
      "/scan/telemetry",
      postJson({ days: 100 }, ownerToken()),
    );
    expect(invalid.status).toBe(422);

    const unauthorized = await app.request("/scan/telemetry", postJson({}));
    expect(unauthorized.status).toBe(401);
  });
});
