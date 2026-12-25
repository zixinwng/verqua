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

function toInboxItem(req: ReturnType<typeof makeRequest>) {
  return {
    id: `cr:${req.id}`,
    category: "change_request",
    sub_type: req.kind,
    priority: "P1",
    title: req.title,
    summary: req.summary,
    project_id: req.project_id,
    project_name: "主搜",
    submitted_by: req.proposer_id,
    created_at: req.created_at,
    status: req.status,
    can_act: req.status === "pending" || req.status === "approved",
    target_route: `/inbox?category=change_request&item_id=cr%3A${req.id}`,
    meta: {
      change_request_id: req.id,
      kind: req.kind,
      risk_level: req.risk_level,
      proposer_type: req.proposer_type,
      expires_at: req.expires_at,
    },
  };
}

describe("admin approvals redirect to /inbox?category=change_request", () => {
  it("redirects /admin/approvals to /inbox?category=change_request, approves with a note and applies an approved request", async () => {
    let pending = makeRequest();
    let approved = makeRequest({
      id: "chr_2",
      kind: "telemetry.source.sync",
      title: "Sync telemetry source",
      status: "approved",
      decided_by: "usr_owner",
      decided_at: "2026-12-23T12:10:00.000Z",
      decision_note: "looks good",
    });
    const approvalBodies: unknown[] = [];
    const appliedIds: string[] = [];

    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/inbox/summary")) {
        const count = [pending, approved].filter((r) => r.status === "pending").length;
        return {
          body: {
            total_pending: count,
            urgent_count: 0,
            counts: { guardrail: 0, release: 0, change_request: count, autopilot: 0 },
            degraded_categories: [],
            updated_at: "2026-12-25T10:00:00.000Z",
          },
        };
      }
      if (url.startsWith("/api/inbox/items")) {
        const items = [toInboxItem(pending), toInboxItem(approved)];
        const count = items.filter((r) => r.status === "pending").length;
        return {
          body: {
            items,
            total: items.length,
            counts: { guardrail: 0, release: 0, change_request: count, autopilot: 0 },
            degraded_categories: [],
          },
        };
      }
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
      if (url.startsWith("/api/platform/change-requests/chr_1") && method === "GET") {
        return { body: pending };
      }
      if (url.startsWith("/api/platform/change-requests/chr_2") && method === "GET") {
        return { body: approved };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/approvals");
    await flushPromises();

    expect(ctx.router.currentRoute.value.path).toBe("/inbox");
    expect(ctx.router.currentRoute.value.query.category).toBe("change_request");
    expect(wrapper.find('[data-test="inbox-change-request-panel"]').exists()).toBe(true);
    const summaryText = wrapper.find('[data-test="approval-readable-summary"]').text();
    expect(summaryText).toContain("启用遥测源");
    expect(summaryText).toContain("source_id");

    const noteRoot = wrapper.find('[data-test="approval-note-input"]');
    const noteInput = ["TEXTAREA", "INPUT"].includes(noteRoot.element.tagName)
      ? noteRoot
      : noteRoot.find("textarea, input");
    await noteInput.setValue("confirmed by owner");
    await wrapper.find('[data-test="approval-approve-chr_1"]').trigger("click");
    await flushPromises();
    expect(approvalBodies).toEqual([{ note: "confirmed by owner" }]);

    // After auto-advancing to chr_2 (approved), apply in place
    expect(wrapper.find('[data-test="approval-apply-chr_2"]').exists()).toBe(true);
    await wrapper.find('[data-test="approval-apply-chr_2"]').trigger("click");
    await flushPromises();
    expect(appliedIds).toEqual(["chr_2"]);
  });

  it("redirects non-admin roles to /inbox without change_request tab or 403 errors", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp({ role: "editor" });
    const wrapper = await mountAt(ctx, "/admin/approvals");
    await flushPromises();

    expect(ctx.router.currentRoute.value.path).toBe("/inbox");
    expect(wrapper.find('[data-test="inbox-tab-change_request"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="inbox-change-request-panel"]').exists()).toBe(false);
  });
});
