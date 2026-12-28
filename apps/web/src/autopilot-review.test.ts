import { flushPromises, DOMWrapper, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestApp, defaultMockHandler, installFetchMock, mountAt, setControlValue, controlValue } from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function resolveElement(wrapper: VueWrapper, testId: string): Element | null {
  const inWrapper = wrapper.find(`[data-test="${testId}"]`);
  if (inWrapper.exists()) return inWrapper.element;
  return document.body.querySelector(`[data-test="${testId}"]`);
}

function field(wrapper: VueWrapper, testId: string): DOMWrapper<Element> {
  const root = wrapper.find(`[data-test="${testId}"]`);
  const target = root.exists() ? root.element : resolveElement(wrapper, testId);
  expect(target, `missing field ${testId}`).not.toBeNull();
  const wrapped = root.exists() ? root : new DOMWrapper(target as Element);
  const tag = (target as Element).tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return wrapped;
  const inner = wrapped.find("input, textarea, select");
  if (inner.exists()) return inner;
  return wrapped;
}

async function click(wrapper: VueWrapper, testId: string) {
  const root = wrapper.find(`[data-test="${testId}"]`);
  if (root.exists()) {
    await root.trigger("click");
    return;
  }
  const element = resolveElement(wrapper, testId);
  expect(element, `missing clickable ${testId}`).not.toBeNull();
  await new DOMWrapper(element as Element).trigger("click");
}

function globalText(wrapper: VueWrapper): string {
  return `${wrapper.text()} ${document.body.textContent ?? ""}`;
}

function suggestionFixture(overrides: Record<string, unknown> = {}) {
  return {
    suggestion_id: "sug-1",
    source_cluster_id: "clu-1",
    source_case_id: null,
    source_query: "降噪耳机",
    ruleset_id: "rs-1",
    provider: "llm",
    model: "gpt-4o-mini",
    rules: [
      {
        index: 0,
        type: "synonym",
        match: { mode: "exact", pattern: "降噪耳机" },
        priority: 10,
        payload: { terms: ["降噪耳机", "主动降噪耳机"], direction: "two_way" },
        confidence: 0.9,
        needs_review: false,
        reason: "同义词缺失",
        source_case_id: null,
      },
      {
        index: 1,
        type: "block",
        match: { mode: "exact", pattern: "耳机 降噪" },
        priority: 5,
        payload: { scope: "items", values: ["sku_bad"] },
        confidence: 0.8,
        needs_review: false,
        reason: "屏蔽低质商品",
        source_case_id: null,
      },
    ],
    warnings: [],
    confidence_max: 0.9,
    status: "ready",
    origin: "autopilot",
    enqueue_autopilot: true,
    created_by: "u1",
    created_at: "2026-12-15T08:00:00.000Z",
    ...overrides,
  };
}

function runFixture(overrides: Record<string, unknown> = {}) {
  return {
    run_id: "run-1",
    ruleset_id: "rs-1",
    suggestion_id: "sug-1",
    status: "validation_failed",
    current_step: "validating",
    steps: [
      {
        name: "generating",
        status: "succeeded",
        started_at: "2026-12-15T08:00:00.000Z",
        finished_at: "2026-12-15T08:00:01.000Z",
        attempts: 1,
        output_ref: "sug-1",
      },
      {
        name: "validating",
        status: "failed",
        started_at: "2026-12-15T08:00:01.000Z",
        finished_at: "2026-12-15T08:00:02.000Z",
        attempts: 1,
        error_code: "blocking_conflicts",
        error_message: "blocking conflicts",
      },
    ],
    source: { cluster_id: "clu-1", query: "降噪耳机", request_gate: true },
    preview_snapshot: {
      query: "降噪耳机",
      top_k: 10,
      ruleset: { rules: [{ id: "rul_1" }], blocklist_version: "gb-v1" },
      conflicts: { blocking: [], warnings: [{ code: "shadowed" }] },
      result: {
        effective_query: "降噪耳机 主动降噪",
        items: [{ item_id: "sku_1", title: "降噪耳机 A" }],
        total: 1,
      },
    },
    ruleset_version: null,
    gate_run_id: null,
    experiment_id: null,
    error: { code: "blocking_conflicts", message: "blocking conflicts", step: "validating" },
    created_by: "u1",
    created_at: "2026-12-15T08:00:00.000Z",
    updated_at: "2026-12-15T08:00:02.000Z",
    ...overrides,
  };
}

describe("Autopilot suggestion review and readable runs", () => {
  it("shows readable suggestion context, accepts with ruleset selection, dismisses and renders readable run detail", async () => {
    const rulesets = [
      {
        id: "rs-1",
        slug: "main",
        name: "主搜核心规则集",
        active_ruleset_version: "rp-main-v1",
        next_seq: 5,
        created_at: "2026-12-15T08:00:00.000Z",
        updated_at: "2026-12-15T08:00:00.000Z",
      },
      {
        id: "rs-2",
        slug: "backup",
        name: "备用规则集",
        active_ruleset_version: null,
        next_seq: 1,
        created_at: "2026-12-15T08:00:00.000Z",
        updated_at: "2026-12-15T08:00:00.000Z",
      },
    ];
    const clusters = [
      {
        cluster_id: "clu-1",
        title: "降噪耳机同义词缺失",
        status: "attributed",
        signal_bucket: "zero_result",
        root_cause_category: "synonym",
        root_cause_summary: "同义词缺失",
        confidence: 86,
        recommendation: "建立同义词",
        affected_pv: 3200,
        case_count: 2,
        representative_queries: [],
        linked_ruleset_version: null,
        linked_experiment_id: null,
        assignee_id: null,
        created_at: "2026-12-15T08:00:00.000Z",
        updated_at: "2026-12-15T08:00:00.000Z",
      },
    ];
    const runs = [
      runFixture(),
      runFixture({
        run_id: "run-2",
        ruleset_id: "rs-2",
        suggestion_id: "sug-2",
        status: "waiting_gate",
        current_step: "gate",
        steps: [
          {
            name: "gate",
            status: "running",
            started_at: "2026-12-15T08:00:00.000Z",
            finished_at: null,
            attempts: 1,
          },
        ],
        source: { query: "机械键盘", request_gate: true },
        preview_snapshot: null,
        ruleset_version: "rp-main-v1",
        gate_run_id: "gate-1",
        error: null,
      }),
    ];
    let suggestions = [
      suggestionFixture(),
      suggestionFixture({
        suggestion_id: "sug-2",
        source_cluster_id: null,
        source_query: "机械键盘",
        ruleset_id: null,
        rules: [
          {
            index: 0,
            type: "rewrite",
            match: { mode: "exact", pattern: "机械键盘" },
            priority: 3,
            payload: { target_query: "机械键盘 推荐" },
            confidence: 0.8,
            needs_review: false,
            reason: "改写查询",
            source_case_id: null,
          },
        ],
      }),
      suggestionFixture({
        suggestion_id: "sug-3",
        status: "accepted",
        source_query: "蓝牙耳机",
      }),
    ];
    const acceptBodies: Array<Record<string, unknown>> = [];
    const dismissedIds: string[] = [];
    const detailRequests: string[] = [];

    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/rules/rulesets") && method === "GET") {
        return { body: { items: rulesets } };
      }
      if (url.startsWith("/api/cases/clusters") && method === "GET") {
        return { body: { items: clusters } };
      }
      if (url === "/api/rules/autopilot/runs/run-1" && method === "GET") {
        detailRequests.push(url);
        return { body: runs[0] };
      }
      if (
        (url === "/api/rules/autopilot/runs" || url.startsWith("/api/rules/autopilot/runs?")) &&
        method === "GET"
      ) {
        return { body: { items: runs } };
      }
      if (
        (url === "/api/rules/ai/suggestions" || url.startsWith("/api/rules/ai/suggestions?")) &&
        method === "GET"
      ) {
        return { body: { items: suggestions } };
      }
      if (url === "/api/rules/ai/suggestions/sug-1/accept" && method === "POST" && init.body) {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        acceptBodies.push(body);
        suggestions = suggestions.map((item) =>
          item.suggestion_id === "sug-1"
            ? { ...item, status: "accepted", ruleset_id: String(body.ruleset_id ?? item.ruleset_id) }
            : item,
        );
        return {
          body: {
            suggestion_id: "sug-1",
            ruleset_id: body.ruleset_id,
            accepted_rule_ids: ["rul_new_1", "rul_new_2"],
            rules: [],
            duplicate: false,
          },
        };
      }
      if (url === "/api/rules/ai/suggestions/sug-2/dismiss" && method === "POST") {
        dismissedIds.push("sug-2");
        suggestions = suggestions.map((item) =>
          item.suggestion_id === "sug-2" ? { ...item, status: "dismissed" } : item,
        );
        return { body: { ...suggestions.find((item) => item.suggestion_id === "sug-2") } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/autopilot");
    await flushPromises();

    const runsTable = wrapper.find('[data-test="autopilot-runs-table"]');
    expect(runsTable.exists()).toBe(true);
    const runsText = runsTable.text();
    expect(runsText).toContain("主搜核心规则集");
    expect(runsText).toContain("备用规则集");
    expect(runsText).toContain("规则方案与预览");
    expect(runsText).toContain("校验失败");
    expect(runsText).toContain("离线门禁验证");
    expect(runsText).toContain("等待门禁");
    expect(runsText).not.toContain("rs-1");

    expect(wrapper.find('[data-test="autopilot-suggestions-table"]').exists()).toBe(false);
    const pendingPanel = wrapper.find('[data-test="autopilot-panel-pending"]');
    expect(pendingPanel.find('[data-test="autopilot-suggestion-card-sug-1"]').exists()).toBe(true);
    expect(pendingPanel.find('[data-test="autopilot-suggestion-card-sug-2"]').exists()).toBe(true);
    const suggestionsText = pendingPanel.text();
    expect(suggestionsText).toContain("降噪耳机同义词缺失");
    expect(suggestionsText).toContain("降噪耳机");
    expect(suggestionsText).toContain("主搜核心规则集");
    expect(suggestionsText).toContain("同义词");
    expect(suggestionsText).toContain("双向：降噪耳机 ↔ 主动降噪耳机");
    expect(suggestionsText).toContain("屏蔽过滤");
    expect(suggestionsText).toContain("屏蔽商品：sku_bad");
    expect(suggestionsText).toContain("机械键盘");
    expect(suggestionsText).toContain("改写为「机械键盘 推荐」");
    expect(wrapper.find('[data-test="autopilot-suggestion-accept-sug-1"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="autopilot-suggestion-dismiss-sug-1"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="autopilot-suggestion-accept-sug-3"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="autopilot-suggestion-dismiss-sug-3"]').exists()).toBe(false);

    await click(wrapper, "autopilot-suggestion-accept-sug-1");
    await flushPromises();
    const acceptDialog = resolveElement(wrapper, "autopilot-accept-dialog");
    expect(acceptDialog).not.toBeNull();
    expect(controlValue(wrapper, "autopilot-accept-ruleset")).toBe("rs-1");
    await setControlValue(wrapper, "autopilot-accept-ruleset", "rs-2");
    await click(wrapper, "autopilot-accept-confirm");
    await flushPromises();
    expect(acceptBodies).toEqual([{ ruleset_id: "rs-2", accepted_indexes: [0, 1] }]);
    expect(wrapper.find('[data-test="autopilot-tab-done"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.find('[data-test="autopilot-done-suggestions"]').text()).toContain("已采纳");
    expect(wrapper.find('[data-test="autopilot-suggestion-accept-sug-1"]').exists()).toBe(false);

    await click(wrapper, "autopilot-suggestion-dismiss-sug-2");
    await flushPromises();
    expect(resolveElement(wrapper, "autopilot-dismiss-dialog")).not.toBeNull();
    await click(wrapper, "autopilot-dismiss-confirm");
    await flushPromises();
    expect(dismissedIds).toEqual(["sug-2"]);
    expect(wrapper.find('[data-test="autopilot-done-suggestions"]').text()).toContain("已忽略");

    await click(wrapper, "autopilot-detail-run-1");
    await flushPromises();
    expect(detailRequests).toEqual(["/api/rules/autopilot/runs/run-1"]);
    expect(globalText(wrapper)).toContain("sug-1");
    expect(globalText(wrapper)).toContain("校验失败");
    const detailDialog = resolveElement(wrapper, "autopilot-detail-dialog");
    expect(detailDialog).not.toBeNull();
    expect(document.body.querySelector(".el-drawer")).toBeNull();

    const sourceCard = wrapper.find('[data-test="autopilot-detail-source"]');
    expect(sourceCard.exists()).toBe(true);
    expect(sourceCard.text()).toContain("降噪耳机同义词缺失");
    expect(sourceCard.text()).toContain("降噪耳机");
    expect(sourceCard.text()).not.toContain('"request_gate": true');

    const previewCard = wrapper.find('[data-test="autopilot-preview"]');
    expect(previewCard.exists()).toBe(true);
    expect(previewCard.text()).toContain("降噪耳机 主动降噪");
    expect(previewCard.text()).toContain("10");
    expect(previewCard.text()).not.toContain('"effective_query"');

    const errorCard = wrapper.find('[data-test="autopilot-error-card"]');
    expect(errorCard.exists()).toBe(true);
    expect(errorCard.text()).toContain("blocking_conflicts");
    expect(errorCard.text()).toContain("blocking conflicts");

    const rawDebug = wrapper.find('[data-test="autopilot-detail-raw-debug"]');
    expect(rawDebug.exists()).toBe(true);
    expect(rawDebug.element.tagName).toBe("DETAILS");
    expect(rawDebug.attributes("open")).toBeUndefined();
    expect(rawDebug.find("summary").text()).toContain("原始调试数据");
    expect(rawDebug.text()).toContain('"request_gate": true');
    expect(rawDebug.text()).toContain('"top_k": 10');
    expect(rawDebug.text()).toContain('"blocking_conflicts"');
  });
});
