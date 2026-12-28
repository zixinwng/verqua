import { describe, expect, it } from "vitest";
import { signSessionToken } from "@verqua/platform";
import { queryHash } from "@verqua/shared";
import { createApi } from "../src/index.js";
import {
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
  seedTenant,
} from "./helpers.js";

const NOW = "2026-12-24T12:00:00.000Z";

async function setupProject(api: Awaited<ReturnType<typeof createApi>>, token: string) {
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const connectorRes = await api.app.request("/v1/platform/connectors", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "Demo", type: "demo", is_default: true }),
  });
  expect(connectorRes.status).toBe(201);
  const connector = ((await connectorRes.json()) as { item: { id: string } }).item;
  const projectRes = await api.app.request("/v1/platform/projects", {
    method: "POST",
    headers,
    body: JSON.stringify({
      name: "Main Search",
      slug: "main-search",
      primary_connector_id: connector.id,
      is_default: true,
    }),
  });
  expect(projectRes.status).toBe(201);
  return {
    headers,
    project: ((await projectRes.json()) as { item: { id: string } }).item,
  };
}

describe("overview command center API", () => {
  it("aggregates health, funnel, active experiments, inbox and admin approvals", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      now: () => new Date(NOW),
    });
    try {
      const seeded = await seedTenant(api.db);
      const { headers, project } = await setupProject(api, seeded.token);
      const at = "2026-12-22T00:00:00.000Z";

      // Telemetry current + previous windows with latency
      await api.services.telemetry.ingestEvents(seeded.tenantId, project.id, {
        events: [
          {
            event_id: "cur_1",
            event_name: "search",
            occurred_at: "2026-12-23T10:00:00.000Z",
            unit_id: "u1",
            query: "降噪耳机",
            result_count: 5,
            latency_ms: 120,
          },
          {
            event_id: "cur_2",
            event_name: "search",
            occurred_at: "2026-12-23T11:00:00.000Z",
            unit_id: "u2",
            query: "降噪耳机",
            result_count: 0,
            latency_ms: 300,
          },
          {
            event_id: "cur_click",
            event_name: "click",
            occurred_at: "2026-12-23T11:05:00.000Z",
            unit_id: "u2",
            query: "降噪耳机",
            rank: 1,
          },
          {
            event_id: "prev_1",
            event_name: "search",
            occurred_at: "2026-12-12T10:00:00.000Z",
            unit_id: "u3",
            query: "降噪耳机",
            result_count: 5,
          },
        ],
      });

      // Cases clusters: open queue + attributed split + recent closed
      await api.db.run(
        `INSERT INTO case_clusters (
           id, tenant_id, project_id, cluster_key, title, status, signal_bucket,
           root_cause_category, root_cause_summary, confidence, recommendation,
           affected_pv, case_count, centroid_embedding_json, assignee_id,
           linked_ruleset_version, linked_experiment_id, created_at, updated_at
         ) VALUES
           ('clu_open', ?, ?, 'k1', '未归因簇', 'open', 'zero_result', NULL, NULL, NULL, NULL, 120, 1, NULL, NULL, NULL, NULL, ?, ?),
           ('clu_syn', ?, ?, 'k2', '同义词簇', 'attributed', 'zero_result', 'synonym', NULL, NULL, NULL, 200, 2, NULL, NULL, NULL, NULL, ?, ?),
           ('clu_rank', ?, ?, 'k3', '排序簇', 'attributed', 'low_relevance', 'ranking', NULL, NULL, NULL, 300, 2, NULL, NULL, NULL, NULL, ?, ?),
           ('clu_closed', ?, ?, 'k4', '已修复簇', 'closed', 'low_relevance', 'synonym', NULL, NULL, NULL, 450, 1, NULL, NULL, NULL, NULL, ?, ?)`,
        [
          seeded.tenantId, project.id, at, at,
          seeded.tenantId, project.id, at, at,
          seeded.tenantId, project.id, at, at,
          seeded.tenantId, project.id, "2026-12-22T00:00:00.000Z", "2026-12-22T00:00:00.000Z",
        ],
      );

      // Eval gate for latest offline NDCG
      await api.db.run(
        `INSERT INTO eval_gate_runs (
           id, tenant_id, project_id, idempotency_key, request_fingerprint, mode, status, verdict,
           source_ref, baseline_round_id, candidate_round_id, thresholds, metrics, failed_checks,
           regressed_queries, callback_url, error_code, created_at, updated_at, completed_at
         ) VALUES ('gate_ov', ?, ?, 'idem_ov', 'fp', 'fast_llm', 'completed', 'pass', '{}', NULL, NULL, '{}', ?, '[]', '[]', NULL, NULL, ?, ?, ?)`,
        [
          seeded.tenantId,
          project.id,
          JSON.stringify({ candidate_ndcg: 0.842, baseline_ndcg: 0.8 }),
          at,
          at,
          at,
        ],
      );

      // Rules pending release + autopilot model-track decision
      const rulesetRes = await api.app.request("/api/rules/rulesets", {
        method: "POST",
        headers,
        body: JSON.stringify({ project_id: project.id, slug: "main", name: "Main" }),
      });
      expect(rulesetRes.status).toBe(201);
      const ruleset = ((await rulesetRes.json()) as { id: string });
      await api.db.run(
        `INSERT INTO rule_releases (
           id, tenant_id, project_id, ruleset_id, ruleset_slug, ruleset_version, seq, target, status,
           compiled_payload_json, conflict_summary_json, created_at
         ) VALUES ('rel_ov', ?, ?, ?, 'main', 'rp-main-search-main-v9', 9, 'trafficlab', 'pending_approval', '{}', '{}', ?)`,
        [seeded.tenantId, project.id, ruleset.id, at],
      );
      const autopilotRes = await api.app.request("/api/rules/autopilot/runs", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          source_cluster_id: "clu_rank",
          mode: "suggest",
        }),
      });
      expect(autopilotRes.status).toBe(201);
      const autopilotRun = (await autopilotRes.json()) as { status: string };
      expect(autopilotRun.status).toBe("model_track_recommended");

      // Running experiment + critical alert
      const layerRes = await api.app.request("/api/experiments/layers", {
        method: "POST",
        headers,
        body: JSON.stringify({ project_id: project.id, name: "main" }),
      });
      expect(layerRes.status).toBe(201);
      const layer = (await layerRes.json()) as { id: string };
      const expRes = await api.app.request("/api/experiments/experiments", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          layer_id: layer.id,
          name: "排序实验",
          status: "running",
          range_start: 0,
          range_end: 2500,
          variants: [
            { variant_key: "control", name: "Control", weight: 50, is_control: true },
            { variant_key: "treatment", name: "Treatment", weight: 50, is_control: false, ruleset_version: null },
          ],
        }),
      });
      expect(expRes.status).toBe(201);
      const experiment = (await expRes.json()) as { id: string };
      await api.db.run(
        `INSERT INTO exp_alerts (
           id, tenant_id, project_id, experiment_id, alert_type, severity, variant_key,
           message, details, suggested_conclusion, status, created_at, updated_at
         ) VALUES ('alert_ov', ?, ?, ?, 'zero_result_guardrail', 'critical', 'treatment', 'zero result breached', '{}', 'rollback', 'open', ?, ?),
                  ('alert_ov_p95', ?, ?, ?, 'p95_latency_guardrail', 'medium', 'treatment', 'p95 latency breached', '{}', NULL, 'open', ?, ?)`,
        [
          seeded.tenantId,
          project.id,
          experiment.id,
          at,
          at,
          seeded.tenantId,
          project.id,
          experiment.id,
          at,
          at,
        ],
      );

      // Admin pending change request fixture
      await api.db.run(
        `INSERT INTO change_requests (
           id, tenant_id, project_id, kind, risk_level, title, summary, diff_json, payload_json,
           proposer_type, proposer_id, status, expires_at, decided_by, decided_at, decision_note,
           applied_by, applied_at, apply_result_json, apply_error, idempotency_key, created_at, updated_at
         ) VALUES ('chr_ov', ?, ?, 'telemetry.source.sync', 'medium', 'Sync telemetry', NULL, NULL, '{}',
           'user', ?, 'pending', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?)`,
        [seeded.tenantId, project.id, seeded.ownerId, at, at],
      );

      const res = await api.app.request(
        `/api/overview?project_id=${project.id}&days=7`,
        { headers: { authorization: `Bearer ${seeded.token}` } },
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as any;
      expect(body.project_id).toBe(project.id);
      expect(body.health.telemetry.known).toBe(true);
      expect(body.health.telemetry.current).toMatchObject({
        pv: 2,
        zero_results: 1,
        clicks: 1,
        latency_known: true,
        p95_latency_ms: 300,
      });
      expect(body.health.telemetry.previous.pv).toBe(1);
      expect(body.health.telemetry.deltas.pv.absolute).toBe(1);
      expect(body.health.offline_eval).toMatchObject({
        known: true,
        latest_ndcg: 0.842,
        tone: "success",
      });
      const stages = Object.fromEntries(
        body.funnel.stages.map((stage: any) => [stage.key, stage]),
      );
      expect(stages.pending_governance.count).toBe(1);
      expect(stages.attributed_pending.count).toBe(2);
      expect(stages.attributed_pending.breakdown).toEqual({ rule_track: 1, model_track: 1 });
      expect(stages.gate_or_approval.count).toBe(1);
      expect(stages.experiments_running.count).toBe(1);
      expect(stages.closed_recent.count).toBe(1);
      expect(stages.closed_recent.recovered_pv).toBe(450);

      expect(body.active_experiments).toHaveLength(1);
      expect(body.active_experiments[0]).toMatchObject({
        experiment_id: experiment.id,
        name: "排序实验",
        traffic_pct: 25,
        guardrail_status: "critical",
      });
      expect(body.health.guardrail_alerts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            experiment_id: experiment.id,
            experiment_name: "排序实验",
            alert_type: "zero_result_guardrail",
            metric: "zero_result_rate",
            severity: "critical",
            status: "open",
          }),
          expect.objectContaining({
            experiment_id: experiment.id,
            experiment_name: "排序实验",
            alert_type: "p95_latency_guardrail",
            metric: "p95_latency_ms",
            severity: "medium",
            status: "open",
          }),
        ]),
      );
      const inbox = Object.fromEntries(
        body.inbox.items.map((item: any) => [item.key, item]),
      );
      expect(inbox.pending_approvals).toMatchObject({
        count: 2,
        priority_code: "P1",
        priority_rank: 1,
        breakdown: { ruleset_releases: 1, pipeline_releases: 0, change_requests: 1 },
      });
      expect(inbox.pending_approvals.links).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: "releases", to: "/inbox?category=release" }),
          expect.objectContaining({ key: "change_requests", to: "/inbox?category=change_request" }),
        ]),
      );
      expect(inbox.autopilot.count).toBe(1);
      expect(inbox.autopilot.priority_code).toBe("P2");
      expect(inbox.autopilot.priority_rank).toBe(2);
      expect(inbox.autopilot.breakdown.model_track_recommended).toBe(1);
      expect(inbox.alerts).toMatchObject({
        count: 1,
        priority_code: "P0",
        priority_rank: 0,
        route: "/inbox?category=guardrail&item_id=guardrail%3Aalert_ov",
      });
      expect(inbox.attributions.count).toBe(1);
      expect(inbox.attributions.priority_code).toBe("P3");
      expect(inbox.attributions.priority_rank).toBe(3);
      expect(inbox.attributions.route).toBe("/cases/clusters/clu_open");
      expect(inbox.attributions.context.first_cluster_id).toBe("clu_open");
      expect(inbox.eval_arbitration).toMatchObject({
        count: 0,
        priority_code: "P3",
        priority_rank: 4,
      });
      expect(inbox.eval_manual_review).toMatchObject({
        count: 0,
        priority_code: "P3",
        priority_rank: 5,
      });
      expect(body.degraded_sections).toEqual([]);

      // Organization-wide scope is still supported by the backend.
      const allRes = await api.app.request("/api/overview?scope=all&days=7", {
        headers: { authorization: `Bearer ${seeded.token}` },
      });
      expect(allRes.status).toBe(200);
      const allBody = (await allRes.json()) as any;
      expect(allBody.project_id).toBeNull();
      expect(allBody.scope).toBe("all");
      expect(allBody.active_experiments).toHaveLength(1);
      expect(allBody.health.guardrail_alerts.length).toBeGreaterThanOrEqual(2);

      // Non-admin editor: change requests omitted without leaking data
      await api.db.run(
        "INSERT INTO users (id, email, name, password_hash, created_at) VALUES ('usr_editor', 'editor@test.dev', 'Editor', 'unused', ?)",
        [at],
      );
      await api.db.run(
        "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES ('mem_editor', ?, 'usr_editor', 'editor', ?)",
        [seeded.tenantId, at],
      );
      const editorToken = signSessionToken(
        { userId: "usr_editor", tenantId: seeded.tenantId, role: "editor" },
        TEST_SESSION_SECRET,
      );
      const editorRes = await api.app.request(
        `/api/overview?project_id=${project.id}`,
        { headers: { authorization: `Bearer ${editorToken}` } },
      );
      expect(editorRes.status).toBe(200);
      const editorBody = (await editorRes.json()) as any;
      const editorApprovals = editorBody.inbox.items.find(
        (item: any) => item.key === "pending_approvals",
      );
      expect(editorApprovals.count).toBe(1);
      expect(editorApprovals.breakdown.change_requests).toBe(0);
      expect(
        editorApprovals.links.some((link: any) => link.key === "change_requests"),
      ).toBe(false);
    } finally {
      await api.close();
    }
  });

  it("reuses cached active experiment reports across overview requests within the TTL", async () => {
    let currentNow = new Date(NOW);
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      now: () => currentNow,
    });
    try {
      const seeded = await seedTenant(api.db);
      const { headers, project } = await setupProject(api, seeded.token);
      const layerRes = await api.app.request("/api/experiments/layers", {
        method: "POST",
        headers,
        body: JSON.stringify({ project_id: project.id, name: "cache-layer" }),
      });
      expect(layerRes.status).toBe(201);
      const layer = (await layerRes.json()) as { id: string };
      const expRes = await api.app.request("/api/experiments/experiments", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          layer_id: layer.id,
          name: "缓存实验",
          status: "running",
          variants: [
            { variant_key: "control", name: "Control", weight: 50, is_control: true },
            { variant_key: "treatment", name: "Treatment", weight: 50 },
          ],
        }),
      });
      expect(expRes.status).toBe(201);
      const experiment = (await expRes.json()) as { id: string };

      const originalAll = api.db.all.bind(api.db);
      let expEventQueries = 0;
      api.db.all = async (query, params) => {
        if (/FROM\s+exp_events\b/iu.test(query)) expEventQueries += 1;
        return originalAll(query, params);
      };

      const url = `/api/overview?project_id=${project.id}&days=7`;
      const authHeaders = { authorization: `Bearer ${seeded.token}` };
      expect((await api.app.request(url, { headers: authHeaders })).status).toBe(200);
      expect(expEventQueries).toBe(1);

      expect((await api.app.request(url, { headers: authHeaders })).status).toBe(200);
      expect(expEventQueries).toBe(1);

      const reportRes = await api.app.request(
        `/api/experiments/experiments/${experiment.id}/report`,
        { headers: authHeaders },
      );
      expect(reportRes.status).toBe(200);
      expect(expEventQueries).toBe(1);

      currentNow = new Date(currentNow.getTime() + 31_000);
      expect((await api.app.request(url, { headers: authHeaders })).status).toBe(200);
      expect(expEventQueries).toBe(2);
    } finally {
      await api.close();
    }
  });

  it("respects disabled modules and isolates degraded sections", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      now: () => new Date(NOW),
    });
    try {
      const seeded = await seedTenant(api.db, {
        enabledModules: ["eval", "rules"],
      });
      const { headers, project } = await setupProject(api, seeded.token);
      const originalFunnel = api.services.rules.patrolAutopilot;
      void originalFunnel;
      api.services.rules.getAutopilotSettings = async () => {
        throw new Error("boom");
      };
      const res = await api.app.request(
        `/v1/overview?project_id=${project.id}`,
        { headers: { authorization: `Bearer ${seeded.token}` } },
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as any;
      expect(body.modules).toEqual({ eval: true, cases: true, rules: true, experiments: true });
      expect(body.active_experiments).toEqual([]);
      expect(body.health.guardrail_alerts).toEqual([]);
      const keys = body.inbox.items.map((item: any) => item.key);
      expect(keys).toContain("eval_arbitration");

      const badDays = await api.app.request(`/api/overview?days=0`, {
        headers: { authorization: `Bearer ${seeded.token}` },
      });
      expect(badDays.status).toBe(400);
    } finally {
      await api.close();
    }
  });
});
