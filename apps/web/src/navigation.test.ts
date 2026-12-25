import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SIDEBAR_NAV,
  TOP_NAV,
  buildSidebarSections,
  canAccessArbitration,
  effectiveProjectRole,
  resolveArea,
  resolveTopNavTo,
} from "./navigation";
import type { EnabledModule } from "./api/client";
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

const GOVERNANCE_EXPANDED_LABELS = [
  "AI 自动修复驾驶舱",
  "Query 诊断工作台",
  "问题概览",
  "问题簇",
  "Badcase 明细",
  "规则集管理",
  "沙箱测试",
  "版本与发布",
];

const GOVERNANCE_FOUNDATION_LABELS = ["策略生效总览", "全局黑名单", "搜索管线"];

describe("governance navigation model", () => {
  const item = (id: string) => {
    const found = TOP_NAV.find((entry) => entry.id === id);
    if (!found) throw new Error(`missing top nav item: ${id}`);
    return found;
  };
  const modules = (enabled: EnabledModule[]) => (module: EnabledModule) =>
    enabled.includes(module);

  it("defines four top-level entries and a four-group governance sidebar", () => {
    expect(TOP_NAV.map((entry) => entry.id)).toEqual([
      "overview",
      "evaluation",
      "governance",
      "admin",
    ]);
    expect(SIDEBAR_NAV.overview.items?.map((entry) => entry.id)).toEqual(["overview-health"]);
    expect(SIDEBAR_NAV.governance.groups?.map((group) => group.id)).toEqual([
      "gov-diagnose",
      "gov-cases",
      "gov-rules",
      "gov-foundations",
    ]);
  });

  it("routes governance clicks through the rules → cases → workbench fallback", () => {
    const governance = item("governance");
    expect(resolveTopNavTo(governance, modules(["rules", "cases"]))).toBe("/overview/autopilot");
    expect(resolveTopNavTo(governance, modules(["cases"]))).toBe("/cases/overview");
    expect(resolveTopNavTo(governance, modules([]))).toBe("/overview/workbench");
  });

  it("maps only exact /overview to the overview area and governance routes to governance", () => {
    expect(resolveArea("/overview")).toBe("overview");
    expect(resolveArea("/overview/autopilot")).toBe("governance");
    expect(resolveArea("/overview/workbench")).toBe("governance");
    expect(resolveArea("/cases/clusters")).toBe("governance");
    expect(resolveArea("/rules/releases")).toBe("governance");
    expect(resolveArea("/eval/rounds")).toBe("evaluation");
    expect(resolveArea("/experiments/list")).toBe("evaluation");
    expect(resolveArea("/admin/modules")).toBe("admin");
  });

  it("filters sidebar groups and item-level module guards", () => {
    const translate = (key: string) => key;
    const ids = (enabled: EnabledModule[]) =>
      buildSidebarSections("governance", translate, {}, {
        isModuleEnabled: modules(enabled),
      }).map((section) => ({
        id: section.id,
        items: section.items.map((entry) => entry.id),
      }));

    expect(ids([])).toEqual([{ id: "gov-diagnose", items: ["overview-workbench"] }]);
    expect(ids(["cases"])).toEqual([
      { id: "gov-diagnose", items: ["overview-workbench"] },
      { id: "gov-cases", items: ["cases-overview", "cases-clusters", "cases-items"] },
    ]);
    expect(ids(["rules"])).toEqual([
      { id: "gov-diagnose", items: ["overview-autopilot", "overview-workbench"] },
      { id: "gov-rules", items: ["rules-rulesets", "rules-sandbox", "rules-releases"] },
      { id: "gov-foundations", items: ["rules-overview", "rules-blocklist", "rules-pipelines"] },
    ]);
    expect(
      buildSidebarSections("governance", translate, {}, {
        isModuleEnabled: modules(["rules", "cases"]),
      }).map((section) => section.items.length),
    ).toEqual([2, 3, 3, 3]);
  });
});

describe("two-level navigation (top nav + sidebar)", () => {
  it("renders four top-level entries and hides the overview sidebar for an all-module tenant", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");

    const topLinks = wrapper.findAll('[data-test="top-nav"] .sl-topnav__link');
    expect(topLinks.map((link) => link.text())).toEqual([
      "总览",
      "效果评估",
      "质量治理",
      "系统设置",
    ]);
    expect(wrapper.find('[data-test="topnav-overview"]').classes()).toContain("is-active");
    expect(wrapper.find(".sl-aside").exists()).toBe(false);
    expect(wrapper.find('[data-test="nav-drawer-toggle"]').exists()).toBe(false);
    expect(wrapper.findAll(".sl-nav__link")).toHaveLength(0);
  });

  it("shows pending count badges on actionable governance items and hides zero values", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/autopilot");
    await flushPromises();

    expect(wrapper.findAll(".sl-nav__badge")).toHaveLength(0);
  });

  it("renders live governance pending badges from inbox and case queue counts", async () => {
    const requestedUrls: string[] = [];
    installFetchMock((url) => {
      requestedUrls.push(url);
      if (url.startsWith("/api/inbox/summary")) {
        return {
          body: {
            total_pending: 5,
            urgent_count: 0,
            counts: { guardrail: 0, release: 2, change_request: 0, autopilot: 3 },
            degraded_categories: [],
            updated_at: "2026-12-25T10:05:00.000Z",
          },
        };
      }
      if (url.startsWith("/api/cases/clusters")) {
        return {
          body: {
            items: [],
            total: 0,
            limit: 1,
            offset: 0,
            queue_counts: {
              all: 5,
              pending_attribution: 4,
              merge_suggestion: 1,
              handoff_sent: 0,
              to_verify: 0,
            },
            pending_unclustered_badcases: 99,
          },
        };
      }
      if (url.startsWith("/api/cases/cases")) {
        return {
          body: { items: [], total: 7, limit: 1, offset: 0 },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/autopilot");
    await flushPromises();

    expect(wrapper.find('[data-test="nav-badge-overview-autopilot"]').text()).toBe("3");
    expect(wrapper.find('[data-test="nav-badge-cases-clusters"]').text()).toBe("4");
    expect(wrapper.find('[data-test="nav-badge-cases-items"]').text()).toBe("7");
    expect(wrapper.find('[data-test="nav-badge-rules-releases"]').text()).toBe("2");

    for (const id of [
      "overview-workbench",
      "cases-overview",
      "rules-rulesets",
      "rules-sandbox",
      "rules-overview",
      "rules-blocklist",
      "rules-pipelines",
    ]) {
      expect(wrapper.find(`[data-test="nav-badge-${id}"]`).exists(), id).toBe(false);
    }

    const clusterCall = requestedUrls.find((url) => url.startsWith("/api/cases/clusters?"));
    expect(clusterCall).toBeTruthy();
    expect(clusterCall).toContain("project_id=proj_demo_main");
    expect(clusterCall).toContain("limit=1");

    const badcaseCall = requestedUrls.find((url) => url.startsWith("/api/cases/cases?"));
    expect(badcaseCall).toBeTruthy();
    expect(badcaseCall).toContain("project_id=proj_demo_main");
    expect(badcaseCall).toContain("limit=1");
    const badcaseParams = new URL(badcaseCall!, "http://localhost").searchParams;
    expect(badcaseParams.get("status")).toBe(
      "new,triaged,attributed,fixing,verified,reopened",
    );
  });

  it("refreshes governance badges with all-projects scope for admin organization view", async () => {
    const clusterRequests: string[] = [];
    const badcaseRequests: string[] = [];
    const summaryRequests: string[] = [];
    installFetchMock((url) => {
      if (url.startsWith("/api/cases/clusters")) {
        clusterRequests.push(url);
        return {
          body: {
            items: [],
            total: 0,
            limit: 1,
            offset: 0,
            queue_counts: {
              all: 2,
              pending_attribution: 1,
              merge_suggestion: 0,
              handoff_sent: 0,
              to_verify: 0,
            },
            pending_unclustered_badcases: 2,
          },
        };
      }
      if (url.startsWith("/api/cases/cases")) {
        badcaseRequests.push(url);
        return { body: { items: [], total: 7, limit: 1, offset: 0 } };
      }
      if (url.startsWith("/api/inbox/summary")) {
        summaryRequests.push(url);
        return {
          body: {
            total_pending: 2,
            urgent_count: 0,
            counts: { guardrail: 0, release: 1, change_request: 0, autopilot: 1 },
            degraded_categories: [],
            updated_at: "2026-12-25T10:05:00.000Z",
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp({ role: "owner" });
    const wrapper = await mountAt(ctx, "/overview/autopilot");
    await flushPromises();
    expect(clusterRequests.some((url) => url.includes("project_id=proj_demo_main"))).toBe(true);
    expect(badcaseRequests.some((url) => url.includes("project_id=proj_demo_main"))).toBe(true);

    await wrapper.find('[data-test="project-switcher"]').setValue("all");
    await flushPromises();

    expect(summaryRequests.at(-1)).toContain("scope=all");
    const sidebarClusterRequests = clusterRequests.filter(
      (url) =>
        new URL(url, "http://localhost").searchParams.get("limit") === "1",
    );
    const lastCluster = sidebarClusterRequests.at(-1) ?? "";
    expect(lastCluster).toContain("/api/cases/clusters?");
    expect(lastCluster).not.toContain("project_id=");
    const sidebarBadcaseRequests = badcaseRequests.filter(
      (url) => new URL(url, "http://localhost").searchParams.get("limit") === "1",
    );
    const lastBadcase = sidebarBadcaseRequests.at(-1) ?? "";
    expect(lastBadcase).toContain("/api/cases/cases?");
    expect(lastBadcase).not.toContain("project_id=");
    expect(wrapper.find('[data-test="nav-badge-cases-clusters"]').text()).toBe("1");
    expect(wrapper.find('[data-test="nav-badge-cases-items"]').text()).toBe("7");
  });

  it("degrades governance badges silently when count sources fail", async () => {
    installFetchMock((url) => {
      if (
        url.startsWith("/api/cases/clusters") ||
        url.startsWith("/api/cases/cases") ||
        url.startsWith("/api/inbox/summary")
      ) {
        return { status: 500, body: { error: "unavailable" } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/autopilot");
    await flushPromises();

    expect(wrapper.findAll(".sl-nav__link")).toHaveLength(8);
    expect(wrapper.findAll(".sl-nav__badge")).toHaveLength(0);
  });

  it("renders the four-group governance sidebar on /overview/autopilot with collapsed foundations", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/autopilot");
    await flushPromises();

    expect(wrapper.findAll(".sl-nav__link").map((link) => link.text())).toEqual(
      GOVERNANCE_EXPANDED_LABELS,
    );
    expect(wrapper.findAll(".sl-nav__heading").map((heading) => heading.text())).toEqual([
      "诊断与修复",
      "问题管理",
      "策略干预",
      "底层配置▸",
    ]);
    expect(wrapper.find('[data-test="nav-section-gov-diagnose"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="nav-section-gov-cases"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="nav-section-gov-rules"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="nav-section-gov-foundations"]').exists()).toBe(true);
    expect(
      wrapper.find('[data-test="nav-section-toggle-gov-foundations"]').attributes("aria-expanded"),
    ).toBe("false");
    expect(wrapper.find('[data-test="nav-item-rules-overview"]').exists()).toBe(false);

    await wrapper.find('[data-test="nav-section-toggle-gov-foundations"]').trigger("click");
    expect(
      wrapper.find('[data-test="nav-section-toggle-gov-foundations"]').attributes("aria-expanded"),
    ).toBe("true");
    const expanded = wrapper.findAll(".sl-nav__link").map((link) => link.text());
    expect(expanded).toHaveLength(11);
    expect(expanded.slice(8)).toEqual(GOVERNANCE_FOUNDATION_LABELS);

    expect(wrapper.find('[data-test="topnav-governance"]').classes()).toContain("is-active");
    expect(wrapper.find('[data-test="topnav-overview"]').classes()).not.toContain("is-active");
    expect(wrapper.find('[data-test="nav-item-overview-autopilot"]').classes()).toContain("is-active");
  });

  it("highlights governance across workbench, cases and rules routes and auto-expands deep-linked foundations", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/workbench");
    await flushPromises();

    expect(wrapper.find('[data-test="topnav-governance"]').classes()).toContain("is-active");
    expect(wrapper.find('[data-test="topnav-overview"]').classes()).not.toContain("is-active");
    expect(wrapper.findAll(".sl-nav__link").map((link) => link.text())).toEqual(
      GOVERNANCE_EXPANDED_LABELS,
    );
    expect(wrapper.find('[data-test="nav-item-overview-workbench"]').classes()).toContain(
      "is-active",
    );

    for (const path of ["/cases/overview", "/cases/clusters", "/rules/sandbox", "/rules/releases"]) {
      await ctx.router.push(path);
      await flushPromises();
      expect(wrapper.find('[data-test="topnav-governance"]').classes(), path).toContain(
        "is-active",
      );
      expect(wrapper.find('[data-test="topnav-overview"]').classes(), path).not.toContain(
        "is-active",
      );
      expect(wrapper.findAll(".sl-nav__link").map((link) => link.text()), path).toEqual(
        GOVERNANCE_EXPANDED_LABELS,
      );
    }

    await ctx.router.push("/rules/overview");
    await flushPromises();
    expect(wrapper.findAll(".sl-nav__link").map((link) => link.text())).toHaveLength(11);
    expect(wrapper.find('[data-test="nav-item-rules-overview"]').classes()).toContain("is-active");
    expect(
      wrapper.find('[data-test="nav-section-toggle-gov-foundations"]').attributes("aria-expanded"),
    ).toBe("true");

    await ctx.router.push("/rules/pipelines");
    await flushPromises();
    expect(wrapper.findAll(".sl-nav__link").map((link) => link.text())).toHaveLength(11);
    expect(wrapper.find('[data-test="nav-item-rules-pipelines"]').classes()).toContain("is-active");
  });

  it("switches sidebar items when navigating between top-level modules", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");

    const governanceExpanded = GOVERNANCE_EXPANDED_LABELS;
    const governanceWithFoundations = [...governanceExpanded, ...GOVERNANCE_FOUNDATION_LABELS];
    const expectations: Array<[string, string[]]> = [
      ["/eval/rounds", ["评测轮次", "标注台", "仲裁台", "流量实验中心", "回归门禁"]],
      ["/experiments/list", ["评测轮次", "标注台", "仲裁台", "流量实验中心", "回归门禁"]],
      ["/cases/overview", governanceExpanded],
      ["/rules/overview", governanceWithFoundations],
      [
        "/admin/modules",
        [
          "模块开关",
          "搜索项目",
          "成员与权限",
          "连接器",
          "网关节点",
          "LLM 提供方",
          "遥测与埋点",
          "API Token",
          "外部 Webhook",
          "审计日志",
        ],
      ],
    ];

    for (const [path, expected] of expectations) {
      await ctx.router.push(path);
      await flushPromises();
      const labels = wrapper.findAll(".sl-nav__link").map((link) => link.text());
      expect(labels, path).toEqual(expected);
    }

    expect(wrapper.find('[data-test="nav-section-admin-org"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="nav-section-admin-infra"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="nav-section-admin-governance"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain("审批队列");
  });

  it("marks the active module in the top nav and navigates on click", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");

    const evalLink = wrapper.find('[data-test="topnav-evaluation"]');
    await evalLink.trigger("click");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/eval/rounds");
    expect(wrapper.find('[data-test="topnav-evaluation"]').classes()).toContain("is-active");
    expect(wrapper.find('[data-test="topnav-overview"]').classes()).not.toContain("is-active");

    await ctx.router.push("/experiments/list");
    await flushPromises();
    expect(wrapper.find('[data-test="topnav-evaluation"]').classes()).toContain("is-active");
    expect(wrapper.find('[data-test="nav-item-experiments-center"]').classes()).toContain("is-active");

    const governanceLink = wrapper.find('[data-test="topnav-governance"]');
    expect(governanceLink.attributes("href")).toBe("/overview/autopilot");
    await governanceLink.trigger("click");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/overview/autopilot");
    expect(wrapper.find('[data-test="topnav-governance"]').classes()).toContain("is-active");
    expect(wrapper.findAll(".sl-nav__link").map((l) => l.text())).toContain("沙箱测试");
  });

  it("shows dual-loop sidebar guidance between evaluation and governance", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/eval/rounds");
    expect(wrapper.find('[data-test="sidebar-loop-guidance"]').text()).toContain("阶段 1 · 效果评估");
    expect(wrapper.find('[data-test="sidebar-next-step"]').text()).toContain("下一步：质量治理");
    expect(wrapper.find('[data-test="sidebar-next-step"]').attributes("href")).toBe(
      "/overview/autopilot",
    );

    await ctx.router.push("/experiments/list");
    await flushPromises();
    expect(wrapper.find('[data-test="sidebar-loop-guidance"]').text()).toContain("阶段 1 · 效果评估");
    expect(wrapper.find('[data-test="sidebar-next-step"]').text()).toContain("下一步：质量治理");
    expect(wrapper.find('[data-test="sidebar-next-step"]').attributes("href")).toBe(
      "/overview/autopilot",
    );

    await ctx.router.push("/cases/clusters");
    await flushPromises();
    expect(wrapper.find('[data-test="sidebar-loop-guidance"]').text()).toContain("阶段 2 · 质量治理");
    expect(wrapper.find('[data-test="sidebar-next-step"]').text()).toContain("下一步：效果评估");
    expect(wrapper.find('[data-test="sidebar-next-step"]').attributes("href")).toBe(
      "/eval/rounds",
    );

    await ctx.router.push("/admin/modules");
    await flushPromises();
    expect(wrapper.find('[data-test="sidebar-loop-guidance"]').text()).toContain(
      "平台与组织管理",
    );
    expect(wrapper.find('[data-test="sidebar-next-step"]').exists()).toBe(false);
  });

  it("resolves governance guidance fallbacks and hides the next link when evaluation is disabled", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const evalOnly = createTestApp({ enabledModules: ["eval"] });
    const evalWrapper = await mountAt(evalOnly, "/eval/rounds");
    expect(evalWrapper.find('[data-test="sidebar-loop-guidance"]').text()).toContain(
      "阶段 1 · 效果评估",
    );
    expect(evalWrapper.find('[data-test="sidebar-next-step"]').text()).toContain(
      "下一步：质量治理",
    );
    expect(evalWrapper.find('[data-test="sidebar-next-step"]').attributes("href")).toBe(
      "/overview/workbench",
    );

    const casesOnly = createTestApp({ enabledModules: ["cases"] });
    const casesWrapper = await mountAt(casesOnly, "/cases/overview");
    expect(casesWrapper.find('[data-test="sidebar-loop-guidance"]').text()).toContain(
      "阶段 2 · 质量治理",
    );
    expect(casesWrapper.find('[data-test="sidebar-next-step"]').exists()).toBe(false);

    const experimentsAndRules = createTestApp({ enabledModules: ["rules", "experiments"] });
    const rulesWrapper = await mountAt(experimentsAndRules, "/rules/rulesets");
    expect(rulesWrapper.find('[data-test="sidebar-next-step"]').text()).toContain(
      "下一步：效果评估",
    );
    expect(rulesWrapper.find('[data-test="sidebar-next-step"]').attributes("href")).toBe(
      "/experiments/list",
    );
  });

  it("aligns cockpit and workbench eyebrows with the Quality Governance area", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp();
    const autopilot = await mountAt(ctx, "/overview/autopilot");
    await flushPromises();
    expect(autopilot.find(".sl-page-header__eyebrow").text()).toBe("质量治理");

    await ctx.router.push("/overview/workbench");
    await flushPromises();
    expect(autopilot.find(".sl-page-header__eyebrow").text()).toBe("质量治理");
  });

  it("renders an SVG icon for every sidebar navigation item across all modules", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");

    const paths = [
      "/overview/autopilot",
      "/overview/workbench",
      "/eval/rounds",
      "/cases/overview",
      "/cases/clusters",
      "/rules/rulesets",
      "/rules/overview",
      "/rules/pipelines",
      "/experiments/list",
      "/admin/modules",
    ];
    for (const path of paths) {
      await ctx.router.push(path);
      await flushPromises();
      const links = wrapper.findAll(".sl-nav__link");
      expect(links.length, path).toBeGreaterThan(0);
      for (const link of links) {
        expect(
          link.find(".sl-nav__icon svg").exists(),
          `missing icon for ${path} -> ${link.text()}`,
        ).toBe(true);
      }
    }
  });

  it("splits rating and arbitration into separate admin sidebar items with independent badges", async () => {
    installFetchMock((url) => {
      if (url === "/api/eval/projects/proj_demo_main/workbench/summary") {
        return {
          body: {
            project_id: "proj_demo_main",
            pending_tasks: 4,
            pending_arbitrations: 2,
            total_pending: 6,
            can_arbitrate: true,
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp({ role: "admin" });
    const wrapper = await mountAt(ctx, "/eval/rounds");
    await flushPromises();

    expect(wrapper.find('[data-test="nav-item-eval-tasks"]').text()).toContain("标注台");
    expect(wrapper.find('[data-test="nav-item-eval-arbitration"]').text()).toContain("仲裁台");
    expect(wrapper.find('[data-test="nav-badge-eval-tasks"]').text()).toBe("4");
    expect(wrapper.find('[data-test="nav-badge-eval-arbitration"]').text()).toBe("2");

    await ctx.router.push("/eval/arbitration");
    await flushPromises();
    expect(wrapper.find('[data-test="nav-item-eval-arbitration"]').classes()).toContain("is-active");
    expect(wrapper.find('[data-test="eval-workbench-tabs"]').exists()).toBe(false);
  });

  it("hides arbitration from annotators and blocks direct /eval/arbitration access", async () => {
    installFetchMock((url) => {
      if (url === "/api/eval/projects/proj_demo_main/workbench/summary") {
        return {
          body: {
            project_id: "proj_demo_main",
            pending_tasks: 3,
            pending_arbitrations: 5,
            total_pending: 8,
            can_arbitrate: false,
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp({ role: "annotator" });
    const wrapper = await mountAt(ctx, "/eval/tasks");
    await flushPromises();

    expect(wrapper.find('[data-test="nav-item-eval-tasks"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="nav-item-eval-arbitration"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="nav-badge-eval-tasks"]').text()).toBe("3");
    expect(wrapper.text()).not.toContain("仲裁台");

    await ctx.router.push("/eval/arbitration");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/eval/tasks");
  });

  it("resolves effective project roles and arbitration capability", () => {
    const roles = [
      { project_id: "p1", project_slug: "p1", project_name: "P1", role: "project_admin" as const },
      { project_id: "p2", project_slug: "p2", project_name: "P2", role: "annotator" as const },
    ];
    expect(effectiveProjectRole("owner", [], "p1")).toBe("project_admin");
    expect(effectiveProjectRole("editor", roles, "p1")).toBe("project_admin");
    expect(effectiveProjectRole("editor", roles, "p2")).toBe("annotator");
    expect(canAccessArbitration("admin", [], "p1")).toBe(true);
    expect(canAccessArbitration("editor", roles, "p1")).toBe(true);
    expect(canAccessArbitration("editor", roles, "p2")).toBe(false);
    expect(canAccessArbitration("annotator", [], "p1")).toBe(false);
    expect(canAccessArbitration("viewer", roles, "p2")).toBe(false);
  });
});
