import { beforeEach, describe, expect, it } from "vitest";
import type { MetricsReader, QueryMetricsItem } from "@verqua/shared";
import { DomainEventBus, type PlatformDatabase } from "@verqua/platform";
import {
  CasesService,
  createCasesRoutes,
  type CaseAutoDiagnoser,
  type ClusterVerificationLinkResolver,
} from "../src/index.js";
import {
  PROJECT_ID,
  TENANT_ID,
  TEST_SESSION_SECRET,
  ownerToken,
  postJson,
  setupCasesDb,
} from "./helpers.js";

const owner = { type: "user" as const, id: "u1", userId: "u1" };

function metricsItem(pv: number, clicks: number, zero: number, day = "2026-12-23"): QueryMetricsItem {
  return {
    query_hash: "h1",
    query: "降噪耳机",
    granularity: "day",
    known: true,
    buckets: [
      {
        bucket_start: `${day}T00:00:00.000Z`,
        pv,
        zero_result_count: zero,
        clicks,
        conversions: 0,
        ctr: pv > 0 ? clicks / pv : 0,
        cvr: 0,
        zero_result_rate: pv > 0 ? zero / pv : 0,
        rewrite_count: 0,
        rewrite_rate: 0,
        source: "embedded",
        updated_at: "2026-12-23T12:00:00.000Z",
      },
    ],
    provenance: { sources: ["embedded"], updated_at: "2026-12-23T12:00:00.000Z" },
  };
}

describe("fix verification, SERP sampling and closure confirmation", () => {
  let db: PlatformDatabase;
  let service: CasesService;

  beforeEach(async () => {
    db = await setupCasesDb();
    service = new CasesService({
      db,
      eventBus: new DomainEventBus({ db }),
      now: () => new Date("2026-12-24T12:00:00.000Z"),
    });
  });

  async function fixingCluster() {
    await service.ingestBadcases(TENANT_ID, {
      project_id: PROJECT_ID,
      items: [{ query: "降噪耳机", affected_pv: 320, severity: "high", signal_type: "zero_result" }],
    });
    const cluster = (await service.listClusters(TENANT_ID, { project_id: PROJECT_ID }))[0]!;
    const members = await service.listCases(TENANT_ID, { project_id: PROJECT_ID });
    await db.run(
      "UPDATE case_items SET query_hash = 'h1' WHERE id = ?",
      [members[0]!.id],
    );
    await db.run(
      `UPDATE case_clusters
       SET status = 'fixing', root_cause_category = 'recall', severity = 'high',
           linked_ruleset_version = 'rp-main-v1', linked_experiment_id = 'exp_1'
       WHERE id = ?`,
      [cluster.cluster_id],
    );
    return cluster;
  }

  it("returns linked ids and a 7-day trend with explicit known:false days and provenance", async () => {
    const cluster = await fixingCluster();
    const reader: MetricsReader = {
      async getQueryMetrics(input) {
        expect(input.projectId).toBe(PROJECT_ID);
        expect(input.granularity).toBe("day");
        return { items: [metricsItem(100, 10, 20)] };
      },
    };
    const links: ClusterVerificationLinkResolver = {
      async resolveLinks(input) {
        expect(input.rulesetVersion).toBe("rp-main-v1");
        expect(input.experimentId).toBe("exp_1");
        return {
          ruleset_name: "主搜核心规则集",
          ruleset_status: "active",
          experiment_name: "召回优化实验",
          experiment_status: "running",
        };
      },
    };
    const summary = await service.getClusterVerification(TENANT_ID, cluster.cluster_id, {
      days: 7,
      metricsReader: reader,
      linkResolver: links,
    });
    expect(summary).toMatchObject({
      cluster_id: cluster.cluster_id,
      status: "fixing",
      stored_affected_pv: 320,
      linked: {
        ruleset_version: "rp-main-v1",
        experiment_id: "exp_1",
        links: {
          ruleset_name: "主搜核心规则集",
          experiment_name: "召回优化实验",
        },
      },
      window: { days: 7, granularity: "day" },
      metrics: {
        known: true,
        coverage: 1,
        pv: 100,
        clicks: 10,
        ctr: 0.1,
        zero_result_rate: 0.2,
        sources: ["embedded"],
      },
      latest_serp_sample: null,
    });
    expect(summary.trend).toHaveLength(7);
    const knownDay = summary.trend.find((day) => day.date === "2026-12-23")!;
    expect(knownDay).toMatchObject({
      known: true,
      pv: 100,
      clicks: 10,
      zero_result_rate: 0.2,
      sources: ["embedded"],
    });
    const missingDay = summary.trend.find((day) => day.date === "2026-12-20")!;
    expect(missingDay).toMatchObject({
      known: false,
      pv: null,
      clicks: null,
      ctr: null,
      zero_result_rate: null,
      sources: [],
    });
  });

  it("reports missing or unavailable metrics explicitly without fake zeros", async () => {
    const cluster = await fixingCluster();
    const noReader = await service.getClusterVerification(TENANT_ID, cluster.cluster_id);
    expect(noReader.metrics).toMatchObject({
      known: false,
      pv: null,
      ctr: null,
      zero_result_rate: null,
      reason: "no_metrics_reader",
    });
    expect(noReader.trend.every((day) => day.known === false && day.pv === null)).toBe(true);

    const failing: MetricsReader = {
      async getQueryMetrics() {
        throw new Error("down");
      },
    };
    const failed = await service.getClusterVerification(TENANT_ID, cluster.cluster_id, {
      metricsReader: failing,
    });
    expect(failed.metrics.reason).toBe("metrics_unavailable");

    const unknown: MetricsReader = {
      async getQueryMetrics() {
        return {
          items: [
            {
              query_hash: "h1",
              query: "降噪耳机",
              granularity: "day",
              known: false,
              buckets: [],
              provenance: { sources: [], updated_at: null },
            },
          ],
        };
      },
    };
    const noData = await service.getClusterVerification(TENANT_ID, cluster.cluster_id, {
      metricsReader: unknown,
    });
    expect(noData.metrics).toMatchObject({ known: false, reason: "no_data" });
    expect(noData.trend.every((day) => day.known === false)).toBe(true);
  });

  it("samples and persists the latest SERP snapshot and exposes the endpoint", async () => {
    const cluster = await fixingCluster();
    const diagnoser: CaseAutoDiagnoser = {
      async diagnose(input) {
        expect(input.query).toBe("降噪耳机");
        expect(input.projectId).toBe(PROJECT_ID);
        return {
          query: input.query,
          query_hash: "h1",
          env: input.env ?? "primary",
          snapshot_items: [
            { rank: 1, item_id: "sku_1", title: "主动降噪耳机", score: 0.9, category: "数码" },
          ],
          result_count: 1,
          effective_query: "降噪耳机",
          expanded_queries: [],
          matched_rules: [],
          connector: { name: "Demo", type: "demo" },
          ruleset_version: "rp-main-v1",
          metrics: {
            known: false,
            pv: null,
            clicks: null,
            conversions: null,
            ctr: null,
            cvr: null,
            zero_result_rate: null,
            sources: [],
            window: null,
            updated_at: null,
          },
        };
      },
    };
    const sample = await service.sampleClusterSerp(
      TENANT_ID,
      cluster.cluster_id,
      { env: "primary" },
      diagnoser,
      owner,
    );
    expect(sample).toMatchObject({
      query: "降噪耳机",
      query_hash: "h1",
      sampled_at: "2026-12-24T12:00:00.000Z",
      result_count: 1,
      ruleset_version: "rp-main-v1",
      snapshot_items: [{ item_id: "sku_1", title: "主动降噪耳机" }],
    });
    const summary = await service.getClusterVerification(TENANT_ID, cluster.cluster_id);
    expect(summary.latest_serp_sample).toMatchObject({
      query: "降噪耳机",
      snapshot_items: [{ item_id: "sku_1" }],
    });

    await expect(
      service.sampleClusterSerp(
        TENANT_ID,
        cluster.cluster_id,
        { query: "不属于该簇" },
        diagnoser,
        owner,
      ),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      service.sampleClusterSerp(TENANT_ID, cluster.cluster_id, {}, undefined, owner),
    ).rejects.toMatchObject({ status: 503 });

    const app = createCasesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      service,
      autoDiagnosis: diagnoser,
    });
    const response = await app.request(
      `/clusters/${cluster.cluster_id}/verification/serp`,
      postJson({ query: "降噪耳机" }, ownerToken()),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ query: "降噪耳机" });

    const invalid = await app.request(
      `/clusters/${cluster.cluster_id}/verification?days=100`,
      { headers: { authorization: `Bearer ${ownerToken()}` } },
    );
    expect(invalid.status).toBe(422);
    const invalidEnv = await app.request(
      `/clusters/${cluster.cluster_id}/verification?env=staging2`,
      { headers: { authorization: `Bearer ${ownerToken()}` } },
    );
    expect(invalidEnv.status).toBe(422);
  });

  it("confirms closure with verification evidence, history and idempotency", async () => {
    const cluster = await fixingCluster();
    const reader: MetricsReader = {
      async getQueryMetrics() {
        return { items: [metricsItem(100, 10, 20)] };
      },
    };
    const result = await service.confirmClusterClosure(
      TENANT_ID,
      cluster.cluster_id,
      { note: "指标恢复，确认闭环" },
      owner,
      { metricsReader: reader },
    );
    expect(result.already_closed).toBe(false);
    expect(result.cluster.status).toBe("closed");
    expect(result.verification.metrics.known).toBe(true);
    const events = await db.all<{
      payload_json: string;
      actor_id: string | null;
      from_status: string | null;
      to_status: string | null;
    }>(
      "SELECT payload_json, actor_id, from_status, to_status FROM case_history_events WHERE cluster_id = ? AND payload_json LIKE '%cluster.closure_confirmed%'",
      [cluster.cluster_id],
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actor_id: "u1",
      from_status: "fixing",
      to_status: "closed",
    });
    expect(JSON.parse(events[0]!.payload_json)).toMatchObject({
      type: "cluster.closure_confirmed",
      note: "指标恢复，确认闭环",
      linked_ruleset_version: "rp-main-v1",
      linked_experiment_id: "exp_1",
      metrics_snapshot: { known: true, pv: 100, zero_result_rate: 0.2, ctr: 0.1, sources: ["embedded"] },
    });

    const repeat = await service.confirmClusterClosure(
      TENANT_ID,
      cluster.cluster_id,
      { note: "重复" },
      owner,
    );
    expect(repeat.already_closed).toBe(true);
    expect(repeat.cluster.status).toBe("closed");
    const count = await db.all(
      "SELECT id FROM case_history_events WHERE cluster_id = ? AND payload_json LIKE '%cluster.closure_confirmed%'",
      [cluster.cluster_id],
    );
    expect(count).toHaveLength(1);

    await service.ingestBadcases(TENANT_ID, {
      project_id: PROJECT_ID,
      items: [{ query: "待归因新簇", affected_pv: 5 }],
    });
    const open = (await service.listClusters(TENANT_ID, { project_id: PROJECT_ID })).find(
      (item) => item.representative_queries.some((rep) => rep.query === "待归因新簇"),
    )!;
    await expect(
      service.confirmClusterClosure(TENANT_ID, open.cluster_id, {}, owner),
    ).rejects.toMatchObject({ status: 409, code: "invalid_state_transition" });
    await expect(
      service.confirmClusterClosure(TENANT_ID, cluster.cluster_id, { note: "x".repeat(1001) }, owner),
    ).rejects.toMatchObject({ status: 422 });

    const app = createCasesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      service,
      metricsReader: reader,
    });
    const route = await app.request(
      `/clusters/${cluster.cluster_id}/confirm-closure`,
      postJson({ note: "路由确认" }, ownerToken()),
    );
    expect(route.status).toBe(200);
    expect(await route.json()).toMatchObject({ already_closed: true });
  });
});
