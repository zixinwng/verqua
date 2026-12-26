import { flushPromises } from "@vue/test-utils";
import { ElOption } from "element-plus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useProjectStore } from "./stores/project";
import { createTestApp, defaultMockHandler, installFetchMock, mountAt, setControlValue, controlOptions, findElSelectControl } from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const PROJECTS_FIXTURE = [
  {
    id: "proj_main",
    tenant_id: "tenant-1",
    slug: "main-search",
    name: "主搜",
    description: null,
    primary_connector_id: "con_1",
    staging_connector_id: "con_2",
    field_mapping: {},
    status: "active",
    is_default: true,
    created_at: "2026-12-16T00:00:00.000Z",
    updated_at: "2026-12-16T00:00:00.000Z",
  },
  {
    id: "proj_shop",
    tenant_id: "tenant-1",
    slug: "shop-search",
    name: "商家搜索",
    description: null,
    primary_connector_id: "con_1",
    staging_connector_id: null,
    field_mapping: {},
    status: "active",
    is_default: false,
    created_at: "2026-12-16T00:00:00.000Z",
    updated_at: "2026-12-16T00:00:00.000Z",
  },
];

describe("Global Project Switcher & Project-Scoped Pages", () => {
  it("renders top-bar project switcher, switches activeProjectId, and shows org badge on admin", async () => {
    installFetchMock((url) => {
      if (url.startsWith("/api/platform/projects")) {
        return { body: { items: PROJECTS_FIXTURE } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");
    await flushPromises();

    const store = useProjectStore(ctx.pinia);
    expect(store.activeProjectId).toBe("proj_main");

    const switcher = wrapper.find('[data-test="project-switcher"]');
    expect(switcher.exists()).toBe(true);
    await setControlValue(wrapper, 'project-switcher', "proj_shop");
    await flushPromises();
    expect(store.activeProjectId).toBe("proj_shop");
    expect(wrapper.find('[data-test="admin-org-badge"]').exists()).toBe(false);

    await ctx.router.push("/admin/projects");
    await flushPromises();
    expect(wrapper.find('[data-test="admin-org-badge"]').exists()).toBe(true);
  });

  it("creates a project in /admin/projects", async () => {
    let createdPayload: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      if (url.startsWith("/api/platform/projects") && init.method === "POST") {
        createdPayload = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          status: 201,
          body: {
            item: {
              ...PROJECTS_FIXTURE[0],
              id: "proj_new",
              slug: String(createdPayload.slug),
              name: String(createdPayload.name),
              is_default: false,
            },
          },
        };
      }
      if (url.startsWith("/api/platform/projects")) {
        return { body: { items: PROJECTS_FIXTURE } };
      }
      if (url.startsWith("/api/platform/connectors")) {
        return {
          body: {
            items: [{ id: "con_1", name: "Main Demo", type: "demo", config: {}, is_default: true, has_secret: false, created_at: "", updated_at: "" }],
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/projects");
    await flushPromises();

    expect(wrapper.find('[data-test="admin-projects-page"]').exists()).toBe(true);
    await wrapper.find('[data-test="admin-project-create-open"]').trigger("click");
    await flushPromises();
    await wrapper.find('[data-test="admin-project-name"]').setValue("商品搜索");
    await wrapper.find('[data-test="admin-project-slug"]').setValue("item-search");
    await wrapper.find('[data-test="admin-project-save"]').trigger("click");
    await flushPromises();

    expect(createdPayload).toMatchObject({ name: "商品搜索", slug: "item-search" });
  });

  it("passes project_id and env in RulesSandboxPage and renders connector badge", async () => {
    let previewBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      if (url.startsWith("/api/platform/projects")) {
        return { body: { items: PROJECTS_FIXTURE } };
      }
      if (url.startsWith("/api/rules/rulesets")) {
        return { body: { items: [{ id: "rs_1", slug: "main", name: "主搜规则集" }] } };
      }
      if (url === "/api/rules/sandbox/preview" && init.method === "POST") {
        previewBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          body: {
            ruleset: {},
            blocklist: { blocklist_version: "gb-v0", blocked_queries: [], blocked_items: [], blocked_categories: [], blocked_shops: [] },
            conflicts: { blocking: [], warnings: [], conflicts: [] },
            result: { items: [] },
            connector: { id: "con_2", name: "Staging Engine", type: "rest_json" },
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/sandbox");
    await flushPromises();

    await setControlValue(wrapper, 'sandbox-env-select', "staging");
    await setControlValue(wrapper, 'sandbox-ruleset-mode', "override");
    await flushPromises();
    await wrapper.find('[data-test="sandbox-query"]').setValue("耳机");
    await wrapper.find('[data-test="sandbox-run"]').trigger("click");
    await flushPromises();

    expect(previewBody).toMatchObject({ project_id: "proj_main", env: "staging", query: "耳机" });
    expect(wrapper.find('[data-test="sandbox-connector-badge"]').text()).toContain("Staging Engine");
  });

  it("switches blocklist scope between project and org in RulesBlocklistPage", async () => {
    let addBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      if (url.startsWith("/api/platform/projects")) {
        return { body: { items: PROJECTS_FIXTURE } };
      }
      if (url === "/api/rules/blocklist/entries" && init.method === "POST") {
        addBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          status: 201,
          body: { blocklist_version: "gb-v1", envelope: {}, entry_ids: ["bl_1"] },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/blocklist");
    await flushPromises();

    await setControlValue(wrapper, 'blocklist-scope-toggle', "org");
    await flushPromises();
    await wrapper.find('[data-test="blocklist-add"]').trigger("click");
    await flushPromises();
    await wrapper.find('[data-test="blocklist-form-value"]').setValue("违禁词");
    await wrapper.find('[data-test="blocklist-form-submit"]').trigger("click");
    await flushPromises();

    expect(addBody).toMatchObject({ project_id: null });
  });

  it("redirects detail pages back to list view when switching active project", async () => {
    installFetchMock((url) => {
      if (url.startsWith("/api/platform/projects")) {
        return { body: { items: PROJECTS_FIXTURE } };
      }
      if (url.startsWith("/api/cases/clusters/clu_1")) {
        return { body: { cluster_id: "clu_1", title: "测试簇", status: "open", case_count: 1, affected_pv: 10 } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/cases/clusters/clu_1");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/cases/clusters/clu_1");

    await setControlValue(wrapper, 'project-switcher', "proj_shop");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/cases/clusters");
  });

  it("passes project_id to all overview queries in project scope", async () => {
    const requestedUrls: string[] = [];
    installFetchMock((url) => {
      requestedUrls.push(url);
      if (url.startsWith("/api/platform/projects")) {
        return { body: { items: PROJECTS_FIXTURE } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    await mountAt(ctx, "/overview");
    await flushPromises();

    expect(
      requestedUrls.some(
        (u) => u.startsWith("/api/overview?") && u.includes("project_id=proj_main"),
      ),
      `Expected /api/overview to include project_id=proj_main; got ${requestedUrls.filter((u) => u.startsWith("/api/overview")).join(", ")}`,
    ).toBe(true);
  });

  it("offers the organization-wide all-projects view at the top of the global switcher for admins and Overview follows it", async () => {
    const requestedUrls: string[] = [];
    installFetchMock((url) => {
      requestedUrls.push(url);
      if (url.startsWith("/api/platform/projects")) {
        return { body: { items: PROJECTS_FIXTURE } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp({ role: "owner" });
    const wrapper = await mountAt(ctx, "/overview");
    await flushPromises();

    const store = useProjectStore(ctx.pinia);
    const switcherOptions = controlOptions(wrapper, "project-switcher");
    expect(switcherOptions.length).toBe(3);
    expect(switcherOptions[0]!.label).toContain("全部项目（组织视角）");
    expect(switcherOptions[0]!.value).toBe("all");
    const switcherSelect = findElSelectControl(wrapper, "project-switcher")!;
    expect(
      switcherSelect.findAllComponents(ElOption).some((o) => o.props("value") === "all"),
    ).toBe(true);
    expect(store.isAllProjects).toBe(false);

    await setControlValue(wrapper, 'project-switcher', "all");
    await flushPromises();
    expect(store.isAllProjects).toBe(true);
    expect(store.activeProjectId).toBe("proj_main");
    const allOverviewCalls = requestedUrls.filter((url) => url.startsWith("/api/overview"));
    const lastAll = allOverviewCalls.at(-1) ?? "";
    expect(lastAll).toContain("scope=all");
    expect(lastAll).not.toContain("project_id=");

    await setControlValue(wrapper, 'project-switcher', "proj_shop");
    await flushPromises();
    expect(store.isAllProjects).toBe(false);
    expect(store.activeProjectId).toBe("proj_shop");
    const lastProject = requestedUrls.filter((url) => url.startsWith("/api/overview")).at(-1) ?? "";
    expect(lastProject).toContain("project_id=proj_shop");
    expect(lastProject).toContain("scope=project");
  });

  it("hides the all-projects option for non-admin roles and resets an org view back to a project", async () => {
    installFetchMock((url) => {
      if (url.startsWith("/api/platform/projects")) {
        return { body: { items: PROJECTS_FIXTURE } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp({ role: "editor" });
    const wrapper = await mountAt(ctx, "/overview");
    await flushPromises();

    const switcherSelect = findElSelectControl(wrapper, "project-switcher")!;
    expect(switcherSelect.findAllComponents(ElOption).some((o) => o.props("value") === "all")).toBe(
      false,
    );
    expect(controlOptions(wrapper, "project-switcher").map((option) => option.label)).toEqual([
      "主搜 (main-search)",
      "商家搜索 (shop-search)",
    ]);

    const store = useProjectStore(ctx.pinia);
    store.setAllProjects();
    await flushPromises();
    expect(store.isAllProjects).toBe(false);
    expect(store.activeProjectId).toBe("proj_main");
  });
});
