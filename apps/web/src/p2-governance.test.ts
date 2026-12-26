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
  const teleported = document.body.querySelector(`[data-test="${testId}"]`);
  expect(teleported, `missing field ${testId}`).not.toBeNull();
  const wrapped = new DOMWrapper(teleported as Element);
  const tag = (teleported as Element).tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return wrapped;
  const inner = wrapped.find("input, textarea, select");
  return inner.exists() ? inner : wrapped;
}

function jsonBody(init: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

const experiment = {
  id: "exp-1",
  tenant_id: "tenant-1",
  project_id: "proj_demo_main",
  layer_id: "layer-1",
  name: "排序实验",
  description: "验证召回",
  status: "running",
  range_start: 0,
  range_end: 10000,
  unallocated: "control",
  assignment_unit: "user",
  targeting: {},
  trigger: { type: "always" },
  query_set: null,
  config_version: 1,
  guardrail_zero_result_max: 0.1,
  decision: null,
  created_by: "u1",
  started_at: "2026-12-15T00:00:00.000Z",
  concluded_at: null,
  created_at: "2026-12-15T00:00:00.000Z",
  updated_at: "2026-12-15T00:00:00.000Z",
  variants: [
    {
      id: "v1",
      experiment_id: "exp-1",
      variant_key: "control",
      name: "对照",
      sub_start: 0,
      sub_end: 5000,
      is_control: true,
      ruleset_version: null,
      payload: {},
      algorithm_params: { ranking: "bm25" },
      created_at: "2026-12-15T00:00:00.000Z",
    },
    {
      id: "v2",
      experiment_id: "exp-1",
      variant_key: "treatment",
      name: "实验",
      sub_start: 5000,
      sub_end: 10000,
      is_control: false,
      ruleset_version: "rp-main-v1",
      payload: {},
      algorithm_params: { ranking: "vector" },
      created_at: "2026-12-15T00:00:00.000Z",
    },
  ],
};

const report = {
  experiment_id: "exp-1",
  name: "排序实验",
  status: "running",
  config_version: 1,
  variants: [
    {
      variant_key: "control",
      is_control: true,
      ruleset_version: null,
      algorithm_params: { ranking: "bm25" },
      exposures: 40,
      first_click_mrr: 0.75,
      rewrite_rate: 0.25,
      p95_latency_ms: 139,
    },
    {
      variant_key: "treatment",
      is_control: false,
      ruleset_version: "rp-main-v1",
      algorithm_params: { ranking: "vector" },
      exposures: 5,
      first_click_mrr: 0.5,
      rewrite_rate: 0.8,
      p95_latency_ms: 200,
    },
  ],
  ctr: {
    metric: "ctr",
    control_variant_key: "control",
    variants: [
      { variant_key: "control", is_control: true, exposures: 40, count: 4, clicks: 4, rate: 0.1, control_rate: 0.1, absolute_lift: 0, relative_lift: 0, z: null, p_value: null, significant: false, direction: "control" },
      { variant_key: "treatment", is_control: false, exposures: 5, count: 1, clicks: 1, rate: 0.2, control_rate: 0.1, absolute_lift: 0.1, relative_lift: 1, z: 0.6, p_value: 0.5, significant: false, direction: "up" },
    ],
  },
  conversion_rate: {
    metric: "conversion_rate",
    control_variant_key: "control",
    variants: [
      { variant_key: "control", is_control: true, exposures: 40, count: 2, conversions: 2, rate: 0.05, control_rate: 0.05, absolute_lift: 0, relative_lift: 0, z: null, p_value: null, significant: false, direction: "control" },
      { variant_key: "treatment", is_control: false, exposures: 5, count: 0, conversions: 0, rate: 0, control_rate: 0.05, absolute_lift: -0.05, relative_lift: -1, z: -0.5, p_value: 0.6, significant: false, direction: "down" },
    ],
  },
  guardrail_zero_result: null,
  segment_breakdown: [
    { variant_key: "control", query_bucket: "head", exposures: 20, clicks: 3, conversions: 1, ctr: 0.15, first_click_mrr: 0.8, rewrite_rate: 0.2, p95_latency_ms: 120 },
    { variant_key: "control", query_bucket: "torso", exposures: 15, clicks: 1, conversions: 1, ctr: 0.067, first_click_mrr: 0.5, rewrite_rate: 0.3, p95_latency_ms: 130 },
    { variant_key: "control", query_bucket: "tail", exposures: 5, clicks: 0, conversions: 0, ctr: 0, first_click_mrr: 0, rewrite_rate: 0.4, p95_latency_ms: 139 },
  ],
  segments: [],
  srm: { chi2: 24.2, p_value: 0.000001, breached: true, df: 1, total_exposures: 45 },
  alerts: [],
  suggested_conclusion: { type: "extend", reason: "继续观察" },
  computed_at: "2026-12-16T08:00:00.000Z",
};

describe("p2 governance web flows", () => {
  it("renders extended experiment metrics, SRM banner, and segment breakdown", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/experiments/experiments/exp-1") return { body: experiment };
      if (url === "/api/experiments/experiments/exp-1/report") return { body: report };
      if (url === "/api/experiments/experiments/exp-1/alerts") return { body: { items: [] } };
      if (url === "/api/experiments/ai/interpret" && method === "POST") {
        return {
          body: {
            recommendation: "extend",
            confidence: "medium",
            reasons: ["继续观察"],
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
    expect(wrapper.find('[data-test="experiment-kpi-mrr"]').text()).toContain("0.722");
    expect(wrapper.find('[data-test="experiment-kpi-rewrite-rate"]').text()).toContain("31.11%");
    expect(wrapper.find('[data-test="experiment-kpi-p95-latency"]').text()).toContain("200.0");
    expect(wrapper.find('[data-test="experiment-srm-banner"]').text()).toContain("SRM 异常");
    const segmentTable = wrapper.find('[data-test="experiment-segment-table"]');
    expect(segmentTable.text()).toContain("头部词");
    expect(segmentTable.text()).toContain("腰部词");
    expect(segmentTable.text()).toContain("长尾词");
  });

  it("submits structured algorithm_params when creating an experiment", async () => {
    let createdBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/experiments/layers") && method === "GET") {
        return {
          body: {
            items: [
              { id: "layer-1", tenant_id: "tenant-1", name: "搜索层", description: null, salt: "0123456789abcdef", allocation_version: 0, created_at: "2026-12-15T00:00:00.000Z", updated_at: "2026-12-15T00:00:00.000Z" },
            ],
          },
        };
      }
      if (url.startsWith("/api/platform/query-sets")) return { body: { items: [] } };
      if (url === "/api/experiments/experiments" && method === "POST" && init.body) {
        createdBody = jsonBody(init);
        return { body: { ...experiment, id: "exp-2", ...createdBody } };
      }
      if (url.startsWith("/api/experiments/experiments") && method === "GET") {
        return { body: { items: [] } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/new");
    await setControlValue(wrapper, "experiment-layer", "layer-1");
    await field(wrapper, "experiment-name").setValue("算法参数实验");
    await field(wrapper, "experiment-variant-algorithm-params-0").setValue(
      '{"ranking":"bm25","top_n":50}',
    );
    await wrapper.find('[data-test="experiment-mode-manual"]').trigger("click");
    await wrapper.find('[data-test="experiment-wizard-step-3"]').trigger("click");
    await wrapper.find('[data-test="experiment-create-button"]').trigger("click");
    await flushPromises();
    expect(createdBody).not.toBeNull();
    const variants = createdBody!.variants as Array<Record<string, unknown>>;
    expect(variants[0]).toMatchObject({
      variant_key: "control",
      algorithm_params: { ranking: "bm25", top_n: 50 },
    });
  });

  it("shows rule lifecycle diagnostics and creates a grouped conditional rule", async () => {
    let ruleBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (
        (url === "/api/rules/rulesets" || url.startsWith("/api/rules/rulesets?")) &&
        method === "GET"
      ) {
        return {
          body: {
            items: [
              { id: "rs-1", slug: "main", name: "主规则集", active_ruleset_version: null, next_seq: 1, rule_count: 2, created_at: "2026-12-15T00:00:00.000Z", updated_at: "2026-12-15T00:00:00.000Z" },
            ],
          },
        };
      }
      if (url === "/api/rules/rulesets/rs-1" && method === "GET") {
        return {
          body: { id: "rs-1", slug: "main", name: "主规则集", active_ruleset_version: null, next_seq: 1, rule_count: 2, referencing_pipelines: [], created_at: "2026-12-15T00:00:00.000Z", updated_at: "2026-12-15T00:00:00.000Z" },
        };
      }
      if (url === "/api/rules/rulesets/rs-1/rules" && method === "GET") {
        return {
          body: {
            items: [
              {
                id: "rul-1",
                ruleset_id: "rs-1",
                type: "synonym",
                match: { mode: "contains", pattern: "耳机" },
                priority: 100,
                payload: { direction: "two_way", terms: ["耳机", "耳麦"] },
                group_name: "mobile-synonyms",
                conditions: { device: ["mobile"] },
                starts_at: null,
                expires_at: null,
                enabled: true,
                source_cluster_id: null,
                source_case_id: null,
                created_at: "2026-12-15T00:00:00.000Z",
                updated_at: "2026-12-15T00:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url === "/api/rules/rulesets/rs-1/rules" && method === "POST" && init.body) {
        ruleBody = jsonBody(init);
        return { body: { id: "rul-2", ...ruleBody } };
      }
      if (url === "/api/rules/rulesets/rs-1/diagnostics") {
        return {
          body: {
            ruleset_id: "rs-1",
            expired_rules: [{ id: "r-exp", rule_id: "r-exp", type: "boost", match_mode: "contains", match_pattern: "耳机", priority: 10, group_name: null }],
            shadowed_rules: [{ id: "r-shadow", rule_id: "r-shadow", type: "synonym", match_mode: "exact", match_pattern: "耳机", priority: 50, group_name: null, shadowed_by: "rul-1" }],
            disabled_rules: [{ id: "r-off", rule_id: "r-off", type: "boost", match_mode: "contains", match_pattern: "x", priority: 1, group_name: null }],
            summary: { total_rules: 4, expired_count: 1, shadowed_count: 1, disabled_count: 1, healthy: false },
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/rulesets");
    await wrapper.find('[data-test="ruleset-detail-rs-1"]').trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("mobile-synonyms");
    expect(wrapper.text()).toContain("device");

    await wrapper.find('[data-test="ruleset-diagnostics-button"]').trigger("click");
    await flushPromises();
    const foundDialog = wrapper.find('[data-test="ruleset-diagnostics-dialog"]');
    const dialog = foundDialog.exists()
      ? foundDialog.element
      : document.body.querySelector('[data-test="ruleset-diagnostics-dialog"]');
    expect(dialog).not.toBeNull();
    const dialogText = dialog?.textContent ?? "";
    expect(dialogText).toContain("总规则: 4");
    expect(dialogText).toContain("r-exp");
    expect(dialogText).toContain("rul-1");
    expect(dialogText).toContain("r-off");
    (dialog?.querySelector("button") as HTMLButtonElement | null)?.click();
    await flushPromises();

    await wrapper.find('[data-test="ruleset-add-rule"]').trigger("click");
    await flushPromises();
    await field(wrapper, "rule-form-pattern").setValue("耳机");
    await field(wrapper, "rule-payload-terms").setValue("耳机,耳麦");
    await field(wrapper, "rule-form-group-name").setValue("mobile");
    await field(wrapper, "rule-form-conditions").setValue('{"device":["mobile"]}');
    await wrapper.find('[data-test="rule-form-submit"]').trigger("click");
    await flushPromises();
    expect(ruleBody).toMatchObject({
      type: "synonym",
      group_name: "mobile",
      conditions: { device: ["mobile"] },
    });
  });

  it("previews blocklist impact before adding an entry", async () => {
    let impactBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/rules/blocklist/active")) {
        return {
          body: {
            schema_version: "2.0",
            blocklist_version: "gb-v1",
            compiled_at: "2026-12-16T00:00:00.000Z",
            blocked_queries: [],
            blocked_items: [],
            blocked_categories: [],
            blocked_shops: [],
          },
        };
      }
      if (url === "/api/rules/blocklist/impact" && method === "POST" && init.body) {
        impactBody = jsonBody(init);
        return {
          body: {
            project_id: "proj_demo_main",
            dimension: "blocked_query",
            value: "蓝牙耳机",
            match_mode: "contains",
            matched_queries: 2,
            estimated_daily_pv: 200,
            sample_queries: ["蓝牙耳机", "降噪蓝牙耳机"],
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/blocklist");
    await wrapper.find('[data-test="blocklist-add"]').trigger("click");
    await flushPromises();
    await setControlValue(wrapper, "blocklist-form-dimension", "blocked_query");
    await field(wrapper, "blocklist-form-value").setValue("蓝牙耳机");
    await setControlValue(wrapper, "blocklist-form-mode", "contains");
    await wrapper.find('[data-test="blocklist-impact-button"]').trigger("click");
    await flushPromises();
    expect(impactBody).toMatchObject({
      project_id: "proj_demo_main",
      dimension: "blocked_query",
      value: "蓝牙耳机",
      match_mode: "contains",
    });
    const result = wrapper.find('[data-test="blocklist-impact-result"]');
    expect(result.exists()).toBe(true);
    expect(result.text()).toContain("命中查询数: 2");
    expect(result.text()).toContain("200");
    expect(result.text()).toContain("降噪蓝牙耳机");
  });
});
