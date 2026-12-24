import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createTestApp,
  defaultMockHandler,
  installFetchMock,
  mountAt,
} from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

const WINDOW = {
  from: "2026-12-18T00:00:00.000Z",
  to: "2026-12-25T00:00:00.000Z",
  days: 7,
  granularity: "day",
};

function telemetryFixture(known = true) {
  return {
    window: WINDOW,
    previous_window: {
      from: "2026-12-11T00:00:00.000Z",
      to: "2026-12-18T00:00:00.000Z",
      days: 7,
      granularity: "day",
    },
    known,
    metrics_known: known,
    latency_known: known,
    current: {
      known,
      pv: known ? 1200 : null,
      clicks: known ? 120 : null,
      conversions: known ? 12 : null,
      zero_results: known ? 48 : null,
      ctr: known ? 0.1 : null,
      cvr: known ? 0.01 : null,
      zero_result_rate: known ? 0.04 : null,
      p95_latency_ms: known ? 320 : null,
      latency_known: known,
      latency_samples: known ? 20 : 0,
      sources: known ? ["embedded", "http_pull:tms_1"] : [],
      updated_at: known ? "2026-12-24T12:00:00.000Z" : null,
    },
    previous: known
      ? {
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
        }
      : null,
    deltas: known
      ? {
          pv: { absolute: 200, percent: 0.2 },
          ctr: { absolute: 0.01, percent: 0.1111 },
          cvr: { absolute: 0.002, percent: 0.25 },
          zero_result_rate: { absolute: -0.01, percent: -0.2 },
          p95_latency_ms: { absolute: -30, percent: -0.0857 },
        }
      : {
          pv: { absolute: null, percent: null },
          ctr: { absolute: null, percent: null },
          cvr: { absolute: null, percent: null },
          zero_result_rate: { absolute: null, percent: null },
          p95_latency_ms: { absolute: null, percent: null },
        },
    sources: known ? ["embedded", "http_pull:tms_1"] : [],
    updated_at: known ? "2026-12-24T12:00:00.000Z" : null,
  };
}

function overviewFixture(options: {
  telemetryKnown?: boolean;
  experimentsEnabled?: boolean;
  activeExperiments?: unknown[];
  inboxItems?: unknown[];
  degradedSections?: string[];
} = {}) {
  const telemetryKnown = options.telemetryKnown ?? true;
  const experimentsEnabled = options.experimentsEnabled ?? true;
  const defaultInbox = [
    {
      key: "pending_approvals",
      count: 3,
      route: "/rules/releases?status=pending_approval",
      tone: "warning",
      breakdown: { ruleset_releases: 2, pipeline_releases: 1, change_requests: 0 },
      links: [{ key: "releases", to: "/rules/releases?status=pending_approval", count: 3 }],
    },
    {
      key: "autopilot",
      count: 2,
      route: "/overview/autopilot?cluster_id=clu_1",
      tone: "accent",
    },
    {
      key: "alerts",
      count: 0,
      route: "/experiments/guardrails",
      tone: "neutral",
    },
    {
      key: "attributions",
      count: 4,
      route: "/cases/clusters/clu_1",
      tone: "warning",
      context: { first_cluster_id: "clu_1" },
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
  ];
  const inboxItems = options.inboxItems ?? defaultInbox;
  return {
    project_id: "proj_demo_main",
    scope: "project",
    generated_at: "2026-12-24T12:00:00.000Z",
    window: WINDOW,
    modules: {
      eval: true,
      cases: true,
      rules: true,
      experiments: experimentsEnabled,
    },
    health: {
      telemetry: telemetryFixture(telemetryKnown),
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
          count: 2,
          route: "/cases/clusters?queue=pending_attribution",
        },
        {
          key: "attributed_pending",
          count: 4,
          route: "/cases/clusters?status=attributed",
          breakdown: { rule_track: 3, model_track: 1 },
        },
        {
          key: "gate_or_approval",
          count: 1,
          route: "/rules/releases?status=pending_approval",
          breakdown: { pending_gate: 1, pending_approval: 0 },
        },
        {
          key: "experiments_running",
          count: 1,
          route: "/experiments/list",
        },
        {
          key: "closed_recent",
          count: 3,
          route: "/cases/clusters?status=closed",
          recovered_pv: 900,
        },
      ],
    },
    active_experiments:
      options.activeExperiments ??
      [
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
      items: inboxItems,
      total: inboxItems.reduce((sum, item) => sum + Number((item as { count: number }).count), 0),
    },
    degraded_sections: options.degradedSections ?? [],
    llm_available: true,
  };
}

function installOverviewMock(
  handler: (url: string, init: RequestInit) => ReturnType<typeof defaultMockHandler> | undefined,
) {
  return installFetchMock((url, init) => {
    const custom = handler(url, init);
    if (custom) return custom;
    return defaultMockHandler(url);
  });
}

describe("Overview command center", () => {
  it("renders known health metrics, provenance, deltas and NDCG with the asymmetric layout", async () => {
    installOverviewMock((url) => {
      if (url.startsWith("/api/overview")) return { body: overviewFixture() };
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");
    await flushPromises();

    const health = wrapper.find('[data-test="overview-health-strip"]');
    expect(health.exists()).toBe(true);
    expect(wrapper.find('[data-test="health-pv"]').text()).toContain("1,200");
    expect(wrapper.find('[data-test="health-pv"]').text()).toContain("+200");
    expect(wrapper.find('[data-test="health-ctr"]').text()).toContain("10.00%");
    expect(wrapper.find('[data-test="health-ctr"]').text()).toContain("+1.00pp");
    expect(wrapper.find('[data-test="health-cvr"]').text()).toContain("1.00%");
    expect(wrapper.find('[data-test="health-cvr"]').text()).toContain("+0.20pp");
    expect(wrapper.find('[data-test="health-zero-result"]').text()).toContain("4.00%");
    expect(wrapper.find('[data-test="health-p95-latency"]').text()).toContain("320 ms");
    expect(wrapper.find('[data-test="health-p95-latency"]').text()).toContain("-30 ms");
    expect(wrapper.find('[data-test="kpi-eval"]').text()).toContain("0.842");
    expect(wrapper.find('[data-test="kpi-eval"]').text()).toContain("pass");
    const provenance = wrapper.find('[data-test="overview-health-provenance"]').text();
    expect(provenance).toContain("embedded, http_pull:tms_1");
    expect(provenance).toContain("更新于");

    // Legacy modules/quick links cards are removed.
    expect(wrapper.find('[data-test^="enabled-module-"]').exists()).toBe(false);
    expect(wrapper.find(".overview__quick").exists()).toBe(false);
    expect(wrapper.text()).not.toContain("模块运行状态");
    expect(wrapper.text()).not.toContain("快捷入口");
    expect(wrapper.find(".overview__grid .overview__main").exists()).toBe(true);
    expect(wrapper.find(".overview__grid .overview__inbox").exists()).toBe(true);

    // Decision hero prioritizes pending approvals when alerts are zero.
    expect(wrapper.find('[data-test="overview-next-action"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="overview-next-action-cta"]').attributes("href")).toBe(
      "/rules/releases?status=pending_approval",
    );
  });

  it("renders clickable funnel stages, active experiments strip and role-aware action inbox", async () => {
    installOverviewMock((url) => {
      if (url.startsWith("/api/overview")) return { body: overviewFixture() };
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");
    await flushPromises();

    const funnel = wrapper.find('[data-test="overview-loop-funnel"]');
    expect(funnel.exists()).toBe(true);
    expect(funnel.findAll("a.funnel-stage")).toHaveLength(5);
    expect(wrapper.find('[data-test="funnel-stage-pending_governance"]').attributes("href")).toBe(
      "/cases/clusters?queue=pending_attribution",
    );
    expect(wrapper.find('[data-test="funnel-stage-pending_governance"]').text()).toContain("2");
    expect(wrapper.find('[data-test="funnel-stage-attributed_pending"]').text()).toContain(
      "规则轨 3 · 模型/工程轨 1",
    );
    expect(wrapper.find('[data-test="funnel-stage-gate_or_approval"]').text()).toContain(
      "待门禁 1 · 待审批 0",
    );
    expect(wrapper.find('[data-test="funnel-stage-closed_recent"]').text()).toContain("挽回 PV 900");

    const experiments = wrapper.find('[data-test="overview-active-experiments"]');
    const card = wrapper.find('[data-test="active-experiment-exp-1"]');
    expect(card.exists()).toBe(true);
    expect(card.attributes("href")).toBe("/experiments/exp-1");
    expect(card.text()).toContain("同义词实验");
    expect(card.text()).toContain("流量 25%");
    expect(card.text()).toContain("CTR +12.0%");
    expect(card.text()).toContain("显著");
    expect(card.text()).toContain("护栏观察");
    expect(card.text()).toContain("告警 1");
    expect(experiments.find('[data-test="overview-active-experiments-empty"]').exists()).toBe(false);

    const inbox = wrapper.find('[data-test="ai-action-inbox"]');
    expect(inbox.text()).toContain("需要你处理");
    expect(wrapper.find('[data-test="inbox-pending-approvals"]').attributes("class")).toContain(
      "queue-row--warning",
    );
    expect(wrapper.find('[data-test="inbox-autopilot"] a').attributes("href")).toBe(
      "/overview/autopilot?cluster_id=clu_1",
    );
    expect(wrapper.find('[data-test="inbox-attributions"] a').attributes("href")).toBe(
      "/cases/clusters/clu_1",
    );
    expect(wrapper.find('[data-test="inbox-alerts"]').attributes("class")).toContain("is-idle");
    expect(wrapper.find('[data-test="inbox-eval-arbitration"]').attributes("class")).toContain(
      "is-idle",
    );
    expect(wrapper.find('[data-test="inbox-eval-tasks"]').exists()).toBe(true);
    expect(wrapper.find(".overview__pending").text()).toContain("9");
  });

  it("shows telemetry onboarding when data is unknown and only links admins to telemetry settings", async () => {
    installOverviewMock((url) => {
      if (url.startsWith("/api/overview")) {
        return { body: overviewFixture({ telemetryKnown: false }) };
      }
    });
    const adminCtx = createTestApp({ role: "admin" });
    const adminWrapper = await mountAt(adminCtx, "/overview");
    await flushPromises();

    expect(adminWrapper.find('[data-test="overview-telemetry-onboarding"]').exists()).toBe(true);
    expect(adminWrapper.find('[data-test="overview-telemetry-onboarding"]').text()).toContain(
      "不会用 0 伪造数据",
    );
    expect(adminWrapper.find('[data-test="health-pv"]').exists()).toBe(false);
    expect(adminWrapper.find('[data-test="health-p95-latency"]').exists()).toBe(false);
    expect(adminWrapper.find('[data-test="kpi-eval"]').text()).toContain("0.842");
    expect(
      adminWrapper
        .find('[data-test="telemetry-onboarding-admin-link"]')
        .attributes("href"),
    ).toBe("/admin/telemetry");

    const editorCtx = createTestApp({ role: "editor" });
    const editorWrapper = await mountAt(editorCtx, "/overview");
    await flushPromises();
    expect(editorWrapper.find('[data-test="overview-telemetry-onboarding"]').exists()).toBe(true);
    expect(
      editorWrapper.find('[data-test="telemetry-onboarding-admin-link"]').exists(),
    ).toBe(false);
    expect(editorWrapper.find('[data-test="overview-telemetry-onboarding"]').text()).toContain(
      "请联系管理员",
    );
  });

  it("renders empty experiment state without dead module links and omits absent inbox entries", async () => {
    installOverviewMock((url) => {
      if (url.startsWith("/api/overview")) {
        return {
          body: overviewFixture({
            experimentsEnabled: false,
            activeExperiments: [],
            inboxItems: [
              {
                key: "eval_arbitration",
                count: 2,
                route: "/eval/arbitration",
                tone: "warning",
              },
            ],
          }),
        };
      }
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");
    await flushPromises();

    const empty = wrapper.find('[data-test="overview-active-experiments-empty"]');
    expect(empty.exists()).toBe(true);
    expect(empty.find("a").exists()).toBe(false);
    expect(wrapper.findAll(".queue-row")).toHaveLength(1);
    expect(wrapper.find('[data-test="inbox-eval-arbitration"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="inbox-pending-approvals"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="inbox-alerts"]').exists()).toBe(false);
  });

  it("shows degraded section notice and supports retry after load failure", async () => {
    let overviewCalls = 0;
    let failOverview = true;
    installOverviewMock((url) => {
      if (url.startsWith("/api/overview")) {
        overviewCalls += 1;
        if (failOverview) {
          return {
            status: 500,
            body: { error: "internal_error", message: "boom" },
          };
        }
        return {
          body: overviewFixture({ degradedSections: ["health.telemetry", "inbox.rules"] }),
        };
      }
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");
    await flushPromises();

    expect(overviewCalls).toBeGreaterThanOrEqual(1);
    expect(wrapper.find('[data-test="error-state"]').exists()).toBe(true);
    failOverview = false;
    await wrapper.find('[data-test="error-retry"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="overview-health-strip"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="overview-degraded-banner"]').text()).toContain("health.telemetry");
    expect(wrapper.find('[data-test="overview-degraded-banner"]').text()).toContain("inbox.rules");
  });

  it("reloads overview health metrics when the time-window selector changes", async () => {
    const overviewCalls: string[] = [];
    installOverviewMock((url) => {
      if (url.startsWith("/api/overview")) {
        overviewCalls.push(url);
        const requestedDays = Number(new URL(url, "http://localhost").searchParams.get("days") ?? 7);
        const fixture = overviewFixture();
        return {
          body: {
            ...fixture,
            window: { ...fixture.window, days: requestedDays },
          },
        };
      }
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");
    await flushPromises();

    expect(overviewCalls.some((url) => url.includes("days=7"))).toBe(true);
    const filter = wrapper.find('[data-test="overview-time-range"]');
    expect(filter.exists()).toBe(true);
    expect(filter.find('[data-test="time-range-option-7"]').exists()).toBe(true);
    expect(filter.find('[data-test="time-range-option-14"]').exists()).toBe(true);
    expect(filter.find('[data-test="time-range-option-30"]').exists()).toBe(true);
    expect(filter.find('[data-test="time-range-option-90"]').exists()).toBe(true);
    expect(filter.find('[data-test="time-range-option-180"]').exists()).toBe(false);
    expect(filter.find('[data-test="time-range-window"]').text()).toContain("近 7 天");
    expect(wrapper.find('[data-test="health-pv"] [data-test="metric-window"]').text()).toContain(
      "近 7 天",
    );
    expect(wrapper.find('[data-test="overview-health-strip"]').text()).toContain("近 7 天");

    await filter.find('[data-test="time-range-option-14"]').trigger("click");
    await flushPromises();

    expect(overviewCalls.some((url) => url.includes("days=14"))).toBe(true);
    expect(
      wrapper.find('[data-test="overview-time-range"] [data-test="time-range-window"]').text(),
    ).toContain("近 14 天");
    expect(wrapper.find('[data-test="health-pv"] [data-test="metric-window"]').text()).toContain(
      "近 14 天",
    );
    expect(wrapper.find('[data-test="overview-health-strip"]').text()).toContain("近 14 天");
  });
});
