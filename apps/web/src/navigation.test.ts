import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canAccessArbitration, effectiveProjectRole } from "./navigation";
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

describe("two-level navigation (top nav + sidebar)", () => {
  it("renders all five top-level entries and overview sidebar for an all-module tenant", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");

    const topLinks = wrapper.findAll('[data-test="top-nav"] .sl-topnav__link');
    expect(topLinks.map((link) => link.text())).toEqual([
      "总览",
      "效果评估",
      "问题治理",
      "干预与规则",
      "系统设置",
    ]);

    const sidebar = wrapper.findAll(".sl-nav__link").map((link) => link.text());
    expect(sidebar).toEqual(["健康度总览", "Query 诊断工作台", "AI 自动修复驾驶舱"]);
  });

  it("keeps the overview sidebar on the /overview/autopilot route", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/autopilot");
    await flushPromises();

    expect(wrapper.findAll(".sl-nav__link").map((link) => link.text())).toEqual([
      "健康度总览",
      "Query 诊断工作台",
      "AI 自动修复驾驶舱",
    ]);
    expect(wrapper.find('[data-test="topnav-overview"]').classes()).toContain("is-active");
    expect(wrapper.find('[data-test="topnav-rules"]').classes()).not.toContain("is-active");
  });

  it("switches sidebar items when navigating between top-level modules", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");

    const expectations: Array<[string, string[]]> = [
      ["/eval/rounds", ["评测轮次", "标注台", "仲裁台", "流量实验中心", "回归门禁"]],
      ["/experiments/list", ["评测轮次", "标注台", "仲裁台", "流量实验中心", "回归门禁"]],
      ["/cases/overview", ["问题概览", "问题簇", "Badcase 明细"]],
      ["/rules/overview", ["策略生效总览", "规则集管理", "沙箱测试", "版本与发布", "全局黑名单", "搜索管线"]],
      ["/admin/modules", ["模块开关", "搜索项目", "成员与权限", "连接器", "网关节点", "LLM 提供方", "遥测与埋点", "API Token", "外部 Webhook", "审计日志"]],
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

    await wrapper.find('[data-test="topnav-rules"]').trigger("click");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/rules/overview");
    expect(wrapper.findAll(".sl-nav__link").map((l) => l.text())).toContain("沙箱测试");
  });

  it("renders sidebar closed-loop stage and next-step link for enabled modules", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/eval/rounds");
    expect(wrapper.find('[data-test="sidebar-loop-guidance"]').text()).toContain("阶段 1 · 效果评估");
    expect(wrapper.find('[data-test="sidebar-next-step"]').text()).toContain("下一步：问题治理");

    await ctx.router.push("/experiments/list");
    await flushPromises();
    expect(wrapper.find('[data-test="sidebar-loop-guidance"]').text()).toContain("阶段 1 · 效果评估");
    expect(wrapper.find('[data-test="sidebar-next-step"]').text()).toContain("下一步：问题治理");

    await ctx.router.push("/cases/clusters");
    await flushPromises();
    expect(wrapper.find('[data-test="sidebar-next-step"]').text()).toContain("下一步：规则修复");
  });

  it("hides sidebar next-step link when the next module is disabled for the tenant", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp({ enabledModules: ["eval", "rules"] });
    const wrapper = await mountAt(ctx, "/eval/rounds");
    expect(wrapper.find('[data-test="sidebar-loop-guidance"]').text()).toContain("阶段 1 · 效果评估");
    expect(wrapper.find('[data-test="sidebar-next-step"]').exists()).toBe(false);
  });

  it("renders an SVG icon for every sidebar navigation item across all modules", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");

    const paths = [
      "/overview",
      "/eval/rounds",
      "/cases/overview",
      "/cases/clusters",
      "/rules/rulesets",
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
