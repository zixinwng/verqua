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

async function setField(wrapper: VueWrapper, testId: string, value: string | boolean) {
  await setControlValue(wrapper, testId, value);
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

const layerFixture = {
  id: "layer-1",
  tenant_id: "tenant-1",
  name: "默认实验层",
  description: "搜索主链路流量层",
  salt: "0123456789abcdef",
  allocation_version: 0,
  created_at: "2026-12-15T08:00:00.000Z",
  updated_at: "2026-12-15T08:00:00.000Z",
};

const variantFixtures = [
  {
    id: "var-c",
    experiment_id: "exp-1",
    variant_key: "control",
    name: "对照组",
    sub_start: 0,
    sub_end: 1000,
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
    sub_start: 1000,
    sub_end: 2000,
    is_control: false,
    ruleset_version: "rp-main-v1",
    payload: {},
    created_at: "2026-12-15T08:00:00.000Z",
  },
];

function experimentFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "exp-1",
    tenant_id: "tenant-1",
    layer_id: "layer-1",
    name: "同义词策略实验",
    description: "验证同义词规则对搜索点击率的提升",
    status: "draft",
    range_start: 0,
    range_end: 2000,
    unallocated: "control",
    assignment_unit: "user",
    targeting: {},
    trigger: { type: "always" },
    query_set: { queries: [{ query: "降噪耳机" }] },
    query_set_id: "qs-1",
    linked_cluster_ids: ["clu-1"],
    config_version: 1,
    guardrail_zero_result_max: 0.08,
    decision: null,
    created_by: "u1",
    started_at: null,
    concluded_at: null,
    created_at: "2026-12-15T08:00:00.000Z",
    updated_at: "2026-12-15T08:00:00.000Z",
    variants: variantFixtures,
    ...overrides,
  };
}

const reportFixture = {
  experiment_id: "exp-1",
  name: "同义词策略实验",
  status: "running",
  config_version: 1,
  variants: [
    { variant_key: "control", is_control: true, ruleset_version: null },
    { variant_key: "treatment", is_control: false, ruleset_version: "rp-main-v1" },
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
      },
      {
        variant_key: "treatment",
        is_control: false,
        exposures: 1000,
        count: 30,
        conversions: 30,
        rate: 0.03,
        control_rate: 0.02,
        absolute_lift: 0.01,
        relative_lift: 0.5,
        z: 1.4,
        p_value: 0.16,
        significant: false,
        direction: "up",
      },
    ],
  },
  guardrail_zero_result: {
    threshold: 0.08,
    variants: [
      {
        variant_key: "control",
        is_control: true,
        exposures: 1000,
        zero_results: 20,
        rate: 0.02,
        breached: false,
      },
      {
        variant_key: "treatment",
        is_control: false,
        exposures: 1000,
        zero_results: 120,
        rate: 0.12,
        breached: true,
      },
    ],
    breaching_variants: ["treatment"],
    breached: true,
  },
  alerts: [],
  suggested_conclusion: {
    type: "rollback",
    variant_key: "treatment",
    reason: "零结果护栏触发：treatment 零结果率 12.00% 高于阈值 8.00%",
  },
  computed_at: "2026-12-16T08:00:00.000Z",
};

const alertFixtures = [
  {
    id: "alert-1",
    tenant_id: "tenant-1",
    experiment_id: "exp-1",
    alert_type: "zero_result_guardrail",
    severity: "critical",
    variant_key: "treatment",
    message: "实验组零结果率 12.00% 超过阈值 8.00%",
    details: { threshold: 0.08, rate: 0.12 },
    suggested_conclusion: "rollback",
    status: "open",
    created_at: "2026-12-16T07:00:00.000Z",
    updated_at: "2026-12-16T07:00:00.000Z",
  },
];

const planResponse = {
  source: "heuristic",
  degraded: true,
  degraded_reason: "not_configured",
  plan: {
    name: "同义词策略实验",
    hypothesis: "验证同义词规则对搜索点击率的提升",
    assignment_unit: "user",
    traffic_share: 20,
    variants: [
      { key: "control", name: "对照组", share: 50, is_control: true, ruleset_version: null },
      {
        key: "treatment",
        name: "实验组",
        share: 50,
        is_control: false,
        ruleset_version: "rp-main-v1",
      },
    ],
    primary_metric_id: "ctr",
    guardrail_metric_ids: ["zero_result_rate"],
    guardrail_zero_result_max: 0.08,
    analysis: {
      alpha: 0.05,
      power: 0.8,
      mde_rel: 0.05,
      variance_reduction: "none",
      multiple_testing: "holm",
    },
    rationale: ["规则引擎生成实验草案，请人工复核"],
    risks: ["未结合历史实验数据"],
  },
};

const interpretResponse = {
  recommendation: "rollback",
  variant_key: "treatment",
  confidence: "high",
  reasons: ["零结果护栏触发，建议立即回滚", "实验组零结果率显著高于阈值"],
  slice_highlights: [],
  source: "deterministic",
  degraded: true,
  overridden: false,
};

describe("Wave 6E experiments closed-loop flow", () => {
  it("manages layers, filters experiments, shows traffic/decision/status and starts drafts", async () => {
    let layers = [layerFixture];
    const layerBodies: Array<Record<string, unknown>> = [];
    const startedIds: string[] = [];
    const experimentQueries: string[] = [];

    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (/\/api\/experiments\/layers\/[^/?]+\/occupancy(?:\?|$)/u.test(url) && method === "GET") {
        const layerId = url.includes("layer-2") ? "layer-2" : "layer-1";
        if (layerId === "layer-1") {
          return {
            body: {
              layer_id: "layer-1",
              project_id: "proj_demo_main",
              total_buckets: 10000,
              experiments: [
                {
                  id: "exp-running",
                  name: "运行中实验",
                  status: "running",
                  range_start: 0,
                  range_end: 2000,
                },
              ],
              segments: [
                {
                  start: 0,
                  end: 2000,
                  kind: "occupied",
                  experiment_id: "exp-running",
                  experiment_name: "运行中实验",
                  status: "running",
                },
                { start: 2000, end: 10000, kind: "free" },
              ],
              free_ranges: [{ start: 2000, end: 10000 }],
              suggested_range: { start: 2000, end: 4000 },
              generated_at: "2026-12-15T08:00:00.000Z",
            },
          };
        }
        return {
          body: {
            layer_id: "layer-2",
            project_id: "proj_demo_main",
            total_buckets: 10000,
            experiments: [],
            segments: [{ start: 0, end: 10000, kind: "free" }],
            free_ranges: [{ start: 0, end: 10000 }],
            suggested_range: { start: 0, end: 2000 },
            generated_at: "2026-12-15T08:00:00.000Z",
          },
        };
      }
      if (url.startsWith("/api/experiments/layers") && method === "GET") {
        return { body: { items: layers } };
      }
      if (url === "/api/experiments/layers" && method === "POST" && init.body) {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        layerBodies.push(body);
        const created = {
          ...layerFixture,
          id: "layer-2",
          name: String(body.name),
          description: String(body.description ?? ""),
          salt: String(body.salt),
        };
        layers = [...layers, created];
        return { body: created, status: 201 };
      }
      if (url.startsWith("/api/experiments/experiments") && method === "GET") {
        experimentQueries.push(url);
        if (url.includes("layer_id=layer-2")) {
          return {
            body: {
              items: [
                experimentFixture({
                  id: "exp-2",
                  name: "新层实验",
                  layer_id: "layer-2",
                  status: "running",
                  decision: "rollout",
                }),
              ],
            },
          };
        }
        return { body: { items: [experimentFixture()] } };
      }
      if (url.endsWith("/experiments/exp-1/start") && method === "POST") {
        startedIds.push("exp-1");
        return { body: experimentFixture({ status: "running", started_at: "2026-12-16T09:00:00.000Z" }) };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/list");
    await flushPromises();

    expect(wrapper.find("h1").text()).toBe("实验列表");
    const text = wrapper.text();
    expect(text).toContain("同义词策略实验");
    expect(text).toContain("默认实验层");
    expect(text).toContain("0-2000");
    expect(wrapper.find('[data-test="experiment-detail-link-exp-1"]').attributes("href")).toBe(
      "/experiments/exp-1",
    );
    expect(wrapper.find('[data-test="experiment-start-exp-1"]').exists()).toBe(true);

    const table = wrapper.find('[data-test="experiments-list-table"]');
    expect(table.classes()).toContain("sl-table-wrap--wide");
    const headers = table.findAll("thead th");
    expect(headers).toHaveLength(8);
    expect(headers.map((header) => header.text())).toEqual([
      "实验名称",
      "状态与护栏",
      "流量分配",
      "绑定策略版本",
      "运行时长",
      "核心 Lift 预览",
      "结题结论",
      "操作",
    ]);
    expect(headers[0].classes()).toContain("sl-table__cell--sticky-left");
    expect(headers[7].classes()).toContain("sl-table__cell--sticky-right");
    expect(headers[0].attributes("style")).toContain("width: 260px");
    expect(headers[0].attributes("style")).toContain("min-width: 240px");
    expect(headers[1].attributes("style")).toContain("width: 176px");
    expect(headers[1].classes()).toContain("sl-table__cell--nowrap");
    expect(headers[6].classes()).toContain("sl-table__cell--nowrap");
    expect(headers[7].classes()).toContain("sl-table__cell--nowrap");
    const firstRow = table.find('[data-test="data-row-exp-1"]');
    expect(firstRow.text()).toContain("默认实验层 · 20% (0-2000)");
    const nameEllipsis = firstRow.find(".sl-table__ellipsis");
    expect(nameEllipsis.attributes("title")).toBe("同义词策略实验");
    expect(firstRow.find('[data-test="experiment-detail-link-exp-1"]').attributes("title")).toBe(
      "同义词策略实验",
    );
    expect(wrapper.find('[data-test="experiment-layers-open"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="experiments-tab-layers"]').attributes("href")).toBe(
      "/experiments/layers",
    );

    await click(wrapper, "experiment-start-exp-1");
    await flushPromises();
    expect(startedIds).toEqual(["exp-1"]);
    expect(wrapper.find('[data-test="experiment-start-exp-1"]').exists()).toBe(false);

    await click(wrapper, "experiments-tab-layers");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/experiments/layers");
    expect(wrapper.find('[data-test="experiment-layers-page"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="experiment-layers-panel"]').exists()).toBe(true);
    expect(globalText(wrapper)).toContain("默认实验层");
    expect(globalText(wrapper)).toContain("0123456789abcdef");
    expect(globalText(wrapper)).toContain("已占用 20%");
    expect(globalText(wrapper)).toContain("1 个运行中");
    expect(document.body.querySelector(".el-drawer")).toBeNull();

    await click(wrapper, "experiment-layers-create-open");
    await flushPromises();
    const dialog = resolveElement(wrapper, "experiment-layers-create-dialog");
    expect(dialog).not.toBeNull();
    expect(dialog?.closest(".el-dialog")?.getAttribute("style") ?? "").toContain("480px");
    await setField(wrapper, "experiment-layer-name", "结论文档层");
    await setField(wrapper, "experiment-layer-description", "用于发布前验证");
    await setField(wrapper, "experiment-layer-salt", "abcdef0123456789");
    await click(wrapper, "experiment-layer-submit");
    await flushPromises();
    expect(layerBodies).toEqual([
      {
        project_id: "proj_demo_main",
        name: "结论文档层",
        description: "用于发布前验证",
        salt: "abcdef0123456789",
      },
    ]);
    expect(globalText(wrapper)).toContain("结论文档层");
    const closedDialog = resolveElement(wrapper, "experiment-layers-create-dialog");
    expect(closedDialog?.closest(".el-overlay")?.getAttribute("style") ?? "").toContain(
      "display: none",
    );

    await ctx.router.push("/experiments/list");
    await flushPromises();
    expect(wrapper.find('[data-test="experiments-list-page"]').exists()).toBe(true);
    await setField(wrapper, "experiments-layer-filter", "layer-2");
    await flushPromises();
    expect(experimentQueries.some((url) => url.includes("layer_id=layer-2"))).toBe(true);
    expect(wrapper.text()).toContain("新层实验");
    expect(wrapper.text()).toContain("放量");
  });

  it("plans with AI, applies the plan to the form and creates a fully validated experiment", async () => {
    let planBody: Record<string, unknown> | null = null;
    let createBody: Record<string, unknown> | null = null;

    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/experiments/layers") && method === "GET") {
        return { body: { items: [layerFixture] } };
      }
      if (url === "/api/experiments/ai/plan" && method === "POST" && init.body) {
        planBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return { body: planResponse };
      }
      if (url === "/api/experiments/experiments" && method === "POST" && init.body) {
        createBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return { body: experimentFixture({ id: "exp-created" }), status: 201 };
      }
      if (url === "/api/platform/query-sets/qset-ux" && method === "GET") {
        return {
          body: {
            item: {
              id: "qset-ux",
              project_id: "proj_demo_main",
              name: "降噪查询集",
              slug: "noise-cancel",
              kind: "regression",
              version: 1,
              method: "telemetry",
              spec: {},
              description: null,
              item_count: 1,
              created_at: "2026-12-15T08:00:00.000Z",
              updated_at: "2026-12-15T08:00:00.000Z",
            },
            items: [
              {
                id: "qsi-ux",
                query_set_id: "qset-ux",
                query: "降噪耳机",
                query_hash: "h-noise",
                category: "数码",
                daily_pv: 120,
                tags: [],
                created_at: "2026-12-15T08:00:00.000Z",
              },
            ],
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(
      ctx,
      "/experiments/new?ruleset_version=rp-main-v1&query_set_id=qset-ux&cluster_id=clu-9",
    );
    await flushPromises();

    const dialogBody = wrapper.find('[data-test="experiment-new-dialog"]');
    expect(dialogBody.exists()).toBe(true);
    expect(dialogBody.element.closest(".el-dialog")?.getAttribute("style") ?? "").toContain(
      "820px",
    );
    expect(dialogBody.element.closest(".el-drawer")).toBeNull();
    expect((field(wrapper, "experiment-ruleset-version").element as HTMLInputElement).value).toBe(
      "rp-main-v1",
    );
    expect(wrapper.text()).toContain("降噪耳机");
    expect(wrapper.text()).toContain("clu-9");

    await setField(wrapper, "experiment-goal", "验证同义词规则对搜索点击率的提升");
    await setField(wrapper, "experiment-primary-metric", "ctr");
    await click(wrapper, "experiment-plan-button");
    await flushPromises();

    expect(planBody).toEqual({
      goal: "验证同义词规则对搜索点击率的提升",
      project_id: "proj_demo_main",
      ruleset_version: "rp-main-v1",
      primary_metric_id: "ctr",
    });
    const planText = wrapper.find('[data-test="experiment-plan-result"]').text();
    expect(planText).toContain("验证同义词规则对搜索点击率的提升");
    expect(planText).toContain("对照组");
    expect(planText).toContain("实验组");
    expect(planText).toContain("0.08");
    expect(planText).toContain("holm");
    expect(planText).toContain("规则引擎生成实验草案，请人工复核");
    expect(planText).toContain("未结合历史实验数据");

    await click(wrapper, "experiment-apply-plan");
    await flushPromises();

    expect(wrapper.find('[data-test="experiment-mode-manual"]').classes()).toContain("is-active");
    expect(wrapper.find('[data-test="experiment-wizard-panel-3"]').element).toBeInstanceOf(
      HTMLElement,
    );
    expect(
      (wrapper.find('[data-test="experiment-wizard-panel-3"]').element as HTMLElement).style
        .display,
    ).not.toBe("none");
    expect(wrapper.find('[data-test="experiment-name"]').exists()).toBe(true);
    expect((field(wrapper, "experiment-name").element as HTMLInputElement).value).toBe(
      "同义词策略实验",
    );
    expect((field(wrapper, "experiment-description").element as HTMLTextAreaElement).value).toBe(
      "验证同义词规则对搜索点击率的提升",
    );
    expect(controlValue(wrapper, "experiment-assignment-unit")).toBe("user");
    expect((field(wrapper, "experiment-range-start").element as HTMLInputElement).value).toBe("0");
    expect((field(wrapper, "experiment-range-end").element as HTMLInputElement).value).toBe("2000");
    expect(
      (field(wrapper, "experiment-guardrail-zero-result-max").element as HTMLInputElement).value,
    ).toBe("0.08");
    expect((field(wrapper, "experiment-variant-key-0").element as HTMLInputElement).value).toBe(
      "control",
    );
    expect((field(wrapper, "experiment-variant-key-1").element as HTMLInputElement).value).toBe(
      "treatment",
    );
    expect(controlValue(wrapper, "experiment-variant-ruleset-1")).toBe(
      "rp-main-v1",
    );

    await setField(wrapper, "experiment-layer", "layer-1");
    await click(wrapper, "experiment-create-button");
    await flushPromises();

    expect(createBody).toMatchObject({
      layer_id: "layer-1",
      name: "同义词策略实验",
      description: "验证同义词规则对搜索点击率的提升",
      assignment_unit: "user",
      range_start: 0,
      range_end: 2000,
      guardrail_zero_result_max: 0.08,
      query_set: {
        query_set_id: "qset-ux",
        name: "降噪查询集",
        version: 1,
        queries: [{ query: "降噪耳机", category: "数码", daily_pv: 120 }],
      },
    });
    expect(createBody?.variants).toEqual([
      {
        variant_key: "control",
        name: "对照组",
        weight: 50,
        is_control: true,
        ruleset_version: null,
      },
      {
        variant_key: "treatment",
        name: "实验组",
        weight: 50,
        is_control: false,
        ruleset_version: "rp-main-v1",
      },
    ]);
  });

  it("validates required creation fields and variant control rules", async () => {
    const createCalls: Array<Record<string, unknown>> = [];
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/experiments/layers") && method === "GET") {
        return { body: { items: [layerFixture] } };
      }
      if (url === "/api/experiments/experiments" && method === "POST" && init.body) {
        createCalls.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return { body: experimentFixture({ id: "exp-created" }), status: 201 };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/new");
    await flushPromises();

    await click(wrapper, "experiment-mode-manual");
    await click(wrapper, "experiment-wizard-step-3");
    await click(wrapper, "experiment-create-button");
    await flushPromises();
    expect(wrapper.find('[data-test="experiment-create-error"]').exists()).toBe(true);
    expect(createCalls).toHaveLength(0);

    await setField(wrapper, "experiment-layer", "layer-1");
    await setField(wrapper, "experiment-name", "缺少对照组实验");
    await click(wrapper, "experiment-variant-remove-0");
    await flushPromises();
    await click(wrapper, "experiment-create-button");
    await flushPromises();
    expect(wrapper.find('[data-test="experiment-create-error"]').text()).toContain("1 个对照组");
    expect(createCalls).toHaveLength(0);
  });

  it("shows report, alerts, AI interpretation, adopts recommendation and confirms conclusion", async () => {
    let startCalls = 0;
    let reportCalls = 0;
    let alertCalls = 0;
    let interpretBody: Record<string, unknown> | null = null;
    let conclusionBody: Record<string, unknown> | null = null;
    let status = "draft";

    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/experiments/experiments/exp-1" && method === "GET") {
        return { body: experimentFixture({ status }) };
      }
      if (url === "/api/experiments/experiments/exp-1/start" && method === "POST") {
        startCalls += 1;
        status = "running";
        return { body: experimentFixture({ status: "running", started_at: "2026-12-16T09:00:00.000Z" }) };
      }
      if (url === "/api/experiments/experiments/exp-1/report" && method === "GET") {
        reportCalls += 1;
        return { body: reportFixture };
      }
      if (url.startsWith("/api/cases/clusters") && method === "GET") {
        return {
          body: {
            items: [
              { cluster_id: "clu-1", title: "降噪场景缺失" },
              { cluster_id: "clu-2", title: "排序偏差" },
            ],
          },
        };
      }
      if (url === "/api/experiments/experiments/exp-1/alerts" && method === "GET") {
        alertCalls += 1;
        return { body: { items: alertFixtures } };
      }
      if (url === "/api/experiments/ai/interpret" && method === "POST" && init.body) {
        interpretBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return { body: interpretResponse };
      }
      if (
        url === "/api/experiments/experiments/exp-1/conclusions" &&
        method === "POST" &&
        init.body
      ) {
        conclusionBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          body: {
            conclusion: {
              id: "expc-1",
              tenant_id: "tenant-1",
              experiment_id: "exp-1",
              decision: "rollback",
              variant_key: "treatment",
              ruleset_version: "rp-main-v1",
              reason: "确认回滚",
              human_confirmed: true,
              decided_by: "u1",
              evidence: {},
              created_at: "2026-12-16T10:00:00.000Z",
            },
            event_published: true,
          },
          status: 201,
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/exp-1");
    await flushPromises();

    expect(wrapper.find("h1").text()).toBe("同义词策略实验");
    expect(wrapper.find('[data-test="experiment-status"]').text()).toContain("草稿");
    expect(reportCalls).toBe(1);
    expect(alertCalls).toBe(1);

    const bodyText = wrapper.text();
    expect(bodyText).toContain("对照组");
    expect(bodyText).toContain("实验组");
    expect(bodyText).toContain("1000");
    expect(bodyText).toContain("150");
    expect(bodyText).toContain("15.00%");
    expect(bodyText).toContain("10.00%");
    expect(bodyText).toContain("零结果护栏触发：treatment 零结果率 12.00% 高于阈值 8.00%");

    const alertsText = wrapper.find('[data-test="experiment-alerts"]').text();
    expect(alertsText).toContain("零结果护栏告警");
    expect(alertsText).toContain("严重");
    expect(alertsText).toContain("treatment");
    expect(alertsText).toContain("实验组零结果率 12.00% 超过阈值 8.00%");
    expect(alertsText).toContain("回滚");
    expect(wrapper.find('[data-test="experiment-detail-tabs"]').exists()).toBe(true);

    expect(interpretBody).not.toBeNull();
    expect(interpretBody).toMatchObject({
      deterministic: reportFixture.suggested_conclusion,
      guardrail_breached: true,
      srm_breached: false,
    });
    const aiText = wrapper.find('[data-test="experiment-ai-interpret"]').text();
    expect(aiText).toContain("零结果护栏触发，建议立即回滚");
    expect(aiText).toContain("rollback");

    await click(wrapper, "experiment-start");
    await flushPromises();
    expect(startCalls).toBe(1);
    expect(wrapper.find('[data-test="experiment-status"]').text()).toContain("运行中");

    const reportsBeforeRefresh = reportCalls;
    await click(wrapper, "experiment-refresh");
    await flushPromises();
    expect(reportCalls).toBeGreaterThan(reportsBeforeRefresh);

    await click(wrapper, "experiment-adopt-recommendation");
    await flushPromises();
    expect(controlValue(wrapper, "conclusion-decision")).toBe(
      "rollback",
    );
    expect(controlValue(wrapper, "conclusion-variant")).toBe(
      "treatment",
    );
    expect((field(wrapper, "conclusion-reason").element as HTMLTextAreaElement).value).toContain(
      "零结果护栏触发",
    );

    await setField(wrapper, "conclusion-reason", "确认回滚，护栏触发");
    await setField(wrapper, "conclusion-evidence", "{\"note\":\"线上验证\"}");
    const clusterSelect = wrapper.find('[data-test="conclusion-cluster-ids"]');
    expect(clusterSelect.exists()).toBe(true);
    const clusterRoot = clusterSelect.element as HTMLElement;
    expect(clusterRoot.textContent).toContain("clu-1");
    for (const label of ["排序偏差"]) {
      const trigger = clusterRoot.querySelector(".el-select__wrapper") ?? clusterRoot;
      (trigger as HTMLElement).click();
      await flushPromises();
      const options = Array.from(
        document.body.querySelectorAll(".el-select-dropdown__item"),
      ) as HTMLElement[];
      const option = options.find((item) => item.textContent?.includes(label));
      expect(option, `cluster option ${label}`).toBeTruthy();
      option!.click();
      await flushPromises();
    }
    await click(wrapper, "conclusion-submit");
    await flushPromises();

    expect(conclusionBody).toMatchObject({
      decision: "rollback",
      variant_key: "treatment",
      reason: "确认回滚，护栏触发",
      human_confirmed: true,
      cluster_ids: ["clu-1", "clu-2"],
      evidence: {
        note: "线上验证",
        cluster_ids: ["clu-1", "clu-2"],
      },
    });
    expect(globalText(wrapper)).toContain("结论已提交");

    await click(wrapper, "experiment-send-eval");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/eval/rounds");
    expect(ctx.router.currentRoute.value.query.experiment_id).toBe("exp-1");
    expect(ctx.router.currentRoute.value.query.query_set_id).toBe("qs-1");
    expect(ctx.router.currentRoute.value.query.cluster_id).toBe("clu-1");
    expect(ctx.router.currentRoute.value.query.create).toBe("1");
    expect(ctx.router.currentRoute.value.query.queries).toBeUndefined();
  });

  it("renders guardrail alerts with experiment names, alert types and detail links", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/experiments/experiments") && method === "GET") {
        return { body: { items: [experimentFixture()] } };
      }
      if (url.startsWith("/api/experiments/alerts") && method === "GET") {
        return { body: { items: alertFixtures } };
      }
      if (url.startsWith("/api/experiments/layers") && method === "GET") {
        return { body: { items: [layerFixture] } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/guardrails");
    await flushPromises();

    expect(wrapper.find("h1").text()).toBe("护栏告警与结题");
    const text = wrapper.text();
    expect(text).toContain("同义词策略实验");
    expect(text).toContain("zero_result_guardrail");
    expect(text).toContain("critical");
    expect(text).toContain("treatment");
    expect(text).toContain("实验组零结果率 12.00% 超过阈值 8.00%");
    expect(text).toContain("rollback");
    expect(wrapper.find('[data-test="guardrail-detail-link-alert-1"]').attributes("href")).toBe(
      "/experiments/exp-1",
    );
  });

  it("R2-05: opens create dialog in-place, filters by guardrail alerts and displays open-alert badge", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/experiments/experiments") && method === "GET") {
        return {
          body: {
            items: [
              experimentFixture({ id: "exp-alert", name: "告警实验", status: "running" }),
              experimentFixture({ id: "exp-clean", name: "健康实验", status: "running" }),
            ],
          },
        };
      }
      if (url.startsWith("/api/experiments/alerts") && method === "GET") {
        return {
          body: {
            items: [
              { ...alertFixtures[0], id: "alert-open", experiment_id: "exp-alert", status: "open" },
            ],
          },
        };
      }
      if (url.startsWith("/api/experiments/layers") && method === "GET") {
        return { body: { items: [layerFixture] } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/list");
    await flushPromises();

    // Tab bar shows open alert count badge.
    expect(wrapper.find('[data-test="experiments-tab-guardrails-badge"]').text()).toBe("1");

    // Guardrail-only toggle filters down to the experiment with open alert.
    expect(wrapper.find('[data-test="data-row-exp-alert"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="data-row-exp-clean"]').exists()).toBe(true);
    await wrapper.find('[data-test="experiments-guardrail-only"]').setValue(true);
    await flushPromises();
    expect(wrapper.find('[data-test="data-row-exp-alert"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="data-row-exp-clean"]').exists()).toBe(false);

    // Clicking create opens ExperimentCreateDialog in-place without leaving /experiments/list.
    await click(wrapper, "experiment-create-open");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/experiments/list");
    expect(resolveElement(wrapper, "experiment-new-dialog")).not.toBeNull();
  });

  it("R2-02: displays reporting period once on ExperimentsDetailPage report header with no child metric-window badges", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/experiments/experiments/exp-1" && method === "GET") {
        return {
          body: experimentFixture({
            id: "exp-1",
            status: "running",
            started_at: "2026-12-10T00:00:00.000Z",
            concluded_at: null,
          }),
        };
      }
      if (url.startsWith("/api/experiments/experiments/exp-1/report") && method === "GET") {
        return { body: reportFixture };
      }
      if (url.startsWith("/api/experiments/alerts") && method === "GET") {
        return { body: { items: [] } };
      }
      if (url.includes("/interpret")) {
        return {
          body: {
            recommendation: "extend",
            confidence: "low",
            variant_key: null,
            source: "deterministic",
            reasons: [],
            metrics_summary: {},
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/exp-1");
    await flushPromises();

    const period = wrapper.find('[data-test="experiment-report-period"]');
    expect(period.exists()).toBe(true);
    expect(period.text()).toContain("统计周期");
    expect(period.text()).toContain("当前");
    expect(
      wrapper.findAll('[data-test="experiment-report"] [data-test="metric-window"]'),
    ).toHaveLength(0);
  });

  it("loads detail for route param changes and reuses cached detail when returning to an experiment", async () => {
    const detailRequests: string[] = [];
    const reportRequests: string[] = [];
    const badgeRequests: string[] = [];
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      const detailMatch = /^\/api\/experiments\/experiments\/(exp-[ab])(?:\?|$)/u.exec(url);
      if (detailMatch && method === "GET") {
        detailRequests.push(detailMatch[1]!);
        const id = detailMatch[1]!;
        return {
          body: experimentFixture({
            id,
            name: id === "exp-a" ? "实验 A" : "实验 B",
            status: "running",
            started_at: "2026-12-10T00:00:00.000Z",
            concluded_at: null,
          }),
        };
      }
      const reportMatch = /^\/api\/experiments\/experiments\/(exp-[ab])\/report(?:\?|$)/u.exec(url);
      if (reportMatch && method === "GET") {
        reportRequests.push(reportMatch[1]!);
        const id = reportMatch[1]!;
        return {
          body: {
            ...reportFixture,
            experiment_id: id,
            name: id === "exp-a" ? "实验 A" : "实验 B",
          },
        };
      }
      if (url === "/api/eval/projects/proj_demo_main/workbench/summary") {
        badgeRequests.push(url);
        return {
          body: {
            project_id: "proj_demo_main",
            pending_tasks: 0,
            pending_arbitrations: 0,
            total_pending: 0,
          },
        };
      }
      if (url.startsWith("/api/experiments/alerts?") && method === "GET") {
        badgeRequests.push(url);
        return { body: { items: [] } };
      }
      if (url.includes("/interpret")) {
        return {
          body: {
            recommendation: "extend",
            confidence: "low",
            variant_key: null,
            source: "deterministic",
            reasons: [],
            metrics_summary: {},
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/exp-a");
    await flushPromises();
    expect(wrapper.text()).toContain("实验 A");
    expect(detailRequests).toEqual(["exp-a"]);
    expect(reportRequests).toEqual(["exp-a"]);
    const badgeRequestsAfterMount = badgeRequests.length;

    await ctx.router.push("/experiments/exp-b");
    await flushPromises();
    expect(wrapper.text()).toContain("实验 B");
    expect(detailRequests).toEqual(["exp-a", "exp-b"]);
    expect(reportRequests).toEqual(["exp-a", "exp-b"]);
    expect(badgeRequests.length).toBe(badgeRequestsAfterMount);

    await ctx.router.push("/experiments/list");
    await flushPromises();
    const badgeRequestsAfterList = badgeRequests.length;
    await ctx.router.push("/experiments/exp-a");
    await flushPromises();
    expect(wrapper.text()).toContain("实验 A");
    expect(detailRequests).toEqual(["exp-a", "exp-b"]);
    expect(reportRequests).toEqual(["exp-a", "exp-b"]);
    expect(badgeRequests.length).toBe(badgeRequestsAfterList);
  });
});
