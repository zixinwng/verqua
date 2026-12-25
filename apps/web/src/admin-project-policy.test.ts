import { flushPromises, type DOMWrapper, type VueWrapper } from "@vue/test-utils";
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

function field(wrapper: VueWrapper, testId: string): DOMWrapper<Element> {
  const root = wrapper.find(`[data-test="${testId}"]`);
  if (root.exists()) {
    const tag = root.element.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return root;
    const inner = root.find("input, textarea, select");
    return inner.exists() ? inner : root;
  }
  const teleported = document.body.querySelector(`[data-test="${testId}"]`);
  const wrapped = new DOMWrapper(teleported as Element);
  const tag = (teleported as Element).tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return wrapped;
  const inner = wrapped.find("input, textarea, select");
  return inner.exists() ? inner : wrapped;
}

async function click(wrapper: VueWrapper, testId: string) {
  const target = wrapper.find(`[data-test="${testId}"]`);
  const element = target.exists()
    ? target
    : new DOMWrapper(document.body.querySelector(`[data-test="${testId}"]`) as Element);
  await element.trigger("click");
}

function project(overrides: Record<string, unknown> = {}) {
  return {
    id: "proj_a",
    tenant_id: "tenant-1",
    slug: "main",
    name: "主搜",
    description: null,
    primary_connector_id: null,
    staging_connector_id: null,
    field_mapping: {},
    approval_policy: { mode: "self_review" },
    status: "active",
    is_default: true,
    created_at: "2026-12-24T00:00:00.000Z",
    updated_at: "2026-12-24T00:00:00.000Z",
    ...overrides,
  };
}

describe("AdminProjectsPage approval policy controls", () => {
  it("hydrates and submits approval_policy when editing a project and shows it in the table", async () => {
    let patchBody: Record<string, unknown> | null = null;
    let projects = [project()];
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects") && method === "GET") {
        return { body: { items: projects } };
      }
      if (url === "/api/platform/projects/proj_a" && method === "PATCH" && init.body) {
        patchBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        const updated = project({ approval_policy: patchBody.approval_policy });
        projects = [updated];
        return { body: { item: updated } };
      }
      if (url.startsWith("/api/platform/connectors")) return { body: { items: [] } };
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/projects");
    await flushPromises();
    expect(wrapper.find('[data-test="admin-projects-policy-main"]').text()).toContain("允许自审");

    await click(wrapper, "admin-project-edit-main");
    await flushPromises();
    expect(field(wrapper, "admin-project-approval-policy").element).toHaveProperty(
      "value",
      "self_review",
    );
    expect(wrapper.text()).toContain("单人/测试项目");
    await field(wrapper, "admin-project-approval-policy").setValue("gate_auto_admit");
    await click(wrapper, "admin-project-save");
    await flushPromises();
    expect(patchBody).toMatchObject({
      name: "主搜",
      approval_policy: { mode: "gate_auto_admit" },
    });
    expect(wrapper.find('[data-test="admin-projects-policy-main"]').text()).toContain(
      "门禁通过自动准入",
    );
  });

  it("groups the project dialog into semantic sections without nested cards", async () => {
    installFetchMock((url) => {
      if (url.startsWith("/api/platform/projects")) return { body: { items: [project()] } };
      if (url.startsWith("/api/platform/connectors")) return { body: { items: [] } };
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/projects");
    await flushPromises();

    await click(wrapper, "admin-project-create-open");
    await flushPromises();

    const dialog = wrapper.find('[data-test="admin-project-dialog"]');
    expect(dialog.exists()).toBe(true);
    const sections = dialog.findAll(".sl-form-section");
    expect(sections).toHaveLength(4);
    expect(sections[0].text()).toContain("基础信息");
    expect(sections[1].text()).toContain("连接器绑定");
    expect(sections[2].text()).toContain("发布审批策略");
    expect(sections[3].text()).toContain("AI 能力");
    expect(dialog.find(".sl-card").exists()).toBe(false);
    expect(dialog.findAll(".sl-form-grid--two").length).toBeGreaterThanOrEqual(2);
    expect(dialog.findAll('[data-test="admin-project-slug"]')).toHaveLength(1);

    const html = dialog.html();
    expect(html.indexOf('data-test="admin-project-name"')).toBeLessThan(
      html.indexOf('data-test="admin-project-slug"'),
    );
    expect(html.indexOf('data-test="admin-project-slug"')).toBeLessThan(
      html.indexOf('data-test="admin-project-description"'),
    );
  });

  it("creates projects with default dual_review and keeps the dialog open on failure", async () => {
    let createBody: Record<string, unknown> | null = null;
    let failNext = false;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects") && method === "GET") {
        return { body: { items: [project()] } };
      }
      if (url.startsWith("/api/platform/projects") && method === "POST" && init.body) {
        if (failNext) {
          return { status: 400, body: { error: "invalid_request", field: "approval_policy" } };
        }
        createBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return { body: { item: project({ id: "proj_b", slug: "new", name: "新项目" }) }, status: 201 };
      }
      if (url.startsWith("/api/platform/connectors")) return { body: { items: [] } };
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/projects");
    await flushPromises();
    await click(wrapper, "admin-project-create-open");
    await flushPromises();
    expect(field(wrapper, "admin-project-approval-policy").element).toHaveProperty(
      "value",
      "dual_review",
    );
    await field(wrapper, "admin-project-name").setValue("新项目");
    await field(wrapper, "admin-project-slug").setValue("new");
    await click(wrapper, "admin-project-save");
    await flushPromises();
    expect(createBody).toMatchObject({
      slug: "new",
      name: "新项目",
      approval_policy: { mode: "dual_review" },
    });

    failNext = true;
    await click(wrapper, "admin-project-create-open");
    await flushPromises();
    await field(wrapper, "admin-project-name").setValue("失败项目");
    await field(wrapper, "admin-project-slug").setValue("failed");
    await click(wrapper, "admin-project-save");
    await flushPromises();
    expect(wrapper.find('[data-test="admin-project-dialog"]').text()).toContain("保存搜索项目失败");
  });
});
