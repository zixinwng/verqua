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

function makeRequest(overrides: Record<string, unknown> = {}) {
  return {
    id: "chr_1",
    tenant_id: "tenant-1",
    project_id: "proj_demo_main",
    kind: "telemetry.source.activate",
    risk_level: "medium",
    title: "Activate telemetry source warehouse",
    summary: "Activating an external telemetry pull source in production",
    diff: { source_id: "tms_1", status: { before: "draft", after: "active" } },
    payload: { source_id: "tms_1" },
    proposer_type: "automation",
    proposer_id: "tok_1",
    status: "pending",
    expires_at: "2026-12-26T12:00:00.000Z",
    decided_by: null,
    decided_at: null,
    decision_note: null,
    applied_by: null,
    applied_at: null,
    apply_result: null,
    apply_error: null,
    idempotency_key: null,
    created_at: "2026-12-23T12:00:00.000Z",
    updated_at: "2026-12-23T12:00:00.000Z",
    ...overrides,
  };
}

describe("admin approvals page", () => {
  it("lists pending and resolved requests, approves with a note and applies an approved request", async () => {
    let pending = makeRequest();
    let approved = makeRequest({
      id: "chr_2",
      kind: "telemetry.source.sync",
      status: "approved",
      decided_by: "usr_owner",
      decided_at: "2026-12-23T12:10:00.000Z",
      decision_note: "looks good",
    });
    const created = makeRequest({ id: "chr_3", status: "applied", apply_result: { run_id: "tsr_1" } });
    const approvalBodies: unknown[] = [];
    const appliedIds: string[] = [];

    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/change-requests/chr_1/approve") && method === "POST") {
        approvalBodies.push(init.body ? JSON.parse(String(init.body)) : {});
        pending = {
          ...pending,
          status: "approved",
          decided_by: "usr_owner",
          decided_at: "2026-12-23T12:30:00.000Z",
          decision_note: "confirmed by owner",
        };
        return { body: pending };
      }
      if (url.startsWith("/api/platform/change-requests/chr_2/apply") && method === "POST") {
        appliedIds.push("chr_2");
        approved = {
          ...approved,
          status: "applied",
          applied_by: "usr_owner",
          applied_at: "2026-12-23T12:35:00.000Z",
          apply_result: { run_id: "tsr_2", rows_upserted: 1 },
        };
        return { body: approved };
      }
      if (url.startsWith("/api/platform/change-requests") && method === "GET") {
        const items = [pending, approved, created].filter((item) =>
          url.includes("status=pending") ? item.status === "pending" : true,
        );
        return { body: { items } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/approvals");

    expect(wrapper.find("h1").text()).toBe("生产变更审批");
    expect(wrapper.text()).toContain("启用遥测源");
    expect(wrapper.text()).toContain("拉取遥测数据");
    expect(wrapper.text()).toContain("待审批");
    expect(wrapper.text()).toContain("已批准");

    const expandIcon = wrapper.find(".el-table__expand-icon");
    await expandIcon.trigger("click");
    await flushPromises();
    const expandedText = wrapper.text();
    expect(expandedText).toContain("变更对比");
    expect(expandedText).toContain("source_id");
    expect(expandedText).toContain("Activating an external telemetry pull source");

    await wrapper.find('[data-test="approval-approve-chr_1"]').trigger("click");
    await flushPromises();
    const noteRoot = wrapper.find('[data-test="approval-note-input"]');
    expect(noteRoot.exists()).toBe(true);
    const noteInput =
      ["TEXTAREA", "INPUT"].includes(noteRoot.element.tagName)
        ? noteRoot
        : noteRoot.find("textarea, input");
    await noteInput.setValue("confirmed by owner");
    await flushPromises();
    const confirmButton = wrapper.find('[data-test="approval-confirm-submit"]');
    expect(confirmButton.exists()).toBe(true);
    await confirmButton.trigger("click");
    await flushPromises();
    expect(approvalBodies).toEqual([{ note: "confirmed by owner" }]);
    expect(wrapper.text()).toContain("已批准");

    await wrapper.find('[data-test="approval-apply-chr_2"]').trigger("click");
    await flushPromises();
    expect(appliedIds).toEqual(["chr_2"]);
    expect(wrapper.text()).toContain("已执行");

    const response = await fetch("/api/platform/change-requests/chr_1");
    expect(response.status).toBe(200);
  });

  it("redirects non-admin roles away from the approval queue", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp({ role: "editor" });
    const wrapper = await mountAt(ctx, "/admin/approvals");
    expect(ctx.router.currentRoute.value.path).toBe("/overview");
    expect(wrapper.find('[data-test="admin-approvals-page"]').exists()).toBe(false);
  });
});
