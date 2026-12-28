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
  const element = resolveElement(wrapper, testId);
  expect(element, `missing clickable ${testId}`).not.toBeNull();
  await new DOMWrapper(element as Element).trigger("click");
}

const layerFixture = {
  id: "layer-1",
  tenant_id: "tenant-1",
  project_id: "proj_demo_main",
  name: "默认实验层",
  description: null,
  salt: "0123456789abcdef",
  allocation_version: 0,
  created_at: "2026-12-15T08:00:00.000Z",
  updated_at: "2026-12-15T08:00:00.000Z",
};

const querySetFixture = {
  id: "qs-1",
  tenant_id: "tenant-1",
  project_id: "proj_demo_main",
  name: "核心查询集",
  slug: "core",
  kind: "head",
  version: 3,
  description: null,
  item_count: 2,
  created_at: "2026-12-15T08:00:00.000Z",
  updated_at: "2026-12-15T08:00:00.000Z",
};

describe("experiments lifecycle UX", () => {
  it("prefills route context, auto-selects sole layer, shows occupancy and submits structured guardrails", async () => {
    let createBody: Record<string, unknown> | null = null;
    const occupancyRequests: string[] = [];
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/experiments/layers/layer-1/occupancy")) {
        occupancyRequests.push(url);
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
              { start: 0, end: 2000, kind: "occupied", experiment_id: "exp-running", experiment_name: "运行中实验", status: "running" },
              { start: 2000, end: 10000, kind: "free" },
            ],
            free_ranges: [{ start: 2000, end: 10000 }],
            suggested_range: { start: 2000, end: 4000 },
            generated_at: "2026-12-15T08:00:00.000Z",
          },
        };
      }
      if (url.startsWith("/api/experiments/layers") && method === "GET") {
        return { body: { items: [layerFixture] } };
      }
      if (url.startsWith("/api/platform/query-sets/qs-1") && method === "GET") {
        return {
          body: {
            item: querySetFixture,
            items: [
              { id: "q1", query: "降噪耳机" },
              { id: "q2", query: "蓝牙耳机" },
            ],
          },
        };
      }
      if (url.startsWith("/api/platform/query-sets") && method === "GET") {
        return { body: { items: [querySetFixture] } };
      }
      if (url.startsWith("/api/cases/clusters/clu-1") && method === "GET") {
        return { body: { cluster_id: "clu-1", title: "降噪场景缺失" } };
      }
      if (url === "/api/experiments/experiments" && method === "POST" && init.body) {
        createBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return { status: 201, body: { id: "exp-new" } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(
      ctx,
      "/experiments/new?project_id=proj_demo_main&ruleset_version=rp-main-v1&pipeline_profile=alt&pipeline_version=pl-alt-v2&cluster_id=clu-1&query_set_id=qs-1",
    );
    await flushPromises();

    const dialogBody = wrapper.find('[data-test="experiment-new-dialog"]');
    expect(dialogBody.exists()).toBe(true);
    expect(dialogBody.element.closest(".el-dialog")?.getAttribute("style") ?? "").toContain(
      "820px",
    );
    expect((field(wrapper, "experiment-ruleset-version").element as HTMLInputElement).value).toBe(
      "rp-main-v1",
    );
    expect(controlValue(wrapper, "experiment-variant-ruleset-1")).toBe("rp-main-v1");
    expect(controlValue(wrapper, "experiment-variant-pipeline-profile-1")).toBe("alt::pl-alt-v2");
    expect(controlValue(wrapper, "experiment-layer")).toBe(
      "layer-1",
    );
    expect(occupancyRequests.length).toBeGreaterThan(0);
    expect(occupancyRequests[0]).toContain("project_id=proj_demo_main");

    const querySetSection = wrapper.find('[data-test="experiment-query-set"]');
    expect(querySetSection.text()).toContain("核心查询集");
    expect(querySetSection.text()).toContain("降噪耳机");
    expect(wrapper.find('[data-test="experiment-cluster-context"]').text()).toContain(
      "降噪场景缺失",
    );
    const queryAdvanced = wrapper.find('[data-test="experiment-query-set-advanced"]');
    expect(queryAdvanced.element.tagName).toBe("DETAILS");
    expect(queryAdvanced.attributes("open")).toBeUndefined();
    const variantAdvanced = wrapper.find('[data-test="experiment-variant-advanced-0"]');
    expect(variantAdvanced.element.tagName).toBe("DETAILS");
    expect(variantAdvanced.attributes("open")).toBeUndefined();

    const occupancy = wrapper.find('[data-test="experiment-occupancy"]');
    expect(occupancy.exists()).toBe(true);
    expect(occupancy.text()).toContain("运行中实验");
    expect(occupancy.text()).toContain("0-2000");

    await setField(wrapper, "experiment-range-start", "0");
    await setField(wrapper, "experiment-range-end", "2000");
    await click(wrapper, "experiment-auto-allocate");
    await flushPromises();
    expect((field(wrapper, "experiment-range-start").element as HTMLInputElement).value).toBe(
      "2000",
    );
    expect((field(wrapper, "experiment-range-end").element as HTMLInputElement).value).toBe(
      "4000",
    );

    await setField(wrapper, "experiment-name", "生命周期实验");
    await click(wrapper, "experiment-mode-manual");
    expect(
      (wrapper.find('[data-test="experiment-wizard-panel-1"]').element as HTMLElement).style
        .display,
    ).not.toBe("none");
    await click(wrapper, "experiment-wizard-next");
    expect(
      (wrapper.find('[data-test="experiment-wizard-panel-2"]').element as HTMLElement).style
        .display,
    ).not.toBe("none");
    await click(wrapper, "experiment-wizard-next");
    expect(
      (wrapper.find('[data-test="experiment-wizard-panel-3"]').element as HTMLElement).style
        .display,
    ).not.toBe("none");
    await setField(wrapper, "experiment-guardrail-p95-latency-max", "500");
    await setField(wrapper, "experiment-guardrail-ctr-drop-pct", "10");
    await setField(wrapper, "experiment-guardrail-error-rate-pct", "2");
    await setField(wrapper, "experiment-guardrail-auto-pause", true);
    await click(wrapper, "experiment-create-button");
    await flushPromises();

    expect(createBody).not.toBeNull();
    expect(createBody).toMatchObject({
      project_id: "proj_demo_main",
      layer_id: "layer-1",
      name: "生命周期实验",
      range_start: 2000,
      range_end: 4000,
      query_set_id: "qs-1",
      cluster_ids: ["clu-1"],
      guardrail_p95_latency_max_ms: 500,
      guardrail_ctr_drop_max_rel: 0.1,
      guardrail_error_rate_max: 0.02,
      guardrail_auto_pause: true,
    });
    const variants = createBody!.variants as Array<Record<string, unknown>>;
    expect(variants[1]).toMatchObject({
      variant_key: "treatment",
      ruleset_version: "rp-main-v1",
      algorithm_params: { pipeline: { profile: "alt", version: "pl-alt-v2" } },
    });
  });

  it("blocks overlapping ranges and surfaces server bucket conflicts", async () => {
    let createCalls = 0;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/experiments/layers/layer-1/occupancy")) {
        return {
          body: {
            layer_id: "layer-1",
            project_id: "proj_demo_main",
            total_buckets: 10000,
            experiments: [
              { id: "exp-running", name: "运行中实验", status: "running", range_start: 0, range_end: 2000 },
            ],
            segments: [
              { start: 0, end: 2000, kind: "occupied", experiment_id: "exp-running", experiment_name: "运行中实验", status: "running" },
              { start: 2000, end: 10000, kind: "free" },
            ],
            free_ranges: [{ start: 2000, end: 10000 }],
            suggested_range: { start: 2000, end: 4000 },
            generated_at: "2026-12-15T08:00:00.000Z",
          },
        };
      }
      if (url.startsWith("/api/experiments/layers") && method === "GET") {
        return { body: { items: [layerFixture] } };
      }
      if (url === "/api/experiments/experiments" && method === "POST") {
        createCalls += 1;
        return { status: 409, body: { error: "bucket_conflict" } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/new");
    await flushPromises();
    await click(wrapper, "experiment-mode-manual");
    await click(wrapper, "experiment-wizard-step-3");
    await setField(wrapper, "experiment-name", "冲突实验");
    await click(wrapper, "experiment-create-button");
    await flushPromises();
    expect(createCalls).toBe(0);
    expect(wrapper.find('[data-test="experiment-occupancy-conflict"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="experiment-create-error"]').text()).toContain("重叠");

    await setField(wrapper, "experiment-range-start", "3000");
    await setField(wrapper, "experiment-range-end", "4000");
    await click(wrapper, "experiment-create-button");
    await flushPromises();
    expect(createCalls).toBe(1);
    expect(wrapper.find('[data-test="experiment-create-error"]').text()).toContain("冲突");
  });

  it("renders detail statistics, ramp dialog, lifecycle events and conclusion closure actions", async () => {
    const rampBodies: Array<Record<string, unknown>> = [];
    const activationUrls: string[] = [];
    const clusterStatusBodies: Array<Record<string, unknown>> = [];
    let reportRequests: string[] = [];
    let status = "running";
    const variants = [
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
        ruleset_version: "rp-main-v1",
        payload: {},
        algorithm_params: { pipeline: { profile: "alt", version: "pl-alt-v2" } },
        created_at: "2026-12-15T08:00:00.000Z",
      },
    ];
    const experiment = () => ({
      id: "exp-1",
      tenant_id: "tenant-1",
      project_id: "proj_demo_main",
      layer_id: "layer-1",
      name: "闭环实验",
      description: null,
      status,
      range_start: 0,
      range_end: 10000,
      unallocated: "control",
      assignment_unit: "user",
      targeting: {},
      trigger: { type: "always" },
      query_set: { queries: [{ query: "降噪耳机" }] },
      query_set_id: "qs-1",
      linked_cluster_ids: ["clu_1"],
      config_version: 1,
      guardrail_zero_result_max: 0.08,
      guardrail_p95_latency_max_ms: 500,
      guardrail_auto_pause: true,
      decision: null,
      created_by: "u1",
      started_at: "2026-12-15T08:00:00.000Z",
      concluded_at: null,
      created_at: "2026-12-15T08:00:00.000Z",
      updated_at: "2026-12-15T08:00:00.000Z",
      variants,
    });
    const report = (granularity: "day" | "hour") => ({
      experiment_id: "exp-1",
      name: "闭环实验",
      status,
      config_version: 1,
      variants: [
        { variant_key: "control", is_control: true, ruleset_version: null, exposures: 500, first_click_mrr: 0.5, rewrite_rate: 0.1, p95_latency_ms: 100 },
        { variant_key: "treatment", is_control: false, ruleset_version: "rp-main-v1", exposures: 500, first_click_mrr: 0.6, rewrite_rate: 0.2, p95_latency_ms: 120 },
      ],
      ctr: {
        metric: "ctr",
        control_variant_key: "control",
        variants: [
          { variant_key: "control", is_control: true, exposures: 500, count: 50, clicks: 50, rate: 0.1, control_rate: 0.1, absolute_lift: 0, relative_lift: 0, z: null, p_value: null, significant: false, direction: "control", significance: "control" },
          { variant_key: "treatment", is_control: false, exposures: 500, count: 75, clicks: 75, rate: 0.15, control_rate: 0.1, absolute_lift: 0.05, relative_lift: 0.5, absolute_lift_ci_low: 0.014, absolute_lift_ci_high: 0.086, relative_lift_ci_low: 0.14, relative_lift_ci_high: 0.86, z: 2.4, p_value: 0.016, significant: true, direction: "up", significance: "significant_positive" },
        ],
      },
      conversion_rate: {
        metric: "conversion_rate",
        control_variant_key: "control",
        variants: [
          { variant_key: "control", is_control: true, exposures: 500, count: 10, conversions: 10, rate: 0.02, control_rate: 0.02, absolute_lift: 0, relative_lift: 0, z: null, p_value: null, significant: false, direction: "control", significance: "control" },
          { variant_key: "treatment", is_control: false, exposures: 500, count: 15, conversions: 15, rate: 0.03, control_rate: 0.02, absolute_lift: 0.01, relative_lift: 0.5, z: 1.2, p_value: 0.23, significant: false, direction: "up", significance: "not_significant" },
        ],
      },
      guardrail_zero_result: null,
      guardrails: {
        zero_result: null,
        p95_latency: null,
        ctr_drop: null,
        error_rate: null,
        auto_pause_on_critical: true,
        breached: false,
        breaching_variants: [],
        breached_types: [],
      },
      summary: {
        exposures: 1000,
        clicks: 125,
        conversions: 25,
        ctr: 0.125,
        conversion_rate: 0.025,
        first_click_mrr: 0.777,
        rewrite_rate: 0.333,
        p95_latency_ms: 120,
        error_rate: 0,
      },
      sample_size: {
        primary_metric: "ctr",
        alpha: 0.05,
        power: 0.8,
        mde_rel: 0.05,
        source: "planner",
        baseline_rate: 0.1,
        required_per_arm: 500,
        required_total: 1000,
        current_per_arm: { control: 500, treatment: 500 },
        current_total: 1000,
        remaining_total: 0,
        progress: 1,
        min_sample_per_arm: 20,
      },
      segment_breakdown: [
        { variant_key: "control", query_bucket: "head", exposures: 100, clicks: 10, conversions: 2, ctr: 0.1, first_click_mrr: 0.5, rewrite_rate: 0.1, p95_latency_ms: 100 },
        { variant_key: "treatment", query_bucket: "head", exposures: 100, clicks: 20, conversions: 4, ctr: 0.2, first_click_mrr: 0.6, rewrite_rate: 0.2, p95_latency_ms: 120 },
      ],
      segments: [],
      daily_series: [
        {
          date: "2026-12-15",
          variants: [
            { variant_key: "control", is_control: true, exposures: 500, clicks: 50, conversions: 10, zero_results: 1, ctr: 0.1, cvr: 0.02, zero_result_rate: 0.002 },
            { variant_key: "treatment", is_control: false, exposures: 500, clicks: 75, conversions: 15, zero_results: 2, ctr: 0.15, cvr: 0.03, zero_result_rate: 0.004 },
          ],
        },
      ],
      trend_series: {
        granularity,
        points: [
          {
            bucket_start: granularity === "hour" ? "2026-12-15T10:00:00.000Z" : "2026-12-15T00:00:00.000Z",
            variant_key: "control",
            is_control: true,
            exposures: 500,
            clicks: 50,
            conversions: 10,
            zero_results: 1,
            errors: 0,
            ctr: 0.1,
            cvr: 0.02,
            zero_result_rate: 0.002,
            error_rate: 0,
          },
          {
            bucket_start: granularity === "hour" ? "2026-12-15T10:00:00.000Z" : "2026-12-15T00:00:00.000Z",
            variant_key: "treatment",
            is_control: false,
            exposures: 500,
            clicks: 75,
            conversions: 15,
            zero_results: 2,
            errors: 0,
            ctr: 0.15,
            cvr: 0.03,
            zero_result_rate: 0.004,
            error_rate: 0,
          },
        ],
      },
      srm: { chi2: 0.1, p_value: 0.7, breached: false },
      alerts: [],
      suggested_conclusion: { type: "rollout", variant_key: "treatment", reason: "CTR 显著提升" },
      computed_at: "2026-12-16T08:00:00.000Z",
    });

    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/experiments/experiments/exp-1" && method === "GET") {
        return { body: experiment() };
      }
      if (url.startsWith("/api/experiments/experiments/exp-1/report") && method === "GET") {
        reportRequests.push(url);
        const granularity = url.includes("granularity=hour") ? "hour" : "day";
        return { body: report(granularity) };
      }
      if (url === "/api/experiments/experiments/exp-1/alerts" && method === "GET") {
        return { body: { items: [] } };
      }
      if (url.startsWith("/api/experiments/layers") && method === "GET") {
        return { body: { items: [layerFixture] } };
      }
      if (
        (url === "/api/rules/pipeline/profiles" ||
          url.startsWith("/api/rules/pipeline/profiles?")) &&
        method === "GET"
      ) {
        return {
          body: {
            items: [
              {
                id: "prof_alt",
                tenant_id: "tenant-1",
                project_id: "proj_demo_main",
                slug: "alt",
                name: "Alt 对比管线",
                description: null,
                active_version: "pl-alt-v2",
                draft_version: null,
                is_default: false,
                created_at: "2026-12-15T08:00:00.000Z",
                updated_at: "2026-12-15T08:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url === "/api/experiments/experiments/exp-1/lifecycle-events" && method === "GET") {
        return {
          body: {
            items: [
              {
                id: "ev1",
                tenant_id: "tenant-1",
                project_id: "proj_demo_main",
                experiment_id: "exp-1",
                event_type: "ramped",
                actor_type: "user",
                actor_id: "u1",
                reason: "扩大流量",
                from_status: "running",
                to_status: "running",
                range_start: 0,
                range_end: 5000,
                payload: {},
                created_at: "2026-12-16T07:00:00.000Z",
              },
            ],
          },
        };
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
      if (url === "/api/experiments/experiments/exp-1/ramp" && method === "POST" && init.body) {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        rampBodies.push(body);
        return {
          body: {
            experiment: { ...experiment(), range_end: 5000 },
            lifecycle_event: {
              id: "ev2",
              tenant_id: "tenant-1",
              project_id: "proj_demo_main",
              experiment_id: "exp-1",
              event_type: "ramped",
              actor_type: "user",
              actor_id: "u1",
              reason: body.reason,
              from_status: "running",
              to_status: "running",
              range_start: 0,
              range_end: 5000,
              payload: {},
              created_at: "2026-12-16T08:00:00.000Z",
            },
            event_published: true,
          },
        };
      }
      if (url.startsWith("/api/cases/clusters/clu_1") && method === "GET") {
        return {
          body: {
            cluster_id: "clu_1",
            title: "降噪场景缺失",
            status: "fixing",
            project_id: "proj_demo_main",
          },
        };
      }
      if (url.startsWith("/api/cases/clusters") && method === "GET") {
        return {
          body: {
            items: [
              {
                cluster_id: "clu_1",
                title: "降噪场景缺失",
                status: "fixing",
                project_id: "proj_demo_main",
              },
            ],
          },
        };
      }
      if (url === "/api/cases/clusters/clu_1/status" && method === "POST" && init.body) {
        clusterStatusBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return {
          body: {
            cluster_id: "clu_1",
            title: "降噪场景缺失",
            status: "verified",
            project_id: "proj_demo_main",
          },
        };
      }
      if (url === "/api/experiments/experiments/exp-1/conclusions" && method === "POST" && init.body) {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          status: 201,
          body: {
            conclusion: {
              id: "expc-1",
              tenant_id: "tenant-1",
              experiment_id: "exp-1",
              decision: body.decision,
              variant_key: body.variant_key,
              ruleset_version: "rp-main-v1",
              reason: body.reason,
              human_confirmed: true,
              decided_by: "u1",
              evidence: body.evidence ?? {},
              created_at: "2026-12-16T10:00:00.000Z",
            },
            event_published: true,
            closure: {
              variant_key: "treatment",
              ruleset_version: "rp-main-v1",
              pipeline_version: "pl-alt-v2",
              cluster_ids: ["clu_1"],
              activate_winner: true,
            },
          },
        };
      }
      if (url === "/api/rules/releases/rp-main-v1" && method === "GET") {
        return { body: { ruleset_version: "rp-main-v1", status: "published_experiment" } };
      }
      if (url.startsWith("/api/rules/pipeline/releases") && method === "GET") {
        return {
          body: {
            items: [
              {
                pipeline_version: "pl-alt-v2",
                slug: "alt",
                status: "published_experiment",
              },
            ],
          },
        };
      }
      if (url === "/api/rules/releases/rp-main-v1/activate" && method === "POST") {
        activationUrls.push(url);
        return { body: { release: { ruleset_version: "rp-main-v1", status: "active" } } };
      }
      if (url === "/api/rules/pipeline/versions/pl-alt-v2/activate" && method === "POST") {
        activationUrls.push(url);
        return {
          body: {
            profile: { id: "prof_alt", slug: "alt", active_version: "pl-alt-v2" },
            version: { pipeline_version: "pl-alt-v2", status: "active" },
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/exp-1");
    await flushPromises();

    // Standard ElTabs with 4 panes, defaulting to report tab.
    const tabs = wrapper.find('[data-test="experiment-detail-tabs"]');
    expect(tabs.exists()).toBe(true);
    expect(tabs.classes()).toContain("el-tabs");
    expect(wrapper.find('[data-test="experiment-tab-report"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="experiment-tab-config"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="experiment-tab-alerts"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="experiment-tab-interpret"]').exists()).toBe(true);

    // Switching to config updates ?tab=config and surfaces config + lifecycle events.
    await click(wrapper, "experiment-tab-config");
    await flushPromises();
    expect(ctx.router.currentRoute.value.query.tab).toBe("config");

    const configPanel = wrapper.find('[data-test="experiment-config-panel"]');
    expect(configPanel.exists()).toBe(true);
    expect(configPanel.find('[data-test="experiment-config-layer"]').text()).toContain(
      "默认实验层 (layer-1)",
    );
    expect(configPanel.find('[data-test="experiment-config-traffic"]').text()).toContain(
      "0-10000 · 100%",
    );
    expect(configPanel.text()).toContain("归入对照组");
    expect(configPanel.text()).toContain("qs-1");
    expect(configPanel.text()).toContain("clu_1");
    expect(
      configPanel.find('[data-test="experiment-config-guardrail-zero_result"]').text(),
    ).toContain("8.00%");
    expect(
      configPanel.find('[data-test="experiment-config-guardrail-p95_latency"]').text(),
    ).toContain("500 ms");
    expect(
      configPanel.find('[data-test="experiment-config-guardrail-auto_pause"]').text(),
    ).toContain("开启");
    const controlConfigPipeline = configPanel.find(
      '[data-test="experiment-config-variant-pipeline-control"]',
    );
    expect(controlConfigPipeline.text()).toContain("复用线上管线");
    const treatmentConfigPipeline = configPanel.find(
      '[data-test="experiment-config-variant-pipeline-treatment"]',
    );
    expect(treatmentConfigPipeline.text()).toContain("alt::pl-alt-v2");
    expect(treatmentConfigPipeline.text()).toContain("Alt 对比管线");
    expect(treatmentConfigPipeline.find("a").attributes("href")).toBe(
      "/rules/pipelines/prof_alt",
    );
    expect(
      configPanel.find('[data-test="experiment-config-raw"]').attributes("open"),
    ).toBeUndefined();

    const kpiGrid = wrapper.find('[data-test="experiment-kpi-grid"]');
    expect(kpiGrid.exists()).toBe(true);
    expect(kpiGrid.classes()).toContain("sl-grid");
    expect(kpiGrid.classes()).not.toContain("sl-form-grid");
    expect(kpiGrid.find('[data-test="experiment-kpi-guardrail"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="experiment-kpi-mrr"]').text()).toContain("0.777");
    expect(wrapper.find('[data-test="experiment-variant-pipeline-treatment"]').text()).toContain(
      "alt::pl-alt-v2",
    );
    expect(wrapper.find('[data-test="experiment-kpi-rewrite-rate"]').text()).toContain("33.30%");
    expect(wrapper.find('[data-test="experiment-kpi-p95-latency"]').text()).toContain("120.0");
    expect(wrapper.find('[data-test="experiment-sample-progress"]').text()).toContain("100%");
    expect(wrapper.find('[data-test="experiment-ctr-ci-treatment"]').text()).toContain("+14.00%");
    expect(wrapper.find('[data-test="experiment-segment-table"]').text()).toContain("+100.00%");
    expect(wrapper.find('[data-test="experiment-lifecycle-events"]').text()).toContain("扩大流量");

    await click(wrapper, "experiment-trend-granularity-hour");
    await flushPromises();
    expect(reportRequests.some((url) => url.includes("granularity=hour"))).toBe(true);

    await click(wrapper, "experiment-ramp");
    await flushPromises();
    await click(wrapper, "ramp-preset-50");
    await setField(wrapper, "ramp-reason", "扩大流量");
    await click(wrapper, "ramp-confirm");
    await flushPromises();
    expect(rampBodies).toEqual([{ traffic_pct: 50, reason: "扩大流量" }]);

    await click(wrapper, "experiment-conclusion-open");
    await flushPromises();
    expect(wrapper.find('[data-test="conclusion-variant-versions"]').text()).toContain(
      "pl-alt-v2",
    );
    await setField(wrapper, "conclusion-reason", "胜出");
    await click(wrapper, "conclusion-submit");
    await flushPromises();

    const closurePanel = wrapper.find('[data-test="experiment-closure-panel"]');
    expect(closurePanel.exists()).toBe(true);
    expect(closurePanel.text()).toContain("rp-main-v1");
    expect(closurePanel.text()).toContain("pl-alt-v2");
    await click(wrapper, "closure-activate-ruleset");
    await flushPromises();
    await click(wrapper, "closure-activate-pipeline");
    await flushPromises();
    expect(activationUrls).toEqual([
      "/api/rules/releases/rp-main-v1/activate",
      "/api/rules/pipeline/versions/pl-alt-v2/activate",
    ]);
    await click(wrapper, "closure-advance-clusters");
    await flushPromises();
    expect(clusterStatusBodies).toEqual([{ status: "verified" }]);
  });

  it("shows list summaries with formatted traffic, versions, days, lift and guardrail health", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/experiments/layers") && method === "GET") {
        return { body: { items: [layerFixture] } };
      }
      if (url.startsWith("/api/experiments/experiments") && method === "GET") {
        return {
          body: {
            items: [
              {
                id: "exp-1",
                tenant_id: "tenant-1",
                layer_id: "layer-1",
                name: "列表实验",
                status: "running",
                range_start: 0,
                range_end: 5000,
                decision: null,
                created_at: "2026-12-15T08:00:00.000Z",
                variants: [
                  { variant_key: "treatment", ruleset_version: "rp-main-v1", algorithm_params: { pipeline: { version: "pl-alt-v2" } } },
                ],
              },
            ],
          },
        };
      }
      if (url.startsWith("/api/experiments/summaries") && method === "GET") {
        return {
          body: {
            items: [
              {
                experiment_id: "exp-1",
                project_id: "proj_demo_main",
                layer_id: "layer-1",
                status: "running",
                started_at: "2026-12-15T08:00:00.000Z",
                concluded_at: null,
                running_days: 3,
                bound_policy_versions: {
                  ruleset_versions: ["rp-main-v1"],
                  pipeline_versions: ["pl-alt-v2"],
                },
                primary_metric: "ctr",
                lift_preview: {
                  metric: "ctr",
                  variant_key: "treatment",
                  control_variant_key: "control",
                  relative_lift: 0.5,
                  absolute_lift: 0.05,
                  p_value: 0.01,
                  significance: "significant_positive",
                  direction: "up",
                  exposures: 500,
                },
                guardrail_health: "critical",
                guardrail_breaches: ["p95_latency"],
                open_alert_count: 1,
                highest_open_alert_severity: "critical",
                thresholds: {
                  zero_result_max: 0.08,
                  p95_latency_max_ms: 500,
                  ctr_drop_max_rel: null,
                  error_rate_max: null,
                  auto_pause: true,
                },
              },
            ],
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/list");
    await flushPromises();
    const text = wrapper.text();
    expect(text).toContain("50% (0-5000)");
    expect(text).toContain("默认实验层 · 50% (0-5000)");
    expect(text).toContain("rp-main-v1");
    expect(text).toContain("pl-alt-v2");
    expect(text).toContain("3 天");
    expect(text).toContain("12-15 创建");
    expect(text).toContain("+50.00%");
    expect(text).toContain("显著正向");
    expect(text).toContain("严重");
    const headers = wrapper.find('[data-test="experiments-list-table"]').findAll("thead th");
    expect(headers).toHaveLength(8);
    expect(headers[1].text()).toBe("状态与护栏");
    expect(headers[2].text()).toBe("流量分配");
    expect(headers[4].text()).toBe("运行时长");
    const statusCell = wrapper.find('[data-test="data-row-exp-1"] td:nth-child(2)');
    expect(statusCell.text()).toContain("运行中");
    expect(statusCell.text()).toContain("严重");
    expect(wrapper.find('[data-test="experiments-layer-filter"]').exists()).toBe(true);
  });

  it("filters guardrail alerts, acknowledges them and pauses linked experiments from a centered dialog", async () => {
    const alertRequests: string[] = [];
    const patchBodies: Array<Record<string, unknown>> = [];
    const pauseBodies: Array<Record<string, unknown>> = [];
    let alertStatus = "open";
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/experiments/experiments") && method === "GET") {
        return {
          body: {
            items: [
              {
                id: "exp-1",
                tenant_id: "tenant-1",
                layer_id: "layer-1",
                name: "护栏实验",
                status: "running",
                range_start: 0,
                range_end: 1000,
                created_at: "2026-12-15T08:00:00.000Z",
                variants: [],
              },
            ],
          },
        };
      }
      if (url.startsWith("/api/experiments/alerts") && method === "GET") {
        alertRequests.push(url);
        return {
          body: {
            items: [
              {
                id: "alert-1",
                tenant_id: "tenant-1",
                experiment_id: "exp-1",
                alert_type: "p95_latency_guardrail",
                severity: "critical",
                variant_key: "treatment",
                message: "P95 latency exceeded",
                details: {},
                suggested_conclusion: "rollback",
                status: alertStatus,
                created_at: "2026-12-16T07:00:00.000Z",
                updated_at: "2026-12-16T07:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url === "/api/experiments/alerts/alert-1" && method === "PATCH" && init.body) {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        patchBodies.push(body);
        alertStatus = String(body.status);
        return {
          body: {
            alert: {
              id: "alert-1",
              tenant_id: "tenant-1",
              experiment_id: "exp-1",
              alert_type: "p95_latency_guardrail",
              severity: "critical",
              variant_key: "treatment",
              message: "P95 latency exceeded",
              details: {},
              suggested_conclusion: "rollback",
              status: alertStatus,
              created_at: "2026-12-16T07:00:00.000Z",
              updated_at: "2026-12-16T07:00:00.000Z",
            },
            event_published: true,
          },
        };
      }
      if (url === "/api/experiments/alerts/alert-1/pause-experiment" && method === "POST" && init.body) {
        pauseBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        alertStatus = "acknowledged";
        return {
          body: {
            alert: {
              id: "alert-1",
              tenant_id: "tenant-1",
              experiment_id: "exp-1",
              alert_type: "p95_latency_guardrail",
              severity: "critical",
              variant_key: "treatment",
              message: "P95 latency exceeded",
              details: {},
              suggested_conclusion: "rollback",
              status: "acknowledged",
              created_at: "2026-12-16T07:00:00.000Z",
              updated_at: "2026-12-16T07:00:00.000Z",
            },
            experiment: {
              id: "exp-1",
              tenant_id: "tenant-1",
              layer_id: "layer-1",
              name: "护栏实验",
              status: "paused",
              range_start: 0,
              range_end: 1000,
              created_at: "2026-12-15T08:00:00.000Z",
              variants: [],
            },
            paused: true,
            event_published: true,
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/guardrails");
    await flushPromises();
    expect(wrapper.text()).toContain("P95 延迟护栏告警");
    expect(wrapper.text()).toContain("p95_latency_guardrail");
    expect(wrapper.text()).toContain("critical");

    await setField(wrapper, "guardrails-status-filter", "open");
    await setField(wrapper, "guardrails-severity-filter", "critical");
    await flushPromises();
    expect(alertRequests.some((url) => url.includes("status=open") && url.includes("severity=critical"))).toBe(true);

    await click(wrapper, "guardrail-ack-alert-1");
    await flushPromises();
    expect(patchBodies).toEqual([{ status: "acknowledged" }]);

    expect(wrapper.find('[data-test="guardrail-more-alert-1"]').exists()).toBe(false);
    await click(wrapper, "guardrail-pause-alert-1");
    await flushPromises();
    expect(wrapper.find('[data-test="guardrail-pause-dialog"]').exists()).toBe(true);
    await setField(wrapper, "guardrail-pause-reason", "延迟严重越界");
    await click(wrapper, "guardrail-pause-confirm");
    await flushPromises();
    expect(pauseBodies).toEqual([{ reason: "延迟严重越界" }]);
  });
});
