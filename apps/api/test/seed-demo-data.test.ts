import { createDemoAdapter } from "@verqua/adapters";
import { DEMO_SKUS, getDemoCatalog } from "@verqua/demo-search";
import { computeExperimentReport } from "@verqua/experiments";
import type { PipelineDefinition } from "@verqua/runtime";
import { describe, expect, it } from "vitest";
import { createApi } from "../src/index.js";
import { DEMO_CONNECTOR_URL, seedDemoData, seedDemoTenant } from "../src/seed.js";
import { DEMO_CLUSTER_TAIL_CTR } from "../src/seed/constants.js";
import { TEST_ENCRYPTION_KEY, TEST_SESSION_SECRET } from "./helpers.js";

const ANCHOR = new Date("2026-12-15T08:00:00.000Z");

async function count(
  db: { get<T>(sql: string, params?: readonly unknown[]): Promise<T | undefined> },
  table: string,
  tenantId: string,
) {
  const row = await db.get<{ total: number | string }>(
    `SELECT COUNT(*) AS total FROM ${table} WHERE tenant_id = ?`,
    [tenantId],
  );
  return Number(row?.total ?? 0);
}

const SNAPSHOT_TABLES = [
  "tenants",
  "users",
  "memberships",
  "project_memberships",
  "projects",
  "connectors",
  "gateway_nodes",
  "api_tokens",
  "outbound_webhooks",
  "webhook_deliveries",
  "change_requests",
  "audit_logs",
  "tel_ingest_keys",
  "tel_events",
  "tel_query_metrics_hourly",
  "tel_query_metrics_daily",
  "tel_item_daily_stats",
  "tel_metrics_sources",
  "tel_metrics_sync_runs",
  "eval_project_configs",
  "eval_rounds",
  "eval_queries",
  "query_sets",
  "query_set_items",
  "eval_items",
  "eval_judgments",
  "eval_gold_labels",
  "eval_calibration_runs",
  "eval_rater_qualifications",
  "eval_exam_attempts",
  "eval_golden_results",
  "eval_resample_tasks",
  "eval_gate_runs",
  "case_clusters",
  "case_items",
  "case_attributions",
  "case_history_events",
  "rule_sets",
  "rule_items",
  "rule_releases",
  "rule_approvals",
  "rule_blocklist_entries",
  "rule_autopilot_settings",
  "rule_autopilot_runs",
  "rule_pipeline_profiles",
  "rule_pipeline_versions",
  "rule_merge_batches",
  "exp_layers",
  "exp_experiments",
  "exp_events",
  "exp_alerts",
  "exp_lifecycle_events",
  "exp_conclusions",
  "ranking_models",
  "ranking_model_versions",
  "ranking_training_jobs",
  "ranking_endpoints",
] as const;

async function snapshotCounts(
  db: Awaited<ReturnType<typeof createApi>>["db"],
) {
  const counts: Record<string, number> = {};
  for (const table of SNAPSHOT_TABLES) {
    const row = await db.get<{ total: number | string }>(
      `SELECT COUNT(*) AS total FROM ${table}`,
    );
    counts[table] = Number(row?.total ?? 0);
  }
  return counts;
}

async function login(
  app: Awaited<ReturnType<typeof createApi>>["app"],
  email: string,
  password = "verqua123",
) {
  const res = await app.request("/api/platform/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password, tenant_slug: "demo" }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { token: string };
  return { authorization: `Bearer ${body.token}` };
}

function collectSkuStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") {
    if (/^sku_[a-z0-9_]+$/u.test(value)) out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectSkuStrings(entry, out);
    return out;
  }
  if (value && typeof value === "object") {
    for (const entry of Object.values(value)) collectSkuStrings(entry, out);
    return out;
  }
  return out;
}

describe("Demo v2 rich idempotent seed", () => {
  it("populates all modules with catalog-linked 14-day deterministic data", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      now: () => new Date(ANCHOR),
    });
    try {
      const startedAt = Date.now();
      const result = await seedDemoTenant(api.db, { now: () => new Date(ANCHOR) });
      const seedDurationMs = Date.now() - startedAt;
      expect(result.seeded).toBe(true);
      expect(seedDurationMs).toBeLessThan(1000);
      const tenantId = result.tenantId;

      /* Platform ------------------------------------------------------ */
      const userCount = await api.db.get<{ total: number | string }>("SELECT COUNT(*) AS total FROM users");
      expect(Number(userCount?.total)).toBe(4);
      expect(await count(api.db, "project_memberships", tenantId)).toBe(3);
      expect(await count(api.db, "gateway_nodes", tenantId)).toBe(3);
      expect(await count(api.db, "api_tokens", tenantId)).toBe(2);
      expect(await count(api.db, "outbound_webhooks", tenantId)).toBe(1);
      expect(await count(api.db, "webhook_deliveries", tenantId)).toBe(3);
      expect(await count(api.db, "change_requests", tenantId)).toBe(3);
      expect(await count(api.db, "audit_logs", tenantId)).toBe(18);
      expect(await api.db.all("SELECT id FROM llm_providers")).toEqual([]);

      const changeStatuses = await api.db.all<{ status: string; kind: string }>(
        "SELECT status, kind FROM change_requests ORDER BY status ASC",
      );
      expect(changeStatuses.map((row) => row.status).sort()).toEqual([
        "applied",
        "pending",
        "rejected",
      ]);
      expect(changeStatuses.find((row) => row.status === "pending")?.kind).toBe(
        "telemetry.source.activate",
      );

      const auditRange = await api.db.get<{ days: number | string; total: number | string }>(
        `SELECT COUNT(DISTINCT substr(created_at, 1, 10)) AS days, COUNT(*) AS total
         FROM audit_logs WHERE tenant_id = ?`,
        [tenantId],
      );
      expect(Number(auditRange?.days)).toBe(14);
      expect(Number(auditRange?.total)).toBe(18);

      const webhook = await api.db.get<{ enabled: number | boolean; events: string }>(
        "SELECT enabled, events FROM outbound_webhooks WHERE tenant_id = ?",
        [tenantId],
      );
      expect(Boolean(webhook?.enabled)).toBe(false);
      expect(JSON.parse(webhook!.events)).toEqual([
        "experiment.guardrail_breached",
        "eval.gate_failed",
      ]);

      const adminHeaders = await login(api.app, "admin@verqua.dev");
      const gatewaysRes = await api.app.request("/api/platform/gateways", {
        headers: adminHeaders,
      });
      expect(gatewaysRes.status).toBe(200);
      const gatewaysBody = (await gatewaysRes.json()) as {
        items: Array<{ node_id: string; status: string }>;
      };
      expect(gatewaysBody.items).toHaveLength(3);
      expect(
        gatewaysBody.items.filter((item) => item.status === "online").map((item) => item.node_id).sort(),
      ).toEqual(["gw-prod-cn-east-1", "gw-prod-cn-east-2"]);
      expect(gatewaysBody.items.find((item) => item.node_id === "gw-staging-01")?.status).toBe(
        "stale",
      );

      /* Telemetry ----------------------------------------------------- */
      expect(await count(api.db, "tel_ingest_keys", tenantId)).toBe(3);
      expect(await count(api.db, "tel_metrics_sources", tenantId)).toBe(2);
      expect(await count(api.db, "tel_metrics_sync_runs", tenantId)).toBe(5);
      expect(await count(api.db, "tel_query_metrics_daily", tenantId)).toBe(392);
      expect(await count(api.db, "tel_query_metrics_hourly", tenantId)).toBe(480);
      expect(await count(api.db, "tel_item_daily_stats", tenantId)).toBeGreaterThan(0);
      const telEvents = await count(api.db, "tel_events", tenantId);
      expect(telEvents).toBeGreaterThanOrEqual(3600);
      expect(telEvents).toBeLessThanOrEqual(4800);

      const eventNames = await api.db.all<{ event_name: string }>(
        "SELECT DISTINCT event_name FROM tel_events WHERE tenant_id = ? ORDER BY event_name ASC",
        [tenantId],
      );
      expect(eventNames.map((row) => row.event_name)).toEqual([
        "ai_answer_citation_click",
        "ai_answer_feedback",
        "ai_answer_impression",
        "click",
        "conversion",
        "feedback",
        "impression",
        "search",
        "zero_result",
      ]);
      const eventUnits = await api.db.get<{ total: number | string; projects: number | string }>(
        `SELECT COUNT(DISTINCT unit_id) AS total, COUNT(DISTINCT project_id) AS projects
         FROM tel_events WHERE tenant_id = ?`,
        [tenantId],
      );
      expect(Number(eventUnits?.total)).toBeGreaterThanOrEqual(200);
      expect(Number(eventUnits?.projects)).toBe(2);

      const dailyDays = await api.db.get<{ total: number | string; spans: number | string; lo: string; hi: string }>(
        `SELECT COUNT(*) AS total, COUNT(DISTINCT bucket_start) AS spans,
                MIN(bucket_start) AS lo, MAX(bucket_start) AS hi
         FROM tel_query_metrics_daily WHERE tenant_id = ?`,
        [tenantId],
      );
      expect(Number(dailyDays?.spans)).toBe(14);
      expect(Date.parse(dailyDays!.hi) - Date.parse(dailyDays!.lo)).toBeGreaterThanOrEqual(13 * 86_400_000);

      const dailyRes = await api.app.request(
        `/api/telemetry/metrics/queries?project_id=proj_demo_main&query=${encodeURIComponent("iphone16pro")}` +
          `&from=${encodeURIComponent("2026-12-01T00:00:00.000Z")}` +
          `&to=${encodeURIComponent("2026-12-16T00:00:00.000Z")}&granularity=day`,
        { headers: adminHeaders },
      );
      expect(dailyRes.status).toBe(200);
      const dailyBody = (await dailyRes.json()) as {
        items: Array<{
          known: boolean;
          buckets: Array<{ zero_result_rate: number; ctr: number; pv: number }>;
          provenance: { sources: string[] };
        }>;
      };
      expect(dailyBody.items[0]?.known).toBe(true);
      expect(dailyBody.items[0]?.buckets).toHaveLength(14);
      expect(dailyBody.items[0]?.buckets[0]!.zero_result_rate).toBeGreaterThan(0.25);
      expect(dailyBody.items[0]?.buckets[13]!.zero_result_rate).toBeLessThan(0.05);
      expect(dailyBody.items[0]?.buckets[13]!.ctr).toBeGreaterThan(
        dailyBody.items[0]?.buckets[0]!.ctr,
      );
      expect(dailyBody.items[0]?.provenance.sources).toEqual(["embedded"]);

      const hourlyRes = await api.app.request(
        `/api/telemetry/metrics/queries?project_id=proj_demo_main&query=${encodeURIComponent("无线降噪耳机")}` +
          `&from=${encodeURIComponent("2026-12-13T09:00:00.000Z")}` +
          `&to=${encodeURIComponent("2026-12-15T09:00:00.000Z")}&granularity=hour`,
        { headers: adminHeaders },
      );
      const hourlyBody = (await hourlyRes.json()) as {
        items: Array<{ known: boolean; buckets: unknown[] }>;
      };
      expect(hourlyBody.items[0]?.known).toBe(true);
      expect(hourlyBody.items[0]?.buckets.length).toBeGreaterThanOrEqual(40);

      /* Eval ---------------------------------------------------------- */
      expect(await count(api.db, "eval_queries", tenantId)).toBe(30);
      const mainQueryCount = await api.db.get<{ total: number | string }>(
        "SELECT COUNT(*) AS total FROM eval_queries WHERE tenant_id = ? AND project_id = 'proj_demo_main'",
        [tenantId],
      );
      expect(Number(mainQueryCount?.total)).toBe(24);
      const mainQueryTypes = await api.db.all<{ query_type: string; total: number | string }>(
        `SELECT query_type, COUNT(*) AS total FROM eval_queries
         WHERE tenant_id = ? AND project_id = 'proj_demo_main'
         GROUP BY query_type ORDER BY query_type ASC`,
        [tenantId],
      );
      expect(
        Object.fromEntries(mainQueryTypes.map((row) => [row.query_type, Number(row.total)])),
      ).toEqual({ brand: 4, category: 3, head: 8, mid: 6, tail: 3 });

      expect(await count(api.db, "query_sets", tenantId)).toBe(3);
      expect(await count(api.db, "query_set_items", tenantId)).toBe(24);
      expect(await count(api.db, "eval_rounds", tenantId)).toBe(5);
      expect(await count(api.db, "eval_items", tenantId)).toBe(108);
      expect(await count(api.db, "eval_judgments", tenantId)).toBe(108);
      expect(await count(api.db, "eval_gold_labels", tenantId)).toBe(50);
      const standardCount = await api.db.get<{ total: number | string }>(
        "SELECT COUNT(*) AS total FROM eval_gold_labels WHERE tenant_id = ? AND is_standard = ?",
        [tenantId, 1],
      );
      expect(Number(standardCount?.total)).toBe(10);
      expect(await count(api.db, "eval_calibration_runs", tenantId)).toBe(2);
      const calibrations = await api.db.all<{ kappa: number; ece: number; status: string }>(
        "SELECT kappa, ece, status FROM eval_calibration_runs WHERE tenant_id = ? ORDER BY created_at ASC",
        [tenantId],
      );
      expect(calibrations.map((row) => row.status)).toEqual(["completed", "completed"]);
      expect(calibrations[1]!.kappa).toBeGreaterThan(calibrations[0]!.kappa);
      expect(calibrations[1]!.ece).toBeLessThan(calibrations[0]!.ece);

      expect(await count(api.db, "eval_rater_qualifications", tenantId)).toBe(2);
      expect(await count(api.db, "eval_exam_attempts", tenantId)).toBe(10);
      const qcStats = await api.db.get<{ served: number | string; correct: number | string }>(
        `SELECT COUNT(*) AS served,
                SUM(CASE WHEN is_correct = 1 THEN 1 ELSE 0 END) AS correct
         FROM eval_golden_results
         WHERE tenant_id = ? AND project_id = 'proj_demo_main' AND context = 'in_task'`,
        [tenantId],
      );
      expect(Number(qcStats?.served)).toBe(20);
      expect(Number(qcStats?.correct)).toBe(18);

      const activeItemCounts = await api.db.get<{ total: number | string; judged: number | string }>(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN EXISTS (
                  SELECT 1 FROM eval_judgments j WHERE j.tenant_id = i.tenant_id AND j.round_id = i.round_id AND j.item_row_id = i.id
                ) THEN 1 ELSE 0 END) AS judged
         FROM eval_items i WHERE i.tenant_id = ? AND i.round_id = 'evr_demo_active'`,
        [tenantId],
      );
      expect(Number(activeItemCounts?.total)).toBe(16);
      expect(Number(activeItemCounts?.judged)).toBe(8);
      const disagreements = await api.db.get<{ total: number | string }>(
        `SELECT COUNT(*) AS total FROM (
           SELECT item_row_id FROM eval_judgments
           WHERE tenant_id = ? AND round_id = 'evr_demo_active' AND source = 'human'
           GROUP BY item_row_id HAVING COUNT(*) >= 2 AND MAX(grade) - MIN(grade) >= 2
         )`,
        [tenantId],
      );
      expect(Number(disagreements?.total)).toBe(3);

      const resample = await api.db.all<{ status: string; total: number | string }>(
        "SELECT status, COUNT(*) AS total FROM eval_resample_tasks WHERE tenant_id = ? GROUP BY status ORDER BY status",
        [tenantId],
      );
      expect(
        Object.fromEntries(resample.map((row) => [row.status, Number(row.total)])),
      ).toEqual({ pending: 2, submitted: 2 });

      const gates = await api.db.all<{ id: string; verdict: string; metrics: string; regressed_queries: string }>(
        "SELECT id, verdict, metrics, regressed_queries FROM eval_gate_runs WHERE tenant_id = ? ORDER BY created_at DESC",
        [tenantId],
      );
      expect(gates).toHaveLength(4);
      expect(gates[0]).toMatchObject({ id: "gate_demo_v2_retry_pass", verdict: "pass" });
      expect(JSON.parse(gates[0]!.metrics)).toMatchObject({ candidate_ndcg: 0.842 });
      const failedGate = gates.find((gate) => gate.verdict === "fail");
      expect(failedGate?.id).toBe("gate_demo_v2_fail");
      expect(JSON.parse(failedGate!.regressed_queries)).toHaveLength(2);

      /* Cases --------------------------------------------------------- */
      expect(await count(api.db, "case_clusters", tenantId)).toBe(9);
      expect(await count(api.db, "case_items", tenantId)).toBe(22);
      expect(await count(api.db, "case_attributions", tenantId)).toBe(11);
      expect(await count(api.db, "case_history_events", tenantId)).toBeGreaterThanOrEqual(25);

      const clusterStatuses = await api.db.all<{ status: string }>(
        "SELECT DISTINCT status FROM case_clusters WHERE tenant_id = ?",
        [tenantId],
      );
      expect(new Set(clusterStatuses.map((row) => row.status))).toEqual(
        new Set(["open", "attributed", "fixing", "verified", "closed"]),
      );
      const clusterBuckets = await api.db.all<{ signal_bucket: string }>(
        "SELECT DISTINCT signal_bucket FROM case_clusters WHERE tenant_id = ?",
        [tenantId],
      );
      expect(clusterBuckets.map((row) => row.signal_bucket)).toContain("policy_risk");
      const caseSources = await api.db.all<{ source: string }>(
        "SELECT DISTINCT source FROM case_items WHERE tenant_id = ?",
        [tenantId],
      );
      expect(new Set(caseSources.map((row) => row.source))).toEqual(
        new Set(["queryjudge", "online_signal", "feedback", "gateway_zero_result"]),
      );
      const caseProjects = await api.db.all<{ project_id: string; total: number | string }>(
        "SELECT project_id, COUNT(*) AS total FROM case_items WHERE tenant_id = ? GROUP BY project_id ORDER BY project_id",
        [tenantId],
      );
      expect(
        Object.fromEntries(caseProjects.map((row) => [row.project_id, Number(row.total)])),
      ).toEqual({ proj_demo_main: 18, proj_demo_shop: 4 });

      const mergeSuggestion = await api.db.get<{ payload_json: string }>(
        `SELECT payload_json FROM case_history_events
         WHERE tenant_id = ? AND payload_json LIKE '%ai_merge_suggestion%' LIMIT 1`,
        [tenantId],
      );
      expect(JSON.parse(mergeSuggestion!.payload_json)).toMatchObject({
        type: "ai_merge_suggestion",
        status: "pending",
      });

      const casesOverviewRes = await api.app.request(
        "/api/cases/overview?project_id=proj_demo_main&days=7",
        { headers: adminHeaders },
      );
      expect(casesOverviewRes.status).toBe(200);
      const casesOverview = (await casesOverviewRes.json()) as {
        kpis: { live_metrics_clusters: number; live_metrics_coverage: number };
        type_distribution: Array<{ signal_bucket: string; cluster_count: number }>;
        status_progress: Array<{ status: string; cluster_count: number }>;
      };
      expect(casesOverview.kpis.live_metrics_clusters).toBeGreaterThan(0);
      expect(casesOverview.kpis.live_metrics_coverage).toBeGreaterThan(0);
      expect(
        casesOverview.type_distribution.find((entry) => entry.signal_bucket === "policy_risk")
          ?.cluster_count,
      ).toBe(1);
      expect(casesOverview.status_progress.every((entry) => entry.cluster_count > 0)).toBe(true);

      const clusterRes = await api.app.request(
        "/api/cases/clusters?project_id=proj_demo_main",
        { headers: adminHeaders },
      );
      const clusterBody = (await clusterRes.json()) as {
        total: number;
        queue_counts: Record<string, number>;
      };
      expect(clusterBody.total).toBe(7);
      expect(clusterBody.queue_counts.pending_attribution).toBe(2);
      expect(clusterBody.queue_counts.merge_suggestion).toBe(2);
      expect(clusterBody.queue_counts.handoff_sent).toBe(4);
      expect(clusterBody.queue_counts.to_verify).toBe(3);

      /* Rules / pipelines / autopilot --------------------------------- */
      expect(await count(api.db, "rule_sets", tenantId)).toBe(6);
      expect(await count(api.db, "rule_items", tenantId)).toBe(19);
      expect(await count(api.db, "rule_releases", tenantId)).toBe(6);
      expect(await count(api.db, "rule_approvals", tenantId)).toBe(5);
      expect(await count(api.db, "rule_blocklist_entries", tenantId)).toBe(4);
      expect(await count(api.db, "rule_pipeline_profiles", tenantId)).toBe(4);
      expect(await count(api.db, "rule_pipeline_versions", tenantId)).toBe(7);
      expect(await count(api.db, "rule_merge_batches", tenantId)).toBe(1);
      expect(await count(api.db, "rule_autopilot_runs", tenantId)).toBe(6);

      const overlayLifecycles = await api.db.all<{ lifecycle_status: string }>(
        "SELECT DISTINCT lifecycle_status FROM rule_sets WHERE tenant_id = ? AND kind = 'overlay' ORDER BY lifecycle_status",
        [tenantId],
      );
      expect(overlayLifecycles.map((row) => row.lifecycle_status)).toEqual([
        "absorbed",
        "active",
        "archived",
      ]);

      const ovPhoneOps = await api.db.all<{ op: string }>(
        "SELECT DISTINCT op FROM rule_items WHERE tenant_id = ? AND ruleset_id = 'rs_demo_ov_phone' ORDER BY op",
        [tenantId],
      );
      expect(ovPhoneOps.map((row) => row.op)).toEqual(["add", "disable", "override"]);

      const absorbedSynItems = await api.db.all<{ id: string }>(
        "SELECT id FROM rule_items WHERE tenant_id = ? AND ruleset_id = 'rs_demo_ov_synonym'",
        [tenantId],
      );
      expect(absorbedSynItems).toHaveLength(1);

      const mainRuleTypes = await api.db.all<{ type: string; group_name: string | null }>(
        "SELECT type, group_name FROM rule_items WHERE tenant_id = ? AND ruleset_id = 'rs_demo_main'",
        [tenantId],
      );
      expect(mainRuleTypes).toHaveLength(10);
      expect(new Set(mainRuleTypes.map((row) => row.type))).toEqual(
        new Set(["rewrite", "synonym", "fallback", "boost", "bury", "pin", "block"]),
      );
      expect(new Set(mainRuleTypes.map((row) => row.group_name))).toEqual(
        new Set(["同义词与改写", "排序调优", "兜底与安全"]),
      );
      const keyboardBoost = await api.db.get<{ conditions_json: string }>(
        "SELECT conditions_json FROM rule_items WHERE id = 'rul_demo_boost_keyboard'",
      );
      expect(JSON.parse(keyboardBoost!.conditions_json)).toEqual({
        device: ["mobile", "desktop"],
      });
      const headphonePin = await api.db.get<{ starts_at: string | null; expires_at: string | null }>(
        "SELECT starts_at, expires_at FROM rule_items WHERE id = 'rul_demo_pin_headphone'",
      );
      expect(headphonePin?.starts_at).toBeTruthy();
      expect(headphonePin?.expires_at).toBeTruthy();

      const releases = await api.db.all<{ ruleset_version: string; status: string; conflict_summary_json: string }>(
        "SELECT ruleset_version, status, conflict_summary_json FROM rule_releases WHERE tenant_id = ? ORDER BY ruleset_version",
        [tenantId],
      );
      expect(
        Object.fromEntries(releases.map((row) => [row.ruleset_version, row.status])),
      ).toEqual({
        "rp-main-search-main-v1": "active",
        "rp-main-search-main-v2": "pending_approval",
        "rp-main-search-main-v3": "draft",
        "rp-main-search-ov-campaign-v1": "published_experiment",
        "rp-main-search-ov-phone-v1": "published_experiment",
        "rp-shop-search-default-v1": "active",
      });
      const v1Release = releases.find((row) => row.ruleset_version === "rp-main-search-main-v1");
      const v1ReleaseRow = await api.db.get<{ merge_batch_id: string | null }>(
        "SELECT merge_batch_id FROM rule_releases WHERE tenant_id = ? AND ruleset_version = 'rp-main-search-main-v1'",
        [tenantId],
      );
      expect(v1ReleaseRow?.merge_batch_id).toBe("mb_demo_001");
      expect(v1Release).toBeTruthy();
      const v3Release = releases.find((row) => row.ruleset_version === "rp-main-search-main-v3");
      const v3Conflicts = JSON.parse(v3Release!.conflict_summary_json) as {
        warnings: Array<{ code: string; rule_ids: string[] }>;
      };
      expect(v3Conflicts.warnings.some((entry) => entry.code === "pin_globally_blocked")).toBe(true);

      const pendingApproval = await api.db.get<{ status: string; requested_by: string; approver_id: string | null }>(
        "SELECT status, requested_by, approver_id FROM rule_approvals WHERE tenant_id = ? AND ruleset_version = 'rp-main-search-main-v2'",
        [tenantId],
      );
      expect(pendingApproval?.status).toBe("pending");
      expect(pendingApproval?.approver_id).toBeNull();

      const pipelines = await api.db.all<{ id: string; slug: string; active_version: string; draft_definition_json: string }>(
        "SELECT id, slug, active_version, draft_definition_json FROM rule_pipeline_profiles WHERE tenant_id = ? ORDER BY slug",
        [tenantId],
      );
      expect(pipelines.map((row) => row.slug)).toEqual([
        "fast-lexical",
        "ltr-gmv-rank",
        "multi-recall-demo",
        "semantic-rerank",
      ]);
      expect(pipelines.find((row) => row.slug === "fast-lexical")?.active_version).toBe(
        "pl-fast-lexical-v1",
      );
      expect(pipelines.find((row) => row.slug === "multi-recall-demo")?.active_version).toBe(
        "pl-multi-recall-demo-v1",
      );
      expect(pipelines.find((row) => row.slug === "ltr-gmv-rank")?.active_version).toBeNull();
      const pipelineVersions = await api.db.all<{ pipeline_version: string; status: string }>(
        "SELECT pipeline_version, status FROM rule_pipeline_versions WHERE tenant_id = ? ORDER BY pipeline_version",
        [tenantId],
      );
      expect(
        Object.fromEntries(pipelineVersions.map((row) => [row.pipeline_version, row.status])),
      ).toEqual({
        "pl-fast-lexical-v1": "active",
        "pl-ltr-gmv-rank-v1": "published_experiment",
        "pl-multi-recall-demo-v1": "active",
        "pl-multi-recall-demo-v2": "pending_approval",
        "pl-semantic-rerank-v1": "active",
        "pl-semantic-rerank-v2": "pending_approval",
        "pl-semantic-rerank-v3": "draft",
      });

      const suggestionsRes = await api.app.request(
        "/api/rules/ai/suggestions?project_id=proj_demo_main",
        { headers: adminHeaders },
      );
      expect(suggestionsRes.status).toBe(200);
      const suggestionsBody = (await suggestionsRes.json()) as {
        items: Array<{ id: string; status: string; rules: unknown[] }>;
      };
      expect(suggestionsBody.items).toHaveLength(2);
      expect(suggestionsBody.items.every((item) => item.status === "ready")).toBe(true);
      expect(suggestionsBody.items.every((item) => item.rules.length > 0)).toBe(true);

      const runs = await api.db.all<{ id: string; status: string; steps_json: string }>(
        "SELECT id, status, steps_json FROM rule_autopilot_runs WHERE tenant_id = ? AND kind = 'run' ORDER BY id",
        [tenantId],
      );
      expect(Object.fromEntries(runs.map((row) => [row.id, row.status]))).toEqual({
        run_demo_done: "completed",
        run_demo_failed: "gate_failed",
        run_demo_model_track: "model_track_recommended",
        run_demo_waiting: "waiting_gate",
      });
      const modelTrackRun = await api.db.get<{
        status: string;
        source_cluster_id: string;
        source_query: string;
        source_ref_json: string;
      }>(
        "SELECT status, source_cluster_id, source_query, source_ref_json FROM rule_autopilot_runs WHERE id = 'run_demo_model_track'",
      );
      expect(modelTrackRun).toMatchObject({
        status: "model_track_recommended",
        source_cluster_id: DEMO_CLUSTER_TAIL_CTR,
        source_query: "旅行双肩包防盗",
      });
      expect(JSON.parse(modelTrackRun!.source_ref_json)).toMatchObject({
        root_cause_category: "ranking",
        confidence: 87,
        cluster_context: {
          cluster_id: DEMO_CLUSTER_TAIL_CTR,
          root_cause_category: "ranking",
          confidence: 87,
        },
      });

      /* Ranking models & endpoints ----------------------------------- */
      expect(await count(api.db, "ranking_models", tenantId)).toBe(4);
      expect(await count(api.db, "ranking_model_versions", tenantId)).toBe(7);
      expect(await count(api.db, "ranking_training_jobs", tenantId)).toBe(4);
      expect(await count(api.db, "ranking_endpoints", tenantId)).toBe(4);
      const rankingModelProjects = await api.db.all<{
        id: string;
        project_id: string;
        active_version_id: string;
      }>(
        "SELECT id, project_id, active_version_id FROM ranking_models WHERE tenant_id = ? ORDER BY id",
        [tenantId],
      );
      expect(
        rankingModelProjects.map((row) => [row.id, row.project_id, row.active_version_id]),
      ).toEqual([
        ["rkm_demo_bge_rerank", "proj_demo_main", "rmv_demo_bge_v2"],
        ["rkm_demo_din_deep", "proj_demo_main", "rmv_demo_din_v1"],
        ["rkm_demo_main_gmv", "proj_demo_main", "rmv_demo_gmv_v3"],
        ["rkm_demo_shop_flagship", "proj_demo_shop", "rmv_demo_shop_v1"],
      ]);
      const gmvV3 = await api.db.get<{ metrics_json: string; artifact_blob_base64: string; artifact_sha256: string }>(
        "SELECT metrics_json, artifact_blob_base64, artifact_sha256 FROM ranking_model_versions WHERE id = 'rmv_demo_gmv_v3'",
      );
      const gmvMetrics = JSON.parse(gmvV3!.metrics_json) as {
        ndcg_10: number;
        auc_cvr: number;
        feature_importances: Array<{ name: string; label: string; importance: number }>;
      };
      expect(gmvMetrics.ndcg_10).toBe(0.8692);
      expect(gmvMetrics.auc_cvr).toBe(0.796);
      expect(gmvMetrics.feature_importances).toHaveLength(12);
      expect(gmvMetrics.feature_importances[0]).toMatchObject({
        name: "ctr_7d",
        label: "近7天点击率",
        importance: 0.194,
      });
      expect(gmvV3!.artifact_blob_base64).toBeTruthy();
      expect(gmvV3!.artifact_sha256).toHaveLength(64);
      const endpointRows = await api.db.all<{
        slug: string;
        stage_kind: string;
        provider_mode: string;
        health: string;
        endpoint_url: string;
        bound_model_id: string;
        bound_version_id: string;
      }>(
        `SELECT slug, stage_kind, provider_mode, last_health_status AS health, endpoint_url,
                bound_model_id, bound_version_id
         FROM ranking_endpoints WHERE tenant_id = ? ORDER BY slug`,
        [tenantId],
      );
      expect(
        endpointRows.map((row) => [row.slug, row.stage_kind, row.provider_mode, row.health]),
      ).toEqual([
        ["bge-semantic-rerank", "rerank", "verqua_ranker", "healthy"],
        ["din-triton-cluster", "rank", "triton_v2", "degraded"],
        ["main-gmv-ranker", "rank", "verqua_ranker", "healthy"],
        ["shop-flagship-ranker", "rank", "verqua_ranker", "healthy"],
      ]);
      expect(
        endpointRows.find((row) => row.slug === "main-gmv-ranker")?.endpoint_url,
      ).toBe(`${DEMO_CONNECTOR_URL}/ranking/v1/score`);
      expect(
        endpointRows.find((row) => row.slug === "bge-semantic-rerank")?.endpoint_url,
      ).toBe(`${DEMO_CONNECTOR_URL}/ranking/v1/rerank`);
      expect(endpointRows.find((row) => row.slug === "din-triton-cluster")?.bound_model_id).toBe(
        "rkm_demo_din_deep",
      );
      const rankingHealthRes = await api.app.request(
        "/api/platform/projects/proj_demo_main/ranking/datasets/health",
        {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({ days: 30, objective_preset: "gmv" }),
        },
      );
      expect(rankingHealthRes.status).toBe(200);
      const rankingHealth = (await rankingHealthRes.json()) as {
        stats: {
          total_rows: number;
          valid_queries: number;
          gold_label_count: number;
          feature_missing_rate: number;
          rank_completeness: number;
          warnings: Array<{ code: string }>;
        };
      };
      expect(rankingHealth.stats.total_rows).toBeGreaterThanOrEqual(2200);
      expect(rankingHealth.stats.valid_queries).toBeGreaterThanOrEqual(22);
      expect(rankingHealth.stats.valid_queries).toBeLessThanOrEqual(24);
      expect(rankingHealth.stats.gold_label_count).toBe(50);
      expect(rankingHealth.stats.feature_missing_rate).toBeLessThanOrEqual(0.02);
      expect(rankingHealth.stats.rank_completeness).toBeGreaterThanOrEqual(0.95);
      expect(
        rankingHealth.stats.warnings.some((warning) => warning.code === "high_feature_missing_rate"),
      ).toBe(false);

      /* Experiments --------------------------------------------------- */
      expect(await count(api.db, "exp_layers", tenantId)).toBe(4);
      expect(await count(api.db, "exp_experiments", tenantId)).toBe(7);
      const variantCount = await api.db.get<{ total: number | string }>(
        `SELECT COUNT(*) AS total FROM exp_variants v
         INNER JOIN exp_experiments e ON e.id = v.experiment_id
         WHERE e.tenant_id = ?`,
        [tenantId],
      );
      expect(Number(variantCount?.total)).toBe(14);
      expect(await count(api.db, "exp_alerts", tenantId)).toBe(1);
      expect(await count(api.db, "exp_conclusions", tenantId)).toBe(1);
      expect(await count(api.db, "exp_lifecycle_events", tenantId)).toBe(7);
      expect(await count(api.db, "exp_events", tenantId)).toBeGreaterThan(5000);
      const ltrExperiment = await api.db.get<{ status: string; name: string }>(
        "SELECT status, name FROM exp_experiments WHERE id = 'exp_demo_ltr_gmv_v3'",
      );
      expect(ltrExperiment).toMatchObject({
        status: "draft",
        name: "主搜 GMV 精排模型 v3 灰度实验",
      });
      const ltrVariant = await api.db.get<{ algorithm_params_json: string; payload: string }>(
        "SELECT algorithm_params_json, payload FROM exp_variants WHERE experiment_id = 'exp_demo_ltr_gmv_v3' AND variant_key = 'ltr_gmv_v3'",
      );
      expect(JSON.parse(ltrVariant!.algorithm_params_json)).toEqual({
        pipeline: { profile: "ltr-gmv-rank", version: "pl-ltr-gmv-rank-v1" },
      });
      expect(JSON.parse(ltrVariant!.payload)).toMatchObject({
        ranking_model_id: "rkm_demo_main_gmv",
        ranking_model_version_id: "rmv_demo_gmv_v3",
      });

      const rankReport = await computeExperimentReport(
        api.db,
        tenantId,
        "exp_demo_search_rank",
        ANCHOR,
      );
      expect(rankReport?.status).toBe("running");
      expect(rankReport?.daily_series.length).toBeGreaterThanOrEqual(10);
      const ctrTreatment = rankReport?.ctr.variants.find((variant) => variant.variant_key === "v2");
      expect(ctrTreatment?.significance).toBe("significant_positive");
      expect(ctrTreatment?.p_value).toBeLessThan(0.05);
      expect(ctrTreatment?.relative_lift).toBeGreaterThan(0.25);
      const cvrTreatment = rankReport?.conversion_rate.variants.find(
        (variant) => variant.variant_key === "v2",
      );
      expect(cvrTreatment?.significance).toBe("significant_positive");
      expect(cvrTreatment?.p_value).toBeLessThan(0.05);
      expect(rankReport?.srm.p_value).toBeGreaterThan(0.3);
      expect(rankReport?.srm.breached).toBe(false);
      expect(rankReport?.guardrails.breached).toBe(false);
      expect(rankReport?.segment_breakdown).toHaveLength(6);
      expect(
        rankReport?.variants.find((variant) => variant.variant_key === "v2")?.rewrite_rate,
      ).toBeGreaterThan(0);
      expect(
        rankReport?.variants.find((variant) => variant.variant_key === "control")?.p95_latency_ms,
      ).toBeLessThanOrEqual(50);
      expect(rankReport?.suggested_conclusion.type).toBe("rollout");

      const rerankReport = await computeExperimentReport(
        api.db,
        tenantId,
        "exp_demo_rerank_guardrail",
        ANCHOR,
      );
      expect(rerankReport?.guardrails.breached).toBe(true);
      expect(rerankReport?.guardrails.breached_types).toContain("zero_result");
      expect(rerankReport?.guardrail_zero_result?.breached).toBe(true);
      expect(rerankReport?.guardrail_zero_result?.breaching_variants).toContain("rerank_v2");
      expect(rerankReport?.alerts.some((alert) => alert.status === "open" && alert.severity === "critical")).toBe(
        true,
      );
      expect(rerankReport?.suggested_conclusion.type).toBe("rollback");

      const synonymReport = await computeExperimentReport(
        api.db,
        tenantId,
        "exp_demo_synonym_v1",
        ANCHOR,
      );
      expect(synonymReport?.status).toBe("concluded");
      expect(synonymReport?.daily_series.length).toBeGreaterThanOrEqual(7);
      const conclusion = await api.db.get<{
        decision: string;
        variant_key: string;
        human_confirmed: number | boolean;
        evidence: string;
      }>(
        "SELECT decision, variant_key, human_confirmed, evidence FROM exp_conclusions WHERE experiment_id = 'exp_demo_synonym_v1'",
      );
      expect(conclusion).toMatchObject({ decision: "rollout", variant_key: "v1" });
      expect(Boolean(conclusion?.human_confirmed)).toBe(true);
      expect(JSON.parse(conclusion!.evidence)).toMatchObject({
        cluster_ids: ["clu_demo_phone_case", "clu_demo_zero_sleeve"],
      });

      const mobileReport = await computeExperimentReport(
        api.db,
        tenantId,
        "exp_demo_mobile_boost",
        ANCHOR,
      );
      expect(mobileReport?.status).toBe("paused");
      expect(mobileReport?.daily_series.length).toBeGreaterThanOrEqual(4);
      expect(
        mobileReport?.ctr.variants.find((variant) => !variant.is_control)?.significance,
      ).toBe("not_significant");
      const shopReport = await computeExperimentReport(
        api.db,
        tenantId,
        "exp_demo_shop_flagship",
        ANCHOR,
      );
      expect(shopReport?.status).toBe("draft");
      expect(shopReport?.summary.exposures).toBe(0);

      const alertRes = await api.app.request("/api/experiments/alerts?project_id=proj_demo_main", {
        headers: adminHeaders,
      });
      expect(alertRes.status).toBe(200);
      const alertBody = (await alertRes.json()) as {
        items: Array<{ alert_type: string; severity: string; status: string; suggested_conclusion: string }>;
      };
      expect(alertBody.items).toEqual([
        expect.objectContaining({
          alert_type: "zero_result_guardrail",
          severity: "critical",
          status: "open",
          suggested_conclusion: "rollback",
        }),
      ]);

      /* SKU cross-consistency ----------------------------------------- */
      const catalogIds = new Set(getDemoCatalog().map((product) => product.item_id));
      const referenced = new Set<string>();
      for (const id of Object.values(DEMO_SKUS)) {
        expect(catalogIds.has(id), `DEMO_SKUS ${id}`).toBe(true);
        referenced.add(id);
      }
      const referencedQueries: Array<{ sql: string; column: string }> = [
        { sql: "SELECT item_id AS value FROM eval_items WHERE tenant_id = ?", column: "item_id" },
        { sql: "SELECT item_id AS value FROM eval_gold_labels WHERE tenant_id = ?", column: "item_id" },
        { sql: "SELECT item_id AS value FROM exp_events WHERE tenant_id = ? AND item_id IS NOT NULL", column: "item_id" },
        { sql: "SELECT item_id AS value FROM tel_events WHERE tenant_id = ? AND item_id IS NOT NULL", column: "item_id" },
      ];
      for (const query of referencedQueries) {
        const rows = await api.db.all<{ value: string }>(query.sql, [tenantId]);
        for (const row of rows) {
          expect(catalogIds.has(row.value), `${query.column} ${row.value}`).toBe(true);
          referenced.add(row.value);
        }
      }
      const snapshotRows = await api.db.all<{ snapshot_items_json: string }>(
        "SELECT snapshot_items_json FROM case_items WHERE tenant_id = ?",
        [tenantId],
      );
      for (const row of snapshotRows) {
        const snapshot = JSON.parse(row.snapshot_items_json) as Array<{ item_id?: string }>;
        expect(snapshot.length).toBeGreaterThan(0);
        for (const item of snapshot) {
          expect(item.item_id && catalogIds.has(item.item_id), `snapshot ${item.item_id}`).toBe(true);
          if (item.item_id) referenced.add(item.item_id);
        }
      }
      const payloadRows = await api.db.all<{ payload_json: string }>(
        "SELECT payload_json FROM rule_items WHERE tenant_id = ?",
        [tenantId],
      );
      for (const row of payloadRows) {
        for (const id of collectSkuStrings(JSON.parse(row.payload_json))) {
          expect(catalogIds.has(id), `rule payload ${id}`).toBe(true);
          referenced.add(id);
        }
      }
      const suggestionRows = await api.db.all<{ rules_json: string }>(
        "SELECT rules_json FROM rule_autopilot_runs WHERE tenant_id = ?",
        [tenantId],
      );
      for (const row of suggestionRows) {
        for (const id of collectSkuStrings(JSON.parse(row.rules_json))) {
          expect(catalogIds.has(id), `autopilot rule ${id}`).toBe(true);
          referenced.add(id);
        }
      }
      expect(referenced.size).toBeGreaterThan(20);

      /* API surfaces return the seeded data --------------------------- */
      const [projectsRes, clustersRes, rulesetsRes, experimentsRes] = await Promise.all([
        api.app.request("/api/platform/projects", { headers: adminHeaders }),
        api.app.request("/api/cases/clusters", { headers: adminHeaders }),
        api.app.request("/api/rules/rulesets", { headers: adminHeaders }),
        api.app.request("/api/experiments/experiments", { headers: adminHeaders }),
      ]);
      expect(((await projectsRes.json()) as { items: unknown[] }).items).toHaveLength(2);
      expect(((await clustersRes.json()) as { items: unknown[] }).items).toHaveLength(9);
      expect(((await rulesetsRes.json()) as { items: unknown[] }).items).toHaveLength(6);
      expect(((await experimentsRes.json()) as { items: unknown[] }).items).toHaveLength(7);

      const overviewRes = await api.app.request(
        "/api/rules/pipeline/overview?project_id=proj_demo_main",
        { headers: adminHeaders },
      );
      expect(overviewRes.status).toBe(200);
      const overviewBody = (await overviewRes.json()) as {
        pipelines: Array<{
          slug: string;
          stages: Array<{ stage_id: string; kind: string; parallel_group?: string }>;
        }>;
        branches: Array<{
          experiment_id: string | null;
          variant_key: string | null;
          reuses_default_pipeline: boolean;
          pipeline_profile: string;
          overlay_ruleset_version: string | null;
        }>;
      };
      const multiRecallPipeline = overviewBody.pipelines.find((p) => p.slug === "multi-recall-demo");
      expect(multiRecallPipeline).toBeDefined();
      expect(
        multiRecallPipeline!.stages
          .filter((s) => s.parallel_group === "main_recall")
          .map((s) => s.stage_id),
      ).toEqual(["primary_recall", "broad_recall"]);
      expect(
        multiRecallPipeline!.stages.find((s) => s.kind === "fusion")?.stage_id,
      ).toBe("recall_fusion");

      const multiVersionRow = await api.db.get<{ definition_json: string }>(
        "SELECT definition_json FROM rule_pipeline_versions WHERE tenant_id = ? AND pipeline_version = 'pl-multi-recall-demo-v1'",
        [tenantId],
      );
      expect(multiVersionRow).toBeDefined();
      const multiDef = JSON.parse(multiVersionRow!.definition_json) as PipelineDefinition;
      const multiPreview = await api.services.rules.preview({
        tenant_id: tenantId,
        project_id: "proj_demo_main",
        query: "无线降噪耳机",
        rules: [],
        pipeline: multiDef,
        adapter: createDemoAdapter({ mode: "in-process" }),
        top_k: 5,
      });
      const traces = multiPreview.result.stage_traces ?? [];
      expect(
        traces.filter((t) => t.parallel_group === "main_recall").map((t) => t.stage_id),
      ).toEqual(["primary_recall", "broad_recall"]);
      expect(traces.find((t) => t.stage_id === "recall_fusion")).toMatchObject({
        kind: "fusion",
        status: "ok",
      });
      expect(multiPreview.result.items.length).toBeGreaterThan(0);

      const rankV2 = overviewBody.branches.find(
        (b) => b.experiment_id === "exp_demo_search_rank" && b.variant_key === "v2",
      );
      expect(rankV2).toMatchObject({
        reuses_default_pipeline: true,
        pipeline_profile: "semantic-rerank",
        overlay_ruleset_version: "rp-main-search-ov-phone-v1",
      });
      const rerankV2 = overviewBody.branches.find(
        (b) => b.experiment_id === "exp_demo_rerank_guardrail" && b.variant_key === "rerank_v2",
      );
      expect(rerankV2).toMatchObject({
        reuses_default_pipeline: false,
        pipeline_profile: "fast-lexical",
      });
    } finally {
      await api.close();
    }
  });

  it("is strictly idempotent on second call and keeps all table counts unchanged", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      now: () => new Date(ANCHOR),
    });
    try {
      const first = await seedDemoData(api.db, { now: () => new Date(ANCHOR) });
      expect(first.seeded).toBe(true);
      const before = await snapshotCounts(api.db);
      for (const [table, value] of Object.entries(before)) {
        expect(value, table).toBeGreaterThan(0);
      }

      const second = await seedDemoData(api.db, { now: () => new Date(ANCHOR) });
      expect(second.seeded).toBe(false);
      expect(second.tenantId).toBe(first.tenantId);
      const after = await snapshotCounts(api.db);
      expect(after).toEqual(before);
    } finally {
      await api.close();
    }
  });

  it("produces deterministic seed output for the same anchor", async () => {
    const apiA = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      now: () => new Date(ANCHOR),
    });
    const apiB = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      now: () => new Date(ANCHOR),
    });
    try {
      const resA = await seedDemoData(apiA.db, { now: () => new Date(ANCHOR) });
      const resB = await seedDemoData(apiB.db, { now: () => new Date(ANCHOR) });
      expect(await snapshotCounts(apiA.db)).toEqual(await snapshotCounts(apiB.db));
      const reportA = await computeExperimentReport(
        apiA.db,
        resA.tenantId,
        "exp_demo_search_rank",
        ANCHOR,
      );
      const reportB = await computeExperimentReport(
        apiB.db,
        resB.tenantId,
        "exp_demo_search_rank",
        ANCHOR,
      );
      expect(reportA?.ctr).toEqual(reportB?.ctr);
      expect(reportA?.conversion_rate).toEqual(reportB?.conversion_rate);
      expect(reportA?.daily_series).toEqual(reportB?.daily_series);
      const dailyA = await apiA.db.all<{ id: string; pv: number; updated_at: string }>(
        "SELECT id, pv, updated_at FROM tel_query_metrics_daily ORDER BY id ASC LIMIT 50",
      );
      const dailyB = await apiB.db.all<{ id: string; pv: number; updated_at: string }>(
        "SELECT id, pv, updated_at FROM tel_query_metrics_daily ORDER BY id ASC LIMIT 50",
      );
      expect(dailyA).toEqual(dailyB);
    } finally {
      await apiA.close();
      await apiB.close();
    }
  });
});
