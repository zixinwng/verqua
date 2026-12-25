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

describe("core modules always enabled and organization settings", () => {
  it("keeps all four core loop modules visible regardless of legacy enabled_modules", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp({ enabledModules: ["eval"] });
    const wrapper = await mountAt(ctx, "/overview");

    const topIds = wrapper
      .findAll('[data-test="top-nav"] .sl-topnav__link')
      .map((link) => link.attributes("data-test"));
    expect(topIds).toEqual([
      "topnav-overview",
      "topnav-evaluation",
      "topnav-governance",
      "topnav-admin",
    ]);

    await ctx.router.push("/cases/clusters");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/cases/clusters");
    expect(wrapper.find('[data-test="nav-section-gov-cases"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="nav-section-gov-rules"]').exists()).toBe(true);
  });

  it("redirects legacy /admin/modules and /module-disabled routes", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp({ enabledModules: [] });
    await mountAt(ctx, "/admin/modules");
    expect(ctx.router.currentRoute.value.path).toBe("/admin/organization");

    await ctx.router.push("/module-disabled/eval");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/overview");
  });

  it("hides admin nav and blocks /admin/organization for non-admin roles", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp({ role: "editor" });
    const wrapper = await mountAt(ctx, "/overview");
    expect(wrapper.find('[data-test="topnav-admin"]').exists()).toBe(false);

    await ctx.router.push("/admin/organization");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/overview");
  });

  it("saves organization name and slug on /admin/organization", async () => {
    const fetchMock = installFetchMock((url, init) => {
      if (url.startsWith("/api/platform/tenant") && init.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as { name: string; slug: string };
        return {
          body: {
            id: "tenant-1",
            slug: body.slug,
            name: body.name,
            enabled_modules: ["eval", "cases", "rules", "experiments"],
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/organization");
    await wrapper.find('[data-test="tenant-name-input"]').setValue("新组织名称");
    await wrapper.find('[data-test="tenant-slug-input"]').setValue("new-org");
    await wrapper.find('[data-test="tenant-save"]').trigger("click");
    await flushPromises();

    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          String(url).startsWith("/api/platform/tenant") &&
          (init as RequestInit).method === "PATCH",
      ),
    ).toBe(true);
    expect(ctx.tenant.tenantName).toBe("新组织名称");
    expect(ctx.tenant.tenantSlug).toBe("new-org");
  });
});
