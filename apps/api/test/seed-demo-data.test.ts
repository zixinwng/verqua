import { describe, expect, it } from "vitest";
import { createApi } from "../src/index.js";
import { seedDemoData, seedDemoTenant } from "../src/seed.js";
import { TEST_ENCRYPTION_KEY, TEST_SESSION_SECRET } from "./helpers.js";

async function count(db: { get<T>(sql: string, params?: readonly unknown[]): Promise<T | undefined> }, table: string, tenantId: string) {
  const row = await db.get<{ total: number | string }>(
    `SELECT COUNT(*) AS total FROM ${table} WHERE tenant_id = ?`,
    [tenantId],
  );
  return Number(row?.total ?? 0);
}

async function snapshotCounts(db: Awaited<ReturnType<typeof createApi>>["db"], tenantId: string) {
  const tables = [
    "projects",
    "eval_project_configs",
    "eval_rounds",
    "eval_queries",
    "eval_items",
    "eval_judgments",
    "eval_gold_labels",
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
    "rule_autopilot_runs",
    "exp_layers",
    "exp_experiments",
    "exp_events",
    "exp_alerts",
  ];
  const counts: Record<string, number> = {};
  for (const table of tables) counts[table] = await count(db, table, tenantId);
  const variants = await db.get<{ total: number | string }>(
    `SELECT COUNT(*) AS total FROM exp_variants v
     INNER JOIN exp_experiments e ON e.id = v.experiment_id
     WHERE e.tenant_id = ?`,
    [tenantId],
  );
  counts.exp_variants = Number(variants?.total ?? 0);
  return counts;
}

describe("Wave 6B rich idempotent demo business seed", () => {
  it("populates all four business modules with rich linked demo data", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    try {
      const result = await seedDemoTenant(api.db, {
        now: () => new Date("2026-12-15T08:00:00.000Z"),
      });
      expect(result.seeded).toBe(true);
      const tenantId = result.tenantId;

      // Eval
      const project = await api.db.get<{
        name: string;
        slug: string;
      }>(
        "SELECT name, slug FROM projects WHERE tenant_id = ? AND id = 'proj_demo_main'",
        [tenantId],
      );
      expect(project).toMatchObject({ name: "主搜", slug: "main-search" });
      const evalConfig = await api.db.get<{
        grading_levels: number;
        symptom_tags_config: string;
      }>(
        "SELECT grading_levels, symptom_tags_config FROM eval_project_configs WHERE tenant_id = ? AND project_id = 'proj_demo_main'",
        [tenantId],
      );
      expect(evalConfig?.grading_levels).toBe(4);
      expect(JSON.parse(evalConfig!.symptom_tags_config)).toMatchObject({
        enabled: true,
        require_below_grade: 2,
      });
      expect(JSON.parse(evalConfig!.symptom_tags_config).tags.length).toBeGreaterThan(0);

      const rounds = await api.db.all<{ name: string; status: string; completed_at: string | null }>(
        "SELECT name, status, completed_at FROM eval_rounds WHERE tenant_id = ? ORDER BY name ASC",
        [tenantId],
      );
      expect(rounds.map((row) => row.name)).toEqual([
        "v1-基线评测",
        "v2-规则优化评测",
        "v3-日常巡检待标",
      ]);
      expect(rounds.filter((row) => row.status === "done" && row.completed_at)).toHaveLength(2);
      expect(rounds.find((row) => row.name === "v3-日常巡检待标")?.status).toBe("rating");

      const queries = await api.db.all<{ text: string }>(
        "SELECT text FROM eval_queries WHERE tenant_id = ? ORDER BY text ASC",
        [tenantId],
      );
      expect(queries).toHaveLength(18);
      for (const coreText of ["咖啡机", "儿童防晒衣", "户外露营灯", "机械键盘", "无线降噪耳机"]) {
        expect(queries.map((row) => row.text)).toContain(coreText);
      }
      expect(await count(api.db, "eval_items", tenantId)).toBeGreaterThanOrEqual(24);
      expect(await count(api.db, "eval_judgments", tenantId)).toBeGreaterThanOrEqual(22);
      expect(await count(api.db, "eval_gold_labels", tenantId)).toBe(15);
      const standardLabels = await api.db.get<{ total: number | string }>(
        "SELECT COUNT(*) AS total FROM eval_gold_labels WHERE tenant_id = ? AND is_standard = ?",
        [tenantId, 1],
      );
      expect(Number(standardLabels?.total ?? 0)).toBe(5);
      const demoQuerySet = await api.db.get<{ id: string }>(
        "SELECT id FROM query_sets WHERE tenant_id = ? AND id = 'qs_demo_main'",
        [tenantId],
      );
      expect(demoQuerySet?.id).toBe("qs_demo_main");
      const qualified = await api.db.get<{ status: string }>(
        "SELECT status FROM eval_rater_qualifications WHERE tenant_id = ? AND project_id = 'proj_demo_main' LIMIT 1",
        [tenantId],
      );
      expect(qualified?.status).toBe("qualified");
      const llmJudgment = await api.db.get<{
        source: string;
        reason: string | null;
        confidence: number | null;
        symptom_tags: string;
      }>(
        `SELECT source, reason, confidence, symptom_tags FROM eval_judgments
         WHERE tenant_id = ? AND source = 'llm' AND symptom_tags <> '[]' LIMIT 1`,
        [tenantId],
      );
      expect(llmJudgment?.reason).toBeTruthy();
      expect(llmJudgment?.confidence).toBeGreaterThan(0.5);
      expect(JSON.parse(llmJudgment!.symptom_tags).length).toBeGreaterThan(0);

      const gate = await api.db.get<{
        project_id: string;
        status: string;
        verdict: string | null;
        baseline_round_id: string | null;
        candidate_round_id: string | null;
        metrics: string | null;
      }>(
        "SELECT project_id, status, verdict, baseline_round_id, candidate_round_id, metrics FROM eval_gate_runs WHERE tenant_id = ?",
        [tenantId],
      );
      expect(gate).toMatchObject({ status: "completed", verdict: "pass" });
      expect(gate?.baseline_round_id).toBeTruthy();
      expect(gate?.candidate_round_id).toBeTruthy();
      expect(JSON.parse(gate!.metrics!)).toMatchObject({
        k: 10,
        target_improved_ratio: expect.any(Number),
      });

      // Cases
      const clusters = await api.db.all<{
        id: string;
        title: string;
        root_cause_category: string | null;
        root_cause_summary: string | null;
        confidence: number | null;
        recommendation: string | null;
        case_count: number;
      }>(
        `SELECT id, title, root_cause_category, root_cause_summary, confidence, recommendation, case_count
         FROM case_clusters WHERE tenant_id = ? AND project_id = 'proj_demo_main' ORDER BY title ASC`,
        [tenantId],
      );
      expect(clusters).toHaveLength(3);
      expect(clusters.map((row) => row.title).sort()).toEqual(
        ["零结果/同义词缺失", "品牌词召回不全", "相关性排序偏差"].sort(),
      );
      for (const cluster of clusters) {
        expect(cluster.root_cause_category).toBeTruthy();
        expect(cluster.root_cause_summary).toBeTruthy();
        expect(cluster.confidence).toBeGreaterThan(0);
        expect(cluster.recommendation).toBeTruthy();
        expect(cluster.case_count).toBeGreaterThan(0);
      }
      const cases = await count(api.db, "case_items", tenantId);
      expect(cases).toBeGreaterThanOrEqual(6);
      expect(await count(api.db, "case_attributions", tenantId)).toBe(3);
      const mergeSuggestion = await api.db.get<{ payload_json: string }>(
        `SELECT payload_json FROM case_history_events
         WHERE tenant_id = ? AND payload_json LIKE '%ai_merge_suggestion%' LIMIT 1`,
        [tenantId],
      );
      expect(JSON.parse(mergeSuggestion!.payload_json)).toMatchObject({
        type: "ai_merge_suggestion",
        status: "pending",
      });

      // Rules
      const ruleset = await api.db.get<{
        id: string;
        slug: string;
        name: string;
        active_ruleset_version: string | null;
      }>(
        "SELECT id, slug, name, active_ruleset_version FROM rule_sets WHERE tenant_id = ? AND slug = 'main'",
        [tenantId],
      );
      expect(ruleset).toMatchObject({
        slug: "main",
        name: "主搜核心规则集",
        active_ruleset_version: "rp-main-search-main-v1",
      });
      const rules = await api.db.all<{ type: string }>(
        "SELECT type FROM rule_items WHERE tenant_id = ? ORDER BY type ASC",
        [tenantId],
      );
      expect(rules).toHaveLength(4);
      expect(new Set(rules.map((row) => row.type))).toEqual(
        new Set(["synonym", "boost", "pin", "block"]),
      );
      const releases = await api.db.all<{
        ruleset_version: string;
        status: string;
        compiled_payload_json: string;
      }>(
        `SELECT ruleset_version, status, compiled_payload_json FROM rule_releases
         WHERE tenant_id = ? ORDER BY ruleset_version ASC`,
        [tenantId],
      );
      expect(releases).toHaveLength(2);
      expect(releases[0]).toMatchObject({ ruleset_version: "rp-main-search-main-v1", status: "active" });
      expect(["draft", "pending_gate", "pending_approval"]).toContain(releases[1]?.status);
      expect(releases[1]?.ruleset_version).toBe("rp-main-search-main-v2");
      expect(JSON.parse(releases[0]!.compiled_payload_json)).toMatchObject({
        ruleset_version: "rp-main-search-main-v1",
      });
      expect(await count(api.db, "rule_blocklist_entries", tenantId)).toBe(3);
      const suggestion = await api.db.get<{ id: string; rules_json: string; status: string }>(
        `SELECT id, rules_json, status FROM rule_autopilot_runs
         WHERE tenant_id = ? AND kind = 'suggestion' LIMIT 1`,
        [tenantId],
      );
      expect(suggestion?.status).toBe("ready");
      expect(JSON.parse(suggestion!.rules_json).length).toBeGreaterThan(0);
      const run = await api.db.get<{ id: string; status: string; steps_json: string }>(
        `SELECT id, status, steps_json FROM rule_autopilot_runs
         WHERE tenant_id = ? AND kind = 'run' LIMIT 1`,
        [tenantId],
      );
      expect(run?.id).toBeTruthy();
      expect(JSON.parse(run!.steps_json).length).toBeGreaterThan(0);

      // Experiments
      const layer = await api.db.get<{ id: string; name: string }>(
        "SELECT id, name FROM exp_layers WHERE tenant_id = ? AND name = 'main_search_layer'",
        [tenantId],
      );
      expect(layer?.name).toBe("main_search_layer");
      const experiment = await api.db.get<{
        id: string;
        status: string;
        guardrail_zero_result_max: number | null;
      }>(
        "SELECT id, status, guardrail_zero_result_max FROM exp_experiments WHERE tenant_id = ?",
        [tenantId],
      );
      expect(experiment?.status).toBe("running");
      expect(experiment?.guardrail_zero_result_max).toBeGreaterThan(0);
      const variants = await api.db.all<{
        variant_key: string;
        is_control: number | boolean;
        ruleset_version: string | null;
      }>(
        `SELECT variant_key, is_control, ruleset_version FROM exp_variants
         WHERE experiment_id = ? ORDER BY variant_key ASC`,
        [experiment!.id],
      );
      expect(variants).toHaveLength(2);
      expect(variants.find((row) => Boolean(row.is_control))?.variant_key).toBe("control");
      expect(variants.find((row) => row.variant_key === "v2")?.ruleset_version).toBe(
        "rp-main-search-main-v2",
      );
      const eventNames = await api.db.all<{ event_name: string }>(
        "SELECT DISTINCT event_name FROM exp_events WHERE tenant_id = ? ORDER BY event_name ASC",
        [tenantId],
      );
      expect(eventNames.map((row) => row.event_name)).toEqual([
        "click",
        "conversion",
        "exposure",
        "zero_result",
      ]);
      const alerts = await count(api.db, "exp_alerts", tenantId);
      expect(alerts).toBe(1);

      // API surfaces return the seeded data for the demo tenant.
      const login = await api.app.request("/api/platform/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "admin@verqua.dev",
          password: "verqua123",
          tenant_slug: "demo",
        }),
      });
      expect(login.status).toBe(200);
      const { token } = (await login.json()) as { token: string };
      const headers = { authorization: `Bearer ${token}` };
      const [projectsRes, clustersRes, rulesetsRes, experimentsRes] = await Promise.all([
        api.app.request("/api/platform/projects", { headers }),
        api.app.request("/api/cases/clusters", { headers }),
        api.app.request("/api/rules/rulesets", { headers }),
        api.app.request("/api/experiments/experiments", { headers }),
      ]);
      expect(((await projectsRes.json()) as { items: unknown[] }).items).toHaveLength(2);
      expect(((await clustersRes.json()) as { items: unknown[] }).items).toHaveLength(4);
      expect(((await rulesetsRes.json()) as { items: unknown[] }).items).toHaveLength(2);
      expect(((await experimentsRes.json()) as { items: unknown[] }).items).toHaveLength(1);
    } finally {
      await api.close();
    }
  });

  it("is idempotent on a second call and never duplicates rows", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    try {
      const first = await seedDemoData(api.db, {
        now: () => new Date("2026-12-15T08:00:00.000Z"),
      });
      expect(first.seeded).toBe(true);
      const before = await snapshotCounts(api.db, first.tenantId);
      for (const [table, value] of Object.entries(before)) {
        expect(value, table).toBeGreaterThan(0);
      }

      const second = await seedDemoData(api.db);
      expect(second.seeded).toBe(false);
      expect(second.tenantId).toBe(first.tenantId);
      const after = await snapshotCounts(api.db, first.tenantId);
      expect(after).toEqual(before);
    } finally {
      await api.close();
    }
  });
});
