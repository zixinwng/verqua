import { flushPromises, DOMWrapper, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ExperimentGuardrailRule,
  ExperimentMetric,
  ExperimentMetricTemplate,
} from "./api/client";
import { createTestApp, defaultMockHandler, installFetchMock, mountAt, setControlValue, controlValue } from "./test/helpers";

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
    if (inner.exists()) return inner;
    return root;
  }
  const element = document.body.querySelector(`[data-test="${testId}"]`);
  expect(element, `missing field ${testId}`).not.toBeNull();
  const wrapped = new DOMWrapper(element as Element);
  const tag = (element as Element).tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return wrapped;
  const inner = wrapped.find("input, textarea, select");
  return inner.exists() ? inner : wrapped;
}

async function setField(wrapper: VueWrapper, testId: string, value: string | boolean) {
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

function inputValue(wrapper: VueWrapper, testId: string): string {
  return String(controlValue(wrapper, testId) ?? "");
}

const layerFixture = {
  id: "layer-1",
  tenant_id: "tenant-1",
  project_id: "proj_demo_main",
  name: "默认实验层",
  description: "搜索主链路流量层",
  salt: "0123456789abcdef",
  allocation_version: 0,
  created_at: "2026-12-15T08:00:00.000Z",
  updated_at: "2026-12-15T08:00:00.000Z",
};

function guardrailRule(
  metric_key: string,
  operator: ExperimentGuardrailRule["operator"],
  threshold: number | null,
  severity: "critical" | "warning" = "critical",
  min_sample_per_arm = 50,
): ExperimentGuardrailRule {
  return { metric_key, operator, threshold, severity, min_sample_per_arm };
}

function metricFixture(
  overrides: Partial<ExperimentMetric> & Pick<ExperimentMetric, "metric_key" | "name">,
): ExperimentMetric {
  return {
    id: `m_${overrides.metric_key}`,
    tenant_id: "tenant-1",
    project_id: "proj_demo_main",
    description: null,
    source_kind: "builtin",
    capability_scope: "core_search",
    category: "quality",
    stat_type: "proportion",
    unit_scope: "exposure",
    direction: "higher_is_better",
    value_format: "percent",
    definition: {},
    is_default_guardrail: false,
    default_guardrail_config: null,
    is_archived: false,
    created_by: null,
    created_at: "2026-12-15T08:00:00.000Z",
    updated_at: "2026-12-15T08:00:00.000Z",
    ...overrides,
  };
}

const coreMetrics: ExperimentMetric[] = [
  metricFixture({
    metric_key: "ctr",
    name: "搜索点击率 (CTR)",
    category: "north_star",
    is_default_guardrail: true,
    default_guardrail_config: guardrailRule("ctr", "relative_drop_max", 0.05, "critical", 100),
  }),
  metricFixture({
    metric_key: "conversion_rate",
    name: "全局转化率 (CVR)",
    category: "north_star",
  }),
  metricFixture({
    metric_key: "first_click_mrr",
    name: "首击 MRR",
    category: "north_star",
    stat_type: "mean",
    direction: "higher_is_better",
    value_format: "score",
  }),
  metricFixture({
    metric_key: "zero_result_rate",
    name: "零结果率",
    direction: "lower_is_better",
    is_default_guardrail: true,
    default_guardrail_config: guardrailRule("zero_result_rate", "max", 0.05, "critical", 50),
  }),
  metricFixture({
    metric_key: "p95_latency_ms",
    name: "P95 检索延迟",
    category: "performance",
    stat_type: "percentile",
    direction: "lower_is_better",
    value_format: "ms",
    is_default_guardrail: true,
    default_guardrail_config: guardrailRule("p95_latency_ms", "max", 300, "critical", 50),
  }),
  metricFixture({
    metric_key: "error_rate",
    name: "接口错误率",
    category: "performance",
    direction: "lower_is_better",
    is_default_guardrail: true,
    default_guardrail_config: guardrailRule("error_rate", "max", 0.01, "critical", 50),
  }),
];

const aiMetrics: ExperimentMetric[] = [
  metricFixture({
    metric_key: "session_resolution_rate",
    name: "会话解决率",
    source_kind: "builtin",
    capability_scope: "ai_answer",
    category: "north_star",
    unit_scope: "session",
  }),
  metricFixture({
    metric_key: "anti_siphoning_health",
    name: "防虹吸综合护栏",
    capability_scope: "ai_answer",
    category: "quality",
    stat_type: "composite",
    unit_scope: "session",
    value_format: "score",
    is_default_guardrail: true,
    default_guardrail_config: guardrailRule("anti_siphoning_health", "anti_siphoning", null, "critical", 100),
  }),
  metricFixture({
    metric_key: "ai_trigger_rate",
    name: "AI 回答触发率",
    capability_scope: "ai_answer",
    category: "quality",
  }),
  metricFixture({
    metric_key: "ai_p95_ttft_ms",
    name: "P95 首字延迟 (TTFT)",
    capability_scope: "ai_answer",
    category: "performance",
    stat_type: "percentile",
    direction: "lower_is_better",
    value_format: "ms",
    is_default_guardrail: true,
    default_guardrail_config: guardrailRule("ai_p95_ttft_ms", "max", 1500, "critical", 50),
  }),
  metricFixture({
    metric_key: "ai_avg_cost_usd",
    name: "单次生成平均成本",
    capability_scope: "ai_answer",
    category: "cost",
    stat_type: "mean",
    direction: "lower_is_better",
    value_format: "currency_usd",
    is_default_guardrail: true,
    default_guardrail_config: guardrailRule("ai_avg_cost_usd", "max", 0.02, "warning", 50),
  }),
];

const pureTemplate: ExperimentMetricTemplate = {
  profile: "pure_search",
  name: "纯搜索标准指标组",
  description: "pure",
  primary_metric_id: "ctr",
  secondary_metric_ids: ["conversion_rate", "first_click_mrr", "zero_result_rate"],
  guardrail_configs: [
    guardrailRule("ctr", "relative_drop_max", 0.05, "critical", 100),
    guardrailRule("zero_result_rate", "max", 0.05, "critical", 50),
    guardrailRule("p95_latency_ms", "max", 300, "critical", 50),
    guardrailRule("error_rate", "max", 0.01, "critical", 50),
  ],
};

const aiTemplate: ExperimentMetricTemplate = {
  profile: "ai_answer",
  name: "AI 回答专项指标组",
  description: "ai",
  primary_metric_id: "session_resolution_rate",
  secondary_metric_ids: ["ai_trigger_rate", "ai_p95_ttft_ms", "ai_avg_cost_usd"],
  guardrail_configs: [
    guardrailRule("zero_result_rate", "max", 0.05, "critical", 50),
    guardrailRule("anti_siphoning_health", "anti_siphoning", null, "critical", 100),
    guardrailRule("ai_p95_ttft_ms", "max", 1500, "critical", 50),
    guardrailRule("ai_avg_cost_usd", "max", 0.02, "warning", 50),
  ],
};

function projectsResponse(searchAiAnswer: boolean) {
  return {
    body: {
      items: [
        {
          id: "proj_demo_main",
          tenant_id: "tenant-1",
          slug: "main-search",
          name: "主搜",
          description: "默认搜索项目",
          status: "active",
          is_default: true,
          ai_capabilities: {
            enabled: true,
            autopilot: true,
            diagnosis: true,
            eval_assist: true,
            experiment_assist: true,
            search_ai_answer: searchAiAnswer,
          },
          created_at: "2026-12-16T00:00:00.000Z",
          updated_at: "2026-12-16T00:00:00.000Z",
        },
      ],
    },
  };
}

describe("ExperimentsCenterTabs metric navigation", () => {
  it("renders 4 tabs with correct links and active state", async () => {
    installFetchMock((url) => {
      if (url.includes("/api/platform/projects")) return projectsResponse(false);
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/metrics");
    await flushPromises();
    expect(wrapper.find('[data-test="experiments-tab-list"]').attributes("href")).toBe(
      "/experiments/list",
    );
    expect(wrapper.find('[data-test="experiments-tab-metrics"]').attributes("href")).toBe(
      "/experiments/metrics",
    );
    expect(wrapper.find('[data-test="experiments-tab-guardrails"]').attributes("href")).toBe(
      "/experiments/guardrails",
    );
    expect(wrapper.find('[data-test="experiments-tab-layers"]').attributes("href")).toBe(
      "/experiments/layers",
    );
    expect(wrapper.find('[data-test="experiments-tab-metrics"]').classes()).toContain("is-active");
    await click(wrapper, "experiments-tab-list");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/experiments/list");
  });
});

describe("ExperimentsMetricsPage", () => {
  it("groups built-in metrics, hides L2 AI metrics when disabled, and creates/updates/archives custom metrics", async () => {
    let createdMetric: ExperimentMetric | null = null;
    let postBody: Record<string, unknown> | null = null;
    let patchBody: Record<string, unknown> | null = null;
    let deleteCalls = 0;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.includes("/api/platform/projects")) return projectsResponse(false);
      if (url.startsWith("/api/experiments/metrics/templates")) {
        return { body: { items: [pureTemplate] } };
      }
      if (url.startsWith("/api/experiments/metrics") && method === "GET") {
        return {
          body: {
            items: [
              ...coreMetrics.map((metric) =>
                createdMetric && metric.metric_key === "ctr" && patchBody
                  ? {
                      ...metric,
                      default_guardrail_config: patchBody.default_guardrail_config,
                    }
                  : metric,
              ),
              ...aiMetrics,
              ...(createdMetric ? [createdMetric] : []),
            ],
          },
        };
      }
      if (url === "/api/experiments/metrics" && method === "POST" && init.body) {
        postBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        createdMetric = metricFixture({
          id: "m_aov",
          metric_key: String(postBody.metric_key),
          name: String(postBody.name),
          source_kind: "custom",
          capability_scope: "custom",
          category: "business",
          stat_type: "mean",
          direction: "higher_is_better",
          value_format: "number",
          definition: postBody.definition as Record<string, unknown>,
        });
        return { status: 201, body: createdMetric };
      }
      if (url.startsWith("/api/experiments/metrics/m_ctr") && method === "PATCH" && init.body) {
        patchBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return { body: { ...coreMetrics[0], ...patchBody } };
      }
      if (url.startsWith("/api/experiments/metrics/m_aov") && method === "DELETE") {
        deleteCalls += 1;
        return { body: { ...createdMetric, is_archived: true } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/metrics");
    await flushPromises();

    expect(wrapper.find('[data-test="metrics-core-table"]').text()).toContain("搜索点击率");
    expect(wrapper.find('[data-test="metrics-ai-section"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="metrics-custom-empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="metric-template-top3"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="metric-template-cart"]').exists()).toBe(true);

    // One-click template opens centered dialog.
    await click(wrapper, "metric-template-top3");
    await flushPromises();
    expect(wrapper.find('[data-test="metric-form-dialog"]').exists()).toBe(true);
    expect(inputValue(wrapper, "metric-name")).toBe("Top3 点击率");
    expect(inputValue(wrapper, "metric-key")).toBe("top3_ctr");
    expect(field(wrapper, "metric-filter-field-0").element).toBeTruthy();
    expect((field(wrapper, "metric-filter-field-0").element as HTMLInputElement).value).toBe("rank");
    await click(wrapper, "metric-form-cancel");

    // Create custom AOV metric with form validation.
    await click(wrapper, "metrics-create-button");
    await flushPromises();
    await click(wrapper, "metric-form-submit");
    await flushPromises();
    expect(wrapper.find('[data-test="metric-form-error"]').text()).toContain("请输入指标名称");

    await setField(wrapper, "metric-name", "AOV");
    expect(inputValue(wrapper, "metric-key")).toBe("aov");
    await setField(wrapper, "metric-stat-type", "mean");
    await setField(wrapper, "metric-numerator-event", "conversion");
    await setField(wrapper, "metric-aggregation", "avg");
    await setField(wrapper, "metric-value-field", "value");
    await setField(wrapper, "metric-denominator-mode", "event_count");
    expect(wrapper.find('[data-test="metric-definition-preview"]').text()).toContain("conversion");
    await click(wrapper, "metric-form-submit");
    await flushPromises();

    expect(postBody).toMatchObject({
      project_id: "proj_demo_main",
      metric_key: "aov",
      name: "AOV",
      stat_type: "mean",
      definition: {
        numerator_event: "conversion",
        aggregation: "avg",
        value_field: "value",
        denominator_mode: "event_count",
      },
    });
    expect(wrapper.find('[data-test="metrics-custom-table"]').text()).toContain("AOV");

    // Configure built-in default guardrail.
    await click(wrapper, "metric-configure-guardrail-ctr");
    await flushPromises();
    await setField(wrapper, "guardrail-threshold", "0.08");
    await click(wrapper, "guardrail-save");
    await flushPromises();
    expect(patchBody).toMatchObject({
      is_default_guardrail: true,
      default_guardrail_config: {
        metric_key: "ctr",
        operator: "relative_drop_max",
        threshold: 0.08,
        severity: "critical",
        min_sample_per_arm: 100,
      },
    });

    // Archive custom metric.
    await click(wrapper, "metric-more-aov");
    await flushPromises();
    await click(wrapper, "metric-archive-aov");
    await flushPromises();
    expect(wrapper.find('[data-test="metric-archive-dialog"]').exists()).toBe(true);
    await click(wrapper, "metric-archive-confirm");
    await flushPromises();
    expect(deleteCalls).toBe(1);
  });

  it("renders the AI Answer metric group when search_ai_answer is enabled", async () => {
    installFetchMock((url) => {
      if (url.includes("/api/platform/projects")) return projectsResponse(true);
      if (url.startsWith("/api/experiments/metrics/templates")) {
        return { body: { items: [pureTemplate, aiTemplate] } };
      }
      if (url.startsWith("/api/experiments/metrics")) {
        return { body: { items: [...coreMetrics, ...aiMetrics] } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/metrics");
    await flushPromises();
    expect(wrapper.find('[data-test="metrics-ai-section"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="metrics-ai-table"]').text()).toContain("会话解决率");
    expect(wrapper.find('[data-test="metrics-ai-table"]').text()).toContain("防虹吸综合护栏");
    expect(wrapper.find('[data-test="metrics-ai-table"]').text()).toContain("P95 首字延迟");
  });
});

describe("ExperimentCreateDialog metric templates and AI plan adoption", () => {
  it("auto-switches to the AI Answer metric template when a variant binds ai_answer_version", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.includes("/api/platform/projects")) return projectsResponse(true);
      if (url.startsWith("/api/experiments/metrics/templates")) {
        return { body: { items: [pureTemplate, aiTemplate] } };
      }
      if (url.startsWith("/api/experiments/metrics") && method === "GET") {
        return { body: { items: [...coreMetrics, ...aiMetrics] } };
      }
      if (url.startsWith("/api/experiments/layers") && method === "GET") {
        return { body: { items: [layerFixture] } };
      }
      if (url.startsWith("/api/rules/eligible-options")) {
        return {
          body: {
            pipelines: [
              {
                profile_id: null,
                slug: "default",
                name: "系统默认管线",
                version: "pl-default-v1",
                status: "system_preset",
                is_system_preset: true,
                tunables_by_stage: {},
              },
            ],
            rulesets: [],
            ai_answer_versions: [
              { version: "ap-main-answer-v2", profile_slug: "main-answer", status: "approved" },
            ],
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp({ role: "admin" });
    const wrapper = await mountAt(ctx, "/experiments/new");
    await flushPromises();
    await click(wrapper, "experiment-mode-manual");
    await click(wrapper, "experiment-wizard-next");
    await flushPromises();
    await setField(wrapper, "experiment-variant-ai-answer-1", "ap-main-answer-v2");
    await flushPromises();
    expect(wrapper.find('[data-test="experiment-ai-answer-template-hint"]').exists()).toBe(true);

    await click(wrapper, "experiment-wizard-step-3");
    await flushPromises();
    expect(inputValue(wrapper, "experiment-primary-metric-select")).toBe(
      "session_resolution_rate",
    );
    expect(wrapper.find('[data-test="experiment-structured-guardrails"]').text()).toContain(
      "防虹吸综合护栏",
    );
    expect(wrapper.find('[data-test="experiment-structured-guardrails"]').text()).toContain(
      "P95 首字延迟",
    );
    const guardrailRuleText = wrapper
      .findAll('[data-test^="experiment-guardrail-rule-"]')
      .map((node) => node.text())
      .join(" ");
    expect(guardrailRuleText).toContain("防虹吸综合护栏");
    expect(guardrailRuleText).not.toContain("ctr");
    expect(inputValue(wrapper, "experiment-guardrail-ctr-drop-pct")).toBe("");

    await click(wrapper, "experiment-use-pure-search-template");
    await flushPromises();
    expect(inputValue(wrapper, "experiment-primary-metric-select")).toBe("ctr");
    expect(
      wrapper
        .findAll('[data-test^="experiment-guardrail-rule-"]')
        .map((node) => node.text())
        .join(" "),
    ).toContain("ctr");
    expect(wrapper.find('[data-test="experiment-ai-answer-template-hint"]').exists()).toBe(false);
  });

  it("adopts AI plan metrics and guardrails completely and submits structured fields", async () => {
    let createBody: Record<string, unknown> | null = null;
    const planGuardrails: ExperimentGuardrailRule[] = [
      guardrailRule("anti_siphoning_health", "anti_siphoning", null, "critical", 100),
      guardrailRule("ai_p95_ttft_ms", "max", 1500, "critical", 50),
      guardrailRule("ai_avg_cost_usd", "max", 0.02, "warning", 50),
    ];
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.includes("/api/platform/projects")) return projectsResponse(true);
      if (url.startsWith("/api/experiments/metrics/templates")) {
        return { body: { items: [pureTemplate, aiTemplate] } };
      }
      if (url.startsWith("/api/experiments/metrics") && method === "GET") {
        return { body: { items: [...coreMetrics, ...aiMetrics] } };
      }
      if (url.startsWith("/api/experiments/layers") && method === "GET") {
        return { body: { items: [layerFixture] } };
      }
      if (url.startsWith("/api/rules/eligible-options")) {
        return { body: { pipelines: [], rulesets: [] } };
      }
      if (url === "/api/experiments/ai/plan" && method === "POST") {
        return {
          body: {
            source: "llm",
            degraded: false,
            plan: {
              name: "AI 回答实验",
              hypothesis: "验证 AI 回答 v2 提升会话解决率",
              assignment_unit: "user",
              traffic_share: 20,
              variants: [
                { key: "control", name: "对照组", share: 50, is_control: true, ruleset_version: null },
                { key: "treatment", name: "实验组", share: 50, is_control: false, ruleset_version: null },
              ],
              primary_metric_id: "session_resolution_rate",
              secondary_metric_ids: ["ai_trigger_rate", "ai_p95_ttft_ms"],
              guardrail_metric_ids: ["anti_siphoning_health", "ai_p95_ttft_ms", "ai_avg_cost_usd"],
              guardrail_configs: planGuardrails,
              guardrail_zero_result_max: null,
              analysis: {
                alpha: 0.05,
                power: 0.8,
                mde_rel: 0.05,
                variance_reduction: "none",
                multiple_testing: "holm",
              },
              rationale: ["提升会话解决率"],
              risks: ["注意成本"],
            },
          },
        };
      }
      if (url === "/api/experiments/experiments" && method === "POST" && init.body) {
        createBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return { status: 201, body: { id: "exp-new" } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/new");
    await flushPromises();
    await setField(wrapper, "experiment-goal", "提升 AI 回答会话解决率");
    await click(wrapper, "experiment-plan-button");
    await flushPromises();
    await click(wrapper, "experiment-apply-plan");
    await flushPromises();

    await click(wrapper, "experiment-wizard-step-3");
    await flushPromises();
    expect(inputValue(wrapper, "experiment-primary-metric-select")).toBe(
      "session_resolution_rate",
    );
    expect(
      (field(wrapper, "experiment-secondary-metric-ai_trigger_rate").element as HTMLInputElement)
        .checked,
    ).toBe(true);
    expect(wrapper.find('[data-test="experiment-structured-guardrails"]').text()).toContain(
      "防虹吸综合护栏",
    );

    await click(wrapper, "experiment-create-button");
    await flushPromises();
    expect(createBody).not.toBeNull();
    expect(createBody).toMatchObject({
      project_id: "proj_demo_main",
      name: "AI 回答实验",
      experiment_profile: "ai_answer",
      primary_metric_id: "session_resolution_rate",
      secondary_metric_ids: ["ai_trigger_rate", "ai_p95_ttft_ms"],
      guardrail_configs: planGuardrails,
    });
  });
});

describe("ExperimentsDetailPage unified metrics", () => {
  it("renders primary metric card, metric comparison table, guardrail results and slice switches", async () => {
    const detailGuardrails: ExperimentGuardrailRule[] = [
      guardrailRule("anti_siphoning_health", "anti_siphoning", null, "critical", 100),
      guardrailRule("ai_p95_ttft_ms", "max", 1500, "critical", 50),
      guardrailRule("ai_avg_cost_usd", "max", 0.02, "warning", 50),
    ];
    const experiment = {
      id: "exp-1",
      tenant_id: "tenant-1",
      project_id: "proj_demo_main",
      layer_id: "layer-1",
      name: "指标统一实验",
      description: null,
      status: "running",
      range_start: 0,
      range_end: 10000,
      unallocated: "control",
      assignment_unit: "user",
      targeting: {},
      trigger: { type: "always" },
      query_set: null,
      query_set_id: null,
      linked_cluster_ids: [],
      config_version: 1,
      guardrail_zero_result_max: 0.05,
      guardrail_auto_pause: false,
      experiment_profile: "ai_answer",
      primary_metric_id: "session_resolution_rate",
      secondary_metric_ids: ["ai_trigger_rate"],
      guardrail_configs: detailGuardrails,
      decision: null,
      created_by: "u1",
      started_at: "2026-12-15T08:00:00.000Z",
      concluded_at: null,
      created_at: "2026-12-15T08:00:00.000Z",
      updated_at: "2026-12-15T08:00:00.000Z",
      variants: [
        {
          id: "v1",
          experiment_id: "exp-1",
          variant_key: "control",
          name: "对照组",
          sub_start: 0,
          sub_end: 5000,
          is_control: true,
          ruleset_version: null,
          payload: {},
          algorithm_params: {},
          created_at: "2026-12-15T08:00:00.000Z",
        },
        {
          id: "v2",
          experiment_id: "exp-1",
          variant_key: "treatment",
          name: "实验组",
          sub_start: 5000,
          sub_end: 10000,
          is_control: false,
          ruleset_version: null,
          payload: {},
          algorithm_params: {},
          created_at: "2026-12-15T08:00:00.000Z",
        },
      ],
    };
    const variants = [
      {
        variant_key: "control",
        is_control: true,
        ruleset_version: null,
        exposures: 100,
        first_click_mrr: 0.5,
        rewrite_rate: 0.1,
        p95_latency_ms: 100,
        segments: {
          head: { exposures: 50, clicks: 5, conversions: 1, ctr: 0.1, first_click_mrr: 0.5, rewrite_rate: 0.1, p95_latency_ms: 100 },
          torso: { exposures: 30, clicks: 3, conversions: 1, ctr: 0.1, first_click_mrr: 0.5, rewrite_rate: 0.1, p95_latency_ms: 100 },
          tail: { exposures: 20, clicks: 2, conversions: 0, ctr: 0.1, first_click_mrr: 0.5, rewrite_rate: 0.1, p95_latency_ms: 100 },
        },
      },
      {
        variant_key: "treatment",
        is_control: false,
        ruleset_version: null,
        exposures: 100,
        first_click_mrr: 0.6,
        rewrite_rate: 0.2,
        p95_latency_ms: 120,
        segments: {
          head: { exposures: 50, clicks: 10, conversions: 2, ctr: 0.2, first_click_mrr: 0.6, rewrite_rate: 0.2, p95_latency_ms: 120 },
          torso: { exposures: 30, clicks: 6, conversions: 1, ctr: 0.2, first_click_mrr: 0.6, rewrite_rate: 0.2, p95_latency_ms: 120 },
          tail: { exposures: 20, clicks: 4, conversions: 1, ctr: 0.2, first_click_mrr: 0.6, rewrite_rate: 0.2, p95_latency_ms: 120 },
        },
      },
    ];
    const report = {
      experiment_id: "exp-1",
      name: "指标统一实验",
      status: "running",
      config_version: 1,
      experiment_profile: "ai_answer",
      primary_metric_id: "session_resolution_rate",
      secondary_metric_ids: ["ai_trigger_rate"],
      guardrail_configs: detailGuardrails,
      variants,
      ctr: {
        metric: "ctr",
        control_variant_key: "control",
        variants: [
          { variant_key: "control", is_control: true, exposures: 100, count: 10, clicks: 10, rate: 0.1, control_rate: 0.1, absolute_lift: 0, relative_lift: 0, z: null, p_value: null, significant: false, direction: "control", significance: "control" },
          { variant_key: "treatment", is_control: false, exposures: 100, count: 20, clicks: 20, rate: 0.2, control_rate: 0.1, absolute_lift: 0.1, relative_lift: 1, z: 2.1, p_value: 0.036, significant: true, direction: "up", significance: "significant_positive" },
        ],
      },
      conversion_rate: {
        metric: "conversion_rate",
        control_variant_key: "control",
        variants: [
          { variant_key: "control", is_control: true, exposures: 100, count: 1, conversions: 1, rate: 0.01, control_rate: 0.01, absolute_lift: 0, relative_lift: 0, z: null, p_value: null, significant: false, direction: "control", significance: "control" },
          { variant_key: "treatment", is_control: false, exposures: 100, count: 2, conversions: 2, rate: 0.02, control_rate: 0.01, absolute_lift: 0.01, relative_lift: 1, z: 0.6, p_value: 0.55, significant: false, direction: "up", significance: "not_significant" },
        ],
      },
      guardrail_zero_result: null,
      guardrails: { zero_result: null, p95_latency: null, ctr_drop: null, error_rate: null, auto_pause_on_critical: false, breached: false, breaching_variants: [], breached_types: [] },
      metrics: [
        {
          metric_key: "session_resolution_rate",
          name: "会话解决率",
          source_kind: "builtin",
          capability_scope: "ai_answer",
          category: "north_star",
          stat_type: "proportion",
          unit_scope: "session",
          direction: "higher_is_better",
          value_format: "percent",
          role: "primary",
          variants: [
            { variant_key: "control", is_control: true, exposures: 100, count: 20, value: 0.2, control_value: 0.2, lift: 0, relative_lift: 0, ci_low: null, ci_high: null, relative_lift_ci_low: null, relative_lift_ci_high: null, z: null, t: null, df: null, p_value: null, significant: false, direction: "control", significance: "control" },
            { variant_key: "treatment", is_control: false, exposures: 100, count: 50, value: 0.5, control_value: 0.2, lift: 0.3, relative_lift: 1.5, ci_low: 0.16, ci_high: 0.44, relative_lift_ci_low: 0.8, relative_lift_ci_high: 2.2, z: 4.2, t: null, df: null, p_value: 0.0001, significant: true, direction: "up", significance: "significant_positive" },
          ],
        },
        {
          metric_key: "ai_trigger_rate",
          name: "AI 回答触发率",
          source_kind: "builtin",
          capability_scope: "ai_answer",
          category: "quality",
          stat_type: "proportion",
          unit_scope: "exposure",
          direction: "neutral",
          value_format: "percent",
          role: "secondary",
          variants: [
            { variant_key: "control", is_control: true, exposures: 100, count: 80, value: 0.8, control_value: 0.8, lift: 0, relative_lift: 0, ci_low: null, ci_high: null, relative_lift_ci_low: null, relative_lift_ci_high: null, z: null, t: null, df: null, p_value: null, significant: false, direction: "control", significance: "control" },
            { variant_key: "treatment", is_control: false, exposures: 100, count: 82, value: 0.82, control_value: 0.8, lift: 0.02, relative_lift: 0.025, ci_low: -0.05, ci_high: 0.08, relative_lift_ci_low: -0.06, relative_lift_ci_high: 0.1, z: 0.4, t: null, df: null, p_value: 0.7, significant: false, direction: "up", significance: "not_significant" },
          ],
        },
        {
          metric_key: "anti_siphoning_health",
          name: "防虹吸综合护栏",
          source_kind: "builtin",
          capability_scope: "ai_answer",
          category: "quality",
          stat_type: "composite",
          unit_scope: "session",
          direction: "higher_is_better",
          value_format: "score",
          role: "guardrail",
          variants: [
            { variant_key: "control", is_control: true, exposures: 100, count: null, value: null, control_value: null, lift: 0, relative_lift: 0, ci_low: null, ci_high: null, relative_lift_ci_low: null, relative_lift_ci_high: null, z: null, t: null, df: null, p_value: null, significant: false, direction: "control", significance: "control" },
            { variant_key: "treatment", is_control: false, exposures: 100, count: null, value: 1, control_value: null, lift: null, relative_lift: null, ci_low: null, ci_high: null, relative_lift_ci_low: null, relative_lift_ci_high: null, z: null, t: null, df: null, p_value: null, significant: false, direction: "flat", significance: "not_significant" },
          ],
        },
      ],
      guardrail_results: [
        {
          metric_key: "anti_siphoning_health",
          name: "防虹吸综合护栏",
          operator: "anti_siphoning",
          threshold: null,
          severity: "critical",
          min_sample_per_arm: 100,
          breached: false,
          insufficient_sample: false,
          variants: [
            { variant_key: "control", is_control: true, exposures: 100, samples: 100, value: null, control_value: null, breached: false, insufficient_sample: false, reason: null },
            { variant_key: "treatment", is_control: false, exposures: 100, samples: 100, value: 1, control_value: null, breached: false, insufficient_sample: false, reason: null },
          ],
          breaching_variants: [],
        },
      ],
      diagnostic_slices: {
        query_bucket: [
          { dimension: "query_bucket", slice: "head", variant_key: "control", is_control: true, exposures: 50, clicks: 5, conversions: 1, zero_results: 0, ctr: 0.1, cvr: 0.02, first_click_mrr: 0.5, zero_result_rate: 0, rewrite_rate: 0.1, p95_latency_ms: 100, core_metric_value: 0.2 },
          { dimension: "query_bucket", slice: "head", variant_key: "treatment", is_control: false, exposures: 50, clicks: 10, conversions: 2, zero_results: 0, ctr: 0.2, cvr: 0.04, first_click_mrr: 0.6, zero_result_rate: 0, rewrite_rate: 0.2, p95_latency_ms: 120, core_metric_value: 0.5 },
        ],
        qu_state: [
          { dimension: "qu_state", slice: "qu_rewritten_or_filtered", variant_key: "treatment", is_control: false, exposures: 20, clicks: 4, conversions: 1, zero_results: 0, ctr: 0.2, cvr: 0.05, first_click_mrr: 0.7, zero_result_rate: 0, rewrite_rate: 1, p95_latency_ms: 130, core_metric_value: 0.6 },
          { dimension: "qu_state", slice: "raw_query", variant_key: "treatment", is_control: false, exposures: 80, clicks: 16, conversions: 2, zero_results: 0, ctr: 0.2, cvr: 0.025, first_click_mrr: 0.55, zero_result_rate: 0, rewrite_rate: 0, p95_latency_ms: 110, core_metric_value: 0.48 },
        ],
      },
      summary: { exposures: 200, clicks: 30, conversions: 3, ctr: 0.15, conversion_rate: 0.015, first_click_mrr: 0.55, rewrite_rate: 0.15, p95_latency_ms: 120, error_rate: 0 },
      sample_size: { primary_metric: "session_resolution_rate", alpha: 0.05, power: 0.8, mde_rel: 0.05, source: "planner", baseline_rate: 0.2, required_per_arm: 200, required_total: 400, current_per_arm: { control: 100, treatment: 100 }, current_total: 200, remaining_total: 200, progress: 0.5, min_sample_per_arm: 20 },
      segment_breakdown: [
        { variant_key: "control", query_bucket: "head", exposures: 50, clicks: 5, conversions: 1, ctr: 0.1, first_click_mrr: 0.5, rewrite_rate: 0.1, p95_latency_ms: 100 },
        { variant_key: "treatment", query_bucket: "head", exposures: 50, clicks: 10, conversions: 2, ctr: 0.2, first_click_mrr: 0.6, rewrite_rate: 0.2, p95_latency_ms: 120 },
      ],
      segments: [],
      daily_series: [],
      trend_series: { granularity: "day", points: [] },
      srm: { chi2: 0, p_value: 1, breached: false, df: 1, total_exposures: 200, expected: {} },
      alerts: [],
      suggested_conclusion: { type: "rollout", variant_key: "treatment", reason: "会话解决率显著提升" },
      analysis_params: { alpha: 0.05, power: 0.8, mde_rel: 0.05 },
      computed_at: "2026-12-16T08:00:00.000Z",
    };

    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.includes("/api/platform/projects")) return projectsResponse(true);
      if (url === "/api/experiments/experiments/exp-1" && method === "GET") {
        return { body: experiment };
      }
      if (url.startsWith("/api/experiments/experiments/exp-1/report")) {
        return { body: report };
      }
      if (url === "/api/experiments/experiments/exp-1/alerts" && method === "GET") {
        return { body: { items: [] } };
      }
      if (url === "/api/experiments/experiments/exp-1/lifecycle-events" && method === "GET") {
        return { body: { items: [] } };
      }
      if (url.startsWith("/api/experiments/layers") && method === "GET") {
        return { body: { items: [layerFixture] } };
      }
      if (url.includes("/api/rules/pipeline/profiles")) {
        return { body: { items: [] } };
      }
      if (url.startsWith("/api/experiments/ai/interpret")) {
        return {
          body: {
            recommendation: "rollout",
            variant_key: "treatment",
            confidence: "high",
            reasons: ["会话解决率显著提升"],
            slice_highlights: [],
            source: "deterministic",
            degraded: false,
            overridden: false,
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/exp-1");
    await flushPromises();

    const primaryCard = wrapper.find('[data-test="experiment-primary-metric-card"]');
    expect(primaryCard.exists()).toBe(true);
    expect(primaryCard.text()).toContain("会话解决率");
    expect(primaryCard.text()).toContain("50.00%");
    expect(primaryCard.text()).toContain("+150.00%");
    expect(primaryCard.text()).toContain("0.0001");
    expect(wrapper.find('[data-test="experiment-metrics-table"]').text()).toContain("AI 回答触发率");
    expect(wrapper.find('[data-test="experiment-metrics-table"]').text()).toContain("防虹吸综合护栏");
    expect(wrapper.find('[data-test="experiment-guardrail-results-table"]').text()).toContain(
      "防虹吸综合护栏",
    );

    expect(wrapper.find('[data-test="experiment-slice-dimensions"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="experiment-slice-dim-qu_state"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="experiment-segment-table"]').text()).toContain("头部词");
    await click(wrapper, "experiment-slice-dim-qu_state");
    await flushPromises();
    expect(wrapper.find('[data-test="experiment-segment-table"]').text()).toContain(
      "QU 改写/过滤",
    );
    expect(wrapper.find('[data-test="experiment-segment-table"]').text()).toContain("60.00%");
  });
});
