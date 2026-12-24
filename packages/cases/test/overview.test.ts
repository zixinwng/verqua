import { beforeEach, describe, expect, it } from "vitest";
import type { MetricsReader, QueryMetricsItem, QueryMetricsInput } from "@verqua/shared";
import type { PlatformDatabase } from "@verqua/platform";
import { CasesService, createCasesRoutes, getCasesOverview } from "../src/index.js";
import {
  PROJECT_ID,
  TENANT_ID,
  TEST_SESSION_SECRET,
  ownerToken,
  setupCasesDb,
} from "./helpers.js";

function metricsReader(
  known: Record<string, { pv: number; clicks: number; conversions?: number; zero?: number }>,
): MetricsReader & { calls: QueryMetricsInput[] } {
  const calls: QueryMetricsInput[] = [];
  return {
    calls,
    async getQueryMetrics(input) {
      calls.push(input);
      const items: QueryMetricsItem[] = (input.queryHashes ?? []).map((hash) => {
        const value = known[hash];
        if (!value) {
          return {
            query_hash: hash,
            query: null,
            granularity: input.granularity,
            known: false,
            buckets: [],
            provenance: { sources: [], updated_at: null },
          };
        }
        const pv = value.pv;
        const clicks = value.clicks;
        const conversions = value.conversions ?? 0;
        const zero = value.zero ?? 0;
        return {
          query_hash: hash,
          query: null,
          granularity: input.granularity,
          known: true,
          buckets: [
            {
              bucket_start: "2026-12-23T00:00:00.000Z",
              pv,
              zero_result_count: zero,
              clicks,
              conversions,
              ctr: pv > 0 ? clicks / pv : 0,
              cvr: pv > 0 ? conversions / pv : 0,
              zero_result_rate: pv > 0 ? zero / pv : 0,
              source: "embedded",
              updated_at: "2026-12-24T10:00:00.000Z",
            },
          ],
          provenance: { sources: ["embedded"], updated_at: "2026-12-24T10:00:00.000Z" },
        };
      });
      return { items };
    },
  };
}

interface SeedCluster {
  id: string;
  status: string;
  bucket: string;
  pv: number;
  count: number;
  title?: string;
}

interface SeedCase {
  id: string;
  clusterId: string;
  query: string;
  hash: string;
  severity: string;
  status?: string;
  pv?: number;
}

async function seedRows(
  db: PlatformDatabase,
  clusters: SeedCluster[],
  cases: SeedCase[],
): Promise<void> {
  const at = "2026-12-24T00:00:00.000Z";
  for (const cluster of clusters) {
    await db.run(
      `INSERT INTO case_clusters (
         id, tenant_id, project_id, cluster_key, title, status, signal_bucket,
         root_cause_category, root_cause_summary, confidence, recommendation,
         affected_pv, case_count, centroid_embedding_json, assignee_id,
         linked_ruleset_version, linked_experiment_id, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, NULL, NULL, NULL, NULL, ?, ?)`,
      [
        cluster.id,
        TENANT_ID,
        PROJECT_ID,
        `ck_${cluster.id}`,
        cluster.title ?? cluster.id,
        cluster.status,
        cluster.bucket,
        cluster.pv,
        cluster.count,
        at,
        at,
      ],
    );
  }
  for (const row of cases) {
    await db.run(
      `INSERT INTO case_items (
         id, tenant_id, project_id, query, query_hash, title, description, source, status,
         severity, signal_type, affected_pv, occurrence_count, recurrence_count,
         symptom_tags_json, reasons_json, snapshot_items_json, metadata_json, batch_id,
         cluster_id, source_round_id, experiment_id, variant_key,
         linked_ruleset_version, linked_experiment_id, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, NULL, NULL, 'manual', ?, ?, 'zero_result', ?, 1, 0,
         NULL, NULL, NULL, NULL, NULL, ?, NULL, NULL, NULL, NULL, NULL, ?, ?)`,
      [
        row.id,
        TENANT_ID,
        PROJECT_ID,
        row.query,
        row.hash,
        row.status ?? "new",
        row.severity,
        row.pv ?? 10,
        row.clusterId,
        at,
        at,
      ],
    );
  }
}

describe("cases overview aggregation and live metrics", () => {
  let db: PlatformDatabase;

  beforeEach(async () => {
    db = await setupCasesDb();
  });

  it("aggregates KPIs, type distribution, status progress and live/stored PV", async () => {
    await seedRows(
      db,
      [
        { id: "clu_open", status: "open", bucket: "zero_result", pv: 500, count: 2, title: "零结果簇" },
        { id: "clu_attr", status: "attributed", bucket: "low_relevance", pv: 300, count: 1 },
        { id: "clu_verified", status: "verified", bucket: "low_relevance", pv: 200, count: 1 },
        { id: "clu_closed", status: "closed", bucket: "low_ctr", pv: 100, count: 1 },
      ],
      [
        { id: "cas_1", clusterId: "clu_open", query: "降噪耳机", hash: "h1", severity: "low" },
        { id: "cas_2", clusterId: "clu_open", query: "主动降噪耳机", hash: "h2", severity: "critical" },
        { id: "cas_3", clusterId: "clu_attr", query: "机械键盘", hash: "h3", severity: "high" },
        { id: "cas_4", clusterId: "clu_verified", query: "防晒衣", hash: "h4", severity: "medium" },
        { id: "cas_5", clusterId: "clu_closed", query: "旧查询", hash: "h5", severity: "low", status: "closed" },
      ],
    );
    const reader = metricsReader({
      h1: { pv: 10, clicks: 2 },
      h3: { pv: 30, clicks: 0 },
      h4: { pv: 20, clicks: 1 },
    });
    const service = new CasesService({
      db,
      llmClient: undefined,
      now: () => new Date("2026-12-24T12:00:00.000Z"),
    });
    const overview = await getCasesOverview(service.runtime, TENANT_ID, PROJECT_ID, {
      days: 7,
      metricsReader: reader,
    });
    expect(overview.window).toEqual({
      from: "2026-12-18T00:00:00.000Z",
      to: "2026-12-25T00:00:00.000Z",
      days: 7,
      granularity: "day",
    });
    expect(overview.kpis).toMatchObject({
      active_clusters: 3,
      total_clusters: 4,
      active_badcases: 4,
      total_badcases: 5,
      clustered_badcases: 5,
      average_cases_per_cluster: 1.25,
      active_pv: 60,
      resolved_clusters: 2,
      resolution_rate: 0.5,
      live_metrics_clusters: 3,
      live_metrics_coverage: 1,
    });
    expect(overview.type_distribution).toHaveLength(2);
    expect(overview.type_distribution[0]).toMatchObject({
      signal_bucket: "zero_result",
      cluster_count: 1,
      badcase_count: 2,
      pv: 10,
      severity: "critical",
    });
    expect(overview.type_distribution[0]!.cluster_share).toBeCloseTo(1 / 3);
    expect(overview.type_distribution[0]!.pv_share).toBeCloseTo(10 / 60);
    expect(overview.type_distribution[1]).toMatchObject({
      signal_bucket: "low_relevance",
      cluster_count: 2,
      badcase_count: 2,
      pv: 50,
      severity: "high",
    });
    expect(overview.type_distribution[1]!.cluster_share).toBeCloseTo(2 / 3);
    expect(overview.type_distribution[1]!.pv_share).toBeCloseTo(50 / 60);
    expect(
      overview.status_progress.map((stage) => ({
        status: stage.status,
        count: stage.cluster_count,
        pv: stage.pv,
      })),
    ).toEqual([
      { status: "open", count: 1, pv: 10 },
      { status: "attributed", count: 1, pv: 30 },
      { status: "fixing", count: 0, pv: 0 },
      { status: "verified", count: 1, pv: 20 },
      { status: "closed", count: 1, pv: 100 },
    ]);
    expect(overview.top_clusters.map((cluster) => cluster.cluster_id)).toEqual([
      "clu_attr",
      "clu_verified",
      "clu_open",
    ]);
    const openTop = overview.top_clusters.find((cluster) => cluster.cluster_id === "clu_open")!;
    expect(openTop).toMatchObject({
      pv: 10,
      pv_source: "live",
      severity: "critical",
      stored_affected_pv: 500,
      case_count: 2,
      metrics: {
        known: true,
        coverage: 0.5,
        pv: 10,
        clicks: 2,
        ctr: 0.2,
        sources: ["embedded"],
      },
    });
    expect(openTop.pv_share).toBeCloseTo(10 / 60);
    expect(openTop.representative_queries).toHaveLength(2);
    expect(reader.calls).toHaveLength(1);
    expect(reader.calls[0]).toMatchObject({
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      granularity: "day",
      from: "2026-12-18T00:00:00.000Z",
      to: "2026-12-25T00:00:00.000Z",
    });

    const wideWindow = await getCasesOverview(service.runtime, TENANT_ID, PROJECT_ID, {
      days: 30,
      metricsReader: reader,
    });
    expect(wideWindow.window).toMatchObject({
      from: "2026-11-25T00:00:00.000Z",
      to: "2026-12-25T00:00:00.000Z",
      days: 30,
    });
  });

  it("falls back to stored affected_pv with explicit pv_source when metrics are unknown", async () => {
    await seedRows(
      db,
      [{ id: "clu_1", status: "open", bucket: "low_relevance", pv: 420, count: 1 }],
      [{ id: "cas_1", clusterId: "clu_1", query: "蓝牙耳机", hash: "h1", severity: "high" }],
    );
    const service = new CasesService({ db });
    const noReader = await getCasesOverview(service.runtime, TENANT_ID, PROJECT_ID);
    expect(noReader.kpis).toMatchObject({
      active_pv: 420,
      live_metrics_clusters: 0,
      live_metrics_coverage: 0,
    });
    expect(noReader.top_clusters[0]).toMatchObject({
      pv: 420,
      pv_source: "stored",
      stored_affected_pv: 420,
      severity: "high",
      metrics: { known: false, coverage: 0, pv: null },
    });

    const unknownReader = metricsReader({});
    const missing = await getCasesOverview(service.runtime, TENANT_ID, PROJECT_ID, {
      metricsReader: unknownReader,
    });
    expect(missing.top_clusters[0]).toMatchObject({
      pv: 420,
      pv_source: "stored",
      metrics: { known: false },
    });
  });

  it("exposes the overview route with project scoping and days validation", async () => {
    await seedRows(
      db,
      [{ id: "clu_1", status: "open", bucket: "zero_result", pv: 100, count: 1 }],
      [{ id: "cas_1", clusterId: "clu_1", query: "蓝牙耳机", hash: "h1", severity: "medium" }],
    );
    const service = new CasesService({ db });
    const app = createCasesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      service,
      metricsReader: metricsReader({ h1: { pv: 5, clicks: 1 } }),
    });
    const token = ownerToken();
    const response = await app.request(
      `/overview?project_id=${PROJECT_ID}&days=14`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      window: { days: number };
      kpis: { active_clusters: number; active_pv: number };
      top_clusters: Array<{ pv_source: string; pv: number }>;
    };
    expect(body.window.days).toBe(14);
    expect(body.kpis).toMatchObject({ active_clusters: 1, active_pv: 5 });
    expect(body.top_clusters[0]).toMatchObject({ pv_source: "live", pv: 5 });

    const invalidDays = await app.request(
      `/overview?project_id=${PROJECT_ID}&days=0`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(invalidDays.status).toBe(422);

    const missingProject = await app.request(
      "/overview?project_id=missing-project",
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(missingProject.status).toBe(404);
  });
});
