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
});

describe("two-level navigation (top nav + sidebar)", () => {
  it("renders all six top-level entries and overview sidebar for an all-module tenant", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");

    const topLinks = wrapper.findAll('[data-test="top-nav"] .sl-topnav__link');
    expect(topLinks.map((link) => link.text())).toEqual([
      "总览",
      "离线评测",
      "问题治理",
      "干预与规则",
      "流量实验",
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
      ["/eval/rounds", ["评测轮次", "标注与仲裁", "回归门禁"]],
      ["/cases/overview", ["问题概览", "问题簇", "Badcase 明细"]],
      ["/rules/pipeline", ["管线总览", "规则集管理", "沙箱测试", "发布与审批", "全局黑名单"]],
      ["/experiments/list", ["实验列表", "实验层管理", "AI 建实验向导", "护栏与结题"]],
      ["/admin/modules", ["模块开关", "搜索项目", "成员与权限", "连接器", "网关节点", "LLM 提供方", "API Token", "外部 Webhook", "审计日志", "审批队列", "遥测与埋点"]],
    ];

    for (const [path, expected] of expectations) {
      await ctx.router.push(path);
      await flushPromises();
      const labels = wrapper.findAll(".sl-nav__link").map((link) => link.text());
      expect(labels, path).toEqual(expected);
    }
  });

  it("marks the active module in the top nav and navigates on click", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");

    const evalLink = wrapper.find('[data-test="topnav-eval"]');
    await evalLink.trigger("click");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/eval/rounds");
    expect(wrapper.find('[data-test="topnav-eval"]').classes()).toContain("is-active");
    expect(wrapper.find('[data-test="topnav-overview"]').classes()).not.toContain("is-active");

    await wrapper.find('[data-test="topnav-rules"]').trigger("click");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/rules/pipeline");
    expect(wrapper.findAll(".sl-nav__link").map((l) => l.text())).toContain("沙箱测试");
  });

  it("renders sidebar closed-loop stage and next-step link for enabled modules", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/eval/rounds");
    expect(wrapper.find('[data-test="sidebar-loop-guidance"]').text()).toContain("阶段 1 · 离线评测");
    expect(wrapper.find('[data-test="sidebar-next-step"]').text()).toContain("下一步：问题治理");

    await ctx.router.push("/cases/clusters");
    await flushPromises();
    expect(wrapper.find('[data-test="sidebar-next-step"]').text()).toContain("下一步：规则修复");
  });

  it("hides sidebar next-step link when the next module is disabled for the tenant", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp({ enabledModules: ["eval", "rules"] });
    const wrapper = await mountAt(ctx, "/eval/rounds");
    expect(wrapper.find('[data-test="sidebar-loop-guidance"]').text()).toContain("阶段 1 · 离线评测");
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
});
