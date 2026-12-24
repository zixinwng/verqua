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
  it("renders overview with live KPI counts", async () => {
    installFetchMock(fixtureHandler);
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");

    expect(wrapper.find('[data-test="overview-page"]').exists()).toBe(true);
    expect(wrapper.find("h1").text()).toBe("健康度总览");
    expect(wrapper.find('[data-test="kpi-open-cases"]').text()).toContain("1");
    expect(wrapper.find('[data-test="kpi-active-rulesets"]').text()).toContain("1");
    expect(wrapper.find('[data-test="kpi-running-experiments"]').text()).toContain("1");
    expect(wrapper.find('[data-test="kpi-eval"]').text()).toContain("0.842");
    expect(wrapper.find('[data-test="ai-action-inbox"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="inbox-attributions"]').text()).toContain("1");
    expect(wrapper.find('[data-test="inbox-alerts"]').text()).toContain("1");
    expect(wrapper.find('[data-test="inbox-recent-runs"]').text()).toContain("run-1");
    expect(wrapper.find('[data-test="overview-next-action"]').text()).toContain("处理 1 条线上护栏告警");
    expect(wrapper.find('[data-test="overview-next-action-cta"]').attributes("href")).toBe("/experiments/guardrails");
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
    ["/cases/clusters", "AI 问题簇", "品牌词召回不足"],
    ["/cases/items", "明细 Badcase", "蓝牙耳机"],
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

    expect(wrapper.find("h1").text()).toBe("沙箱预览");
    expect(wrapper.find('[data-test="sandbox-result"]').text()).toContain("rewritten_query");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/rules/sandbox/preview",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("renders module switches for all four business modules", async () => {
    installFetchMock(fixtureHandler);
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/modules");

    expect(wrapper.find("h1").text()).toBe("模块开关");
    for (const module of ["eval", "cases", "rules", "experiments"]) {
      expect(wrapper.find(`[data-test="module-row-${module}"]`).exists()).toBe(true);
    }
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
    expect(ctx.tenant.enabledModules).toEqual(["eval", "cases"]);
    expect(ctx.router.currentRoute.value.path).toBe("/overview");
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
    expect(wrapper.find("h1").text()).toContain("Verqua");
    expect(wrapper.find('[data-test="landing-demo-login"]').text()).toContain(
      "一键体验 Demo 控制台",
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
    expect(ctx.router.currentRoute.value.path).toBe("/overview");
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
    expect(ctx.router.currentRoute.value.path).toBe("/overview");
  });
});
