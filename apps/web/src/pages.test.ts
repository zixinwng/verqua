import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LoginResponse, Tenant } from "./api/client";
import {
  createTestApp,
  defaultMockHandler,
  installFetchMock,
  mountAt,
} from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function fixtureHandler(url: string) {
  if (url.startsWith("/api/overview")) {
    return {
      body: {
        project_id: "proj_demo_main",
        scope: "project",
        generated_at: "2026-12-24T12:00:00.000Z",
        window: {
          from: "2026-12-18T00:00:00.000Z",
          to: "2026-12-25T00:00:00.000Z",
          days: 7,
          granularity: "day",
        },
        modules: { eval: true, cases: true, rules: true, experiments: true },
        health: {
          telemetry: {
            window: {
              from: "2026-12-18T00:00:00.000Z",
              to: "2026-12-25T00:00:00.000Z",
              days: 7,
              granularity: "day",
            },
            previous_window: {
              from: "2026-12-11T00:00:00.000Z",
              to: "2026-12-18T00:00:00.000Z",
              days: 7,
              granularity: "day",
            },
            known: true,
            metrics_known: true,
            latency_known: true,
            current: {
              known: true,
              pv: 1200,
              clicks: 120,
              conversions: 12,
              zero_results: 48,
              ctr: 0.1,
              cvr: 0.01,
              zero_result_rate: 0.04,
              p95_latency_ms: 320,
              latency_known: true,
              latency_samples: 20,
              sources: ["embedded"],
              updated_at: "2026-12-24T12:00:00.000Z",
            },
            previous: {
              known: true,
              pv: 1000,
              clicks: 90,
              conversions: 8,
              zero_results: 50,
              ctr: 0.09,
              cvr: 0.008,
              zero_result_rate: 0.05,
              p95_latency_ms: 350,
              latency_known: true,
              latency_samples: 18,
              sources: ["embedded"],
              updated_at: "2026-12-17T12:00:00.000Z",
            },
            deltas: {
              pv: { absolute: 200, percent: 0.2 },
              ctr: { absolute: 0.01, percent: 0.1111 },
              cvr: { absolute: 0.002, percent: 0.25 },
              zero_result_rate: { absolute: -0.01, percent: -0.2 },
              p95_latency_ms: { absolute: -30, percent: -0.0857 },
            },
            sources: ["embedded"],
            updated_at: "2026-12-24T12:00:00.000Z",
          },
          offline_eval: {
            enabled: true,
            known: true,
            latest_ndcg: 0.842,
            baseline_ndcg: 0.79,
            ndcg_delta: 0.052,
            gate_run_id: "gate-1",
            gate_status: "completed",
            verdict: "pass",
            created_at: "2026-12-15T08:00:00.000Z",
            tone: "success",
          },
        },
        funnel: {
          stages: [
            {
              key: "pending_governance",
              count: 1,
              route: "/cases/clusters?queue=pending_attribution",
            },
          ],
        },
        active_experiments: [
          {
            experiment_id: "exp-1",
            name: "同义词实验",
            status: "running",
            traffic_pct: 25,
            range_start: 0,
            range_end: 2500,
            core_lift: {
              metric: "ctr",
              relative_lift: 0.12,
              significant: true,
              direction: "positive",
            },
            guardrail_status: "warning",
            guardrail_open_alerts: 1,
          },
        ],
        inbox: {
          items: [
            {
              key: "pending_approvals",
              count: 0,
              route: "/rules/releases?status=pending_approval",
              tone: "neutral",
              breakdown: { ruleset_releases: 0, pipeline_releases: 0, change_requests: 0 },
              links: [],
            },
            {
              key: "autopilot",
              count: 0,
              route: "/overview/autopilot",
              tone: "neutral",
            },
            {
              key: "alerts",
              count: 1,
              route: "/experiments/exp-1",
              tone: "danger",
              context: { first_experiment_id: "exp-1" },
            },
            {
              key: "attributions",
              count: 1,
              route: "/cases/clusters/cluster-1",
              tone: "warning",
              context: { first_cluster_id: "cluster-1" },
            },
            {
              key: "eval_arbitration",
              count: 0,
              route: "/eval/arbitration",
              tone: "neutral",
            },
            {
              key: "eval_manual_review",
              count: 0,
              route: "/eval/tasks",
              tone: "neutral",
            },
          ],
          total: 2,
        },
        degraded_sections: [],
        llm_available: false,
      },
    };
  }
  if (url.startsWith("/api/eval/gates")) {
    return {
      body: {
        items: [
          {
            id: "gate-1",
            gate_run_id: "gate-1",
            project_id: "proj_demo_main",
            status: "completed",
            verdict: "pass",
            metrics: { candidate_ndcg: 0.842, baseline_ndcg: 0.79 },
            created_at: "2026-12-15T08:00:00.000Z",
          },
        ],
      },
    };
  }
  if (url.includes("/api/eval/projects/") && url.endsWith("/config")) {
    return {
      body: {
        id: "proj_demo_main",
        name: "主搜",
        grading_levels: 4,
        qc_ratio: 0.2,
        fingerprint_fields: ["title", "category", "price"],
        symptom_tags_config: { enabled: true, require_below_grade: 2, tags: [] },
        created_at: "2026-12-15T08:00:00.000Z",
      },
    };
  }
  if (url.startsWith("/api/eval/rounds")) {
    return {
      body: {
        items: [
          {
            id: "evr-1",
            project_id: "proj_demo_main",
            name: "搜索相关性主评测",
            status: "done",
            mode: "llm_cascade",
            created_at: "2026-12-15T08:00:00.000Z",
          },
        ],
      },
    };
  }
  if (url.startsWith("/api/cases/overview")) {
    return {
      body: {
        project_id: "proj_demo_main",
        generated_at: "2026-12-24T12:00:00.000Z",
        window: {
          from: "2026-12-18T00:00:00.000Z",
          to: "2026-12-25T00:00:00.000Z",
          days: 7,
          granularity: "day",
        },
        kpis: {
          active_clusters: 1,
          total_clusters: 1,
          active_badcases: 1,
          total_badcases: 1,
          clustered_badcases: 1,
          average_cases_per_cluster: 1,
          active_pv: 120,
          resolved_clusters: 0,
          resolution_rate: 0,
          live_metrics_clusters: 1,
          live_metrics_coverage: 1,
        },
        type_distribution: [
          {
            signal_bucket: "zero_result",
            cluster_count: 1,
            cluster_share: 1,
            badcase_count: 1,
            pv: 120,
            pv_share: 1,
            severity: "high",
          },
        ],
        status_progress: [
          { status: "open", cluster_count: 1, share: 1, pv: 120, pv_share: 1 },
        ],
        top_clusters: [
          {
            cluster_id: "cluster-1",
            title: "品牌词召回不足",
            status: "open",
            signal_bucket: "zero_result",
            root_cause_category: null,
            root_cause_summary: null,
            case_count: 1,
            stored_affected_pv: 120,
            pv: 120,
            pv_source: "live",
            pv_share: 1,
            severity: "high",
            representative_queries: [
              { case_id: "case-1", query: "蓝牙耳机", query_hash: "h1", affected_pv: 120 },
            ],
            metrics: {
              known: true,
              coverage: 1,
              pv: 120,
              clicks: 10,
              conversions: 1,
              ctr: 0.0833,
              cvr: 0.0083,
              zero_result_rate: 0.1,
              sources: ["embedded"],
              updated_at: "2026-12-24T12:00:00.000Z",
            },
            linked_ruleset_version: null,
            linked_experiment_id: null,
            updated_at: "2026-12-24T12:00:00.000Z",
          },
        ],
      },
    };
  }
  if (url.startsWith("/api/cases/clusters")) {
    return {
      body: {
        items: [
          { cluster_id: "cluster-1", title: "品牌词召回不足", case_count: 12, status: "open", updated_at: "2026-12-15T08:00:00.000Z" },
        ],
      },
    };
  }
  if (url.startsWith("/api/cases/cases")) {
    return {
      body: {
        items: [
          { id: "case-1", query: "蓝牙耳机", status: "open", cluster_id: "cluster-1", created_at: "2026-12-15T08:00:00.000Z" },
        ],
      },
    };
  }
  if (url.startsWith("/api/rules/rulesets")) {
    return {
      body: {
        items: [{ id: "rs-1", name: "默认同义词规则集", slug: "default-synonym", active_ruleset_version: "rp-default-synonym-v1", created_at: "2026-12-15T08:00:00.000Z" }],
      },
    };
  }
  if (url.includes("/alerts")) {
    return {
      body: {
        items: [
          { id: "alert-1", experiment_id: "exp-1", alert_type: "zero_result_guardrail", severity: "critical", status: "open" },
        ],
      },
    };
  }
  if (url.includes("/api/rules/autopilot/runs")) {
    return {
      body: {
        items: [
          { run_id: "run-1", status: "completed", created_at: "2026-12-15T08:00:00.000Z" },
        ],
      },
    };
  }
  if (url.startsWith("/api/experiments/experiments")) {
    return {
      body: {
        items: [
          { id: "exp-1", name: "同义词实验", status: "running", layer_id: "layer-1", created_at: "2026-12-15T08:00:00.000Z" },
        ],
      },
    };
  }
  if (url.startsWith("/api/platform/api-tokens")) {
    return {
      body: {
        items: [
          { id: "tok-1", name: "CI Token", token_prefix: "vq_abc", scopes: ["eval:read"], created_at: "2026-12-15T08:00:00.000Z" },
        ],
      },
    };
  }
  return defaultMockHandler(url);
}

describe("core pages render", () => {
  it("renders overview command center with telemetry health, funnel and inbox", async () => {
    installFetchMock(fixtureHandler);
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");
    await flushPromises();

    expect(wrapper.find('[data-test="overview-page"]').exists()).toBe(true);
    expect(wrapper.find("h1").text()).toBe("健康度总览");
    expect(wrapper.find('[data-test="overview-health-strip"]').text()).toContain("1,200");
    expect(wrapper.find('[data-test="health-pv"]').text()).toContain("+200");
    expect(wrapper.find('[data-test="health-p95-latency"]').text()).toContain("320 ms");
    expect(wrapper.find('[data-test="kpi-eval"]').text()).toContain("0.842");
    expect(wrapper.find('[data-test="overview-loop-funnel"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="funnel-stage-pending_governance"]').text()).toContain("1");
    expect(wrapper.find('[data-test="overview-active-experiments"]').text()).toContain("同义词实验");
    expect(wrapper.find('[data-test="active-experiment-exp-1"]').attributes("href")).toBe(
      "/experiments/exp-1",
    );
    expect(wrapper.find('[data-test="ai-action-inbox"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="inbox-attributions"]').text()).toContain("1");
    expect(wrapper.find('[data-test="inbox-alerts"]').text()).toContain("1");
    expect(wrapper.find('[data-test="overview-next-action"]').text()).toContain("处理 1 条线上护栏告警");
    expect(wrapper.find('[data-test="overview-next-action-cta"]').attributes("href")).toBe("/inbox?category=guardrail");
  });

  it("renders clear next-action state on overview when no pending items exist", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");
    expect(wrapper.find('[data-test="overview-next-action"]').text()).toContain("当前无阻塞待办");
    expect(wrapper.find('[data-test="overview-next-action-cta"]').attributes("href")).toBe("/eval/rounds");
  });

  it.each([
    ["/eval/rounds", "评测轮次", "搜索相关性主评测"],
    ["/eval/settings", "评测设置", "主搜"],
    ["/cases/overview", "问题概览", "品牌词召回不足"],
    ["/cases/clusters", "问题簇", "品牌词召回不足"],
    ["/cases/items", "Badcase 明细", "蓝牙耳机"],
    ["/rules/rulesets", "规则集管理", "默认同义词规则集"],
    ["/experiments/list", "实验列表", "同义词实验"],
    ["/admin/tokens", "API Token", "CI Token"],
  ])("renders %s with title and loaded row", async (path, title, rowText) => {
    installFetchMock(fixtureHandler);
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, path);

    expect(wrapper.find("h1").text()).toBe(title);
    expect(wrapper.text()).toContain(rowText);
  });

  it("renders rules sandbox and runs a preview request", async () => {
    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/rules/sandbox/preview" && init.method === "POST") {
        return { body: { rewritten_query: "无线蓝牙耳机", matched_rules: 2 } };
      }
      return fixtureHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/sandbox");

    await wrapper.find('[data-test="sandbox-query"]').setValue("蓝牙耳机");
    await wrapper.find('[data-test="sandbox-run"]').trigger("click");
    await flushPromises();

    expect(wrapper.find("h1").text()).toBe("沙箱测试");
    expect(wrapper.find('[data-test="sandbox-result"]').text()).toContain("rewritten_query");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/rules/sandbox/preview",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("renders shared SERP diff panel from sandbox serp_diff and legacy preview data", async () => {
    let previewMode: "serp_diff" | "legacy" = "serp_diff";
    const baseResult = {
      effective_query: "蓝牙耳机 无线",
      expanded_queries: ["主动降噪耳机"],
      items: [
        {
          item_id: "sku_up",
          title: "上升商品",
          category: "耳机",
          price: 199,
          score: 0.8,
          rank: 1,
        },
      ],
      total: 1,
      blocked_item_ids: [],
      warnings: [],
    };
    const serpDiff = {
      query: "蓝牙耳机",
      effective_query: "蓝牙耳机 无线",
      expanded_queries: ["主动降噪耳机"],
      items: [
        {
          item_id: "sku_up",
          title: "上升商品",
          category: "耳机",
          brand: "声学",
          shop_id: "shop_1",
          price: 199,
          image_url: "",
          before_rank: 2,
          after_rank: 1,
          movement: "up",
          rank_delta: 1,
          before_score: 0.4,
          after_score: 0.8,
          score_delta: 0.4,
          matched_rules: [
            {
              rule_id: "rul_boost",
              type: "boost",
              match_mode: "exact",
              match_pattern: "蓝牙耳机",
              priority: 10,
              scope: "item",
            },
          ],
        },
      ],
      blocked_items: [],
      matched_rules: [],
      conflicts: { blocking: [], warnings: [], conflicts: [] },
      warnings: [],
      policy_blocked: false,
    };
    installFetchMock((url, init) => {
      if (url === "/api/rules/sandbox/preview" && init.method === "POST") {
        if (previewMode === "serp_diff") {
          return {
            body: {
              ruleset: { rules: [], blocklist_version: "gb-v1" },
              blocklist: {
                schema_version: "2.0",
                blocklist_version: "gb-v1",
                compiled_at: "2026-12-16T00:00:00.000Z",
                blocked_queries: [],
                blocked_items: [],
                blocked_categories: [],
                blocked_shops: [],
              },
              conflicts: { blocking: [], warnings: [], conflicts: [] },
              result: baseResult,
              before_items: [{ item_id: "sku_up", title: "上升商品", rank: 2, score: 0.4 }],
              serp_diff: serpDiff,
            },
          };
        }
        return {
          body: {
            ruleset: { rules: [], blocklist_version: "gb-v1" },
            blocklist: {
              schema_version: "2.0",
              blocklist_version: "gb-v1",
              compiled_at: "2026-12-16T00:00:00.000Z",
              blocked_queries: [],
              blocked_items: [],
              blocked_categories: [],
              blocked_shops: [],
            },
            conflicts: { blocking: [], warnings: [], conflicts: [] },
            result: baseResult,
            before_items: [{ item_id: "sku_up", title: "上升商品", rank: 2, score: 0.4 }],
          },
        };
      }
      return fixtureHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/sandbox");
    await wrapper.find('[data-test="sandbox-query"]').setValue("蓝牙耳机");
    await wrapper.find('[data-test="sandbox-run"]').trigger("click");
    await flushPromises();

    const result = wrapper.find('[data-test="sandbox-result"]');
    expect(result.find(".diff-panel").exists()).toBe(true);
    expect(result.text()).toContain("上升商品");
    expect(result.text()).toContain("规则前");
    expect(result.text()).toContain("规则后");
    expect(result.text()).toContain("↑1");
    expect(result.text()).toContain("加权提升");

    previewMode = "legacy";
    await wrapper.find('[data-test="sandbox-run"]').trigger("click");
    await flushPromises();
    const legacy = wrapper.find('[data-test="sandbox-result"]');
    expect(legacy.find(".diff-panel").exists()).toBe(true);
    expect(legacy.text()).toContain("上升商品");
    expect(legacy.text()).toContain("↑1");
    expect(legacy.text()).toContain("生效查询: 蓝牙耳机 无线");
  });

  it("renders organization settings and redirects legacy /admin/modules", async () => {
    installFetchMock(fixtureHandler);
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/modules");

    expect(ctx.router.currentRoute.value.path).toBe("/admin/organization");
    expect(wrapper.find("h1").text()).toBe("组织设置");
    expect(wrapper.find('[data-test="tenant-settings"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="org-ai-migration-notice"]').exists()).toBe(true);
  });

  it("logs in from the login page and stores session + tenant", async () => {
    const tenant: Tenant = {
      id: "tenant-login",
      slug: "demo",
      name: "登录租户",
      enabled_modules: ["eval", "cases"],
    };
    const loginResponse: LoginResponse = {
      token: "fresh-token",
      token_type: "bearer",
      expires_in: 3600,
      user: { id: "u9", email: "tester@example.com", name: "测试员" },
      tenant,
      role: "admin",
    };
    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/platform/auth/login" && init.method === "POST") {
        return { body: loginResponse };
      }
      if (url.startsWith("/api/eval/projects")) return { body: { items: [] } };
      return defaultMockHandler(url);
    });

    const ctx = createTestApp({ authenticated: false });
    const wrapper = await mountAt(ctx, "/login");
    expect(wrapper.find("h1").text()).toBe("登录 Verqua");

    await wrapper.find('[data-test="login-email"]').setValue("tester@example.com");
    await wrapper.find('[data-test="login-password"]').setValue("secret-pass");
    await wrapper.find("form").trigger("submit");
    await flushPromises();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/platform/auth/login",
      expect.objectContaining({ method: "POST" }),
    );
    expect(ctx.auth.token).toBe("fresh-token");
    expect(ctx.auth.user?.email).toBe("tester@example.com");
    expect(ctx.tenant.enabledModules).toEqual(["eval", "cases", "rules", "experiments"]);
    expect(ctx.router.currentRoute.value.path).toBe("/assistant");
    expect(wrapper.find('[data-test="topnav-governance"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="topnav-rules"]').exists()).toBe(false);
  });

  it("redirects unauthenticated users to login", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp({ authenticated: false });
    await mountAt(ctx, "/overview");
    expect(ctx.router.currentRoute.value.name).toBe("login");
  });

  it("renders the public landing page with five capability cards without login", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp({ authenticated: false });
    const wrapper = await mountAt(ctx, "/");

    expect(ctx.router.currentRoute.value.path).toBe("/");
    expect(wrapper.find('[data-test="landing-page"]').exists()).toBe(true);
    expect(wrapper.find("h1").text()).toContain("1–2 个人");
    expect(wrapper.text()).toContain("Verqua");
    expect(wrapper.find('[data-test="landing-demo-login"]').text()).toContain(
      "一键体验在线 Demo",
    );
    expect(wrapper.find('[data-test="landing-login"]').text()).toContain("账号登录");
    for (const key of ["eval", "cases", "rules", "experiments", "gateway"]) {
      expect(wrapper.find(`[data-test="landing-feature-${key}"]`).exists()).toBe(true);
    }
  });

  it("logs in as the demo admin from the landing one-click entry", async () => {
    const tenant: Tenant = {
      id: "tenant-demo",
      slug: "demo",
      name: "Verqua Demo",
      enabled_modules: ["eval", "cases", "rules", "experiments"],
    };
    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/platform/auth/login" && init.method === "POST") {
        return {
          body: {
            token: "demo-token",
            token_type: "bearer",
            expires_in: 3600,
            user: { id: "u-demo", email: "admin@verqua.dev", name: "Demo Admin" },
            tenant,
            role: "owner",
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp({ authenticated: false });
    const wrapper = await mountAt(ctx, "/");

    await wrapper.find('[data-test="landing-demo-login"]').trigger("click");
    await flushPromises();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/platform/auth/login",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          email: "admin@verqua.dev",
          password: "verqua123",
          tenant_slug: "demo",
        }),
      }),
    );
    expect(ctx.auth.token).toBe("demo-token");
    expect(ctx.tenant.tenantSlug).toBe("demo");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/platform/auth/me",
      expect.objectContaining({ method: "GET" }),
    );
    expect(ctx.router.currentRoute.value.path).toBe("/assistant");
  });

  it("logs in with the demo account shortcut from the login page", async () => {
    const tenant: Tenant = {
      id: "tenant-demo",
      slug: "demo",
      name: "Verqua Demo",
      enabled_modules: ["eval", "cases", "rules", "experiments"],
    };
    const fetchMock = installFetchMock((url, init) => {
      if (url === "/api/platform/auth/login" && init.method === "POST") {
        return {
          body: {
            token: "demo-token",
            token_type: "bearer",
            expires_in: 3600,
            user: { id: "u-demo", email: "admin@verqua.dev", name: "Demo Admin" },
            tenant,
            role: "owner",
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp({ authenticated: false });
    const wrapper = await mountAt(ctx, "/login");

    expect(wrapper.find('[data-test="login-demo-hint"]').text()).toContain("admin@verqua.dev");
    expect(wrapper.find('[data-test="login-demo-hint"]').text()).toContain("verqua123");
    expect(wrapper.find('[data-test="login-demo-hint"]').text()).toContain("demo");

    await wrapper.find('[data-test="login-demo"]').trigger("click");
    await flushPromises();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/platform/auth/login",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          email: "admin@verqua.dev",
          password: "verqua123",
          tenant_slug: "demo",
        }),
      }),
    );
    expect(ctx.router.currentRoute.value.path).toBe("/assistant");
  });
});
