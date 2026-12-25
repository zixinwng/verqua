import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ALL_MODULES, type EnabledModule, type Tenant } from "./api/client";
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

describe("enabled_modules nav hiding and route guard", () => {
  it("hides disabled modules from the top nav", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp({ enabledModules: ["eval"] });
    const wrapper = await mountAt(ctx, "/overview");

    const topIds = wrapper
      .findAll('[data-test="top-nav"] .sl-topnav__link')
      .map((link) => link.attributes("data-test"));
    expect(topIds).toEqual(["topnav-overview", "topnav-evaluation", "topnav-admin"]);
    expect(wrapper.find('[data-test="topnav-cases"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="topnav-rules"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="nav-section-eval-online"]').exists()).toBe(false);
  });

  it("shows Evaluation and lands on experiments list when only experiments is enabled", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp({ enabledModules: ["experiments"] });
    const wrapper = await mountAt(ctx, "/overview");

    expect(wrapper.find('[data-test="topnav-evaluation"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="topnav-evaluation"]').attributes("href")).toBe("/experiments/list");
    await wrapper.find('[data-test="topnav-evaluation"]').trigger("click");
    await flushPromises();

    expect(ctx.router.currentRoute.value.path).toBe("/experiments/list");
    expect(wrapper.find('[data-test="nav-section-eval-online"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="nav-section-eval-execution"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="nav-section-eval-gates-group"]').exists()).toBe(false);
    expect(wrapper.findAll(".sl-nav__link").map((link) => link.text())).toEqual(["流量实验中心"]);
  });

  it("shows dual-defense cross-links only when the counterpart module is enabled", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const bothCtx = createTestApp({ enabledModules: ["eval", "experiments"] });
    const bothWrapper = await mountAt(bothCtx, "/eval/gates");
    expect(bothWrapper.find('[data-test="dual-defense-to-guardrails"]').exists()).toBe(true);
    await bothCtx.router.push("/experiments/guardrails");
    await flushPromises();
    expect(bothWrapper.find('[data-test="dual-defense-to-gates"]').exists()).toBe(true);

    const evalOnlyCtx = createTestApp({ enabledModules: ["eval"] });
    const evalOnlyWrapper = await mountAt(evalOnlyCtx, "/eval/gates");
    expect(evalOnlyWrapper.find('[data-test="dual-defense-to-guardrails"]').exists()).toBe(false);
  });

  it("redirects direct navigation to a disabled module to the module-disabled page", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp({ enabledModules: ["eval"] });
    const wrapper = await mountAt(ctx, "/overview");

    await ctx.router.push("/cases/clusters");
    await flushPromises();

    expect(ctx.router.currentRoute.value.name).toBe("module-disabled");
    expect(ctx.router.currentRoute.value.params.module).toBe("cases");
    expect(wrapper.find('[data-test="module-disabled-page"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="module-disabled-banner"]').text()).toContain("模块开关");
    expect(wrapper.text()).toContain("问题治理");
  });

  it("allows admin routes for admins and gates overview/autopilot behind the rules module", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp({ enabledModules: [] });
    await mountAt(ctx, "/admin/modules");
    expect(ctx.router.currentRoute.value.path).toBe("/admin/modules");

    await ctx.router.push("/overview/autopilot");
    await flushPromises();
    expect(ctx.router.currentRoute.value.name).toBe("module-disabled");
    expect(ctx.router.currentRoute.value.params.module).toBe("rules");

    const rulesCtx = createTestApp({ enabledModules: ["rules"] });
    await mountAt(rulesCtx, "/overview/autopilot");
    expect(rulesCtx.router.currentRoute.value.path).toBe("/overview/autopilot");

    await ctx.router.push("/rules/sandbox");
    await flushPromises();
    expect(ctx.router.currentRoute.value.name).toBe("module-disabled");
  });

  it("hides the admin top nav and blocks admin routes for non-admin roles", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp({ enabledModules: ["eval", "cases", "rules", "experiments"], role: "editor" });
    const wrapper = await mountAt(ctx, "/overview");
    expect(wrapper.find('[data-test="topnav-admin"]').exists()).toBe(false);

    await ctx.router.push("/admin/modules");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/overview");
  });

  it("keeps the landing page public while unauthenticated /overview still redirects to login", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp({ authenticated: false });
    const wrapper = await mountAt(ctx, "/");
    expect(ctx.router.currentRoute.value.path).toBe("/");
    expect(wrapper.find('[data-test="landing-page"]').exists()).toBe(true);

    await ctx.router.push("/overview");
    await flushPromises();
    expect(ctx.router.currentRoute.value.name).toBe("login");
    expect(ctx.router.currentRoute.value.query.redirect).toBe("/overview");
  });

  it("toggling module switches persists to API and updates nav visibility live", async () => {
    let serverModules: EnabledModule[] = ["eval"];
    const fetchMock = installFetchMock((url, init) => {
      if (url.startsWith("/api/platform/modules") && init.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as { enabled_modules: EnabledModule[] };
        serverModules = body.enabled_modules;
        const tenant: Tenant = {
          id: "tenant-1",
          slug: "demo",
          name: "演示租户",
          enabled_modules: serverModules,
        };
        return { body: tenant };
      }
      if (url.startsWith("/api/platform/tenant")) {
        return {
          body: {
            id: "tenant-1",
            slug: "demo",
            name: "演示租户",
            enabled_modules: serverModules,
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp({ enabledModules: ["eval"] });
    const wrapper = await mountAt(ctx, "/admin/modules");

    expect(wrapper.find('[data-test="topnav-cases"]').exists()).toBe(false);
    await wrapper.find('[data-test="module-toggle-cases"]').setValue(true);
    await wrapper.find('[data-test="modules-save"]').trigger("click");
    await flushPromises();

    expect(serverModules.sort()).toEqual(["cases", "eval"].sort());
    expect(ctx.tenant.enabledModules).toEqual(["eval", "cases"]);
    expect(wrapper.find('[data-test="topnav-cases"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="modules-success"]').exists()).toBe(true);

    const patchCall = fetchMock.mock.calls.find(
      ([url, init]) => String(url).startsWith("/api/platform/modules") && (init as RequestInit).method === "PATCH",
    );
    expect(patchCall).toBeTruthy();

    await ctx.router.push("/cases/clusters");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/cases/clusters");
    expect(ALL_MODULES).toContain("cases");
  });
});
