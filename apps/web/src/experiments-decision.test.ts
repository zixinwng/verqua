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
  if (root.exists()) {
    const tag = root.element.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return root;
    const inner = root.find("input, textarea, select");
    return inner.exists() ? inner : root;
  }
  const element = document.body.querySelector(`[data-test="${testId}"]`);
  expect(element, `missing field ${testId}`).not.toBeNull();
  const wrapped = new DOMWrapper(element as Element);
  const tag = (element as Element).tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return wrapped;
  const inner = wrapped.find("input, textarea, select");
  return inner.exists() ? inner : wrapped;
}

async function setField(wrapper: VueWrapper, testId: string, value: string) {
  await setControlValue(wrapper, testId, value);
}

async function click(wrapper: VueWrapper, testId: string) {
  const root = wrapper.find(`[data-test="${testId}"]`);
  if (root.exists()) {
    await root.trigger("click");
    return;
  }
  const element = document.body.querySelector(`[data-test="${testId}"]`);
  expect(element, `missing clickable ${testId}`).not.toBeNull();
  await new DOMWrapper(element as Element).trigger("click");
}

const variants = [
  {
    id: "var-c",
    experiment_id: "exp-1",
    variant_key: "control",
    name: "对照组",
    sub_start: 0,
    sub_end: 4000,
    is_control: true,
    ruleset_version: null,
    payload: {},
    created_at: "2026-12-15T08:00:00.000Z",
  },
  {
    id: "var-t",
    experiment_id: "exp-1",
    variant_key: "treatment",
    name: "实验组",
    sub_start: 4000,
    sub_end: 8000,
    is_control: false,
    ruleset_version: "rp-main-v1",
    payload: {},
    created_at: "2026-12-15T08:00:00.000Z",
  },
  {
    id: "var-s",
    experiment_id: "exp-1",
    variant_key: "small",
    name: "小流量组",
    sub_start: 8000,
    sub_end: 10000,
    is_control: false,
    ruleset_version: "rp-main-v1",
    payload: {},
    created_at: "2026-12-15T08:00:00.000Z",
  },
];

function experimentFixture(status = "running") {
  return {
    id: "exp-1",
    tenant_id: "tenant-1",
    project_id: "proj_demo_main",
    layer_id: "layer-1",
    name: "决策增强实验",
    description: "验证实验决策控制",
    status,
    range_start: 0,
    range_end: 10000,
    unallocated: "control",
    assignment_unit: "user",
    targeting: {},
    trigger: { type: "always" },
    query_set: null,
    config_version: 1,
    guardrail_zero_result_max: 0.08,
    decision: null,
    created_by: "u1",
    started_at: "2026-12-15T08:00:00.000Z",
    concluded_at: null,
    created_at: "2026-12-15T08:00:00.000Z",
    updated_at: "2026-12-15T08:00:00.000Z",
    variants,
  };
}

const reportFixture = {
  experiment_id: "exp-1",
  name: "决策增强实验",
  status: "running",
  config_version: 1,
  variants: [
    { variant_key: "control", is_control: true, ruleset_version: null, exposures: 1000 },
    { variant_key: "treatment", is_control: false, ruleset_version: "rp-main-v1", exposures: 1000 },
    { variant_key: "small", is_control: false, ruleset_version: "rp-main-v1", exposures: 5 },
  ],
  ctr: {
    metric: "ctr",
    control_variant_key: "control",
    variants: [
      {
        variant_key: "control",
        is_control: true,
        exposures: 1000,
        count: 100,
        clicks: 100,
        rate: 0.1,
        control_rate: 0.1,
        absolute_lift: 0,
        relative_lift: 0,
        z: null,
        p_value: null,
        significant: false,
        direction: "control",
        significance: "control",
      },
      {
        variant_key: "treatment",
        is_control: false,
        exposures: 1000,
        count: 150,
        clicks: 150,
        rate: 0.15,
        control_rate: 0.1,
        absolute_lift: 0.05,
        relative_lift: 0.5,
        z: 3.4,
        p_value: 0.0007,
        significant: true,
        direction: "up",
        significance: "significant_positive",
      },
      {
        variant_key: "small",
        is_control: false,
        exposures: 5,
        count: 1,
        clicks: 1,
        rate: 0.2,
        control_rate: 0.1,
        absolute_lift: 0.1,
        relative_lift: 1,
        z: null,
        p_value: null,
        significant: false,
        direction: "up",
        significance: "insufficient_sample",
      },
    ],
  },
  conversion_rate: {
    metric: "conversion_rate",
    control_variant_key: "control",
    variants: [
      {
        variant_key: "control",
        is_control: true,
        exposures: 1000,
        count: 20,
        conversions: 20,
        rate: 0.02,
        control_rate: 0.02,
        absolute_lift: 0,
        relative_lift: 0,
        z: null,
        p_value: null,
        significant: false,
        direction: "control",
        significance: "control",
      },
      {
        variant_key: "treatment",
        is_control: false,
        exposures: 1000,
        count: 8,
        conversions: 8,
        rate: 0.008,
        control_rate: 0.02,
        absolute_lift: -0.012,
        relative_lift: -0.6,
        z: -2.2,
        p_value: 0.0278,
        significant: true,
        direction: "down",
        significance: "significant_negative",
      },
      {
        variant_key: "small",
        is_control: false,
        exposures: 5,
        count: 0,
        conversions: 0,
        rate: 0,
        control_rate: 0.02,
        absolute_lift: -0.02,
        relative_lift: -1,
        z: null,
        p_value: null,
        significant: false,
        direction: "down",
        significance: "insufficient_sample",
      },
    ],
  },
  guardrail_zero_result: null,
  segment_breakdown: [],
  segments: [],
  daily_series: [
    {
      date: "2026-12-15",
      variants: [
        {
          variant_key: "control",
          is_control: true,
          exposures: 500,
          clicks: 50,
          conversions: 10,
          zero_results: 5,
          ctr: 0.1,
          cvr: 0.02,
          zero_result_rate: 0.01,
        },
        {
          variant_key: "treatment",
          is_control: false,
          exposures: 500,
          clicks: 75,
          conversions: 4,
          zero_results: 2,
          ctr: 0.15,
          cvr: 0.008,
          zero_result_rate: 0.004,
        },
      ],
    },
    {
      date: "2026-12-16",
      variants: [
        {
          variant_key: "control",
          is_control: true,
          exposures: 500,
          clicks: 60,
          conversions: 12,
          zero_results: 4,
          ctr: 0.12,
          cvr: 0.024,
          zero_result_rate: 0.008,
        },
        {
          variant_key: "treatment",
          is_control: false,
          exposures: 500,
          clicks: 70,
          conversions: 5,
          zero_results: 3,
          ctr: 0.14,
          cvr: 0.01,
          zero_result_rate: 0.006,
        },
      ],
    },
  ],
  srm: { chi2: 0.2, p_value: 0.65, breached: false },
  alerts: [],
  suggested_conclusion: { type: "rollout", variant_key: "treatment", reason: "CTR 显著提升" },
  computed_at: "2026-12-16T08:00:00.000Z",
};

const clusterFixtures = [
  {
    cluster_id: "clu_1",
    title: "降噪场景缺失",
    status: "open",
    signal_bucket: "zero_result",
    root_cause_category: null,
    root_cause_summary: null,
    confidence: null,
    recommendation: null,
    affected_pv: 100,
    case_count: 1,
    representative_queries: [],
    linked_ruleset_version: null,
    linked_experiment_id: null,
    assignee_id: null,
    created_at: "2026-12-15T00:00:00.000Z",
    updated_at: "2026-12-15T00:00:00.000Z",
  },
  {
    cluster_id: "clu_2",
    title: "排序偏差",
    status: "open",
    signal_bucket: "low_ctr",
    root_cause_category: null,
    root_cause_summary: null,
    confidence: null,
    recommendation: null,
    affected_pv: 80,
    case_count: 1,
    representative_queries: [],
    linked_ruleset_version: null,
    linked_experiment_id: null,
    assignee_id: null,
    created_at: "2026-12-15T00:00:00.000Z",
    updated_at: "2026-12-15T00:00:00.000Z",
  },
];

async function selectClusterOption(wrapper: VueWrapper, labelPart: string) {
  const root = wrapper.find('[data-test="conclusion-cluster-ids"]');
  expect(root.exists(), "missing cluster select").toBe(true);
  const rootEl = root.element as HTMLElement;
  const trigger = rootEl.querySelector(".el-select__wrapper") ?? rootEl;
  (trigger as HTMLElement).click();
  await flushPromises();
  const options = Array.from(
    document.body.querySelectorAll(".el-select-dropdown__item"),
  ) as HTMLElement[];
  const target = options.find((option) => option.textContent?.includes(labelPart));
  expect(target, `cluster option ${labelPart} not found`).toBeTruthy();
  target!.click();
  await flushPromises();
}

function mockExperimentPage(options: {
  clusters?: unknown;
  clusterStatus?: number;
  onConclusion?: (body: Record<string, unknown>) => void;
  statusRef?: { value: string };
} = {}) {
  let status = options.statusRef?.value ?? "running";
  let pauseCalls = 0;
  let resumeCalls = 0;
  let conclusionBody: Record<string, unknown> | null = null;
  const fetchMock = installFetchMock((url, init) => {
    const method = init.method ?? "GET";
    if (url === "/api/experiments/experiments/exp-1" && method === "GET") {
      return { body: experimentFixture(status) };
    }
    if (url === "/api/experiments/experiments/exp-1/report" && method === "GET") {
      return { body: reportFixture };
    }
    if (url === "/api/experiments/experiments/exp-1/alerts" && method === "GET") {
      return { body: { items: [] } };
    }
    if (url === "/api/experiments/ai/interpret" && method === "POST") {
      return {
        body: {
          recommendation: "rollout",
          variant_key: "treatment",
          confidence: "high",
          reasons: ["CTR 显著提升"],
          slice_highlights: [],
          source: "deterministic",
          degraded: false,
          overridden: false,
        },
      };
    }
    if (url === "/api/experiments/experiments/exp-1/pause" && method === "POST") {
      pauseCalls += 1;
      status = "paused";
      if (options.statusRef) options.statusRef.value = status;
      return { body: experimentFixture(status) };
    }
    if (url === "/api/experiments/experiments/exp-1/resume" && method === "POST") {
      resumeCalls += 1;
      status = "running";
      if (options.statusRef) options.statusRef.value = status;
      return { body: experimentFixture(status) };
    }
    if (url.startsWith("/api/cases/clusters") && method === "GET") {
      if (options.clusterStatus && options.clusterStatus !== 200) {
        return { status: options.clusterStatus, body: { error: "load_failed" } };
      }
      return { body: { items: options.clusters ?? [] } };
    }
    if (
      url === "/api/experiments/experiments/exp-1/conclusions" &&
      method === "POST" &&
      init.body
    ) {
      conclusionBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      options.onConclusion?.(conclusionBody);
      return {
        body: {
          conclusion: {
            id: "expc-1",
            tenant_id: "tenant-1",
            experiment_id: "exp-1",
            decision: conclusionBody.decision,
            variant_key: conclusionBody.variant_key,
            ruleset_version: "rp-main-v1",
            reason: conclusionBody.reason,
            human_confirmed: true,
            decided_by: "u1",
            evidence: conclusionBody.evidence ?? {},
            created_at: "2026-12-16T10:00:00.000Z",
          },
          event_published: true,
        },
        status: 201,
      };
    }
    return defaultMockHandler(url);
  });
  return {
    fetchMock,
    getStatus: () => status,
    getPauseCalls: () => pauseCalls,
    getResumeCalls: () => resumeCalls,
    getConclusionBody: () => conclusionBody,
  };
}

describe("experiment decision controls and insights", () => {
  it("pauses with confirmation, resumes, and renders lift badges and the daily trend chart", async () => {
    const page = mockExperimentPage();
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/exp-1");
    await flushPromises();

    expect(wrapper.find('[data-test="experiment-pause"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="experiment-resume"]').exists()).toBe(false);

    const tableText = wrapper.find('[data-test="experiment-variant-table"]').text();
    expect(tableText).toContain("+50.00%");
    expect(tableText).toContain("-60.00%");
    expect(tableText).toContain("显著正向");
    expect(tableText).toContain("显著负向");
    expect(tableText).toContain("样本不足");
    expect(tableText).toContain("基准");
    expect(tableText).toContain("0.0007");

    const trend = wrapper.find('[data-test="experiment-daily-trend"]');
    expect(trend.exists()).toBe(true);
    expect(trend.text()).toContain("分日趋势");
    const legend = trend.find('[data-test="experiment-trend-legend"]');
    expect(legend.text()).toContain("对照组");
    expect(legend.text()).toContain("实验组");
    expect(trend.find('[data-test="experiment-trend-svg"]').exists()).toBe(true);
    const controlLine = trend.find('[data-test="experiment-trend-line-control"]');
    expect(controlLine.exists()).toBe(true);
    expect(controlLine.find("polyline").exists()).toBe(true);
    expect(controlLine.findAll("circle")).toHaveLength(2);
    expect(trend.find('[data-test="experiment-trend-line-treatment"]').exists()).toBe(true);

    await click(wrapper, "experiment-pause");
    await flushPromises();
    expect(wrapper.find('[data-test="experiment-pause-dialog"]').exists()).toBe(true);
    await click(wrapper, "pause-confirm");
    await flushPromises();
    expect(page.getPauseCalls()).toBe(0);
    expect(wrapper.find('[data-test="pause-error"]').exists()).toBe(true);
    await setField(wrapper, "pause-reason", "线上异常止血");
    await click(wrapper, "pause-confirm");
    await flushPromises();
    expect(page.getPauseCalls()).toBe(1);
    expect(wrapper.find('[data-test="experiment-status"]').text()).toContain("已暂停");
    expect(wrapper.find('[data-test="experiment-pause"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="experiment-resume"]').exists()).toBe(true);

    await click(wrapper, "experiment-resume");
    await flushPromises();
    await setField(wrapper, "resume-reason", "恢复观察");
    await click(wrapper, "resume-confirm");
    await flushPromises();
    expect(page.getResumeCalls()).toBe(1);
    expect(wrapper.find('[data-test="experiment-status"]').text()).toContain("运行中");
    expect(wrapper.find('[data-test="experiment-pause"]').exists()).toBe(true);
  });

  it("submits cluster multi-select and structured conclusion fields with collapsed raw evidence", async () => {
    const page = mockExperimentPage({ clusters: clusterFixtures });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/exp-1");
    await flushPromises();

    await click(wrapper, "experiment-conclusion-open");
    await flushPromises();

    const advanced = wrapper.find('[data-test="conclusion-advanced"]');
    expect(advanced.exists()).toBe(true);
    expect((advanced.element as HTMLElement).hasAttribute("open")).toBe(false);
    expect(advanced.text()).toContain("原始证据");

    await selectClusterOption(wrapper, "降噪场景缺失");
    await selectClusterOption(wrapper, "排序偏差");
    const dialogText = wrapper.find('[data-test="experiment-conclusion-dialog"]').text();
    expect(dialogText).toContain("降噪场景缺失");
    expect(dialogText).toContain("clu_1");

    await setField(wrapper, "conclusion-reason", "确认扩大流量");
    await setField(wrapper, "conclusion-key-metrics", "CTR +12.5%（p<0.05）");
    await setField(wrapper, "conclusion-note", "小流量组样本不足，持续观察");
    await setField(wrapper, "conclusion-evidence", '{"source":"manual"}');
    await click(wrapper, "conclusion-submit");
    await flushPromises();

    expect(page.getConclusionBody()).toMatchObject({
      decision: "rollout",
      variant_key: "treatment",
      reason: "确认扩大流量",
      human_confirmed: true,
      cluster_ids: ["clu_1", "clu_2"],
      evidence: {
        source: "manual",
        key_metrics: "CTR +12.5%（p<0.05）",
        note: "小流量组样本不足，持续观察",
        cluster_ids: ["clu_1", "clu_2"],
      },
    });
  });

  it("keeps the conclusion dialog usable when project clusters cannot be loaded", async () => {
    const page = mockExperimentPage({ clusterStatus: 500 });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/exp-1");
    await flushPromises();

    await click(wrapper, "experiment-conclusion-open");
    await flushPromises();
    expect(wrapper.text()).toContain("问题簇列表加载失败");
    await setField(wrapper, "conclusion-reason", "继续观察");
    await click(wrapper, "conclusion-submit");
    await flushPromises();

    expect(page.getConclusionBody()).toMatchObject({
      reason: "继续观察",
      human_confirmed: true,
    });
    expect(page.getConclusionBody()?.cluster_ids).toBeUndefined();
  });
});
