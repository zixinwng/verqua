import { describe, expect, it } from "vitest";
import { createApi } from "../src/index.js";
import { seedDemoData } from "../src/seed.js";
import { TEST_ENCRYPTION_KEY, TEST_SESSION_SECRET } from "./helpers.js";

const ANCHOR = new Date("2026-12-15T08:00:00.000Z");

type App = Awaited<ReturnType<typeof createApi>>["app"];

async function request(
  app: App,
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; body: any }> {
  const response = await app.request(path, init);
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // keep raw text
  }
  return { status: response.status, body };
}

async function setup() {
  const api = await createApi({
    sqlite: ":memory:",
    sessionSecret: TEST_SESSION_SECRET,
    encryptionKey: TEST_ENCRYPTION_KEY,
    now: () => new Date(ANCHOR),
  });
  // Empty demoSearchUrl makes the seeded demo connector resolve to the
  // in-process demo engine, keeping this integration test independent of
  // a separately running demo-search HTTP server.
  const seeded = await seedDemoData(api.db, {
    now: () => new Date(ANCHOR),
    demoSearchUrl: "",
  });
  const login = await request(api.app, "/api/platform/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: "admin@verqua.dev",
      password: "verqua123",
      tenant_slug: "demo",
    }),
  });
  expect(login.status).toBe(200);
  const headers = {
    authorization: `Bearer ${login.body.token}`,
    "content-type": "application/json",
  };
  return { api, headers, tenantId: seeded.tenantId };
}

describe("Demo v2 end-to-end acceptance data", () => {
  it("makes the seven badcase families visible in sandbox before/after replay", async () => {
    const { api, headers } = await setup();
    try {
      const preview = async (query: string) => {
        const result = await request(api.app, "/api/rules/sandbox/preview", {
          method: "POST",
          headers,
          body: JSON.stringify({
            project_id: "proj_demo_main",
            ruleset_id: "rs_demo_main",
            query,
            top_k: 10,
          }),
        });
        expect(result.status, query).toBe(200);
        return result.body;
      };

      const iphone = await preview("iphone16pro");
      expect(
        iphone.before_items.slice(0, 3).every((item: any) => item.category === "配件"),
      ).toBe(true);
      expect(iphone.before_items.slice(0, 3).every((item: any) => item.title.includes("手机壳"))).toBe(
        true,
      );
      expect(iphone.result.items[0]).toMatchObject({ category: "手机" });
      expect(iphone.result.items[0].title).toContain("iPhone 16 Pro");
      expect(iphone.applied_rule_ids).toEqual(
        expect.arrayContaining(["rul_demo_syn_iphone", "rul_demo_bury_accessory"]),
      );

      const sleeve = await preview("防晒冰袖男");
      expect(sleeve.before_items).toEqual([]);
      expect(sleeve.result.effective_query).toBe("冰袖 男士 防晒");
      expect(sleeve.result.items).toHaveLength(6);
      expect(sleeve.result.items.every((item: any) => item.category === "服饰")).toBe(true);
      expect(sleeve.applied_rule_ids).toContain("rul_demo_rewrite_sleeve");

      const violating = await preview("违禁测试词");
      expect(violating.before_items).toHaveLength(2);
      expect(violating.result.items).toEqual([]);
      expect(violating.result.policy_blocked).toBe(true);

      const fake = await preview("高仿耳机");
      expect(fake.before_items).toHaveLength(2);
      expect(fake.before_items.every((item: any) => item.shop_id === "shop_violation_test")).toBe(
        true,
      );
      expect(fake.result.items).toEqual([]);
      expect(fake.applied_rule_ids).toContain("rul_demo_block_fake");

      const keyboard = await preview("机械键盘");
      expect(
        keyboard.before_items.slice(0, 4).every((item: any) => item.category === "配件"),
      ).toBe(true);
      expect(keyboard.result.items[0].category).toBe("数码");
      expect(keyboard.result.items[0].title).toContain("机械键盘");
      expect(keyboard.applied_rule_ids).toContain("rul_demo_boost_keyboard");

      const kids = await preview("儿童防晒衣");
      expect(kids.before_items.slice(0, 4).every((item: any) => item.category === "母婴")).toBe(true);
      expect(kids.result.items.slice(0, 4).every((item: any) => item.category === "服饰")).toBe(true);
      expect(kids.applied_rule_ids).toContain("rul_demo_boost_kids");

      const camping = await preview("户外露营灯");
      expect(camping.before_items.slice(0, 4).every((item: any) => item.title.includes("配件"))).toBe(
        true,
      );
      expect(camping.result.items[0].title).toContain("充电式氛围灯");
      expect(camping.applied_rule_ids).toContain("rul_demo_pin_camping");

      const anc = await preview("主动降噪耳机");
      expect(anc.before_items).toEqual([]);
      expect(anc.result.items.length).toBeGreaterThanOrEqual(10);
      expect(anc.result.expanded_queries).toContain("无线降噪耳机");
      expect(anc.applied_rule_ids).toContain("rul_demo_syn_anc");

      const coffee = await preview("Delonghi咖啡机");
      expect(coffee.before_items).toEqual([]);
      expect(coffee.result.items.length).toBeGreaterThanOrEqual(3);
      expect(coffee.applied_rule_ids).toContain("rul_demo_fallback_delonghi");
    } finally {
      await api.close();
    }
  });

  it("populates overview, cases overview, approvals, pipeline overview and eval workbenches", async () => {
    const { api, headers } = await setup();
    try {
      const casesOverview = await request(
        api.app,
        "/api/cases/overview?project_id=proj_demo_main&days=7",
        { headers },
      );
      expect(casesOverview.status).toBe(200);
      expect(casesOverview.body.kpis).toMatchObject({
        active_clusters: 6,
        total_clusters: 7,
        resolved_clusters: 2,
        live_metrics_clusters: 6,
        live_metrics_coverage: 1,
      });
      expect(
        casesOverview.body.type_distribution.find(
          (entry: any) => entry.signal_bucket === "policy_risk",
        )?.cluster_count,
      ).toBe(1);
      expect(
        casesOverview.body.status_progress.every((entry: any) => entry.cluster_count > 0),
      ).toBe(true);

      const overview = await request(api.app, "/api/overview?project_id=proj_demo_main&days=7", {
        headers,
      });
      expect(overview.status).toBe(200);
      expect(overview.body.degraded_sections).toEqual([]);
      expect(overview.body.health.telemetry.known).toBe(true);
      expect(overview.body.health.offline_eval).toMatchObject({
        known: true,
        latest_ndcg: 0.842,
        baseline_ndcg: 0.718,
        verdict: "pass",
      });
      expect(overview.body.active_experiments).toHaveLength(3);
      const pendingApprovals = overview.body.inbox.items.find(
        (item: any) => item.key === "pending_approvals",
      );
      expect(pendingApprovals).toMatchObject({
        count: 4,
        breakdown: {
          ruleset_releases: 1,
          pipeline_releases: 2,
          change_requests: 1,
        },
      });
      const alerts = overview.body.inbox.items.find((item: any) => item.key === "alerts");
      expect(alerts).toMatchObject({ count: 1, breakdown: { open_alerts: 1, critical_alerts: 1 } });
      expect(overview.body.funnel.stages.every((stage: any) => stage.count >= 0)).toBe(true);

      const pipelineOverview = await request(
        api.app,
        "/api/rules/pipeline/overview?project_id=proj_demo_main",
        { headers },
      );
      expect(pipelineOverview.status).toBe(200);
      expect(pipelineOverview.body.active_ruleset_version).toBe("rp-main-search-main-v1");
      expect(
        pipelineOverview.body.pipelines.map((pipeline: any) => pipeline.slug),
      ).toEqual(expect.arrayContaining(["default", "semantic-rerank", "fast-lexical"]));

      const approveRelease = await request(
        api.app,
        "/api/rules/releases/rp-main-search-main-v2/approve",
        { method: "POST", headers, body: JSON.stringify({ comment: "双人审批通过" }) },
      );
      expect(approveRelease.status).toBe(200);
      expect(approveRelease.body.release.status).toBe("published_experiment");

      const approvePipeline = await request(
        api.app,
        "/api/rules/pipeline/versions/pl-semantic-rerank-v2/approve",
        { method: "POST", headers, body: JSON.stringify({ comment: "双人审批通过" }) },
      );
      expect(approvePipeline.status).toBe(200);
      expect(approvePipeline.body.version.status).toBe("published_experiment");

      const approveChange = await request(
        api.app,
        "/api/platform/change-requests/chr_demo_activate_realtime/approve",
        { method: "POST", headers, body: JSON.stringify({ note: "同意激活" }) },
      );
      expect(approveChange.status).toBe(200);
      expect(approveChange.body.status).toBe("approved");
      const applyChange = await request(
        api.app,
        "/api/platform/change-requests/chr_demo_activate_realtime/apply",
        { method: "POST", headers, body: JSON.stringify({}) },
      );
      expect(applyChange.status).toBe(200);
      expect(applyChange.body).toMatchObject({
        status: "applied",
        apply_result: { source_id: "tms_demo_realtime", status: "active" },
      });
      const sourceRow = await api.db.get<{ status: string }>(
        "SELECT status FROM tel_metrics_sources WHERE id = 'tms_demo_realtime'",
      );
      expect(sourceRow?.status).toBe("active");

      const task = await request(api.app, "/api/eval/projects/proj_demo_main/tasks/next", {
        headers,
      });
      expect(task.status).toBe(200);
      expect(task.body.qualification).toBe("qualified");
      expect(task.body.task?.assignment_id).toBeTruthy();

      const arbitration = await request(
        api.app,
        "/api/eval/projects/proj_demo_main/arbitration/next",
        { headers },
      );
      expect(arbitration.status).toBe(200);
      expect(arbitration.body.case).toMatchObject({ round_id: "evr_demo_active" });
      expect(arbitration.body.pending_count).toBe(3);

      const merge = await request(
        api.app,
        "/api/cases/clusters/merge-suggestions?project_id=proj_demo_main",
        { headers },
      );
      expect(merge.status).toBe(200);
      expect(merge.body.total).toBe(1);
      expect(merge.body.items[0]).toMatchObject({
        suggestion_id: "msg_demo_001",
        status: "pending",
      });
    } finally {
      await api.close();
    }
  });
});
