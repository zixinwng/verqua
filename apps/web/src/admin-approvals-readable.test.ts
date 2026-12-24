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

describe("admin approvals readable detail", () => {
  it("renders readable change summary before a collapsed raw JSON debug section", async () => {
    const items = [
      makeRequest(),
      makeRequest({
        id: "chr_failed",
        kind: "telemetry.source.update",
        title: "更新遥测源配置",
        status: "failed",
        apply_result: null,
        apply_error: "connection_timeout",
        applied_by: "usr_owner",
        applied_at: "2026-12-23T12:20:00.000Z",
      }),
    ];
    installFetchMock((url) => {
      if (url.startsWith("/api/platform/change-requests") && url.includes("status=pending")) {
        return { body: { items: [] } };
      }
      if (url.startsWith("/api/platform/change-requests")) {
        return { body: { items } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/approvals");
    await flushPromises();

    expect(wrapper.text()).toContain("启用仓库遥测源");
    const expandIcons = wrapper.findAll(".el-table__expand-icon");
    expect(expandIcons.length).toBeGreaterThanOrEqual(2);

    await expandIcons[0]!.trigger("click");
    await flushPromises();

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

    const secondExpanded = wrapper.findAll(".el-table__expand-icon")[1]!;
    await secondExpanded.trigger("click");
    await flushPromises();
    const failedSummary = wrapper.findAll('[data-test="approval-readable-summary"]')[1]!;
    expect(failedSummary.text()).toContain("更新遥测源配置");
    expect(failedSummary.text()).toContain("connection_timeout");
  });
});
