import { flushPromises, DOMWrapper, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestApp, defaultMockHandler, installFetchMock, mountAt, type TestAppContext, setControlValue, controlValue } from "./test/helpers";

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

function rootWrapper(wrapper: VueWrapper, testId: string): DOMWrapper<Element> {
  const inWrapper = wrapper.find(`[data-test="${testId}"]`);
  if (inWrapper.exists()) return inWrapper;
  const element = resolveElement(wrapper, testId);
  expect(element, `missing element ${testId}`).not.toBeNull();
  return new DOMWrapper(element as Element);
}

function field(wrapper: VueWrapper, testId: string): DOMWrapper<Element> {
  const wrapped = rootWrapper(wrapper, testId);
  const target = wrapped.element;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return wrapped;
  const inner = wrapped.find("input, textarea, select");
  if (inner.exists()) return inner;
  return wrapped;
}

async function click(wrapper: VueWrapper, testId: string) {
  const root = rootWrapper(wrapper, testId);
  await root.trigger("click");
}

const RULESETS = [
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

const CLUSTERS = [
  {
    cluster_id: "clu-syn",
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
  {
    cluster_id: "clu-rank",
    title: "机械键盘排序靠后",
    status: "attributed",
    signal_bucket: "low_relevance",
    root_cause_category: "ranking",
    root_cause_summary: "排序模型偏好旧商品",
    confidence: 74,
    recommendation: "模型优化",
    affected_pv: 1500,
    case_count: 3,
    representative_queries: [],
    linked_ruleset_version: null,
    linked_experiment_id: null,
    assignee_id: null,
    created_at: "2026-12-15T08:00:00.000Z",
    updated_at: "2026-12-15T08:00:00.000Z",
  },
  {
    cluster_id: "clu-data",
    title: "商品属性缺失",
    status: "attributed",
    signal_bucket: "zero_result",
    root_cause_category: "data",
    root_cause_summary: "属性与索引不一致",
    confidence: 81,
    recommendation: "数据修复",
    affected_pv: 900,
    case_count: 2,
    representative_queries: [],
    linked_ruleset_version: null,
    linked_experiment_id: null,
    assignee_id: null,
    created_at: "2026-12-15T08:00:00.000Z",
    updated_at: "2026-12-15T08:00:00.000Z",
  },
];

function serpQuery(query = "降噪耳机") {
  return {
    query,
    effective_query: `${query} 无线`,
    expanded_queries: ["主动降噪耳机"],
    items: [
      {
        item_id: "sku_up",
        title: "上升商品",
        category: "耳机",
        brand: "声学",
        shop_id: "shop_1",
        price: 199,
        image_url: "",
        before_rank: 2,
        after_rank: 1,
        movement: "up",
        rank_delta: 1,
        before_score: 0.5,
        after_score: 0.8,
        score_delta: 0.3,
        matched_rules: [
          {
            rule_id: "rul_boost",
            type: "boost",
            match_mode: "exact",
            match_pattern: query,
            priority: 10,
            scope: "item",
          },
        ],
      },
      {
        item_id: "sku_new",
        title: "新品商品",
        category: "耳机",
        brand: "声学",
        shop_id: "shop_1",
        price: 299,
        image_url: "",
        before_rank: null,
        after_rank: 2,
        movement: "new",
        rank_delta: null,
        before_score: null,
        after_score: 0.7,
        score_delta: null,
        matched_rules: [],
      },
    ],
    blocked_items: [],
    matched_rules: [],
    conflicts: { blocking: [], warnings: [], conflicts: [] },
    warnings: [],
    policy_blocked: false,
  };
}

function v2Preview(query = "降噪耳机") {
  return {
    schema_version: 2,
    top_k: 10,
    query,
    ruleset: { rules: [{ id: "rul_1" }], blocklist_version: "gb-v1" },
    conflicts: { blocking: [], warnings: [], conflicts: [] },
    result: { effective_query: `${query} 无线`, items: [{ item_id: "sku_up", title: "上升商品" }], total: 1 },
    queries: [serpQuery(query)],
    representative_query_count: 1,
  };
}

function legacyPreview(query = "降噪耳机") {
  return {
    query,
    top_k: 10,
    ruleset: { rules: [], blocklist_version: "gb-v1" },
    conflicts: { blocking: [], warnings: [], conflicts: [] },
    before_items: [{ item_id: "sku_1", title: "历史商品", rank: 2, score: 0.4 }],
    result: {
      effective_query: query,
      items: [{ item_id: "sku_1", title: "历史商品", rank: 1, score: 0.9 }],
      total: 1,
    },
  };
}

function suggestionFixture(overrides: Record<string, unknown> = {}) {
  return {
    suggestion_id: "sug-1",
    source_cluster_id: "clu-syn",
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
        type: "boost",
        match: { mode: "exact", pattern: "降噪耳机" },
        priority: 5,
        payload: { scope: "items", values: ["sku_up"], mode: "multiply", weight: 1.5 },
        confidence: 0.8,
        needs_review: false,
        reason: "加权",
        source_case_id: null,
      },
    ],
    warnings: [],
    confidence_max: 0.9,
    status: "ready",
    created_by: "u1",
    created_at: "2026-12-15T08:00:00.000Z",
    ...overrides,
  };
}

function runFixture(overrides: Record<string, unknown> = {}) {
  return {
    run_id: "run-adopt",
    ruleset_id: null,
    suggestion_id: "sug-1",
    status: "awaiting_adoption",
    current_step: "previewing",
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
        name: "previewing",
        status: "succeeded",
        started_at: "2026-12-15T08:00:01.000Z",
        finished_at: "2026-12-15T08:00:02.000Z",
        attempts: 1,
      },
    ],
    source: { cluster_id: "clu-syn", query: "降噪耳机", request_gate: true },
    preview_snapshot: v2Preview(),
    ruleset_version: null,
    gate_run_id: null,
    experiment_id: null,
    error: null,
    triage: null,
    cluster_context: {
      cluster_id: "clu-syn",
      title: "降噪耳机同义词缺失",
      root_cause_category: "synonym",
      root_cause_summary: "同义词缺失",
      confidence: 86,
      affected_pv: 3200,
      case_count: 2,
    },
    suggestion: suggestionFixture(),
    decision_context: null,
    created_by: "u1",
    created_at: "2026-12-15T08:00:00.000Z",
    updated_at: "2026-12-15T08:00:02.000Z",
    ...overrides,
  };
}

function decisionContext(runId: string, eligible: boolean) {
  const link = eligible
    ? `/experiments/new?ruleset_version=rp-main-v1&cluster_id=clu-syn&query_set_id=qs_1&pipeline_profile=default&pipeline_version=pl-default-v1&autopilot_run_id=${runId}`
    : null;
  return {
    release_status: eligible ? "published_experiment" : "pending_approval",
    gate_verdict: "pass",
    gate_run_id: "gate-1",
    approval: eligible
      ? { status: "approved", requested_at: "2026-12-15T08:00:00.000Z", decided_at: "2026-12-15T08:05:00.000Z", approver_id: "u2", link: "/rules/releases?status=approved" }
      : { status: "pending", requested_at: "2026-12-15T08:00:00.000Z", decided_at: null, approver_id: null, link: "/rules/releases?status=pending_approval" },
    experiment: {
      eligible,
      blocked_reason: eligible ? null : "approval_required",
      ruleset_version: "rp-main-v1",
      cluster_id: "clu-syn",
      query_set_id: "qs_1",
      pipeline: { profile: "default", version: "pl-default-v1" },
      link,
    },
    links: {
      releases: "/rules/releases?status=pending_approval",
      clusters: "/cases/clusters/clu-syn",
      experiment: link,
    },
  };
}

function installCockpitMock(options: {
  runs: Array<Record<string, unknown>>;
  settings?: Record<string, unknown>;
  onRequest?: (url: string, init: RequestInit) => { body?: unknown; status?: number } | undefined;
}) {
  const state = {
    settings: {
      project_id: "proj_demo_main",
      mode: "suggest",
      last_patrol_at: null,
      last_patrol_summary: null,
      llm_available: true,
      updated_at: "2026-12-15T08:00:00.000Z",
      ...options.settings,
    },
  };
  const fetchMock = installFetchMock((url, init) => {
    const method = init.method ?? "GET";
    const custom = options.onRequest?.(url, init);
    if (custom) return custom;
    if (url.startsWith("/api/rules/autopilot/settings")) {
      if (method === "PATCH") {
        const body = JSON.parse(String(init.body ?? "{}")) as { mode?: string };
        if (body.mode) state.settings.mode = body.mode;
        return { body: state.settings };
      }
      return { body: state.settings };
    }
    if (url.startsWith("/api/rules/autopilot/patrol") && method === "POST") {
      state.settings.last_patrol_at = "2026-12-24T12:00:00.000Z";
      return {
        body: {
          project_id: "proj_demo_main",
          mode: state.settings.mode,
          last_patrol_at: "2026-12-24T12:00:00.000Z",
          summary: {
            scanned: 2,
            created: 1,
            skipped_existing: 1,
            skipped_needs_attribution: 0,
            by_track: { rules: 1, model: 0, engineering: 0 },
            run_ids: ["run-new"],
          },
          runs: [],
        },
      };
    }
    if (url.startsWith("/api/rules/rulesets") && method === "GET") {
      return { body: { items: RULESETS } };
    }
    if (url.startsWith("/api/cases/clusters/") && method === "GET") {
      const id = url.split("/api/cases/clusters/")[1]?.split("?")[0] ?? "";
      const cluster = CLUSTERS.find((entry) => entry.cluster_id === id);
      return { body: cluster ?? CLUSTERS[0] };
    }
    if (url.startsWith("/api/cases/clusters") && method === "GET") {
      return { body: { items: CLUSTERS } };
    }
    const detailMatch = url.match(/^\/api\/rules\/autopilot\/runs\/([^/?]+)$/);
    if (detailMatch && method === "GET") {
      const run = options.runs.find((entry) => entry.run_id === detailMatch[1]);
      return { body: run ?? options.runs[0] };
    }
    if (
      (url === "/api/rules/autopilot/runs" || url.startsWith("/api/rules/autopilot/runs?")) &&
      method === "GET"
    ) {
      return { body: { items: options.runs } };
    }
    if (
      (url.startsWith("/api/rules/ai/suggestions") || url === "/api/rules/ai/suggestions") &&
      method === "GET"
    ) {
      return { body: { items: [] } };
    }
    return defaultMockHandler(url);
  });
  return { fetchMock, state };
}

describe("Autopilot cockpit", () => {
  it("persists mode changes, scans all clusters without ruleset selection, and shows fallback notice", async () => {
    const settingsBodies: Array<Record<string, unknown>> = [];
    const patrolBodies: Array<Record<string, unknown>> = [];
    installCockpitMock({
      runs: [],
      onRequest(url, init) {
        const method = init.method ?? "GET";
        if (url.startsWith("/api/rules/autopilot/settings") && method === "PATCH") {
          settingsBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        }
        if (url.startsWith("/api/rules/autopilot/patrol") && method === "POST") {
          patrolBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        }
        return undefined;
      },
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/autopilot");
    await flushPromises();

    expect(wrapper.find('[data-test="autopilot-patrol-bar"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="autopilot-start"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="autopilot-settings-open"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="autopilot-scan-all"]').classes()).toContain("el-button--primary");
    expect(wrapper.find('[data-test="autopilot-mode-suggest"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="autopilot-last-patrol"]').text()).toContain("尚未巡检");
    expect(wrapper.find('[data-test="llm-fallback-banner"]').exists()).toBe(true);
    expect(
      wrapper.find('[data-test="autopilot-patrol-bar"]').find('[data-test="autopilot-form-ruleset"]').exists(),
    ).toBe(false);

    await click(wrapper, "autopilot-settings-open");
    await flushPromises();
    const settingsDialog = resolveElement(wrapper, "autopilot-settings-dialog");
    expect(settingsDialog).not.toBeNull();
    expect(settingsDialog?.closest(".el-dialog")).not.toBeNull();
    expect(document.body.querySelector(".el-drawer")).toBeNull();
    expect(rootWrapper(wrapper, "autopilot-mode-suggest").attributes("aria-pressed")).toBe("true");
    await rootWrapper(wrapper, "autopilot-mode-semi_auto").trigger("click");
    await flushPromises();
    expect(settingsBodies).toEqual([{ project_id: "proj_demo_main", mode: "semi_auto" }]);
    expect(rootWrapper(wrapper, "autopilot-mode-semi_auto").attributes("aria-pressed")).toBe("true");
    await rootWrapper(wrapper, "autopilot-settings-close").trigger("click");
    await flushPromises();

    await click(wrapper, "autopilot-scan-all");
    await flushPromises();
    expect(patrolBodies).toEqual([{ project_id: "proj_demo_main" }]);
    expect(wrapper.find('[data-test="autopilot-start-dialog"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="autopilot-last-patrol"]').text()).toContain("最近巡检");
    expect(wrapper.find('[data-test="autopilot-last-patrol"]').text()).not.toContain("尚未巡检");
  });

  it("renders decision cards with visual previews, triage guards and history, and completes adopt/tune/dismiss", async () => {
    const runs = [
      runFixture(),
      runFixture({
        run_id: "run-tune",
        suggestion_id: "sug-tune",
        suggestion: suggestionFixture({ suggestion_id: "sug-tune" }),
      }),
      runFixture({
        run_id: "run-dismiss",
        suggestion_id: "sug-dismiss",
        suggestion: suggestionFixture({ suggestion_id: "sug-dismiss" }),
      }),
      runFixture({
        run_id: "run-gate-blocked",
        ruleset_id: "rs-1",
        status: "gate_passed",
        current_step: "gate",
        ruleset_version: "rp-main-v1",
        preview_snapshot: legacyPreview(),
        decision_context: decisionContext("run-gate-blocked", false),
      }),
      runFixture({
        run_id: "run-gate-eligible",
        ruleset_id: "rs-1",
        status: "gate_passed",
        current_step: "gate",
        ruleset_version: "rp-main-v1",
        decision_context: decisionContext("run-gate-eligible", true),
      }),
      runFixture({
        run_id: "run-model",
        ruleset_id: "rs-1",
        status: "model_track_recommended",
        current_step: "triage",
        suggestion_id: null,
        suggestion: null,
        preview_snapshot: null,
        cluster_context: {
          cluster_id: "clu-rank",
          title: "机械键盘排序靠后",
          root_cause_category: "ranking",
          root_cause_summary: "排序模型偏好旧商品",
          confidence: 74,
          affected_pv: 1500,
          case_count: 3,
        },
        source: { cluster_id: "clu-rank", query: "机械键盘" },
      }),
      runFixture({
        run_id: "run-engineering",
        ruleset_id: "rs-1",
        status: "model_track_recommended",
        current_step: "triage",
        suggestion_id: null,
        suggestion: null,
        preview_snapshot: null,
        cluster_context: {
          cluster_id: "clu-data",
          title: "商品属性缺失",
          root_cause_category: "data",
          root_cause_summary: "属性与索引不一致",
          confidence: 81,
          affected_pv: 900,
          case_count: 2,
        },
        source: { cluster_id: "clu-data", query: "蓝牙音箱" },
      }),
      runFixture({
        run_id: "run-history",
        status: "completed",
        current_step: "done",
        suggestion_id: "sug-old",
        suggestion: suggestionFixture({ suggestion_id: "sug-old" }),
      }),
    ];
    const adoptBodies: Array<Record<string, unknown>> = [];
    const tuneBodies: Array<Record<string, unknown>> = [];
    const dismissBodies: Array<Record<string, unknown>> = [];
    installCockpitMock({
      runs,
      onRequest(url, init) {
        const method = init.method ?? "GET";
        if (url.endsWith("/runs/run-adopt/adopt") && method === "POST") {
          adoptBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
          return { body: runs[0] };
        }
        if (url.endsWith("/runs/run-tune/tune") && method === "POST") {
          tuneBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
          return { body: runs[1] };
        }
        if (url.endsWith("/runs/run-dismiss/dismiss") && method === "POST") {
          dismissBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
          return { body: runs[2] };
        }
        return undefined;
      },
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/autopilot");
    await flushPromises();

    const stream = wrapper.find('[data-test="autopilot-decision-stream"]');
    expect(stream.exists()).toBe(true);
    expect(wrapper.find('[data-test="autopilot-tab-pending"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.find('[data-test="autopilot-tab-count-pending"]').text()).toBe("(7)");
    expect(wrapper.find('[data-test="autopilot-tab-count-progress"]').text()).toBe("(0)");
    expect(wrapper.find('[data-test="autopilot-tab-count-done"]').text()).toBe("(1)");
    const adoptCard = wrapper.find('[data-test="autopilot-decision-run-adopt"]');
    expect(adoptCard.exists()).toBe(true);
    expect(adoptCard.text()).toContain("降噪耳机同义词缺失");
    expect(adoptCard.text()).toContain("3200");
    expect(adoptCard.text()).toContain("Badcase 2");
    expect(adoptCard.text()).toContain("同义词缺失");
    expect(adoptCard.find('[data-test="autopilot-triage-guard"]').exists()).toBe(false);
    expect(adoptCard.find('[data-test="autopilot-decision-preview-run-adopt"]').exists()).toBe(true);
    expect(adoptCard.find('[data-test="autopilot-preview-summary-run-adopt"]').exists()).toBe(true);
    // Collapsed by default, expands on toggle
    expect(adoptCard.findAll('[data-test="serp-before-item"]').length).toBe(0);
    await click(wrapper, "autopilot-preview-toggle-run-adopt");
    await flushPromises();
    expect(adoptCard.findAll('[data-test="serp-before-item"]').length).toBeGreaterThan(0);
    expect(adoptCard.findAll('[data-test="serp-after-item"]').length).toBeGreaterThan(0);
    expect(adoptCard.find('[data-test="autopilot-adopt-run-adopt"]').text()).toContain("采纳并验证");
    expect(adoptCard.find('[data-test="autopilot-dismiss-run-adopt"]').exists()).toBe(true);
    expect(adoptCard.find('[data-test="autopilot-more-run-adopt"]').exists()).toBe(true);
    const tuneItem = adoptCard.find('[data-test="autopilot-tune-run-adopt"]');
    expect(tuneItem.exists()).toBe(true);
    expect(tuneItem.text()).toContain("微调规则参数");
    expect(tuneItem.text()).toContain("调整优先级");
    expect(adoptCard.find('[data-test="autopilot-sandbox-run-adopt"]').attributes("href")).toContain(
      "/rules/sandbox",
    );
    expect(adoptCard.find('[data-test="autopilot-decision-detail-run-adopt"]').exists()).toBe(true);

    const modelCard = wrapper.find('[data-test="autopilot-decision-run-model"]');
    expect(modelCard.exists()).toBe(true);
    expect(modelCard.find('[data-test="autopilot-triage-guard"]').exists()).toBe(true);
    expect(modelCard.text()).toContain("规则仅可作为临时止血");
    expect(modelCard.find('[data-test="autopilot-triage-brief-run-model"]').text()).toContain(
      "生成算法优化单",
    );
    expect(modelCard.find('[data-test="autopilot-dismiss-run-model"]').exists()).toBe(true);
    const temporaryItem = modelCard.find('[data-test="autopilot-triage-temporary-run-model"]');
    expect(temporaryItem.exists()).toBe(true);
    expect(temporaryItem.text()).toContain("临时止血");

    const engineeringCard = wrapper.find('[data-test="autopilot-decision-run-engineering"]');
    expect(engineeringCard.exists()).toBe(true);
    expect(engineeringCard.find('[data-test="autopilot-triage-guard"]').exists()).toBe(true);
    expect(engineeringCard.text()).toContain("数据/工程轨");

    const blockedCard = wrapper.find('[data-test="autopilot-decision-run-gate-blocked"]');
    expect(blockedCard.find('[data-test="autopilot-view-releases-run-gate-blocked"]').attributes("href")).toBe(
      "/rules/releases",
    );
    expect(
      blockedCard.find('[data-test="autopilot-create-experiment-run-gate-blocked"]').exists(),
    ).toBe(false);

    expect(wrapper.find('[data-test="autopilot-history"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="autopilot-runs-table"]').find('[data-test="autopilot-run-run-history"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="autopilot-decision-run-history"]').exists()).toBe(false);
    await click(wrapper, "autopilot-tab-done");
    expect(wrapper.find('[data-test="autopilot-tab-done"]').attributes("aria-selected")).toBe("true");
    await click(wrapper, "autopilot-tab-pending");
    expect(wrapper.find('[data-test="autopilot-tab-pending"]').attributes("aria-selected")).toBe("true");

    // Adopt dialog
    await click(wrapper, "autopilot-adopt-run-adopt");
    await flushPromises();
    expect(resolveElement(wrapper, "autopilot-adopt-dialog")).not.toBeNull();
    expect(controlValue(wrapper, "autopilot-adopt-ruleset")).toBe("rs-1");
    await setControlValue(wrapper, "autopilot-adopt-ruleset", "rs-2");
    await field(wrapper, "autopilot-adopt-request-gate").setValue(true);
    await click(wrapper, "autopilot-adopt-confirm");
    await flushPromises();
    expect(adoptBodies).toEqual([
      { ruleset_id: "rs-2", accepted_indexes: [0, 1], request_gate: true },
    ]);

    // Tune dialog with structured fields only
    await click(wrapper, "autopilot-tune-run-tune");
    await flushPromises();
    expect(resolveElement(wrapper, "autopilot-tune-dialog")).not.toBeNull();
    expect(field(wrapper, "autopilot-tune-priority-0").element).toBeTruthy();
    await field(wrapper, "autopilot-tune-priority-0").setValue("7");
    await field(wrapper, "autopilot-tune-terms-0").setValue("降噪耳机, 主动降噪耳机, 无线降噪");
    await click(wrapper, "autopilot-tune-save");
    await flushPromises();
    expect(tuneBodies).toHaveLength(1);
    const tunedRules = tuneBodies[0]?.rules as Array<Record<string, unknown>>;
    expect(tunedRules).toHaveLength(2);
    expect(tunedRules[0]).toMatchObject({
      index: 0,
      enabled: true,
      priority: 7,
      match: { mode: "exact", pattern: "降噪耳机" },
      payload: {
        direction: "two_way",
        terms: ["降噪耳机", "主动降噪耳机", "无线降噪"],
      },
    });

    // Dismiss requires a reason
    await click(wrapper, "autopilot-dismiss-run-dismiss");
    await flushPromises();
    expect(resolveElement(wrapper, "autopilot-dismiss-run-dialog")).not.toBeNull();
    await click(wrapper, "autopilot-dismiss-run-confirm");
    await flushPromises();
    expect(dismissBodies).toHaveLength(0);
    expect(resolveElement(wrapper, "autopilot-dismiss-run-error")?.textContent).toContain("请填写驳回原因");
    await field(wrapper, "autopilot-dismiss-reason").setValue("与当前阶段目标无关");
    await click(wrapper, "autopilot-dismiss-run-confirm");
    await flushPromises();
    expect(dismissBodies).toEqual([{ reason: "与当前阶段目标无关" }]);
  });

  it("submits gate-passed approval, opens experiment prefill when eligible, and shows preview diff in wide centered dialog", async () => {
    const runs = [
      runFixture({
        run_id: "run-gate-blocked",
        ruleset_id: "rs-1",
        status: "gate_passed",
        current_step: "gate",
        ruleset_version: "rp-main-v1",
        preview_snapshot: legacyPreview(),
        decision_context: decisionContext("run-gate-blocked", false),
      }),
      runFixture({
        run_id: "run-gate-eligible",
        ruleset_id: "rs-1",
        status: "gate_passed",
        current_step: "gate",
        ruleset_version: "rp-main-v1",
        decision_context: decisionContext("run-gate-eligible", true),
      }),
    ];
    let approvalSubmits = 0;
    installCockpitMock({
      runs,
      onRequest(url, init) {
        const method = init.method ?? "GET";
        if (url.endsWith("/runs/run-gate-blocked/submit-approval") && method === "POST") {
          approvalSubmits += 1;
          return {
            body: {
              run: runs[0],
              release: { ruleset_version: "rp-main-v1", status: "pending_approval", gate_verdict: "pass", gate_run_id: "gate-1" },
              approval: { status: "pending" },
              links: { releases: "/rules/releases?status=pending_approval" },
            },
          };
        }
        return undefined;
      },
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/autopilot");
    await flushPromises();

    await click(wrapper, "autopilot-decision-detail-run-gate-blocked");
    await flushPromises();
    const detailBody = rootWrapper(wrapper, "autopilot-detail-body");
    const detailDialog = detailBody.element.closest(".el-dialog");
    expect(detailDialog).not.toBeNull();
    expect(detailBody.element.closest(".el-drawer")).toBeNull();
    expect(detailBody.findAll(".autopilot-detail__section.sl-card").length).toBe(0);
    expect(resolveElement(wrapper, "autopilot-detail-dialog")).not.toBeNull();
    const preview = rootWrapper(wrapper, "autopilot-preview");
    expect(preview.find(".serp-diff-panel").exists()).toBe(true);
    expect(preview.find(".serp-diff-panel.autopilot-detail__serp").exists()).toBe(true);
    expect(preview.text()).toContain("历史商品");
    expect(preview.text()).toContain("↑1");
    const rawDebug = rootWrapper(wrapper, "autopilot-detail-raw-debug");
    expect(rawDebug.classes()).toContain("sl-advanced-json");
    expect(rawDebug.element.tagName).toBe("DETAILS");
    expect(rawDebug.attributes("open")).toBeUndefined();

    await click(wrapper, "autopilot-submit-approval-run-gate-blocked");
    await flushPromises();
    expect(resolveElement(wrapper, "autopilot-submit-approval-dialog")).not.toBeNull();
    await click(wrapper, "autopilot-submit-approval-confirm");
    await flushPromises();
    expect(approvalSubmits).toBe(1);

    expect(wrapper.find('[data-test="autopilot-create-experiment-run-gate-eligible"]').exists()).toBe(true);
    await click(wrapper, "autopilot-create-experiment-run-gate-eligible");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/experiments/list");
    expect(ctx.router.currentRoute.value.query.create).toBe("1");
    expect(ctx.router.currentRoute.value.query.ruleset_version).toBe("rp-main-v1");
    expect(ctx.router.currentRoute.value.query.cluster_id).toBe("clu-syn");
    expect(ctx.router.currentRoute.value.query.query_set_id).toBe("qs_1");
    expect(ctx.router.currentRoute.value.query.pipeline_profile).toBe("default");
    expect(ctx.router.currentRoute.value.query.pipeline_version).toBe("pl-default-v1");
    expect(ctx.router.currentRoute.value.query.autopilot_run_id).toBe("run-gate-eligible");
  });

  it("generates a triage brief, shows sync status and cluster link in detail, and expands temporary fallback rules", async () => {
    const runs = [
      runFixture({
        run_id: "run-model",
        ruleset_id: "rs-1",
        status: "model_track_recommended",
        current_step: "triage",
        suggestion_id: null,
        suggestion: null,
        preview_snapshot: null,
        cluster_context: {
          cluster_id: "clu-rank",
          title: "机械键盘排序靠后",
          root_cause_category: "ranking",
          root_cause_summary: "排序模型偏好旧商品",
          confidence: 74,
          affected_pv: 1500,
          case_count: 3,
        },
        source: { cluster_id: "clu-rank", query: "机械键盘" },
      }),
      runFixture({
        run_id: "run-temp",
        ruleset_id: "rs-1",
        status: "model_track_recommended",
        current_step: "triage",
        suggestion_id: null,
        suggestion: null,
        preview_snapshot: null,
        cluster_context: {
          cluster_id: "clu-data",
          title: "商品属性缺失",
          root_cause_category: "data",
          root_cause_summary: "属性与索引不一致",
          confidence: 81,
          affected_pv: 900,
          case_count: 2,
        },
        source: { cluster_id: "clu-data", query: "蓝牙音箱" },
      }),
    ];
    const triageBodies: Array<{ runId: string; body: Record<string, unknown> }> = [];
    installCockpitMock({
      runs,
      onRequest(url, init) {
        const method = init.method ?? "GET";
        const triageMatch = url.match(/\/runs\/([^/]+)\/triage$/);
        if (triageMatch && method === "POST") {
          const runId = triageMatch[1] ?? "";
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          triageBodies.push({ runId, body });
          if (runId === "run-model" && body.action === "generate_brief") {
            const updated = {
              ...runs[0],
              status: "model_brief_created",
              current_step: "triage",
              triage: {
                track: "model",
                root_cause_category: "ranking",
                decision: "brief_created",
                brief: {
                  brief_id: "bri_1",
                  run_id: "run-model",
                  project_id: "proj_demo_main",
                  cluster_id: "clu-rank",
                  track: "model",
                  root_cause_category: "ranking",
                  root_cause_summary: "排序模型偏好旧商品",
                  title: "机械键盘排序靠后",
                  summary: "Model optimization brief for ranking issue",
                  problem_patterns: ["Root cause category: ranking"],
                  affected_pv: 1500,
                  case_count: 3,
                  representative_queries: ["机械键盘"],
                  evidence: [{ label: "Affected PV", detail: "1500" }],
                  recommended_actions: ["Retrain ranking model"],
                  temporary_mitigation: true,
                  source: "heuristic",
                  generated_at: "2026-12-24T12:00:00.000Z",
                  generated_by: "u1",
                },
                brief_sync: { status: "synced", synced_at: "2026-12-24T12:00:00.000Z" },
              },
            };
            runs.splice(0, 1, updated);
            return { body: updated };
          }
          if (runId === "run-temp" && body.action === "temporary_rule") {
            const updated = {
              ...runs[1],
              status: "awaiting_adoption",
              current_step: "previewing",
              suggestion_id: "sug-temp",
              suggestion: suggestionFixture({
                suggestion_id: "sug-temp",
                rules: [
                  {
                    index: 0,
                    type: "rewrite",
                    match: { mode: "exact", pattern: "蓝牙音箱" },
                    priority: 20,
                    payload: { target_query: "蓝牙音箱 推荐" },
                    confidence: 0.6,
                    needs_review: true,
                    reason: "临时兜底",
                    source_case_id: null,
                  },
                ],
                warnings: ["temporary_mitigation"],
                provider: "rule-fallback",
              }),
              preview_snapshot: v2Preview("蓝牙音箱"),
              triage: {
                track: "rules",
                original_track: "engineering",
                temporary: true,
                decision: "temporary_rule",
              },
            };
            runs.splice(1, 1, updated);
            return { body: updated };
          }
        }
        return undefined;
      },
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/autopilot");
    await flushPromises();

    expect(wrapper.find('[data-test="autopilot-decision-run-temp"]').text()).toContain("数据/工程轨");

    await click(wrapper, "autopilot-triage-brief-run-model");
    await flushPromises();
    expect(rootWrapper(wrapper, "autopilot-triage-dialog").text()).toContain(
      "将生成结构化算法/工程优化建议单",
    );
    await click(wrapper, "autopilot-triage-confirm");
    await flushPromises();
    expect(triageBodies).toContainEqual({ runId: "run-model", body: { action: "generate_brief" } });
    expect(wrapper.find('[data-test="autopilot-decision-run-model"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="autopilot-run-run-model"]').text()).toContain("已转算法优化单 · 跟进中");

    await click(wrapper, "autopilot-detail-run-model");
    await flushPromises();
    const brief = rootWrapper(wrapper, "autopilot-detail-brief");
    expect(brief.text()).toContain("机械键盘排序靠后");
    expect(brief.text()).toContain("已同步至 Cases");
    expect(brief.text()).toContain("启发式兜底");
    expect(brief.text()).toContain("Retrain ranking model");
    expect(
      rootWrapper(wrapper, "autopilot-detail-brief-cluster-link-run-model").attributes("href"),
    ).toBe("/cases/clusters/clu-rank?tab=routing");
    const rawDebug = rootWrapper(wrapper, "autopilot-detail-raw-debug");
    expect(rawDebug.element.tagName).toBe("DETAILS");
    expect(rawDebug.attributes("open")).toBeUndefined();

    await click(wrapper, "autopilot-triage-temporary-run-temp");
    await flushPromises();
    expect(rootWrapper(wrapper, "autopilot-triage-dialog").text()).toContain(
      "仅为当前问题生成临时兜底规则",
    );
    await click(wrapper, "autopilot-triage-confirm");
    await flushPromises();
    expect(triageBodies).toContainEqual({ runId: "run-temp", body: { action: "temporary_rule" } });
    const tempCard = wrapper.find('[data-test="autopilot-decision-run-temp"]');
    expect(tempCard.exists()).toBe(true);
    expect(tempCard.text()).toContain("临时兜底规则");
    expect(tempCard.text()).toContain("规则修复");
    expect(tempCard.find('[data-test="autopilot-triage-guard"]').exists()).toBe(false);
    expect(tempCard.find('[data-test="autopilot-adopt-run-temp"]').exists()).toBe(true);
  });
});
