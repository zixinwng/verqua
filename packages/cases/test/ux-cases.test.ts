import { beforeEach, describe, expect, it } from "vitest";
import type { MetricsReader, QueryMetricsItem, QueryMetricsInput } from "@verqua/shared";
import { DomainEventBus, type PlatformDatabase } from "@verqua/platform";
import {
  CasesService,
  createCasesRoutes,
  type CaseAutoDiagnoser,
  type DiscoverSimilarResult,
} from "../src/index.js";
import {
  PROJECT_ID,
  TENANT_ID,
  TEST_SESSION_SECRET,
  ownerToken,
  postJson,
  setupCasesDb,
} from "./helpers.js";

const OWNER = { type: "user" as const, id: "u1", userId: "u1" };
const at = "2026-12-24T12:00:00.000Z";

function makeReader(
  known: Record<
    string,
    { pv: number; clicks: number; conversions?: number; zero?: number; source?: string }
  >,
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
              pv: value.pv,
              zero_result_count: zero,
              clicks: value.clicks,
              conversions,
              ctr: value.pv > 0 ? value.clicks / value.pv : 0,
              cvr: value.pv > 0 ? conversions / value.pv : 0,
              zero_result_rate: value.pv > 0 ? zero / value.pv : 0,
              source: value.source ?? "embedded",
              updated_at: "2026-12-24T08:00:00.000Z",
            },
          ],
          provenance: {
            sources: [value.source ?? "embedded"],
            updated_at: "2026-12-24T08:00:00.000Z",
          },
        };
      });
      return { items };
    },
  };
}

async function ensureInsightTables(db: PlatformDatabase): Promise<void> {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS eval_rounds (id text PRIMARY KEY, tenant_id text, project_id text, name text, status text, config text, created_at text, completed_at text);
    CREATE TABLE IF NOT EXISTS eval_queries (id text PRIMARY KEY, tenant_id text, project_id text, text text, query_hash text, daily_pv integer);
    CREATE TABLE IF NOT EXISTS eval_items (id text PRIMARY KEY, tenant_id text, round_id text, query_id text, item_id text, rank integer);
    CREATE TABLE IF NOT EXISTS eval_judgments (id text PRIMARY KEY, tenant_id text, round_id text, query_id text, item_row_id text, grade integer, created_at text);
    CREATE TABLE IF NOT EXISTS eval_gold_labels (id text PRIMARY KEY, tenant_id text, project_id text, query_id text, item_id text, grade integer, active integer DEFAULT 1);
    CREATE TABLE IF NOT EXISTS eval_gate_runs (id text PRIMARY KEY, tenant_id text, project_id text, status text, verdict text, metrics text, candidate_round_id text, baseline_round_id text, created_at text);
    CREATE TABLE IF NOT EXISTS rule_releases (id text PRIMARY KEY, tenant_id text, project_id text, ruleset_id text, ruleset_slug text, ruleset_version text, status text, gate_run_id text, linked_experiment_id text, approval_requested_by text, created_at text);
    CREATE TABLE IF NOT EXISTS rule_sets (id text PRIMARY KEY, tenant_id text, project_id text, slug text, name text);
    CREATE TABLE IF NOT EXISTS rule_pipeline_profiles (id text PRIMARY KEY, tenant_id text, project_id text, slug text, name text, active_version text, updated_at text);
    CREATE TABLE IF NOT EXISTS exp_experiments (id text PRIMARY KEY, tenant_id text, project_id text, name text, status text);
    CREATE TABLE IF NOT EXISTS exp_variants (id text PRIMARY KEY, experiment_id text, variant_key text, is_control integer);
    CREATE TABLE IF NOT EXISTS llm_providers (id text PRIMARY KEY, tenant_id text, name text, kind text, model text, is_default integer DEFAULT 0);
  `);
}

describe("UX-CA cases walkthrough backend", () => {
  let db: PlatformDatabase;
  let service: CasesService;

  beforeEach(async () => {
    db = await setupCasesDb();
    service = new CasesService({
      db,
      eventBus: new DomainEventBus({ db }),
      now: () => new Date(at),
    });
  });

  async function seedClusterCases(
    queries: Array<{ query: string; pv: number; signal?: string }>,
  ): Promise<string> {
    const result = await service.ingestBadcases(TENANT_ID, {
      project_id: PROJECT_ID,
      source: "manual",
      items: queries.map((entry) => ({
        query: entry.query,
        affected_pv: entry.pv,
        signal_type: entry.signal ?? "zero_result",
        severity: "high",
      })),
    });
    return result.cluster_ids[0]!;
  }

  it("CA-01 shares live PV basis and descending order between clusters list and overview", async () => {
    const clusterA = await seedClusterCases([{ query: "降噪耳机", pv: 100 }]);
    const clusterB = await seedClusterCases([{ query: "机械键盘", pv: 200 }]);
    const cases = await service.listCases(TENANT_ID, { project_id: PROJECT_ID });
    const hashByQuery = new Map(cases.map((row) => [row.query, row.query_hash]));
    const reader = makeReader({
      [hashByQuery.get("降噪耳机")!]: { pv: 500, clicks: 50, conversions: 5, zero: 100 },
      [hashByQuery.get("机械键盘")!]: { pv: 50, clicks: 5, conversions: 0, zero: 5 },
    });
    const page = await service.listClustersPage(
      TENANT_ID,
      { project_id: PROJECT_ID, days: 14 },
      { metricsReader: reader, now: new Date(at) },
    );
    expect(page.window).toMatchObject({ days: 14, granularity: "day" });
    expect(page.items.map((row) => row.cluster_id)).toEqual([clusterA, clusterB]);
    expect(page.items[0]).toMatchObject({
      pv: 500,
      pv_source: "live",
      stored_affected_pv: 100,
      metrics: { known: true, pv: 500, ctr: 0.1, zero_result_rate: 0.2 },
    });
    expect(page.items[1]).toMatchObject({ pv: 50, pv_source: "live", stored_affected_pv: 200 });
    expect(reader.calls[0]).toMatchObject({
      granularity: "day",
      from: "2026-12-11T00:00:00.000Z",
      to: "2026-12-25T00:00:00.000Z",
    });

    const overview = await service.getOverview(TENANT_ID, PROJECT_ID, {
      days: 14,
      metricsReader: reader,
    });
    expect(overview.top_clusters.map((row) => row.cluster_id)).toEqual([clusterA, clusterB]);
    expect(overview.top_clusters.map((row) => row.pv)).toEqual(
      page.items.map((row) => row.pv),
    );
    expect(overview.top_clusters[0]?.pv_source).toBe("live");

    const noReader = await service.listClustersPage(
      TENANT_ID,
      { project_id: PROJECT_ID },
      { now: new Date(at) },
    );
    expect(noReader.items.find((row) => row.cluster_id === clusterA)).toMatchObject({
      pv: 100,
      pv_source: "stored",
      metrics: { known: false, pv: null },
    });
    expect(noReader.items.find((row) => row.cluster_id === clusterB)).toMatchObject({
      pv: 200,
      pv_source: "stored",
    });

    await db.run(
      `INSERT INTO case_items (
         id, tenant_id, project_id, query, query_hash, source, status, severity, signal_type,
         affected_pv, occurrence_count, recurrence_count, cluster_id, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 'manual', 'new', 'high', 'zero_result', 10, 1, 0, NULL, ?, ?)`,
      ["cas_unclustered", TENANT_ID, PROJECT_ID, "未归簇词", "h_unclustered", at, at],
    );
    const withPending = await service.listClustersPage(TENANT_ID, {
      project_id: PROJECT_ID,
      queue: "pending_attribution",
    });
    expect(withPending.pending_unclustered_badcases).toBe(1);
  });

  it("CA-04/05 returns windowed online metrics and offline round metrics for cases and clusters", async () => {
    await ensureInsightTables(db);
    const clusterId = await seedClusterCases([{ query: "降噪耳机", pv: 120 }]);
    const [row] = await service.listCases(TENANT_ID, { project_id: PROJECT_ID });
    await db.run(
      "UPDATE case_items SET query_hash = 'h1', source_round_id = 'round_1', linked_ruleset_version = 'rp-main-v1' WHERE id = ?",
      [row!.id],
    );
    await db.run(
      `INSERT INTO eval_rounds (id, tenant_id, project_id, name, status) VALUES ('round_1', ?, ?, '核心回归轮次', 'done')`,
      [TENANT_ID, PROJECT_ID],
    );
    await db.run(
      `INSERT INTO eval_queries (id, tenant_id, project_id, text, query_hash, daily_pv) VALUES ('q1', ?, ?, '降噪耳机', 'h1', 300)`,
      [TENANT_ID, PROJECT_ID],
    );
    await db.run(
      `INSERT INTO eval_items (id, tenant_id, round_id, query_id, item_id, rank) VALUES
       ('ei1', ?, 'round_1', 'q1', 'sku_1', 1), ('ei2', ?, 'round_1', 'q1', 'sku_2', 2)`,
      [TENANT_ID, TENANT_ID],
    );
    await db.run(
      `INSERT INTO eval_gold_labels (id, tenant_id, project_id, query_id, item_id, grade, active) VALUES
       ('eg1', ?, ?, 'q1', 'sku_1', 3, 1), ('eg2', ?, ?, 'q1', 'sku_2', 0, 1)`,
      [TENANT_ID, PROJECT_ID, TENANT_ID, PROJECT_ID],
    );
    await db.run(
      `INSERT INTO eval_gate_runs (id, tenant_id, project_id, status, verdict, metrics, candidate_round_id, created_at)
       VALUES ('gate_1', ?, ?, 'completed', 'pass', '{"candidate_ndcg":0.82,"baseline_ndcg":0.79}', 'round_1', ?)`,
      [TENANT_ID, PROJECT_ID, at],
    );
    const reader = makeReader({
      h1: { pv: 500, clicks: 50, conversions: 5, zero: 100 },
    });
    const page = await service.listCasesPage(
      TENANT_ID,
      { project_id: PROJECT_ID, days: 14 },
      { metricsReader: reader, now: new Date(at) },
    );
    expect(page.window).toMatchObject({ days: 14, granularity: "day" });
    expect(page.items[0]).toMatchObject({
      pv: 500,
      pv_source: "live",
      stored_affected_pv: 120,
      metrics: {
        known: true,
        pv: 500,
        ctr: 0.1,
        cvr: 0.01,
        zero_result_rate: 0.2,
        sources: ["embedded"],
      },
      metrics_window: { days: 14 },
      offline_metrics: {
        known: true,
        round_id: "round_1",
        round_name: "核心回归轮次",
        gate_run_id: "gate_1",
        ndcg: 0.82,
        topk_avg_score: 1.5,
        low_score_count: 1,
        low_score_rate: 0.5,
        avg_relevance_score: 1.5,
        item_count: 2,
        source: "eval_round",
      },
    });
    const detail = await service.getCase(TENANT_ID, row!.id, {
      days: 7,
      metricsReader: reader,
      now: new Date(at),
    });
    expect(detail.metrics_window).toMatchObject({ days: 7 });
    expect(detail.offline_metrics?.ndcg).toBe(0.82);

    const noReader = await service.getCase(TENANT_ID, row!.id, { now: new Date(at) });
    expect(noReader).toMatchObject({
      pv: 120,
      pv_source: "stored",
      metrics: { known: false, pv: null },
    });

    const clusterPage = await service.listClustersPage(
      TENANT_ID,
      { project_id: PROJECT_ID, days: 14 },
      { metricsReader: reader, now: new Date(at) },
    );
    const cluster = clusterPage.items.find((entry) => entry.cluster_id === clusterId)!;
    expect(cluster.status).toBe("open");
    expect(cluster.metrics).toMatchObject({ known: true, pv: 500, ctr: 0.1 });
    expect(cluster.offline_metrics).toMatchObject({
      known: true,
      avg_ndcg: 0.82,
      topk_avg_score: 1.5,
      low_score_count: 1,
      rounds: [{ round_id: "round_1", round_name: "核心回归轮次", href: "/eval/rounds/round_1" }],
    });
  });

  it("CA-03 derives detailed stage machine keys and direct links", async () => {
    await ensureInsightTables(db);
    const openId = await seedClusterCases([{ query: "开放簇", pv: 100 }]);
    let cluster = await service.getCluster(TENANT_ID, openId);
    expect(cluster.stage?.key).toBe("pending_ai_attribution");

    await service.attributeCluster(TENANT_ID, openId, { forceRule: true });
    cluster = await service.getCluster(TENANT_ID, openId);
    expect(cluster.status).toBe("attributed");
    expect(cluster.stage?.key).toBe("pending_human_confirmation");
    expect(cluster.attribution_meta).toMatchObject({
      source: "heuristic",
      model: "heuristic-rules",
      provider: "heuristic",
    });

    await service.confirmClusterAttribution(TENANT_ID, openId, {}, OWNER);
    cluster = await service.getCluster(TENANT_ID, openId);
    expect(cluster.stage?.key).toBe("pending_disposition");

    // Rule track drafts, gate, approval.
    const ruleId = await seedClusterCases([{ query: "同义词缺失词", pv: 200 }]);
    await service.attributeCluster(TENANT_ID, ruleId, { forceRule: true });
    await service.confirmClusterAttribution(TENANT_ID, ruleId, {}, OWNER);
    await db.run(
      `UPDATE case_clusters SET status = 'fixing', root_cause_category = 'synonym', linked_ruleset_version = 'rp-main-v1' WHERE id = ?`,
      [ruleId],
    );
    await db.run(
      `INSERT INTO rule_sets (id, tenant_id, project_id, slug, name) VALUES ('rs_1', ?, ?, 'main', '主搜核心规则集')`,
      [TENANT_ID, PROJECT_ID],
    );
    await db.run(
      `INSERT INTO rule_releases (id, tenant_id, project_id, ruleset_id, ruleset_slug, ruleset_version, status, approval_requested_by, created_at)
       VALUES ('rr_1', ?, ?, 'rs_1', 'main', 'rp-main-v1', 'draft', 'autopilot', ?)`,
      [TENANT_ID, PROJECT_ID, at],
    );
    await db.run(
      `INSERT INTO case_history_events (id, tenant_id, project_id, case_id, cluster_id, actor_type, kind, payload_json, created_at)
       VALUES ('ev_handoff', ?, ?, NULL, ?, 'system', 'note', '{"type":"cluster.handoff"}', ?)`,
      [TENANT_ID, PROJECT_ID, ruleId, at],
    );
    cluster = await service.getCluster(TENANT_ID, ruleId);
    expect(cluster.stage).toMatchObject({
      key: "rule_ai_draft",
      track: "rules",
    });
    expect(cluster.stage?.links.some((link) => link.kind === "ruleset" && link.to.includes("rp-main-v1"))).toBe(true);
    expect(cluster.provenance?.ruleset).toMatchObject({
      version: "rp-main-v1",
      name: "主搜核心规则集",
      status: "draft",
    });

    await db.run(
      `INSERT INTO eval_gate_runs (id, tenant_id, project_id, status, verdict, metrics, created_at)
       VALUES ('gate_run_1', ?, ?, 'running', NULL, NULL, ?)`,
      [TENANT_ID, PROJECT_ID, at],
    );
    await db.run("UPDATE rule_releases SET gate_run_id = 'gate_run_1' WHERE id = 'rr_1'");
    cluster = await service.getCluster(TENANT_ID, ruleId);
    expect(cluster.stage?.key).toBe("rule_gate_running");
    expect(cluster.stage?.links.some((link) => link.kind === "gate_run" && link.to === "/eval/gates/gate_run_1")).toBe(true);

    await db.run("UPDATE eval_gate_runs SET status = 'completed', verdict = 'pass' WHERE id = 'gate_run_1'");
    await db.run("UPDATE rule_releases SET status = 'pending_approval' WHERE id = 'rr_1'");
    cluster = await service.getCluster(TENANT_ID, ruleId);
    expect(cluster.stage?.key).toBe("rule_pending_approval");

    // Manual draft without handoff.
    const manualRuleId = await seedClusterCases([{ query: "人工调优词", pv: 180 }]);
    await service.confirmClusterAttribution(TENANT_ID, manualRuleId, { root_cause_category: "synonym" }, OWNER);
    await db.run(
      `UPDATE case_clusters SET status = 'fixing', linked_ruleset_version = 'rp-main-v2' WHERE id = ?`,
      [manualRuleId],
    );
    await db.run(
      `INSERT INTO rule_releases (id, tenant_id, project_id, ruleset_id, ruleset_slug, ruleset_version, status, approval_requested_by, created_at)
       VALUES ('rr_2', ?, ?, 'rs_1', 'main', 'rp-main-v2', 'draft', 'u1', ?)`,
      [TENANT_ID, PROJECT_ID, at],
    );
    cluster = await service.getCluster(TENANT_ID, manualRuleId);
    expect(cluster.stage?.key).toBe("rule_human_tuning");

    // Model track tickets.
    const modelId = await seedClusterCases([{ query: "排序问题词", pv: 160 }]);
    await service.confirmClusterAttribution(TENANT_ID, modelId, { root_cause_category: "ranking" }, OWNER);
    await db.run("UPDATE case_clusters SET status = 'fixing' WHERE id = ?", [modelId]);
    cluster = await service.getCluster(TENANT_ID, modelId);
    expect(cluster.stage?.key).toBe("model_pending_ticket");
    const createdTicket = await service.createActionTicket(TENANT_ID, modelId, {}, OWNER);
    cluster = await service.getCluster(TENANT_ID, modelId);
    expect(cluster.stage?.key).toBe("model_ticket_pending");
    expect(cluster.stage?.links.some((link) => link.kind === "ticket")).toBe(true);
    await service.updateActionTicket(TENANT_ID, createdTicket.ticket.id, { status: "in_progress" });
    cluster = await service.getCluster(TENANT_ID, modelId);
    expect(cluster.stage?.key).toBe("model_ticket_in_progress");

    // Verification states with online experiment.
    await db.run(
      `INSERT INTO exp_experiments (id, tenant_id, project_id, name, status) VALUES ('exp_1', ?, ?, '排序优化实验', 'running')`,
      [TENANT_ID, PROJECT_ID],
    );
    const verifyId = await seedClusterCases([{ query: "线上验证词", pv: 140 }]);
    await db.run(
      `UPDATE case_clusters SET status = 'verified', linked_experiment_id = 'exp_1', root_cause_category = 'ranking' WHERE id = ?`,
      [verifyId],
    );
    cluster = await service.getCluster(TENANT_ID, verifyId);
    expect(cluster.stage?.key).toBe("online_experiment_running");
    expect(cluster.stage?.links.some((link) => link.kind === "experiment" && link.to === "/experiments/exp_1")).toBe(true);
    await db.run("UPDATE exp_experiments SET status = 'concluded' WHERE id = 'exp_1'");
    cluster = await service.getCluster(TENANT_ID, verifyId);
    expect(cluster.stage?.key).toBe("online_verified");

    const offlineId = await seedClusterCases([{ query: "离线验证词", pv: 120 }]);
    await db.run("UPDATE case_clusters SET status = 'verified', root_cause_category = 'synonym' WHERE id = ?", [offlineId]);
    cluster = await service.getCluster(TENANT_ID, offlineId);
    expect(cluster.stage?.key).toBe("offline_verified");

    // Merge convergence.
    const mergeSource = await seedClusterCases([{ query: "待合并词", pv: 90 }]);
    const mergeTarget = await seedClusterCases([{ query: "目标保留词", pv: 130 }]);
    await service.mergeClusters(TENANT_ID, {
      cluster_ids: [mergeSource, mergeTarget],
      target_cluster_id: mergeTarget,
    });
    const merged = await service.getCluster(TENANT_ID, mergeSource);
    expect(merged.stage).toMatchObject({
      key: "merged",
      target_cluster_id: mergeTarget,
      target_cluster_title: "目标保留词",
    });

    // Ignore convergence with reason.
    const ignoreId = await seedClusterCases([{ query: "重复问题词", pv: 80 }]);
    await db.run("UPDATE case_clusters SET status = 'closed' WHERE id = ?", [ignoreId]);
    await db.run(
      `INSERT INTO case_history_events (id, tenant_id, project_id, case_id, cluster_id, actor_type, kind, payload_json, created_at)
       VALUES ('ev_ignore', ?, ?, NULL, ?, 'user', 'note', '{"type":"cluster.ignored","reason":"重复反馈"}', ?)`,
      [TENANT_ID, PROJECT_ID, ignoreId, at],
    );
    const ignored = await service.getCluster(TENANT_ID, ignoreId);
    expect(ignored.stage).toMatchObject({ key: "ignored", reason: "重复反馈" });
  });

  it("CA-07 captures attribution model, experiment arm, pipeline and ruleset provenance", async () => {
    await ensureInsightTables(db);
    const clusterId = await seedClusterCases([{ query: "降噪耳机", pv: 300 }]);
    const [row] = await service.listCases(TENANT_ID, { project_id: PROJECT_ID });
    await db.run(
      `INSERT INTO rule_sets (id, tenant_id, project_id, slug, name) VALUES ('rs_1', ?, ?, 'main', '主搜核心规则集')`,
      [TENANT_ID, PROJECT_ID],
    );
    await db.run(
      `INSERT INTO rule_releases (id, tenant_id, project_id, ruleset_id, ruleset_slug, ruleset_version, status, gate_run_id, linked_experiment_id, created_at)
       VALUES ('rr_1', ?, ?, 'rs_1', 'main', 'rp-main-v1', 'published_experiment', 'gate_1', 'exp_1', ?)`,
      [TENANT_ID, PROJECT_ID, at],
    );
    await db.run(
      `INSERT INTO exp_experiments (id, tenant_id, project_id, name, status) VALUES ('exp_1', ?, ?, '回召优化实验', 'running')`,
      [TENANT_ID, PROJECT_ID],
    );
    await db.run(
      `INSERT INTO exp_variants (id, experiment_id, variant_key, is_control) VALUES ('ev1', 'exp_1', 'treat', 0)`,
      [],
    );
    await db.run(
      `INSERT INTO rule_pipeline_profiles (id, tenant_id, project_id, slug, name, active_version, updated_at)
       VALUES ('pipe_1', ?, ?, 'main', '主搜管线', 'pl-v3', ?)`,
      [TENANT_ID, PROJECT_ID, at],
    );
    await db.run(
      `INSERT INTO eval_rounds (id, tenant_id, project_id, name, status) VALUES ('round_1', ?, ?, '核心回归轮次', 'done')`,
      [TENANT_ID, PROJECT_ID],
    );
    await db.run(
      `INSERT INTO eval_gate_runs (id, tenant_id, project_id, status, verdict, metrics, candidate_round_id, created_at)
       VALUES ('gate_1', ?, ?, 'completed', 'pass', '{"candidate_ndcg":0.88}', 'round_1', ?)`,
      [TENANT_ID, PROJECT_ID, at],
    );
    await db.run(
      `UPDATE case_items SET experiment_id = 'exp_1', variant_key = 'treat', source_round_id = 'round_1',
         linked_ruleset_version = 'rp-main-v1',
         metadata_json = '{"diagnosis_context":{"pipeline":{"profile_id":"pipe_1","slug":"main","name":"主搜管线","version":"pl-v3"},"ruleset_version":"rp-main-v1"}}'
       WHERE id = ?`,
      [row!.id],
    );
    await db.run(
      `UPDATE case_clusters SET root_cause_category = 'recall', status = 'fixing',
         linked_ruleset_version = 'rp-main-v1', linked_experiment_id = 'exp_1' WHERE id = ?`,
      [clusterId],
    );
    await service.attributeCluster(TENANT_ID, clusterId, { forceRule: true });

    const cluster = await service.getCluster(TENANT_ID, clusterId);
    expect(cluster.attribution_meta).toMatchObject({
      source: "heuristic",
      model: "heuristic-rules",
      provider: "heuristic",
      attributed_at: at,
    });
    expect(cluster.provenance).toMatchObject({
      source_type: "experiment",
      experiment: {
        experiment_id: "exp_1",
        name: "回召优化实验",
        status: "running",
        arm: "treatment",
        href: "/experiments/exp_1",
      },
      pipeline: {
        profile_id: "pipe_1",
        slug: "main",
        name: "主搜管线",
        version: "pl-v3",
      },
      ruleset: {
        ruleset_id: "rs_1",
        version: "rp-main-v1",
        name: "主搜核心规则集",
        status: "published_experiment",
      },
    });
    expect(cluster.provenance?.disposition_links.map((link) => link.kind)).toEqual(
      expect.arrayContaining(["ruleset", "experiment"]),
    );

    const page = await service.listCasesPage(TENANT_ID, { project_id: PROJECT_ID });
    const enriched = page.items.find((entry) => entry.id === row!.id)!;
    expect(enriched.provenance).toMatchObject({
      source_type: "manual",
      experiment: {
        experiment_id: "exp_1",
        name: "回召优化实验",
        arm: "treatment",
      },
      round: { round_id: "round_1", name: "核心回归轮次", href: "/eval/rounds/round_1" },
      pipeline: { version: "pl-v3", href: "/rules/pipelines/pipe_1" },
      ruleset: { version: "rp-main-v1", name: "主搜核心规则集" },
    });
    expect(enriched.provenance?.disposition_links.some((link) => link.kind === "gate_run" && link.to === "/eval/gates/gate_1")).toBe(true);
  });

  it("CA-08 expands via heuristic/library fallback, probes risks and batch creates into cluster", async () => {
    await ensureInsightTables(db);
    const clusterId = await seedClusterCases([{ query: "降噪耳机", pv: 300 }]);
    const [caseRow] = await service.listCases(TENANT_ID, { project_id: PROJECT_ID });
    await db.run(
      `UPDATE case_items SET metadata_json = '{"diagnosis_context":{"matched_rules":[{"id":"rule_fp","type":"boost"}]}}' WHERE id = ?`,
      [caseRow!.id],
    );
    await db.run(
      `INSERT INTO query_sets (id, tenant_id, project_id, name, slug, kind, version, method, spec_json, created_at, updated_at)
       VALUES ('qset_1', ?, ?, '项目查询库', 'project-lib', 'custom', 1, 'manual', '{}', ?, ?)`,
      [TENANT_ID, PROJECT_ID, at, at],
    );
    await db.run(
      `INSERT INTO query_set_items (id, tenant_id, query_set_id, query, query_hash, tags_json, created_at)
       VALUES ('qsi_1', ?, 'qset_1', '蓝牙耳机 降噪', 'h_lib_1', '[]', ?)`,
      [TENANT_ID, at],
    );
    await db.run(
      `INSERT INTO eval_queries (id, tenant_id, project_id, text, query_hash, daily_pv) VALUES ('q1', ?, ?, '降噪耳塞', 'h_lib_2', 40)`,
      [TENANT_ID, PROJECT_ID],
    );

    const diagnoser: CaseAutoDiagnoser = {
      async diagnose(input) {
        if (input.query.includes("推荐")) {
          return {
            query: input.query,
            query_hash: "h_probe",
            env: "primary",
            snapshot_items: [],
            result_count: 0,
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
              reason: "no_data",
            },
          };
        }
        return {
          query: input.query,
          query_hash: "h_probe",
          env: "primary",
          snapshot_items: [
            { rank: 1, item_id: "sku_low", title: "相关性偏低的商品", score: 0.2, category: "数码", price: 99 },
          ],
          result_count: 1,
          matched_rules: [{ id: "rule_fp", type: "boost" }],
          metrics: {
            known: true,
            pv: 120,
            clicks: 2,
            conversions: 0,
            ctr: 0.0167,
            cvr: 0,
            zero_result_rate: 0,
            sources: ["embedded"],
            window: { from: "2026-12-18T00:00:00.000Z", to: "2026-12-25T00:00:00.000Z", granularity: "day" },
            updated_at: "2026-12-24T08:00:00.000Z",
          },
        };
      },
    };
    const reader = makeReader({});
    const result: DiscoverSimilarResult = await service.discoverSimilarBadcases(
      TENANT_ID,
      { clusterId, days: 7 },
      { diagnoser, metricsReader: reader, now: new Date(at) },
    );
    expect(result).toMatchObject({
      project_id: PROJECT_ID,
      cluster_id: clusterId,
      expansion_source: "heuristic",
      fallback: true,
      llm_error: "llm_not_configured",
      scanned_library: 2,
    });
    expect(result.candidates.length).toBeGreaterThan(0);
    const zeroCandidate = result.candidates.find((entry) => entry.query.includes("推荐"));
    expect(zeroCandidate).toBeTruthy();
    expect(zeroCandidate).toMatchObject({
      high_risk: true,
      risk_flags: expect.arrayContaining(["zero_result"]),
      suggested_signal_type: "zero_result",
      probe: { available: true, result_count: 0 },
    });
    const libraryCandidate = result.candidates.find((entry) => entry.query === "蓝牙耳机 降噪");
    expect(libraryCandidate).toBeTruthy();
    expect(libraryCandidate).toMatchObject({
      origin: "library",
      exists_as_case: false,
      high_risk: true,
      risk_flags: expect.arrayContaining(["low_relevance", "same_false_positive_rule"]),
      top3: [{ rank: 1, item_id: "sku_low", title: "相关性偏低的商品", score: 0.2 }],
    });
    expect(result.candidates.some((entry) => entry.query === "降噪耳塞")).toBe(true);

    const expanded = await service.createExpandedBadcases(
      TENANT_ID,
      clusterId,
      {
        queries: [
          {
            query: "降噪耳机 推荐",
            signal_type: "zero_result",
            severity: "high",
            affected_pv: 88,
            reasons: ["常见长尾修饰：推荐"],
            snapshot_items: [],
          },
          "蓝牙耳机 降噪",
        ],
        add_to_query_set: true,
        query_set_name: "降噪耳机拓词回归集",
      },
      OWNER,
    );
    expect(expanded).toMatchObject({
      cluster_id: clusterId,
      created: 2,
      assigned: 2,
      skipped_existing: 0,
      query_set: { name: "降噪耳机拓词回归集", item_count: 2 },
    });
    expect(expanded.case_ids).toHaveLength(2);
    const members = await service.listCases(TENANT_ID, {
      project_id: PROJECT_ID,
      cluster_id: clusterId,
    });
    expect(members.map((entry) => entry.query)).toEqual(
      expect.arrayContaining(["降噪耳机", "降噪耳机 推荐", "蓝牙耳机 降噪"]),
    );
    const updatedCluster = await service.getCluster(TENANT_ID, clusterId);
    expect(updatedCluster.case_count).toBe(3);
    const events = await service.listClusterEvents(TENANT_ID, clusterId);
    expect(
      events.some(
        (event) =>
          (event.payload as { type?: string } | null)?.type === "cluster.expanded_badcases",
      ),
    ).toBe(true);

    const app = createCasesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      service,
      autoDiagnosis: diagnoser,
      metricsReader: reader,
    });
    const token = ownerToken();
    const auth = { headers: { authorization: `Bearer ${token}` } };
    const discoverRes = await app.request(
      `/clusters/${clusterId}/discover-similar`,
      postJson({}, token),
    );
    expect(discoverRes.status).toBe(200);
    const expandRes = await app.request(
      `/clusters/${clusterId}/expanded-badcases`,
      postJson({ queries: ["降噪耳塞"] }, token),
    );
    expect(expandRes.status).toBe(201);
    const crossProject = await app.request(
      `/clusters/${clusterId}/expanded-badcases`,
      postJson({ project_id: "missing-project", queries: ["x"] }, token),
    );
    expect(crossProject.status).toBe(404);
    const invalidQueries = await app.request(
      `/clusters/${clusterId}/expanded-badcases`,
      postJson({ queries: [] }, token),
    );
    expect(invalidQueries.status).toBe(422);
    const invalidDays = await app.request(`/clusters?days=0`, auth);
    expect(invalidDays.status).toBe(422);
    const invalidCaseDays = await app.request(`/cases?days=91`, auth);
    expect(invalidCaseDays.status).toBe(422);
  });
});
