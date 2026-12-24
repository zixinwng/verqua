import { readFileSync } from "node:fs";
import { join } from "node:path";
import { flushPromises, type VueWrapper } from "@vue/test-utils";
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

const tenantMember = {
  id: "mem_editor",
  user_id: "usr_editor",
  email: "editor@example.com",
  name: "编辑者小王",
  role: "editor",
  created_at: "2026-12-15T08:00:00.000Z",
};

const projectMember = {
  id: "pm_editor",
  project_id: "proj_demo_main",
  user_id: "usr_editor",
  email: "editor@example.com",
  name: "编辑者小王",
  role: "editor",
  created_at: "2026-12-15T08:00:00.000Z",
  updated_at: "2026-12-15T08:00:00.000Z",
};

const unrelatedProjectMember = {
  id: "pm_other",
  project_id: "proj_demo_main",
  user_id: "usr_other",
  email: "unrelated@example.com",
  name: "其他成员",
  role: "viewer",
  created_at: "2026-12-15T08:00:00.000Z",
  updated_at: "2026-12-15T08:00:00.000Z",
};

const project = {
  id: "proj_demo_main",
  tenant_id: "tenant-1",
  slug: "main-search",
  name: "主搜",
  description: "默认搜索项目",
  primary_connector_id: "con_demo_main",
  staging_connector_id: null,
  field_mapping: {},
  status: "active",
  is_default: true,
  created_at: "2026-12-16T00:00:00.000Z",
  updated_at: "2026-12-16T00:00:00.000Z",
};

function mockMembersApi() {
  const deleteCalls: string[] = [];
  installFetchMock((url, init) => {
    const method = init.method ?? "GET";
    if (url === "/api/platform/members" && method === "GET") {
      return { body: { items: [tenantMember] } };
    }
    if (url === "/api/platform/members/usr_editor" && method === "DELETE") {
      deleteCalls.push(url);
      return { body: { id: "usr_editor", deleted: true } };
    }
    if (url === "/api/platform/projects" && method === "GET") {
      return { body: { items: [project] } };
    }
    if (url === "/api/platform/projects/proj_demo_main/members" && method === "GET") {
      return { body: { items: [projectMember, unrelatedProjectMember] } };
    }
    if (
      url === "/api/platform/projects/proj_demo_main/members/usr_editor" &&
      method === "DELETE"
    ) {
      deleteCalls.push(url);
      return { body: { id: "usr_editor", deleted: true } };
    }
    return defaultMockHandler(url);
  });
  return { deleteCalls };
}

function messageBoxText(): string {
  return document.body.querySelector(".el-message-box")?.textContent ?? "";
}

async function clickMessageBoxButton(_wrapper: VueWrapper, label: "确认" | "取消") {
  await flushPromises();
  expect(document.body.querySelector(".el-message-box")).not.toBeNull();
  const buttons = Array.from(
    document.body.querySelectorAll(".el-message-box__btns button"),
  ) as HTMLButtonElement[];
  const target = buttons.find((button) => button.textContent?.trim() === label);
  expect(
    target,
    `message box button ${label} not found; buttons=${buttons.map((b) => b.textContent).join(",")}`,
  ).toBeTruthy();
  target!.click();
  await flushPromises();
}

describe("Admin members removal confirmations", () => {
  it("cancels tenant member removal without calling the delete endpoint", async () => {
    const { deleteCalls } = mockMembersApi();
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/members");

    await wrapper.find('[data-test="member-delete-usr_editor"]').trigger("click");
    await flushPromises();
    const text = messageBoxText();
    expect(text).toContain("编辑者小王");
    expect(text).toContain("editor@example.com");
    expect(text).toContain("所有项目");

    await clickMessageBoxButton(wrapper, "取消");
    expect(deleteCalls).toEqual([]);
    expect(wrapper.find('[data-test="member-delete-usr_editor"]').exists()).toBe(true);
  });

  it("confirms tenant member removal and reloads members", async () => {
    const { deleteCalls } = mockMembersApi();
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/members");

    await wrapper.find('[data-test="member-delete-usr_editor"]').trigger("click");
    await flushPromises();
    await clickMessageBoxButton(wrapper, "确认");

    expect(deleteCalls).toEqual(["/api/platform/members/usr_editor"]);
    const text = `${wrapper.text()} ${document.body.textContent ?? ""}`;
    expect(text).toContain("成员已移除");
  });

  it("opens a centered member project dialog scoped to the selected member without a drawer", async () => {
    mockMembersApi();
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/members");

    await wrapper.find('[data-test="member-projects-usr_editor"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="member-project-drawer"]').exists()).toBe(false);
    expect(document.body.querySelector('[data-test="member-project-drawer"]')).toBeNull();
    const dialog = wrapper.find('[data-test="member-project-dialog"]');
    expect(dialog.exists()).toBe(true);
    const dialogElement = dialog.element.closest(".el-dialog") as HTMLElement | null;
    expect(dialogElement).not.toBeNull();
    expect(dialogElement?.querySelector(".el-dialog__title")?.textContent ?? "").toContain(
      "项目角色分配",
    );
    expect(dialogElement?.querySelector(".el-dialog__title")?.textContent ?? "").toContain(
      "编辑者小王",
    );
    expect(dialogElement?.getAttribute("style") ?? "").toContain("560px");
    expect(dialog.text()).toContain("编辑者小王");
    expect(dialog.text()).toContain("仅展示该成员当前的项目角色");
    expect(dialog.find('[data-test="project-member-project"]').exists()).toBe(true);
    expect(dialog.find('[data-test="project-member-role"]').exists()).toBe(true);
    expect(dialog.find('[data-test="project-member-assign"]').exists()).toBe(true);

    const list = wrapper.find('[data-test="project-member-list"]');
    expect(list.exists()).toBe(true);
    expect(list.text()).toContain("editor@example.com");
    expect(list.text()).not.toContain("unrelated@example.com");
    expect(list.find('[data-test="project-member-remove-usr_editor"]').exists()).toBe(true);
    expect(list.find('[data-test="project-member-remove-usr_other"]').exists()).toBe(false);

    const source = readFileSync(
      join(process.cwd(), "src/pages/admin/AdminMembersPage.vue"),
      "utf8",
    );
    expect(source).not.toMatch(/\bElDrawer\b|<el-drawer\b|member-project-drawer/u);
  });

  it("cancels project member removal without calling the delete endpoint", async () => {
    const { deleteCalls } = mockMembersApi();
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/members");

    await wrapper.find('[data-test="member-projects-usr_editor"]').trigger("click");
    await flushPromises();
    const removeButton = wrapper
      .find('[data-test="project-member-list"]')
      .findAll("button")
      .find((button) => button.text().trim() === "移除");
    expect(removeButton).toBeDefined();
    await removeButton!.trigger("click");
    await flushPromises();

    const text = messageBoxText();
    expect(text).toContain("编辑者小王");
    expect(text).toContain("editor@example.com");
    expect(text).toContain("主搜");

    await clickMessageBoxButton(wrapper, "取消");
    expect(deleteCalls).toEqual([]);
  });

  it("confirms project member removal and reloads project members", async () => {
    const { deleteCalls } = mockMembersApi();
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/members");

    await wrapper.find('[data-test="member-projects-usr_editor"]').trigger("click");
    await flushPromises();
    const removeButton = wrapper
      .find('[data-test="project-member-list"]')
      .findAll("button")
      .find((button) => button.text().trim() === "移除");
    expect(removeButton).toBeDefined();
    await removeButton!.trigger("click");
    await flushPromises();
    await clickMessageBoxButton(wrapper, "确认");

    expect(deleteCalls).toEqual([
      "/api/platform/projects/proj_demo_main/members/usr_editor",
    ]);
    const text = `${wrapper.text()} ${document.body.textContent ?? ""}`;
    expect(text).toContain("已移除项目角色");
  });
});
