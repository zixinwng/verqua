import { flushPromises, DOMWrapper, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createTestApp,
  defaultMockHandler,
  installFetchMock,
  mountAt,
} from "./test/helpers";

afterEach(() => {
  vi.useRealTimers();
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

async function click(wrapper: VueWrapper, testId: string) {
  const root = rootWrapper(wrapper, testId);
  await root.trigger("click");
  await flushPromises();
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
];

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
    run_id: "run-a",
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
    ],
    source: { cluster_id: "clu-syn", query: "降噪耳机", request_gate: true },
    preview_snapshot: null,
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

function installAutopilotMock(options: {
  runs: Array<Record<string, unknown>>;
  suggestions?: Array<Record<string, unknown>>;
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
    patrolCalls: 0,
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
      state.patrolCalls += 1;
      return {
        body: {
          project_id: "proj_demo_main",
          mode: state.settings.mode,
          last_patrol_at: "2026-12-24T12:00:00.000Z",
          summary: {
            scanned: 2,
            created: 0,
            skipped_existing: 2,
            skipped_needs_attribution: 0,
            by_track: { rules: 0, model: 0, engineering: 0 },
            run_ids: [],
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
      return { body: CLUSTERS.find((entry) => entry.cluster_id === id) ?? CLUSTERS[0] };
    }
    if (url.startsWith("/api/cases/clusters") && method === "GET") {
      return { body: { items: CLUSTERS } };
    }
    const detailMatch = url.match(/^\/api\/rules\/autopilot\/runs\/([^/?]+)$/);
    if (detailMatch && method === "GET") {
      return { body: options.runs.find((run) => run.run_id === detailMatch[1]) ?? options.runs[0] };
    }
    if (
      (url === "/api/rules/autopilot/runs" || url.startsWith("/api/rules/autopilot/runs?")) &&
      method === "GET"
    ) {
      return { body: { items: options.runs } };
    }
    if (
      (url === "/api/rules/ai/suggestions" || url.startsWith("/api/rules/ai/suggestions?")) &&
      method === "GET"
    ) {
      return { body: { items: options.suggestions ?? [] } };
    }
    return defaultMockHandler(url);
  });
  return { fetchMock, state };
}

describe("Autopilot walkthrough UX", () => {
  it("groups runs and suggestions into state tabs, exposes one primary patrol action, and keeps automation modes in a centered settings dialog", async () => {
    const runs = [
      runFixture(),
      runFixture({
        run_id: "run-b",
        suggestion_id: null,
        suggestion: null,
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
      }),
      runFixture({ run_id: "run-c", status: "completed", current_step: "completed" }),
    ];
    const suggestions = [
      suggestionFixture({ suggestion_id: "sug-pending", status: "ready" }),
      suggestionFixture({ suggestion_id: "sug-accepted", status: "accepted", source_query: "耳机" }),
    ];
    const patches: Array<Record<string, unknown>> = [];
    const { state } = installAutopilotMock({
      runs,
      suggestions,
      onRequest(url, init) {
        if (url.startsWith("/api/rules/autopilot/settings") && (init.method ?? "GET") === "PATCH") {
          patches.push(JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>);
        }
        return undefined;
      },
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/autopilot");
    await flushPromises();

    expect(wrapper.find('[data-test="autopilot-tab-pending"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.find('[data-test="autopilot-tab-pending"]').text()).toContain("待你拍板 (2)");
    expect(wrapper.find('[data-test="autopilot-tab-count-pending"]').text()).toBe("(2)");
    expect(wrapper.find('[data-test="autopilot-tab-count-progress"]').text()).toBe("(1)");
    expect(wrapper.find('[data-test="autopilot-tab-count-done"]').text()).toBe("(2)");

    const pendingPanel = wrapper.find('[data-test="autopilot-panel-pending"]');
    expect(pendingPanel.find('[data-test="autopilot-decision-run-a"]').exists()).toBe(true);
    expect(pendingPanel.find('[data-test="autopilot-suggestion-card-sug-pending"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="autopilot-suggestions-table"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="autopilot-history"]').exists()).toBe(false);

    const progressCard = wrapper.find('[data-test="autopilot-run-run-b"]');
    expect(progressCard.exists()).toBe(true);
    expect(progressCard.text()).toContain("门禁验收中…");
    expect(progressCard.find('[data-test="autopilot-progress-run-b"]').exists()).toBe(true);
    expect(progressCard.find('[role="progressbar"]').exists()).toBe(true);

    const donePanel = wrapper.find('[data-test="autopilot-panel-done"]');
    expect(donePanel.find('[data-test="autopilot-run-run-c"]').exists()).toBe(true);
    expect(donePanel.find('[data-test="autopilot-suggestion-card-sug-accepted"]').exists()).toBe(true);
    expect(donePanel.text()).toContain("已采纳");
    expect(donePanel.find('[data-test="autopilot-suggestion-accept-sug-accepted"]').exists()).toBe(false);

    const scanButton = wrapper.find('[data-test="autopilot-scan-all"]');
    expect(scanButton.classes()).toContain("el-button--primary");
    expect(scanButton.text()).toContain("一键巡检新问题");
    const manualButton = wrapper.find('[data-test="autopilot-start"]');
    expect(manualButton.exists()).toBe(true);
    expect(manualButton.classes()).not.toContain("el-button--primary");
    expect(wrapper.find('[data-test="autopilot-settings-open"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="autopilot-patrol-bar"]').find('[data-test="autopilot-mode-suggest"]').exists()).toBe(false);
    expect(resolveElement(wrapper, "autopilot-settings-dialog")).toBeNull();

    const decisionCard = wrapper.find('[data-test="autopilot-decision-run-a"]');
    const primary = decisionCard.find('[data-test="autopilot-adopt-run-a"]');
    expect(primary.classes()).toContain("el-button--primary");
    expect(primary.text()).toContain("采纳并验证");
    expect(decisionCard.find('[data-test="autopilot-safety-hint-run-a"]').text()).toContain("不会直接影响线上流量");
    expect(decisionCard.find('[data-test="autopilot-dismiss-run-a"]').text()).toContain("暂不采纳");
    const moreTrigger = decisionCard.find('[data-test="autopilot-more-run-a"]');
    expect(moreTrigger.exists()).toBe(true);
    expect(moreTrigger.classes()).toContain("el-button");
    expect(decisionCard.find("details.decision-card__more").exists()).toBe(false);
    const tuneItem = decisionCard.find('[data-test="autopilot-tune-run-a"]');
    expect(tuneItem.text()).toContain("微调规则参数");
    expect(tuneItem.text()).toContain("调整优先级");
    expect(decisionCard.find('[data-test="autopilot-sandbox-run-a"]').text()).toContain("去沙箱深入调试");
    expect(decisionCard.find('[data-test="autopilot-decision-detail-run-a"]').text()).toContain("查看原始运行日志");

    await click(wrapper, "autopilot-settings-open");
    const settingsDialog = resolveElement(wrapper, "autopilot-settings-dialog");
    expect(settingsDialog).not.toBeNull();
    expect(settingsDialog?.closest(".el-dialog")).not.toBeNull();
    expect(document.body.querySelector(".el-drawer")).toBeNull();
    expect(rootWrapper(wrapper, "autopilot-mode-suggest").attributes("aria-pressed")).toBe("true");
    await rootWrapper(wrapper, "autopilot-mode-guarded_auto").trigger("click");
    await flushPromises();
    expect(patches).toEqual([{ project_id: "proj_demo_main", mode: "guarded_auto" }]);
    expect(rootWrapper(wrapper, "autopilot-mode-guarded_auto").attributes("aria-pressed")).toBe("true");
    expect(state.settings.mode).toBe("guarded_auto");

    await click(wrapper, "autopilot-tab-progress");
    expect(wrapper.find('[data-test="autopilot-tab-progress"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.find('[data-test="autopilot-tab-pending"]').attributes("aria-selected")).toBe("false");
    await click(wrapper, "autopilot-tab-done");
    expect(wrapper.find('[data-test="autopilot-tab-done"]').attributes("aria-selected")).toBe("true");
    wrapper.unmount();
  });

  it("turns the empty pending tab into a next-step guide with clickable progress items, experiment/Cases links and a re-patrol action", async () => {
    const runs = [
      runFixture({
        run_id: "run-gate",
        suggestion_id: null,
        suggestion: null,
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
      }),
    ];
    const { state } = installAutopilotMock({ runs, suggestions: [] });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/autopilot");
    await flushPromises();

    expect(wrapper.find('[data-test="autopilot-tab-count-pending"]').text()).toBe("(0)");
    expect(wrapper.find('[data-test="autopilot-tab-count-progress"]').text()).toBe("(1)");
    const emptyState = wrapper.find('[data-test="autopilot-decision-empty"]');
    expect(emptyState.exists()).toBe(true);
    expect(emptyState.text()).toContain("当前没有等待你拍板的提案");
    expect(emptyState.text()).toContain("下一步可以做什么");
    expect(emptyState.text()).not.toContain("当前没有等待你拍板的 Autopilot 提案");
    expect(emptyState.find('[data-test="autopilot-next-steps"]').exists()).toBe(true);

    const progressGuide = wrapper.find('[data-test="autopilot-guide-progress"]');
    expect(progressGuide.exists()).toBe(true);
    expect(progressGuide.text()).toContain("有 1 条方案");
    expect(progressGuide.find('[data-test="autopilot-guide-progress-item-run-gate"]').exists()).toBe(true);

    expect(wrapper.find('[data-test="autopilot-guide-experiments"]').attributes("href")).toBe(
      "/experiments/list",
    );
    expect(wrapper.find('[data-test="autopilot-guide-cases"]').attributes("href")).toBe(
      "/cases/items",
    );

    await click(wrapper, "autopilot-guide-progress-open");
    expect(wrapper.find('[data-test="autopilot-tab-progress"]').attributes("aria-selected")).toBe("true");
    await click(wrapper, "autopilot-tab-pending");
    await click(wrapper, "autopilot-guide-repatrol");
    expect(state.patrolCalls).toBe(1);
    wrapper.unmount();
  });

  it("keeps an adopted run visible with a live gate progress card, returns it to pending after gate pass, and shows approval handoff feedback", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const runs = [runFixture({ run_id: "run-adopt" })];
    const adoptBodies: Array<Record<string, unknown>> = [];
    let approvalSubmits = 0;
    installAutopilotMock({
      runs,
      onRequest(url, init) {
        const method = init.method ?? "GET";
        if (url.endsWith("/runs/run-adopt/adopt") && method === "POST") {
          adoptBodies.push(JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>);
          runs[0] = {
            ...runs[0],
            status: "waiting_gate",
            current_step: "gate",
            ruleset_version: "rp-main-v1",
            steps: [
              {
                name: "gate",
                status: "running",
                started_at: "2026-12-15T08:00:00.000Z",
                finished_at: null,
                attempts: 1,
              },
            ],
          };
          return { body: runs[0] };
        }
        if (url.endsWith("/runs/run-adopt/submit-approval") && method === "POST") {
          approvalSubmits += 1;
          runs[0] = {
            ...runs[0],
            triage: {
              decision: "submit_approval",
              approval_submitted_at: "2026-12-24T12:00:00.000Z",
            },
          };
          return {
            body: {
              run: runs[0],
              release: {
                ruleset_version: "rp-main-v1",
                status: "pending_approval",
                gate_verdict: "pass",
                gate_run_id: "gate-1",
              },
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

    await click(wrapper, "autopilot-adopt-run-adopt");
    await click(wrapper, "autopilot-adopt-confirm");
    expect(adoptBodies).toEqual([{ ruleset_id: "rs-1", accepted_indexes: [0], request_gate: true }]);
    expect(wrapper.find('[data-test="autopilot-feedback-banner"]').text()).toContain(
      "已采纳并提交离线门禁",
    );
    expect(wrapper.find('[data-test="autopilot-tab-progress"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.find('[data-test="autopilot-tab-count-pending"]').text()).toBe("(0)");
    expect(wrapper.find('[data-test="autopilot-tab-count-progress"]').text()).toBe("(1)");
    const liveCard = wrapper.find('[data-test="autopilot-run-run-adopt"]');
    expect(liveCard.exists()).toBe(true);
    expect(liveCard.text()).toContain("门禁验收中…");
    expect(liveCard.find('[data-test="autopilot-progress-run-adopt"]').exists()).toBe(true);

    runs[0] = {
      ...runs[0],
      status: "gate_passed",
      current_step: "gate",
      ruleset_version: "rp-main-v1",
      gate_run_id: "gate-1",
      decision_context: {
        release_status: "pending_approval",
        gate_verdict: "pass",
        gate_run_id: "gate-1",
        approval: {
          status: "pending",
          requested_at: null,
          decided_at: null,
          approver_id: null,
          link: "/rules/releases",
        },
        experiment: {
          eligible: false,
          blocked_reason: "approval_required",
          ruleset_version: "rp-main-v1",
          cluster_id: "clu-syn",
          query_set_id: "qs-1",
          pipeline: { profile: "default", version: "pl-default-v1" },
          link: null,
        },
        links: {
          releases: "/rules/releases?status=pending_approval",
          clusters: "/cases/clusters/clu-syn",
          experiment: null,
        },
      },
    };
    await vi.advanceTimersByTimeAsync(3100);
    await flushPromises();

    expect(wrapper.find('[data-test="autopilot-feedback-banner"]').text()).toContain("门禁已通过");
    expect(wrapper.find('[data-test="autopilot-tab-pending"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.find('[data-test="autopilot-tab-count-pending"]').text()).toBe("(1)");
    expect(wrapper.find('[data-test="autopilot-tab-count-progress"]').text()).toBe("(0)");
    const returnedCard = wrapper.find('[data-test="autopilot-decision-run-adopt"]');
    expect(returnedCard.exists()).toBe(true);
    const nextStep = returnedCard.find('[data-test="autopilot-next-step-run-adopt"]');
    expect(nextStep.exists()).toBe(true);
    expect(nextStep.text()).toContain("下一步");
    expect(nextStep.text()).toContain("提交发布审批");
    expect(returnedCard.find('[data-test="autopilot-submit-approval-run-adopt"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="autopilot-feedback-releases-link"]').attributes("href")).toBe(
      "/rules/releases?status=pending_approval",
    );

    await click(wrapper, "autopilot-submit-approval-run-adopt");
    await click(wrapper, "autopilot-submit-approval-confirm");
    expect(approvalSubmits).toBe(1);
    expect(wrapper.find('[data-test="autopilot-feedback-banner"]').text()).toContain(
      "已提交发布审批",
    );
    expect(wrapper.find('[data-test="autopilot-feedback-releases-link"]').attributes("href")).toBe(
      "/rules/releases?status=pending_approval",
    );
    expect(wrapper.find('[data-test="autopilot-tab-progress"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.find('[data-test="autopilot-tab-count-pending"]').text()).toBe("(0)");
    expect(wrapper.find('[data-test="autopilot-tab-count-progress"]').text()).toBe("(1)");
    const approvalCard = wrapper.find('[data-test="autopilot-run-run-adopt"]');
    expect(approvalCard.text()).toContain("等待人工审批…");
    expect(
      approvalCard.find('[data-test="autopilot-progress-releases-run-adopt"]').attributes("href"),
    ).toBe("/rules/releases?status=pending_approval");
    wrapper.unmount();
  });

  it("shows a Cases result banner and a progress record after generating an algorithm brief", async () => {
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
    ];
    installAutopilotMock({
      runs,
      onRequest(url, init) {
        const method = init.method ?? "GET";
        if (url.endsWith("/runs/run-model/triage") && method === "POST") {
          runs[0] = {
            ...runs[0],
            status: "model_brief_created",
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
          return { body: runs[0] };
        }
        return undefined;
      },
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/autopilot");
    await flushPromises();

    await click(wrapper, "autopilot-triage-brief-run-model");
    await click(wrapper, "autopilot-triage-confirm");
    expect(wrapper.find('[data-test="autopilot-feedback-banner"]').text()).toContain(
      "算法优化单已生成",
    );
    expect(wrapper.find('[data-test="autopilot-feedback-cases-link"]').attributes("href")).toBe(
      "/cases/clusters/clu-rank?tab=routing",
    );
    expect(wrapper.find('[data-test="autopilot-tab-progress"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.find('[data-test="autopilot-tab-count-pending"]').text()).toBe("(0)");
    expect(wrapper.find('[data-test="autopilot-tab-count-progress"]').text()).toBe("(1)");
    expect(wrapper.find('[data-test="autopilot-decision-run-model"]').exists()).toBe(false);
    const progressCard = wrapper.find('[data-test="autopilot-run-run-model"]');
    expect(progressCard.text()).toContain("已转算法优化单");
    expect(
      progressCard.find('[data-test="autopilot-cases-brief-link-run-model"]').attributes("href"),
    ).toBe("/cases/clusters/clu-rank?tab=routing");
    expect(progressCard.find('[data-test="autopilot-resume-run-model"]').exists()).toBe(false);
    expect(progressCard.find('[data-test="autopilot-complete-run-model"]').exists()).toBe(true);
    expect(progressCard.find('[data-test="autopilot-cancel-run-model"]').attributes("disabled")).toBeUndefined();
    // Model track stepper shows only real stages, not rule generation/sandbox/approval
    expect(progressCard.find('[data-test="autopilot-stage-proposal"]').exists()).toBe(false);
    expect(progressCard.find('[data-test="autopilot-stage-gate"]').exists()).toBe(false);
    expect(progressCard.find('[data-test="autopilot-stage-approval"]').exists()).toBe(false);
    expect(progressCard.find('[data-test="autopilot-stage-brief"]').exists()).toBe(true);
    expect(progressCard.find('[data-test="autopilot-stage-verify"]').exists()).toBe(true);
    expect(progressCard.find('[data-test="autopilot-stage-closed"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("formats match conditions naturally, surfaces suggestion reasons/links, handles engineering brief copy, manual completion, and onboarding dismissal", async () => {
    localStorage.clear();
    let completeBody: Record<string, unknown> | null = null;
    const runs: Array<Record<string, unknown>> = [
      runFixture({
        run_id: "run-eng-brief",
        ruleset_id: null,
        status: "model_brief_created",
        current_step: "triage",
        suggestion_id: null,
        suggestion: null,
        preview_snapshot: null,
        triage: {
          track: "engineering",
          root_cause_category: "data",
          decision: "brief_created",
        },
        cluster_context: {
          cluster_id: "clu-eng",
          title: "属性索引不一致",
          root_cause_category: "data",
          root_cause_summary: "类目字段丢失",
          confidence: 80,
          affected_pv: 900,
          case_count: 1,
        },
        source: { cluster_id: "clu-eng", query: "咖啡机" },
      }),
    ];
    const suggestions = [
      suggestionFixture({
        suggestion_id: "sug-rich",
        source_cluster_id: "clu-syn",
        provider: "rule-fallback",
        rules: [
          {
            index: 0,
            type: "rewrite",
            match: { mode: "contains", pattern: "Delonghi咖啡机" },
            priority: 10,
            payload: { target_query: "德龙咖啡机" },
            confidence: 0.7,
            needs_review: true,
            reason: "品牌中英文别名缺失导致零结果",
            source_case_id: null,
          },
        ],
        warnings: ["llm_not_configured:rule_fallback"],
      }),
    ];
    installAutopilotMock({
      runs,
      suggestions,
      onRequest(url, init) {
        if (url.endsWith("/runs/run-eng-brief/complete") && (init.method ?? "GET") === "POST") {
          completeBody = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
          runs[0] = {
            ...runs[0],
            status: "completed",
            current_step: "completed",
            triage: {
              ...(runs[0]!.triage as Record<string, unknown>),
              completion_source: "manual",
              completion_note: completeBody.note,
              completion_ref: completeBody.external_ref,
            },
          };
          return { body: runs[0] };
        }
        return undefined;
      },
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/autopilot");
    await flushPromises();

    // Onboarding banner visible & dismiss persists
    expect(wrapper.find('[data-test="autopilot-onboarding-bar"]').exists()).toBe(true);
    await click(wrapper, "autopilot-onboarding-dismiss");
    expect(wrapper.find('[data-test="autopilot-onboarding-bar"]').exists()).toBe(false);
    expect(localStorage.getItem("verqua.autopilot.onboardingDismissed")).toBe("1");

    // AP-BUG-01 & AP-BUG-02 on suggestion card
    const sugCard = wrapper.find('[data-test="autopilot-suggestion-card-sug-rich"]');
    expect(sugCard.text()).not.toContain("contains:Delonghi咖啡机");
    expect(sugCard.text()).toContain("当搜索词包含「Delonghi咖啡机」时");
    expect(sugCard.find('[data-test="autopilot-suggestion-reason-sug-rich-0"]').text()).toContain(
      "品牌中英文别名缺失导致零结果",
    );
    expect(sugCard.find('[data-test="autopilot-suggestion-warnings-sug-rich"]').exists()).toBe(true);
    expect(sugCard.find('[data-test="autopilot-suggestion-cluster-link-sug-rich"]').attributes("href")).toBe(
      "/cases/clusters/clu-syn",
    );
    expect(sugCard.find('[data-test="autopilot-suggestion-sandbox-link-sug-rich"]').attributes("href")).toBe(
      "/rules/sandbox?tab=replay&suggestion_id=sug-rich&cluster_id=clu-syn&ruleset_id=rs-1",
    );
    expect(sugCard.text()).not.toContain("sug-rich");

    // Tech details dialog opens cleanly
    await click(wrapper, "autopilot-suggestion-detail-sug-rich");
    expect(resolveElement(wrapper, "autopilot-suggestion-detail-dialog")).not.toBeNull();
    expect(resolveElement(wrapper, "autopilot-suggestion-detail-body")?.textContent).toContain("sug-rich");

    // AP-BUG-04 engineering track copy & link, plus AP-FLOW-01 manual completion
    await click(wrapper, "autopilot-tab-progress");
    const engCard = wrapper.find('[data-test="autopilot-run-run-eng-brief"]');
    expect(engCard.text()).toContain("已转工程排查单");
    expect(engCard.text()).toContain("排查单与导出报告");
    expect(engCard.text()).not.toContain("导出训练样本");
    expect(engCard.find('[data-test="autopilot-cases-brief-link-run-eng-brief"]').attributes("href")).toBe(
      "/cases/clusters/clu-eng?tab=routing",
    );

    await click(wrapper, "autopilot-complete-run-eng-brief");
    const noteEl = resolveElement(wrapper, "autopilot-complete-note");
    expect(noteEl).not.toBeNull();
    const noteInput =
      noteEl!.tagName === "TEXTAREA"
        ? new DOMWrapper(noteEl as Element)
        : new DOMWrapper(noteEl as Element).find("textarea");
    await noteInput.setValue("已修复索引脚本");
    const refEl = resolveElement(wrapper, "autopilot-complete-external-ref");
    expect(refEl).not.toBeNull();
    const refInput =
      refEl!.tagName === "INPUT"
        ? new DOMWrapper(refEl as Element)
        : new DOMWrapper(refEl as Element).find("input");
    await refInput.setValue("ENG-99");
    await click(wrapper, "autopilot-complete-confirm");
    expect(completeBody).toEqual({ note: "已修复索引脚本", external_ref: "ENG-99" });
    expect(wrapper.find('[data-test="autopilot-tab-done"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.find('[data-test="autopilot-completion-source-run-eng-brief"]').text()).toContain(
      "已手动标记完成",
    );
    wrapper.unmount();
  });

  it("isolates legacy suggestions in a collapsed section, hides unqueued manual drafts, shows rule confidence, and prefills manual start from route query", async () => {
    const runs = [
      runFixture({
        run_id: "run-conf",
        suggestion_id: "sug-run-conf",
        suggestion: suggestionFixture({
          suggestion_id: "sug-run-conf",
          rules: [
            {
              index: 0,
              type: "synonym",
              match: { mode: "exact", pattern: "降噪耳机" },
              priority: 10,
              payload: { terms: ["降噪耳机", "主动降噪耳机"], direction: "two_way" },
              confidence: 0.55,
              needs_review: true,
              reason: "低置信度需复核",
              source_case_id: null,
            },
          ],
        }),
      }),
    ];
    const suggestions = [
      // Linked to pending run-conf -> deduplicated from standalone list
      suggestionFixture({ suggestion_id: "sug-run-conf", status: "ready" }),
      // Enqueued standalone autopilot suggestion -> in main pending queue
      suggestionFixture({
        suggestion_id: "sug-enqueued",
        status: "ready",
        origin: "autopilot",
        enqueue_autopilot: true,
      }),
      // Legacy suggestion without origin -> isolated in collapsed section
      suggestionFixture({
        suggestion_id: "sug-legacy",
        status: "ready",
        origin: undefined,
        enqueue_autopilot: undefined,
        source_query: "历史遗留词",
      }),
      // Manual sandbox draft -> excluded from autopilot queue & legacy drafts
      suggestionFixture({
        suggestion_id: "sug-manual",
        status: "ready",
        origin: "sandbox_manual",
        enqueue_autopilot: false,
        source_query: "手工草稿词",
      }),
    ];
    installAutopilotMock({ runs, suggestions });
    const ctx = createTestApp();
    const wrapper = await mountAt(
      ctx,
      "/overview/autopilot?query=%E8%93%9D%E7%89%99%E8%80%B3%E6%9C%BA&action=start",
    );
    await flushPromises();

    // Only run-conf + sug-enqueued count as pending (legacy & manual excluded from counter)
    expect(wrapper.find('[data-test="autopilot-tab-count-pending"]').text()).toBe("(2)");
    const stream = wrapper.find('[data-test="autopilot-decision-stream"]');
    expect(stream.find('[data-test="autopilot-decision-run-conf"]').exists()).toBe(true);
    expect(stream.find('[data-test="autopilot-suggestion-card-sug-enqueued"]').exists()).toBe(true);
    expect(stream.find('[data-test="autopilot-suggestion-card-sug-run-conf"]').exists()).toBe(false);
    expect(stream.find('[data-test="autopilot-suggestion-card-sug-legacy"]').exists()).toBe(false);
    expect(stream.find('[data-test="autopilot-suggestion-card-sug-manual"]').exists()).toBe(false);

    // Per-rule confidence badges (low confidence warning on decision card, high confidence on suggestion card)
    expect(wrapper.find('[data-test="autopilot-rule-confidence-run-conf-0"]').text()).toContain("55%");
    expect(wrapper.find('[data-test="autopilot-rule-confidence-run-conf-0"]').text()).toContain("低置信度");
    expect(wrapper.find('[data-test="autopilot-suggestion-confidence-sug-enqueued-0"]').text()).toContain("90%");

    // Legacy draft section is collapsed by default and holds sug-legacy (not sug-manual)
    const legacyDetails = wrapper.find('[data-test="autopilot-legacy-suggestions"]');
    expect(legacyDetails.exists()).toBe(true);
    expect(legacyDetails.element.tagName).toBe("DETAILS");
    expect(legacyDetails.attributes("open")).toBeUndefined();
    expect(legacyDetails.find('[data-test="autopilot-legacy-suggestions-toggle"]').text()).toContain("1");
    expect(legacyDetails.find('[data-test="autopilot-suggestion-card-sug-legacy"]').exists()).toBe(true);
    expect(legacyDetails.find('[data-test="autopilot-suggestion-legacy-badge"]').text()).toContain("历史草稿");
    expect(legacyDetails.find('[data-test="autopilot-suggestion-card-sug-manual"]').exists()).toBe(false);

    // Query param action=start auto-opens dialog prefilled with query
    const startDialog = resolveElement(wrapper, "autopilot-start-dialog");
    expect(startDialog).not.toBeNull();
    const queryEl = resolveElement(wrapper, "autopilot-form-query");
    expect(queryEl).not.toBeNull();
    const queryInput =
      queryEl!.tagName === "INPUT"
        ? (queryEl as HTMLInputElement)
        : (queryEl!.querySelector("input") as HTMLInputElement);
    expect(queryInput.value).toBe("蓝牙耳机");
    wrapper.unmount();
  });
});
