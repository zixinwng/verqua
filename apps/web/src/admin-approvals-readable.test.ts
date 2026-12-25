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
    id: "chr_readable",
    tenant_id: "tenant-1",
    project_id: "proj_demo_main",
    kind: "telemetry.source.activate",
    risk_level: "medium",
    title: "启用仓库遥测源",
    summary: "在生产环境启用外部遥测拉取源",
    diff: {
      source_id: "tms_1",
      status: { before: "draft", after: "active" },
      name: { before: "旧仓库源", after: "新仓库源" },
    },
    payload: { source_id: "tms_1", source_name: "仓库遥测源" },
    proposer_type: "automation",
    proposer_id: "tok_1",
    status: "applied",
    expires_at: "2026-12-26T12:00:00.000Z",
    decided_by: "usr_owner",
    decided_at: "2026-12-23T12:10:00.000Z",
    decision_note: "确认启用",
    applied_by: "usr_owner",
    applied_at: "2026-12-23T12:15:00.000Z",
    apply_result: { run_id: "tsr_1", rows_upserted: 120 },
    apply_error: null,
    idempotency_key: null,
    created_at: "2026-12-23T12:00:00.000Z",
    updated_at: "2026-12-23T12:15:00.000Z",
    ...overrides,
  };
}

describe("admin approvals readable detail in /inbox", () => {
  it("renders readable change summary before a collapsed raw JSON debug section", async () => {
    const applied = makeRequest();
    const failed = makeRequest({
      id: "chr_failed",
      kind: "telemetry.source.update",
      title: "更新遥测源配置",
      status: "failed",
      apply_result: null,
      apply_error: "connection_timeout",
      applied_by: "usr_owner",
      applied_at: "2026-12-23T12:20:00.000Z",
    });
    const inboxItems = [applied, failed].map((row) => ({
      id: `cr:${row.id}`,
      category: "change_request",
      sub_type: row.kind,
      priority: "P1",
      title: row.title,
      summary: row.summary,
      project_id: row.project_id,
      project_name: "主搜",
      submitted_by: row.proposer_id,
      created_at: row.created_at,
      status: row.status,
      can_act: false,
      target_route: `/inbox?category=change_request&item_id=cr%3A${row.id}`,
      meta: { change_request_id: row.id, kind: row.kind, risk_level: row.risk_level },
    }));

    installFetchMock((url) => {
      if (url.startsWith("/api/inbox/summary")) {
        return {
          body: {
            total_pending: 0,
            urgent_count: 0,
            counts: { guardrail: 0, release: 0, change_request: 0, autopilot: 0 },
            degraded_categories: [],
            updated_at: "2026-12-25T10:00:00.000Z",
          },
        };
      }
      if (url.startsWith("/api/inbox/items")) {
        return {
          body: {
            items: inboxItems,
            total: inboxItems.length,
            counts: { guardrail: 0, release: 0, change_request: 0, autopilot: 0 },
            degraded_categories: [],
          },
        };
      }
      if (url.startsWith("/api/platform/change-requests/chr_readable")) {
        return { body: applied };
      }
      if (url.startsWith("/api/platform/change-requests/chr_failed")) {
        return { body: failed };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/approvals");
    await flushPromises();

    expect(ctx.router.currentRoute.value.path).toBe("/inbox");
    expect(wrapper.text()).toContain("启用仓库遥测源");

    const summary = wrapper.find('[data-test="approval-readable-summary"]');
    expect(summary.exists()).toBe(true);
    const summaryText = summary.text();
    expect(summaryText).toContain("启用遥测源");
    expect(summaryText).toContain("tms_1");
    expect(summaryText).toContain("仓库遥测源");
    expect(summaryText).toContain("draft");
    expect(summaryText).toContain("active");
    expect(summaryText).toContain("旧仓库源");
    expect(summaryText).toContain("新仓库源");
    expect(summaryText).toContain("tsr_1");
    expect(summaryText).toContain("120");
    expect(summaryText).toContain("确认启用");
    expect(summaryText).toContain("变更对比");

    const debug = wrapper.find('details[data-test="approval-debug-json"]');
    expect(debug.exists()).toBe(true);
    expect(debug.attributes("open")).toBeUndefined();
    const debugText = debug.text();
    expect(debugText).toContain('"source_id": "tms_1"');
    expect(debugText).toContain('"run_id": "tsr_1"');
    expect(debugText).toContain('"rows_upserted": 120');

    await wrapper.find('[data-test="inbox-item-cr:chr_failed"]').trigger("click");
    await flushPromises();
    const failedSummary = wrapper.find('[data-test="approval-readable-summary"]');
    expect(failedSummary.text()).toContain("更新遥测源配置");
    expect(failedSummary.text()).toContain("connection_timeout");
  });
});
