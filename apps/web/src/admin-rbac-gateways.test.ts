import { flushPromises, type DOMWrapper, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestApp, defaultMockHandler, installFetchMock, mountAt, setControlValue } from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function field(wrapper: VueWrapper, testId: string): DOMWrapper<Element> {
  const root = wrapper.find(`[data-test="${testId}"]`);
  expect(root.exists(), `missing field ${testId}`).toBe(true);
  const tag = root.element.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return root;
  const inner = root.find("input, textarea, select");
  return inner.exists() ? inner : root;
}

describe("admin RBAC pages", () => {
  it("lists members, invites a member, and assigns a project role", async () => {
    let createdBody: Record<string, unknown> | null = null;
    let assignedBody: Record<string, unknown> | null = null;
    const members: Array<Record<string, unknown>> = [
      {
        id: "mem_owner",
        user_id: "usr_owner",
        email: "owner@example.com",
        name: "Owner",
        role: "owner",
        created_at: "2026-12-15T00:00:00.000Z",
      },
      {
        id: "mem_other",
        user_id: "usr_other",
        email: "other@example.com",
        name: "Other",
        role: "editor",
        created_at: "2026-12-15T00:00:00.000Z",
      },
    ];
    const fetchMock = installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/platform/members" && method === "POST" && init.body) {
        createdBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        const item = {
          id: "mem_new",
          user_id: "usr_new",
          email: createdBody.email,
          name: createdBody.name ?? "New",
          role: createdBody.role,
          created_at: "2026-12-16T00:00:00.000Z",
        };
        members.push(item);
        return { body: { item } };
      }
      if (url === "/api/platform/members") {
        return { body: { items: members } };
      }
      if (
        url === "/api/platform/projects/proj_demo_main/members" &&
        method === "POST" &&
        init.body
      ) {
        assignedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          body: {
            item: {
              id: "pmem_1",
              project_id: "proj_demo_main",
              user_id: assignedBody.user_id,
              email: "other@example.com",
              name: "Other",
              role: assignedBody.role,
              created_at: "2026-12-16T00:00:00.000Z",
              updated_at: "2026-12-16T00:00:00.000Z",
            },
          },
        };
      }
      if (url === "/api/platform/projects/proj_demo_main/members") {
        return {
          body: {
            items: [
              {
                id: "pmem_existing",
                project_id: "proj_demo_main",
                user_id: "usr_other",
                email: "other@example.com",
                name: "Other",
                role: "editor",
                created_at: "2026-12-16T00:00:00.000Z",
                updated_at: "2026-12-16T00:00:00.000Z",
              },
              {
                id: "pmem_owner",
                project_id: "proj_demo_main",
                user_id: "usr_owner",
                email: "owner@example.com",
                name: "Owner",
                role: "project_admin",
                created_at: "2026-12-16T00:00:00.000Z",
                updated_at: "2026-12-16T00:00:00.000Z",
              },
            ],
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/members");
    expect(wrapper.find("h1").text()).toBe("成员与权限");
    expect(wrapper.text()).toContain("owner@example.com");
    expect(wrapper.text()).toContain("other@example.com");

    await wrapper.find('[data-test="member-create"]').trigger("click");
    await flushPromises();
    await field(wrapper, "member-form-email").setValue("new@example.com");
    await field(wrapper, "member-form-name").setValue("New Member");
    await setControlValue(wrapper, "member-form-role", "editor");
    await field(wrapper, "member-form-password").setValue("secret");
    await wrapper.find('[data-test="member-form-submit"]').trigger("click");
    await flushPromises();
    expect(createdBody).toMatchObject({
      email: "new@example.com",
      name: "New Member",
      role: "editor",
      password: "secret",
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/platform/members",
      expect.objectContaining({ method: "POST" }),
    );

    await wrapper.find('[data-test="member-projects-usr_other"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="member-project-drawer"]').exists()).toBe(false);
    const projectDialog = wrapper.find('[data-test="member-project-dialog"]');
    expect(projectDialog.exists()).toBe(true);
    const dialogElement = projectDialog.element.closest(".el-dialog") as HTMLElement | null;
    expect(dialogElement?.querySelector(".el-dialog__title")?.textContent ?? "").toContain(
      "项目角色分配",
    );
    expect(dialogElement?.querySelector(".el-dialog__title")?.textContent ?? "").toContain(
      "Other",
    );
    expect(projectDialog.text()).toContain("Other");
    const memberList = wrapper.find('[data-test="project-member-list"]');
    expect(memberList.text()).toContain("other@example.com");
    expect(memberList.text()).not.toContain("owner@example.com");
    expect(memberList.find('[data-test="project-member-remove-usr_other"]').exists()).toBe(true);
    expect(memberList.find('[data-test="project-member-remove-usr_owner"]').exists()).toBe(false);
    await setControlValue(wrapper, "project-member-project", "proj_demo_main");
    await setControlValue(wrapper, "project-member-role", "annotator");
    const assign = wrapper.find('[data-test="project-member-assign"]');
    expect(assign.exists()).toBe(true);
    await assign.trigger("click");
    await flushPromises();
    expect(assignedBody).toMatchObject({
      user_id: "usr_other",
      role: "annotator",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/platform/projects/proj_demo_main/members",
      expect.objectContaining({ method: "POST" }),
    );
  });
});

describe("admin gateway control plane page", () => {
  it("renders gateway node status, versions, fail-open rate, and triggers invalidation", async () => {
    let invalidatedId: string | null = null;
    const fetchMock = installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/platform/gateways") {
        return {
          body: {
            items: [
              {
                id: "gwn_1",
                node_id: "node-1",
                host: "gw-1.internal",
                admin_url: "http://gw-1.internal:8787",
                project_slugs: ["main", "staging"],
                active_versions: {
                  ruleset_version: "rp-main-v2",
                  blocklist_version: "gb-v3",
                },
                blocklist_version: "gb-v3",
                fail_open_count: 2,
                total_requests: 20,
                fail_open_rate: 0.1,
                last_heartbeat_at: "2026-12-16T12:00:00.000Z",
                created_at: "2026-12-16T00:00:00.000Z",
                status: "online",
              },
            ],
          },
        };
      }
      if (url === "/api/platform/gateways/gwn_1/invalidate" && method === "POST") {
        invalidatedId = "gwn_1";
        return { body: { invalidated: true, gateway_id: "gwn_1", node_id: "node-1" } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/gateways?tab=nodes");
    expect(wrapper.find("h1").text()).toBe("网关与服务接入");
    const text = wrapper.text();
    expect(text).toContain("node-1");
    expect(text).toContain("在线");
    expect(text).toContain("main, staging");
    expect(text).toContain("rp-main-v2");
    expect(text).toContain("10.00%");

    await wrapper.find('[data-test="gateway-invalidate-gwn_1"]').trigger("click");
    await flushPromises();
    expect(invalidatedId).toBe("gwn_1");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/platform/gateways/gwn_1/invalidate",
      expect.objectContaining({ method: "POST" }),
    );
  });
});
