import { flushPromises, DOMWrapper, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createTestApp,
  defaultMockHandler,
  installFetchMock,
  mountAt,
  type MockRoute,
} from "./test/helpers";

const mountedWrappers: VueWrapper[] = [];

async function mountPage(
  ctx: Parameters<typeof mountAt>[0],
  path: string,
): Promise<VueWrapper> {
  const wrapper = await mountAt(ctx, path);
  mountedWrappers.push(wrapper);
  return wrapper;
}

afterEach(() => {
  for (const wrapper of mountedWrappers.splice(0)) {
    try {
      wrapper.unmount();
    } catch {
      // already unmounted by the test
    }
  }
  activeWrapper = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

const projectItem = {
  id: "proj-1",
  tenant_id: "tenant-1",
  slug: "main-search",
  name: "主搜",
  status: "active",
  is_default: true,
};

const projectConfig = {
  id: "proj-1",
  tenant_id: "tenant-1",
  name: "主搜",
  grading_levels: 4,
  fingerprint_fields: ["title", "category", "price"],
  qc_ratio: 0.2,
  qc_config: {
    kappa_threshold: 0.6,
    require_exam: false,
    exam_size: 10,
    exam_pass_score: 0.8,
    golden_mix_ratio: 0.05,
    breaker_consecutive_wrong: 2,
    breaker_window_size: 20,
    breaker_min_accuracy: 0.7,
    breaker_action: "suspend",
  },
  symptom_tags_config: { enabled: true, require_below_grade: 2, tags: [] },
  scoring_guidelines: "标题一致给 3 分",
  llm_prompt: "Judge prompt",
  prompt_version: "prm-abcdef123456",
  locked_prompt: null,
  created_at: "2026-12-15T08:00:00.000Z",
  updated_at: "2026-12-15T08:00:00.000Z",
};

let activeWrapper: VueWrapper | null = null;

function field(testId: string): DOMWrapper<Element> {
  const found = activeWrapper?.find(`[data-test="${testId}"]`);
  if (found?.exists()) {
    if (["INPUT", "TEXTAREA", "SELECT"].includes(found.element.tagName)) return found;
    const inner = found.find("input, textarea, select");
    if (inner.exists()) return inner;
    return found;
  }
  const el = document.body.querySelector(`[data-test="${testId}"]`);
  expect(el, `missing field ${testId}`).not.toBeNull();
  const wrapped = new DOMWrapper(el as Element);
  if (["INPUT", "TEXTAREA", "SELECT"].includes((el as Element).tagName)) return wrapped;
  const inner = wrapped.find("input, textarea, select");
  return inner.exists() ? inner : wrapped;
}

async function setBodyField(testId: string, value: string | boolean) {
  await field(testId).setValue(value);
}

async function clickBody(testId: string) {
  const found = activeWrapper?.find(`[data-test="${testId}"]`);
  if (found?.exists()) {
    await found.trigger("click");
    await flushPromises();
    return;
  }
  const el = document.body.querySelector(`[data-test="${testId}"]`) as HTMLElement | null;
  expect(el, `missing clickable ${testId}`).not.toBeNull();
  el!.click();
  await flushPromises();
}

function bodyText(): string {
  return `${activeWrapper?.text() ?? ""} ${document.body.textContent ?? ""}`;
}

function telemetryPreviewBody(known = true) {
  return {
    project_id: "proj-1",
    window: {
      from: "2026-12-17T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      granularity: "day",
      env: "production",
      source: null,
      days: 7,
    },
    filter: {
      preset: "top_pv",
      limit: 100,
      min_pv: 1,
      min_zero_result_rate: null,
      max_ctr: null,
      cluster_id: null,
    },
    known,
    items: known
      ? [
          {
            query: "降噪耳机",
            query_hash: "h1",
            category: null,
            daily_pv: 120,
            window_pv: 840,
            zero_result_count: 84,
            zero_result_rate: 0.1,
            clicks: 168,
            conversions: 17,
            ctr: 0.2,
            cvr: 0.02,
            known: true,
            source: "embedded",
            provenance: { sources: ["embedded"], updated_at: "2026-12-23T10:00:00.000Z" },
          },
        ]
      : [],
    total_known: known ? 1 : 0,
    unknown_count: 0,
    provenance: {
      sources: known ? ["embedded"] : [],
      updated_at: known ? "2026-12-23T10:00:00.000Z" : null,
    },
    cluster: null,
    generated_at: "2026-12-24T09:00:00.000Z",
  };
}

const savedQuerySet = {
  id: "qset_tel_1",
  project_id: "proj-1",
  name: "Top 热门词 · 近 7 天",
  slug: "top-7d",
  kind: "head",
  version: 1,
  method: "telemetry",
  spec: { source: "telemetry", preset: "top_pv" },
  description: null,
  item_count: 1,
  created_at: "2026-12-24T09:00:00.000Z",
  updated_at: "2026-12-24T09:00:00.000Z",
};

describe("eval streamlined workflow UI", () => {
  it("generates a Telemetry Query Set from EvalQuerySetsPage with provenance and explicit no-data", async () => {
    const previewBodies: Array<Record<string, unknown>> = [];
    const createBodies: Array<Record<string, unknown>> = [];
    let returnsKnown = true;
    let listCalls = 0;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectItem] } };
      if (url.startsWith("/api/platform/query-sets") && method === "GET") {
        listCalls += 1;
        return { body: { items: listCalls > 1 ? [savedQuerySet] : [] } };
      }
      if (url.startsWith("/api/cases/clusters")) return { body: { items: [] } };
      if (url === "/api/eval/projects/proj-1/query-sets/telemetry/preview" && init.body) {
        previewBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return { body: telemetryPreviewBody(returnsKnown) };
      }
      if (url === "/api/eval/projects/proj-1/query-sets/telemetry" && init.body) {
        createBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return {
          body: {
            item: savedQuerySet,
            items: [
              { id: "qsi_1", query_set_id: "qset_tel_1", query: "降噪耳机", query_hash: "h1", category: null, daily_pv: 120, tags: ["telemetry", "top_pv"] },
            ],
            summary: telemetryPreviewBody(true),
          },
          status: 201,
        };
      }
      if (url === "/api/platform/query-sets/qset_tel_1") {
        return {
          body: {
            item: savedQuerySet,
            items: [
              { id: "qsi_1", query_set_id: "qset_tel_1", query: "降噪耳机", query_hash: "h1", category: null, daily_pv: 120, tags: ["telemetry", "top_pv"] },
            ],
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountPage(ctx, "/eval/query-sets");
    activeWrapper = wrapper;
    await flushPromises();

    await wrapper.find('[data-test="open-telemetry-query-set"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="telemetry-query-set-dialog"]').exists()).toBe(true);

    // Known data preview.
    await clickBody("telemetry-query-set-preview");
    expect(previewBodies).toHaveLength(1);
    expect(previewBodies[0]).toMatchObject({ preset: "top_pv", granularity: "day", limit: 100 });
    expect(bodyText()).toContain("降噪耳机");
    expect(bodyText()).toContain("embedded");
    expect(bodyText()).toContain("指标来源");
    expect((wrapper.find('[data-test="telemetry-query-set-save"]').element as HTMLButtonElement).disabled).toBe(false);

    await setBodyField("telemetry-query-set-name", "Top 热门词 · 近 7 天");
    await clickBody("telemetry-query-set-save");
    expect(createBodies).toHaveLength(1);
    expect(createBodies[0]).toMatchObject({ name: "Top 热门词 · 近 7 天", preset: "top_pv" });
    expect(listCalls).toBeGreaterThanOrEqual(2);
    expect(wrapper.text()).toContain("降噪耳机");

    // No-data is explicit and saving is disabled.
    returnsKnown = false;
    await wrapper.find('[data-test="open-telemetry-query-set"]').trigger("click");
    await flushPromises();
    await clickBody("telemetry-query-set-preview");
    expect(wrapper.find('[data-test="telemetry-query-set-no-data"]').exists()).toBe(true);
    expect((wrapper.find('[data-test="telemetry-query-set-save"]').element as HTMLButtonElement).disabled).toBe(true);
  });

  it("uses a 3-step wizard with enriched mode cards, telemetry entry and connector comparison target", async () => {
    let roundBody: Record<string, unknown> | null = null;
    let preannotateCalled = false;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectItem] } };
      if (url === "/api/platform/query-sets" || url.startsWith("/api/platform/query-sets?")) {
        return { body: { items: [savedQuerySet] } };
      }
      if (url === "/api/platform/llm-providers") return { body: { items: [] } };
      if (url.startsWith("/api/rules/eligible-options")) {
        return {
          body: {
            pipelines: [
              {
                profile_id: "pl_1",
                slug: "rerank",
                name: "重排管线",
                version: "pl-rerank-v1",
                status: "active",
                is_system_preset: false,
                tunables_by_stage: {},
              },
            ],
            rulesets: [
              {
                ruleset_id: "rs_1",
                ruleset_slug: "main",
                ruleset_name: "主站规则",
                ruleset_version: "rp-main-v1",
                status: "active",
              },
            ],
          },
        };
      }
      if (url === "/api/platform/query-sets/qset_tel_1") {
        return {
          body: {
            item: savedQuerySet,
            items: [
              { id: "qsi_1", query_set_id: "qset_tel_1", query: "降噪耳机", query_hash: "h1", category: null, daily_pv: 120, tags: [] },
            ],
          },
        };
      }
      if (url.startsWith("/api/cases/clusters")) return { body: { items: [] } };
      if (url === "/api/eval/projects/proj-1/query-sets/telemetry/preview") {
        return { body: telemetryPreviewBody(true) };
      }
      if (url === "/api/eval/projects/proj-1/query-sets/telemetry") {
        return {
          body: {
            item: savedQuerySet,
            items: [
              { id: "qsi_1", query_set_id: "qset_tel_1", query: "降噪耳机", query_hash: "h1", category: null, daily_pv: 120, tags: [] },
            ],
            summary: telemetryPreviewBody(true),
          },
          status: 201,
        };
      }
      if (url === "/api/eval/projects/proj-1/rounds" && method === "POST" && init.body) {
        roundBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          body: {
            round: {
              id: "evr_new",
              tenant_id: "tenant-1",
              project_id: "proj-1",
              name: "对比评测",
              status: "draft",
              mode: "llm_cascade",
              config: "{}",
              source_mode: "connector",
              created_at: "2026-12-24T09:00:00.000Z",
              completed_at: null,
            },
            queries: [],
            judgments: [],
            comparison: { target: { type: "ruleset", ruleset_version: "rp-main-v1" }, baseline_round_id: "evr_base" },
          },
          status: 201,
        };
      }
      if (url === "/api/eval/rounds/evr_new/preannotate" && method === "POST") {
        preannotateCalled = true;
        return {
          body: {
            round_id: "evr_new",
            annotated: 1,
            source: "llm",
            llm_config_id: null,
            model: "mock",
            total: 1,
            llm_annotated: 1,
            judged: 1,
            remaining: 0,
            progress: 1,
            baseline_round_id: "evr_base",
            baseline_annotated: 1,
          },
        };
      }
      if (url === "/api/eval/rounds/evr_new") {
        return {
          body: {
            round: {
              id: "evr_new",
              tenant_id: "tenant-1",
              project_id: "proj-1",
              name: "对比评测",
              status: "rating",
              mode: "llm_cascade",
              config: "{}",
              created_at: "2026-12-24T09:00:00.000Z",
              completed_at: null,
            },
            queries: [],
            judgments: [],
          },
        };
      }
      if (url === "/api/eval/projects/proj-1/rounds" && method === "GET") {
        return { body: { items: [] } };
      }
      if (url === "/api/eval/projects/proj-1/config") return { body: projectConfig };
      if (url.startsWith("/api/eval/rounds/evr_new/low-score-queries")) {
        return { body: { total: 0, queries: [], next_cursor: null } };
      }
      if (url === "/api/eval/rounds/evr_new/ai-insights" && method === "POST") {
        return {
          body: {
            round_id: "evr_new",
            summary: "暂无",
            degradation_patterns: [],
            recommended_actions: [],
            source: "heuristic",
            low_score_count: 0,
            metrics: null,
            model: "mock",
          },
        };
      }
      if (url === "/api/eval/rounds/evr_new/judgments") return { body: { items: [] } };
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountPage(ctx, "/eval/rounds");
    activeWrapper = wrapper;
    await flushPromises();
    await wrapper.find('[data-test="round-create"]').trigger("click");
    await flushPromises();

    expect(wrapper.findAll(".el-step")).toHaveLength(3);
    expect(wrapper.find('[data-test="wizard-telemetry-query-set"]').exists()).toBe(true);

    // Telemetry dialog inside wizard creates and selects the query set.
    await wrapper.find('[data-test="wizard-telemetry-query-set"]').trigger("click");
    await flushPromises();
    await clickBody("telemetry-query-set-preview");
    await setBodyField("telemetry-query-set-name", "Top 热门词 · 近 7 天");
    await clickBody("telemetry-query-set-save");
    await flushPromises();
    expect(wrapper.find('[data-test="wizard-qs-preview"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("降噪耳机");

    await setBodyField("wizard-name", "对比评测");
    // Step 1 now holds connector target selection, live config echo, and eval mode switch.
    expect(wrapper.find('[data-test="wizard-comparison-section"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="wizard-live-config"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="wizard-eval-mode"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="wizard-comparison-pipeline"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="wizard-comparison-joint-hint"]').exists()).toBe(false);

    // Switch to compare_baseline mode so baseline box appears and comparison_target is submitted.
    const evalModeGroup = wrapper.findComponent('[data-test="wizard-eval-mode"]');
    evalModeGroup.vm.$emit("update:modelValue", "compare_baseline");
    await flushPromises();
    expect(wrapper.find('[data-test="wizard-comparison-baseline"]').text()).toContain("primary");

    // Override only the ruleset version (single-variable comparison).
    const rulesetSelect = wrapper.findComponent('[data-test="wizard-comparison-ruleset"]');
    expect(rulesetSelect.exists()).toBe(true);
    rulesetSelect.vm.$emit("update:modelValue", "rp-main-v1");
    await flushPromises();

    await wrapper.find('[data-test="wizard-next"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="wizard-mode-cards"]').text()).toContain("AI 初判");
    expect(wrapper.find('[data-test="wizard-mode-scenario-llm_cascade"]').text()).toContain("日常回归");
    expect(wrapper.find('[data-test="wizard-mode-participation-human"]').text()).toContain("人工 100%");
    expect(wrapper.find('[data-test="wizard-mode-cost-human"]').text()).toContain("人工成本高");
    expect(wrapper.find('[data-test="wizard-mode-time-human"]').text()).toContain("耗时慢");
    // Target selection is no longer duplicated in Step 2.
    expect(wrapper.find('[data-test="wizard-comparison-section"]').exists()).toBe(false);

    await wrapper.find('[data-test="wizard-next"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="wizard-review"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="wizard-review-comparison"]').text()).toContain("rp-main-v1");
    expect(wrapper.find('[data-test="wizard-preannotate"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain("llm_cascade");

    await wrapper.find('[data-test="wizard-submit"]').trigger("click");
    await flushPromises();
    expect(roundBody).toMatchObject({
      name: "对比评测",
      mode: "llm_cascade",
      source_mode: "connector",
      query_set_id: "qset_tel_1",
      comparison_target: {
        type: "ruleset",
        ruleset_id: "rs_1",
        ruleset_version: "rp-main-v1",
      },
    });
    expect(preannotateCalled).toBe(true);
  });

  it("drives round detail with a state stepper, single primary action and preserved more-actions selectors", async () => {
    let preannotateCalled = false;
    let detailStatus = "draft";
    let detailJudgments: Array<Record<string, unknown>> = [];
    const baseRound = () => ({
      id: "evr-1",
      tenant_id: "tenant-1",
      project_id: "proj-1",
      name: "状态驱动轮次",
      status: detailStatus,
      mode: "llm_cascade",
      config: "{}",
      created_at: "2026-12-15T09:00:00.000Z",
      completed_at: null,
    });
    const detailBody = () => ({
      round: baseRound(),
      queries: [
        {
          id: "q1",
          tenant_id: "tenant-1",
          project_id: "proj-1",
          text: "蓝牙耳机",
          query_hash: "h1",
          category: "数码",
          daily_pv: 100,
          created_at: "2026-12-15T09:00:00.000Z",
          items: [
            {
              id: "i1",
              tenant_id: "tenant-1",
              round_id: "evr-1",
              query_id: "q1",
              item_id: "sku1",
              title: "蓝牙耳机 Pro",
              category: "数码",
              image_url: null,
              price: "199",
              attrs: null,
              rank: 1,
              fingerprint: "fp1",
              created_at: "2026-12-15T09:00:00.000Z",
            },
          ],
        },
      ],
      judgments: detailJudgments,
    });
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectItem] } };
      if (url === "/api/eval/rounds/evr-1" && method === "GET") return { body: detailBody() };
      if (url.startsWith("/api/eval/rounds/evr-1/low-score-queries")) {
        return { body: { total: 0, queries: [], next_cursor: null } };
      }
      if (url === "/api/eval/rounds/evr-1/ai-insights" && method === "POST") {
        return {
          body: {
            round_id: "evr-1",
            summary: "暂无",
            degradation_patterns: [],
            recommended_actions: [],
            source: "heuristic",
            low_score_count: 0,
            metrics: null,
            model: "mock",
          },
        };
      }
      if (url === "/api/eval/rounds/evr-1/preannotate" && method === "POST") {
        preannotateCalled = true;
        detailStatus = "rating";
        detailJudgments = [
          {
            id: "j1",
            tenant_id: "tenant-1",
            round_id: "evr-1",
            query_id: "q1",
            item_row_id: "i1",
            source: "llm",
            grade: 2,
            reason: "ok",
            confidence: 0.9,
            symptom_tags: [],
            annotator_id: null,
            llm_config_id: null,
            created_at: "2026-12-15T09:10:00.000Z",
          },
        ];
        return {
          body: {
            round_id: "evr-1",
            annotated: 1,
            source: "llm",
            llm_config_id: null,
            model: "mock",
            progress: 1,
            baseline_round_id: "evr_base",
            baseline_annotated: 1,
          },
        };
      }
      if (url === "/api/eval/projects/proj-1/config") return { body: projectConfig };
      if (url === "/api/eval/projects/proj-1/rounds") return { body: { items: [] } };
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountPage(ctx, "/eval/rounds/evr-1");
    activeWrapper = wrapper;
    await flushPromises();

    expect(wrapper.find('[data-test="round-state-stepper"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="round-stage-draft"]').classes()).toContain("is-current");
    expect(wrapper.find('[data-test="round-primary-action"]').text()).toContain("运行 AI 预标注");
    expect(wrapper.find('[data-test="round-next-hint"]').text().length).toBeGreaterThan(0);
    // More actions menu keeps legacy selectors in the DOM.
    expect(wrapper.find('[data-test="round-preannotate"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="round-complete"]').exists()).toBe(true);
    await wrapper.find('[data-test="round-more-actions"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="round-more-actions"]').attributes("aria-expanded")).toBe("true");

    await wrapper.find('[data-test="round-primary-action"]').trigger("click");
    await flushPromises();
    expect(preannotateCalled).toBe(true);
    expect(wrapper.find('[data-test="round-stage-llm"]').classes()).toContain("is-current");
    expect(wrapper.find('[data-test="round-primary-action"]').text()).toContain("前往人工复核");
  });

  it("links calibration failure to prompt settings, locks a passing prompt and unlocks with centered dialog", async () => {
    let lockCalled = false;
    let patchBody: Record<string, unknown> | null = null;
    let unlockCalled = false;
    let currentConfig = { ...projectConfig };
    const failedRun = {
      id: "cal-fail",
      project_id: "proj-1",
      model: "judge-a",
      llm_config_id: null,
      status: "done",
      kappa: 0.2,
      ece: 0.4,
      accuracy: 0.4,
      confusion_matrix: [],
      items: [],
      passed: false,
      kappa_threshold: 0.6,
      sample_count: 2,
      metadata: {},
      prompt_version: "prm-fail000000",
      prompt_sha256: "fail",
      prompt_matches_current: false,
      created_at: "2026-12-15T09:00:00.000Z",
      completed_at: "2026-12-15T09:00:01.000Z",
    };
    const passedRun = {
      ...failedRun,
      id: "cal-pass",
      kappa: 0.85,
      passed: true,
      prompt_version: "prm-abcdef123456",
      prompt_sha256: "current",
      prompt_matches_current: true,
    };
    let calibrations = [failedRun];
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectItem] } };
      if (url === "/api/platform/llm-providers") return { body: { items: [] } };
      if (url === "/api/eval/projects/proj-1/config" && method === "GET") {
        return { body: currentConfig };
      }
      if (url === "/api/eval/projects/proj-1/config" && method === "PATCH" && init.body) {
        patchBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        currentConfig = {
          ...currentConfig,
          scoring_guidelines: String(patchBody.scoring_guidelines ?? ""),
          llm_prompt: String(patchBody.llm_prompt ?? ""),
          prompt_version: "prm-new000000000",
        };
        return { body: currentConfig };
      }
      if (url === "/api/eval/projects/proj-1/gold-labels") {
        return { body: { items: [] } };
      }
      if (url === "/api/eval/projects/proj-1/calibrations" && method === "GET") {
        return { body: { items: calibrations } };
      }
      if (url === "/api/eval/projects/proj-1/calibrations/cal-pass/lock" && method === "POST") {
        lockCalled = true;
        currentConfig = {
          ...currentConfig,
          locked_prompt: {
            calibration_run_id: "cal-pass",
            llm_config_id: null,
            model: "judge-a",
            prompt_version: "prm-abcdef123456",
            prompt_sha256: "current",
            kappa: 0.85,
            kappa_threshold: 0.6,
            locked_at: "2026-12-15T10:00:00.000Z",
          },
        };
        return { body: currentConfig };
      }
      if (url === "/api/eval/projects/proj-1/calibrations/lock" && method === "DELETE") {
        unlockCalled = true;
        currentConfig = { ...currentConfig, locked_prompt: null };
        return { body: currentConfig };
      }
      if (url === "/api/eval/projects/proj-1/rounds") return { body: { items: [] } };
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountPage(ctx, "/eval/calibration");
    activeWrapper = wrapper;
    await flushPromises();
    expect(wrapper.find('[data-test="calibration-top-tabs"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="standard-bank-status-strip"]').exists()).toBe(true);
    await wrapper.find("#tab-calibration").trigger("click");
    await flushPromises();
    const adjust = wrapper.find('[data-test="calibration-adjust-prompt"]');
    expect(adjust.exists()).toBe(true);
    const href = adjust.attributes("href") ?? "";
    expect(href).toContain("/eval/settings");
    expect(href).toContain("from=calibration");
    expect(href).toContain("calibration_run_id=cal-fail");
    expect(href).toContain("focus=prompt");

    // Passing run can lock prompt version with centered confirmation.
    calibrations = [passedRun];
    await wrapper.find('[data-test="run-calibration"]').exists();
    // Re-mount calibration with passed run to observe lock button.
    const ctx2 = createTestApp();
    const wrapper2 = await mountPage(ctx2, "/eval/calibration");
    activeWrapper = wrapper2;
    await flushPromises();
    await wrapper2.find("#tab-calibration").trigger("click");
    await flushPromises();
    expect(wrapper2.find('[data-test="calibration-lock-prompt"]').exists()).toBe(true);
    await wrapper2.find('[data-test="calibration-lock-prompt"]').trigger("click");
    await flushPromises();
    expect(wrapper2.find('[data-test="calibration-lock-dialog"]').exists()).toBe(true);
    await clickBody("calibration-lock-confirm");
    expect(lockCalled).toBe(true);
    expect(wrapper2.find('[data-test="calibration-lock-status"]').exists()).toBe(true);

    // Settings consumes calibration context, saves prompt and unlocks via dialog.
    const ctx3 = createTestApp();
    const wrapper3 = await mountPage(
      ctx3,
      "/eval/settings?from=calibration&calibration_run_id=cal-pass&focus=prompt",
    );
    activeWrapper = wrapper3;
    await flushPromises();
    expect(wrapper3.find('[data-test="eval-settings-calibration-context"]').text()).toContain("cal-pass");
    expect(wrapper3.find('[data-test="eval-settings-prompt-section"]').classes()).toContain("is-highlight");
    expect(wrapper3.find('[data-test="eval-settings-lock-status"]').exists()).toBe(true);
    expect(wrapper3.find('[data-test="eval-settings-lock-status"]').classes()).toContain(
      "sl-surface-muted",
    );
    expect(wrapper3.find('[data-test="eval-settings-lock-status"]').classes()).not.toContain(
      "sl-card",
    );
    await setBodyField("eval-settings-guidelines", "新的评分规范");
    await setBodyField("eval-settings-llm-prompt", "新的 Prompt");
    await wrapper3.find('[data-test="eval-settings-submit"]').trigger("click");
    await flushPromises();
    expect(patchBody).toMatchObject({
      scoring_guidelines: "新的评分规范",
      llm_prompt: "新的 Prompt",
    });
    await wrapper3.find('[data-test="eval-settings-unlock-prompt"]').trigger("click");
    await flushPromises();
    expect(wrapper3.find('[data-test="eval-settings-unlock-dialog"]').exists()).toBe(true);
    await clickBody("eval-settings-unlock-confirm");
    expect(unlockCalled).toBe(true);
    expect(wrapper3.find('[data-test="eval-settings-lock-status"]').text()).toContain("尚未锁定");
    wrapper.unmount();
    wrapper2.unmount();
    wrapper3.unmount();
    activeWrapper = null;
  });

  it("closes the gate loop: pass CTAs, failed regression SERP diff and push/sandbox actions", async () => {
    const passGate = {
      id: "gate-pass",
      gate_run_id: "gate-pass",
      tenant_id: "tenant-1",
      project_id: "proj-1",
      idempotency_key: "gate-pass",
      request_fingerprint: "fp1",
      mode: "fast_llm",
      status: "completed",
      verdict: "pass",
      source_ref: {
        system: "rulepilot",
        ruleset_id: "rs_main",
        ruleset_version: "rp-main-v2",
        query_set_id: "qs_ctx",
        cluster_ids: ["clu_9"],
      },
      baseline_round_id: "evr-base",
      candidate_round_id: "evr-cand",
      thresholds: {},
      metrics: {
        k: 10,
        baseline_ndcg: 0.7,
        candidate_ndcg: 0.8,
        ndcg_delta: 0.1,
        zero_result_rate_delta: 0,
        target_improved_ratio: 1,
        regressed_query_count: 0,
      },
      failed_checks: [],
      regressed_queries: [],
      callback_url: null,
      error_code: null,
      created_at: "2026-12-15T10:00:00.000Z",
      updated_at: "2026-12-15T10:01:00.000Z",
      completed_at: "2026-12-15T10:01:00.000Z",
    };
    const failGate = {
      ...passGate,
      id: "gate-fail",
      gate_run_id: "gate-fail",
      verdict: "fail",
      failed_checks: ["max_ndcg_drop"],
      metrics: { ...passGate.metrics!, ndcg_delta: -0.2, regressed_query_count: 1 },
      regressed_queries: [
        {
          query_id: "q1",
          query: "蓝牙耳机",
          role: "target",
          base_score: 0.9,
          target_score: 0.5,
          delta: -0.4,
        },
      ],
    };
    let pushedBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectItem] } };
      if (url.startsWith("/api/eval/gates") && method === "GET" && !url.includes("/gate-")) {
        return { body: { items: [passGate, failGate] } };
      }
      if (url === "/api/eval/gates/gate-pass") return { body: passGate };
      if (url === "/api/eval/gates/gate-fail") return { body: failGate };
      if (url === "/api/eval/rounds/evr-base") {
        return {
          body: {
            round: { id: "evr-base", name: "基线", status: "done", mode: "llm_cascade", config: "{}" },
            queries: [
              {
                id: "q1",
                text: "蓝牙耳机",
                query_hash: "h1",
                items: [
                  { id: "b1", item_id: "sku_old", title: "旧款耳机", rank: 1 },
                ],
              },
            ],
            judgments: [
              { id: "jb1", item_row_id: "b1", source: "llm", grade: 3, symptom_tags: [], created_at: "2026-12-15T10:00:00.000Z" },
            ],
          },
        };
      }
      if (url === "/api/eval/rounds/evr-cand") {
        return {
          body: {
            round: { id: "evr-cand", name: "候选", status: "done", mode: "llm_cascade", config: "{}" },
            queries: [
              {
                id: "q1",
                text: "蓝牙耳机",
                query_hash: "h1",
                items: [
                  { id: "c1", item_id: "sku_new", title: "新款耳机", rank: 1 },
                ],
              },
            ],
            judgments: [
              { id: "jc1", item_row_id: "c1", source: "llm", grade: 1, symptom_tags: [], created_at: "2026-12-15T10:00:00.000Z" },
            ],
          },
        };
      }
      if (url === "/api/eval/gates/gate-fail/push-to-cases" && method === "POST" && init.body) {
        pushedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return { body: { pushed: 1, cluster_ids: ["clu_gate_1"] } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountPage(ctx, "/eval/gates");
    activeWrapper = wrapper;
    await flushPromises();

    await wrapper.find('[data-test="gate-detail-gate-pass"]').trigger("click");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/eval/gates/gate-pass");
    expect(wrapper.find('[data-test="gate-detail-page"]').exists()).toBe(true);
    const gateConfig = wrapper.find('[data-test="gate-run-config"]');
    expect(gateConfig.exists()).toBe(true);
    expect(gateConfig.text()).toContain("门禁运行配置");
    expect(gateConfig.text()).toContain("标准");
    expect(wrapper.find('[data-test="gate-pass-actions"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="gate-to-approval-link"]').attributes("href")).toBe(
      "/rules/releases?tab=rulesets&version=rp-main-v2",
    );
    const expHref = wrapper.find('[data-test="gate-create-experiment-link"]').attributes("href") ?? "";
    expect(expHref).toContain("/experiments/new");
    expect(expHref).toContain("ruleset_version=rp-main-v2");
    expect(expHref).toContain("query_set_id=qs_ctx");
    expect(expHref).toContain("cluster_id=clu_9");

    await wrapper.find('[data-test="gate-detail-back"]').trigger("click");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/eval/gates");
    expect(wrapper.find('[data-test="gate-detail-page"]').exists()).toBe(false);

    await wrapper.find('[data-test="gate-detail-gate-fail"]').trigger("click");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/eval/gates/gate-fail");
    expect(wrapper.find('[data-test="gate-detail-page"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="gate-run-config"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="gate-pass-actions"]').exists()).toBe(false);
    await wrapper.find('[data-test="gate-regressed-more-q1"]').trigger("click");
    await flushPromises();
    const sandboxHref =
      document.body
        .querySelector('[data-test="gate-sandbox-link-q1"]')
        ?.getAttribute("href") ?? "";
    expect(sandboxHref).toContain("/rules/sandbox");
    expect(sandboxHref).toContain("ruleset_id=rs_main");
    expect(sandboxHref).toContain("query=");

    await wrapper.find('[data-test="gate-regressed-query-q1"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="gate-serp-diff-dialog"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="gate-serp-baseline"]').text()).toContain("旧款耳机");
    expect(wrapper.find('[data-test="gate-serp-candidate"]').text()).toContain("新款耳机");
    await clickBody("gate-serp-push-cases");
    expect(pushedBody).toMatchObject({ queries: ["蓝牙耳机"] });
    expect(wrapper.find('[data-test="gate-push-result"]').text()).toContain("clu_gate_1");
    expect(wrapper.find('[data-test="gate-push-cluster-clu_gate_1"]').attributes("href")).toBe(
      "/cases/clusters/clu_gate_1",
    );
  });

  it("loads gate detail directly, shows error/not-found states and stops polling on completion and unmount", async () => {
    let getGateCalls = 0;
    let gateStatus = "running";
    const runningGate = {
      id: "gate-run",
      gate_run_id: "gate-run",
      tenant_id: "tenant-1",
      project_id: "proj-1",
      idempotency_key: "gate-run",
      request_fingerprint: "fp-run",
      mode: "fast_llm",
      status: "running",
      verdict: null,
      source_ref: {
        system: "rulepilot",
        ruleset_id: "rs_main",
        ruleset_version: "rp-main-v2",
      },
      baseline_round_id: null,
      candidate_round_id: null,
      thresholds: {},
      metrics: null,
      failed_checks: [],
      regressed_queries: [],
      callback_url: null,
      error_code: null,
      created_at: "2026-12-15T10:00:00.000Z",
      updated_at: "2026-12-15T10:01:00.000Z",
      completed_at: null,
    };
    installFetchMock((url) => {
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectItem] } };
      if (url === "/api/eval/gates/gate-run") {
        getGateCalls += 1;
        return { body: { ...runningGate, status: gateStatus } };
      }
      if (url === "/api/eval/gates/gate-missing") {
        return { status: 404, body: { error: "not_found" } };
      }
      if (url === "/api/eval/gates/gate-error") {
        return { status: 500, body: { error: "boom" } };
      }
      return defaultMockHandler(url);
    });

    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const ctx = createTestApp();
      const wrapper = await mountPage(ctx, "/eval/gates/gate-run");
      await flushPromises();
      expect(ctx.router.currentRoute.value.path).toBe("/eval/gates/gate-run");
      expect(wrapper.find('[data-test="gate-detail-page"]').exists()).toBe(true);
      expect(wrapper.find('[data-test="gate-run-config"]').exists()).toBe(true);
      expect(wrapper.find('[data-test="gate-polling-hint"]').exists()).toBe(true);
      expect(getGateCalls).toBe(1);
      vi.advanceTimersByTime(3000);
      await flushPromises();
      expect(getGateCalls).toBe(2);
      gateStatus = "completed";
      vi.advanceTimersByTime(3000);
      await flushPromises();
      expect(getGateCalls).toBe(3);
      expect(wrapper.find('[data-test="gate-polling-hint"]').exists()).toBe(false);
      vi.advanceTimersByTime(9000);
      await flushPromises();
      expect(getGateCalls).toBe(3);
      wrapper.unmount();

      getGateCalls = 0;
      gateStatus = "running";
      const secondCtx = createTestApp();
      const runningWrapper = await mountPage(secondCtx, "/eval/gates/gate-run");
      await flushPromises();
      expect(getGateCalls).toBe(1);
      vi.advanceTimersByTime(3000);
      await flushPromises();
      expect(getGateCalls).toBe(2);
      runningWrapper.unmount();
      vi.advanceTimersByTime(9000);
      await flushPromises();
      expect(getGateCalls).toBe(2);
    } finally {
      vi.useRealTimers();
    }

    const missingCtx = createTestApp();
    const missingWrapper = await mountPage(missingCtx, "/eval/gates/gate-missing");
    expect(missingWrapper.find('[data-test="gate-detail-not-found"]').exists()).toBe(true);
    expect(missingWrapper.text()).toContain("未找到该门禁运行");
    missingWrapper.unmount();

    const errorCtx = createTestApp();
    const errorWrapper = await mountPage(errorCtx, "/eval/gates/gate-error");
    expect(errorWrapper.find('[data-test="gate-detail-error"]').exists()).toBe(true);
    expect(errorWrapper.text()).toContain("加载门禁详情失败");
  });

  it("groups the Eval sidebar, shows live workbench badge and preserves workbench routes", async () => {
    installFetchMock((url) => {
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectItem] } };
      if (url === "/api/eval/projects/proj-1/workbench/summary") {
        return {
          body: {
            project_id: "proj-1",
            pending_tasks: 2,
            pending_arbitrations: 1,
            total_pending: 3,
          },
        };
      }
      if (url === "/api/eval/projects/proj-1/config") return { body: projectConfig };
      if (url === "/api/eval/projects/proj-1/rounds") return { body: { items: [] } };
      if (url.startsWith("/api/eval/projects/proj-1/tasks/next")) {
        return { body: { task: null, qualification: "qualified", pending_count: 2 } };
      }
      if (url === "/api/eval/projects/proj-1/workbench/summary") {
        return {
          body: { project_id: "proj-1", pending_tasks: 2, pending_arbitrations: 1, total_pending: 3 },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountPage(ctx, "/eval/rounds");
    activeWrapper = wrapper;
    await flushPromises();

    expect(wrapper.findAll(".sl-nav__label").map((n) => n.text())).toEqual([
      "评测轮次",
      "标注台",
      "仲裁台",
      "流量实验",
      "回归门禁",
    ]);
    expect(wrapper.find('[data-test="nav-section-toggle-eval-foundations"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="nav-section-toggle-eval-foundations"]').attributes("aria-expanded")).toBe("false");
    expect(wrapper.find('[data-test="nav-item-eval-query-sets"]').exists()).toBe(false);

    await wrapper.find('[data-test="nav-section-toggle-eval-foundations"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="nav-item-eval-query-sets"]').text()).toBe("查询集");
    expect(wrapper.find('[data-test="nav-item-eval-calibration"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="nav-item-eval-settings"]').exists()).toBe(true);

    await ctx.router.push("/eval/tasks?round_id=evr-1");
    await flushPromises();
    expect(wrapper.find('[data-test="nav-item-eval-tasks"]').classes()).toContain("is-active");
    expect(wrapper.find('[data-test="nav-badge-eval-tasks"]').text()).toBe("2");
    expect(wrapper.find('[data-test="nav-badge-eval-arbitration"]').text()).toBe("1");
    expect(wrapper.find('[data-test="eval-workbench-tabs"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="tasks-exam-entry"]').exists()).toBe(true);

    await ctx.router.push("/eval/arbitration");
    await flushPromises();
    expect(wrapper.find('[data-test="nav-item-eval-arbitration"]').classes()).toContain("is-active");
    expect(wrapper.find('[data-test="eval-workbench-tabs"]').exists()).toBe(false);

    await ctx.router.push("/eval/query-sets");
    await flushPromises();
    expect(wrapper.find('[data-test="nav-item-eval-query-sets"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="nav-item-eval-query-sets"]').classes()).toContain("is-active");
  });

  it("renders a query set profile summary card with strata, categories, query types, samples and large-set warning", async () => {
    const profileFixture = {
      query_set_id: "qset_big",
      total_queries: 600,
      pv_known_count: 540,
      pv_coverage_ratio: 0.9,
      total_daily_pv: 123456,
      library_daily_pv: 500000,
      traffic_share: 0.2469,
      strata: [
        { key: "head", count: 60, ratio: 0.1, samples: ["降噪耳机", "蓝牙音箱"] },
        { key: "mid", count: 120, ratio: 0.2, samples: ["咖啡机", "机械键盘"] },
        { key: "tail", count: 360, ratio: 0.6, samples: ["小众词甲"] },
        { key: "zero_result", count: 60, ratio: 0.1, samples: ["无结果词"] },
      ],
      categories: [
        { key: "数码", count: 300, ratio: 0.5 },
        { key: "家电", count: 150, ratio: 0.25 },
      ],
      category_count: 2,
      query_types: [
        { key: "brand", count: 200, ratio: 0.3333 },
        { key: "category", count: 200, ratio: 0.3333 },
        { key: "attribute", count: 100, ratio: 0.1667 },
        { key: "scenario", count: 100, ratio: 0.1667 },
      ],
      missing: { pv: 60, category: 20, stratum: 0, query_type: 0 },
    };
    const bigSet = { ...savedQuerySet, id: "qset_big", name: "大词集", item_count: 600 };
    installFetchMock((url) => {
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectItem] } };
      if (url === "/api/platform/query-sets" || url.startsWith("/api/platform/query-sets?")) {
        return { body: { items: [bigSet] } };
      }
      if (url === "/api/platform/query-sets/qset_big") {
        return {
          body: {
            item: bigSet,
            items: [
              { id: "i1", query_set_id: "qset_big", query: "降噪耳机", query_hash: "h1", category: "数码", daily_pv: 3000, stratum: "head", tags: [] },
              { id: "i2", query_set_id: "qset_big", query: "无结果词", query_hash: "h2", category: null, daily_pv: 0, stratum: null, tags: ["zero_result"] },
            ],
          },
        };
      }
      if (url === "/api/eval/projects/proj-1/query-sets/qset_big/profile") {
        return { body: profileFixture };
      }
      if (url === "/api/platform/llm-providers") return { body: { items: [] } };
      if (url.startsWith("/api/rules/eligible-options")) {
        return { body: { pipelines: [], rulesets: [] } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountPage(ctx, "/eval/rounds");
    activeWrapper = wrapper;
    await flushPromises();
    await wrapper.find('[data-test="round-create"]').trigger("click");
    await flushPromises();

    const querySetSelect = wrapper.findComponent('[data-test="wizard-query-set"]');
    querySetSelect.vm.$emit("update:modelValue", "qset_big");
    querySetSelect.vm.$emit("change", "qset_big");
    await flushPromises();

    expect(wrapper.find('[data-test="wizard-qs-profile"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="qs-profile-total"]').text()).toContain("600");
    expect(wrapper.find('[data-test="qs-profile-pv"]').text()).toContain("123,456");
    expect(wrapper.find('[data-test="qs-profile-share"]').text()).toContain("24.7%");
    expect(wrapper.find('[data-test="qs-profile-coverage"]').text()).toContain("90.0%");
    expect(wrapper.find('[data-test="qs-profile-coverage"]').text()).toContain("540/600");

    const largeWarning = wrapper.find('[data-test="qs-profile-large-warning"]');
    expect(largeWarning.exists()).toBe(true);
    expect(largeWarning.text()).toContain("600");
    expect(largeWarning.text()).toContain("LLM 级联");
    expect(largeWarning.text()).toContain("36 分钟");
    expect(largeWarning.text()).toContain("低");

    const strata = wrapper.find('[data-test="qs-profile-strata"]');
    expect(strata.text()).toContain("头部词");
    expect(strata.text()).toContain("10.0%");
    expect(strata.text()).toContain("零结果词");
    expect(wrapper.find('[data-test="qs-profile-categories"]').text()).toContain("数码");
    expect(wrapper.find('[data-test="qs-profile-categories"]').text()).toContain("50.0%");
    const types = wrapper.find('[data-test="qs-profile-types"]');
    for (const label of ["品牌词", "类目词", "属性词", "场景词"]) {
      expect(types.text()).toContain(label);
    }
    const samples = wrapper.find('[data-test="qs-profile-samples"]').text();
    expect(samples).toContain("降噪耳机");
    expect(samples).toContain("无结果词");
    expect(wrapper.find('[data-test="qs-profile-missing-hint"]').exists()).toBe(true);
  });

  it("supports joint ruleset + pipeline overrides with a combined-effect hint and payload", async () => {
    let roundBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectItem] } };
      if (url === "/api/platform/query-sets" || url.startsWith("/api/platform/query-sets?")) {
        return { body: { items: [savedQuerySet] } };
      }
      if (url === "/api/platform/query-sets/qset_tel_1") {
        return {
          body: {
            item: savedQuerySet,
            items: [
              { id: "qsi_1", query_set_id: "qset_tel_1", query: "降噪耳机", query_hash: "h1", category: null, daily_pv: 120, tags: [] },
            ],
          },
        };
      }
      if (url === "/api/eval/projects/proj-1/query-sets/qset_tel_1/profile") {
        return {
          body: {
            query_set_id: "qset_tel_1",
            total_queries: 1,
            pv_known_count: 1,
            pv_coverage_ratio: 1,
            total_daily_pv: 120,
            library_daily_pv: null,
            traffic_share: null,
            strata: [{ key: "tail", count: 1, ratio: 1, samples: ["降噪耳机"] }],
            categories: [],
            category_count: 0,
            query_types: [],
            missing: { pv: 0, category: 1, stratum: 1, query_type: 1 },
          },
        };
      }
      if (url === "/api/platform/llm-providers") return { body: { items: [] } };
      if (url.startsWith("/api/rules/eligible-options")) {
        return {
          body: {
            pipelines: [
              {
                profile_id: "pl_1",
                slug: "rerank",
                name: "重排管线",
                version: "pl-rerank-v1",
                status: "active",
                is_system_preset: false,
                tunables_by_stage: {},
              },
            ],
            rulesets: [
              {
                ruleset_id: "rs_1",
                ruleset_slug: "main",
                ruleset_name: "主站规则",
                ruleset_version: "rp-main-v1",
                status: "active",
              },
            ],
          },
        };
      }
      if (url === "/api/eval/projects/proj-1/rounds" && method === "POST" && init.body) {
        roundBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          body: {
            round: {
              id: "evr_joint",
              tenant_id: "tenant-1",
              project_id: "proj-1",
              name: "联合对比",
              status: "draft",
              mode: "llm_cascade",
              config: "{}",
              source_mode: "connector",
              created_at: "2026-12-24T09:00:00.000Z",
              completed_at: null,
            },
            queries: [],
            judgments: [],
            comparison: {
              target: roundBody.comparison_target,
              baseline_round_id: "evr_joint_base",
            },
          },
          status: 201,
        };
      }
      if (url === "/api/eval/rounds/evr_joint/preannotate" && method === "POST") {
        return {
          body: {
            round_id: "evr_joint",
            annotated: 1,
            source: "llm",
            llm_config_id: null,
            model: "mock",
            total: 1,
            llm_annotated: 1,
            judged: 1,
            remaining: 0,
            progress: 1,
            baseline_round_id: "evr_joint_base",
            baseline_annotated: 1,
          },
        };
      }
      if (url === "/api/eval/rounds/evr_joint") {
        return {
          body: {
            round: {
              id: "evr_joint",
              tenant_id: "tenant-1",
              project_id: "proj-1",
              name: "联合对比",
              status: "rating",
              mode: "llm_cascade",
              config: "{}",
              created_at: "2026-12-24T09:00:00.000Z",
              completed_at: null,
            },
            queries: [],
            judgments: [],
          },
        };
      }
      if (url === "/api/eval/projects/proj-1/rounds" && method === "GET") {
        return { body: { items: [] } };
      }
      if (url === "/api/eval/projects/proj-1/config") return { body: projectConfig };
      if (url.startsWith("/api/eval/rounds/evr_joint/low-score-queries")) {
        return { body: { total: 0, queries: [], next_cursor: null } };
      }
      if (url === "/api/eval/rounds/evr_joint/ai-insights" && method === "POST") {
        return {
          body: {
            round_id: "evr_joint",
            summary: "暂无",
            degradation_patterns: [],
            recommended_actions: [],
            source: "heuristic",
            low_score_count: 0,
            metrics: null,
            model: "mock",
          },
        };
      }
      if (url === "/api/eval/rounds/evr_joint/judgments") return { body: { items: [] } };
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountPage(ctx, "/eval/rounds");
    activeWrapper = wrapper;
    await flushPromises();
    await wrapper.find('[data-test="round-create"]').trigger("click");
    await flushPromises();

    const querySetSelect = wrapper.findComponent('[data-test="wizard-query-set"]');
    querySetSelect.vm.$emit("update:modelValue", "qset_tel_1");
    querySetSelect.vm.$emit("change", "qset_tel_1");
    await flushPromises();
    await setBodyField("wizard-name", "联合对比");
    // Step 1 holds target selection; switch to compare_baseline mode.
    const evalModeGroup = wrapper.findComponent('[data-test="wizard-eval-mode"]');
    evalModeGroup.vm.$emit("update:modelValue", "compare_baseline");
    await flushPromises();

    expect(wrapper.find('[data-test="wizard-comparison-baseline"]').text()).toContain("primary");
    const rulesetSelect = wrapper.findComponent('[data-test="wizard-comparison-ruleset"]');
    rulesetSelect.vm.$emit("update:modelValue", "rp-main-v1");
    await flushPromises();
    expect(wrapper.find('[data-test="wizard-comparison-joint-hint"]').exists()).toBe(false);
    const pipelineSelect = wrapper.findComponent('[data-test="wizard-comparison-pipeline"]');
    pipelineSelect.vm.$emit("update:modelValue", "rerank::pl-rerank-v1");
    await flushPromises();

    const jointHint = wrapper.find('[data-test="wizard-comparison-joint-hint"]');
    expect(jointHint.exists()).toBe(true);
    expect(jointHint.text()).toContain("联合效果");
    expect(jointHint.text()).toContain("拆成两轮");

    await wrapper.find('[data-test="wizard-next"]').trigger("click");
    await flushPromises();
    await wrapper.find('[data-test="wizard-next"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="wizard-review-baseline"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="wizard-review-comparison"]').text()).toContain("rp-main-v1");
    expect(wrapper.find('[data-test="wizard-review-comparison"]').text()).toContain("pl-rerank-v1");

    await wrapper.find('[data-test="wizard-submit"]').trigger("click");
    await flushPromises();
    expect(roundBody?.comparison_target).toEqual({
      type: "combined",
      ruleset_id: "rs_1",
      ruleset_version: "rp-main-v1",
      pipeline: { profile: "rerank", version: "pl-rerank-v1", profile_id: "pl_1" },
    });
  });

  it("prefills rules release approval and rules sandbox from entity query params", async () => {
    const release = (version: string) => ({
      id: `rel-${version}`,
      project_id: "proj-1",
      ruleset_id: "rs_main",
      ruleset_slug: "main",
      ruleset_version: version,
      seq: 1,
      target: "primary",
      status: "pending_approval",
      compiled_payload: { rules: [] },
      conflict_summary: { blocking: [], warnings: [], conflicts: [] },
      preview_snapshot: null,
      gate_run_id: null,
      gate_mode: null,
      gate_verdict: "pass",
      gate_result: null,
      linked_experiment_id: null,
      approval_requested_by: "u_other",
      approved_by: null,
      published_by: null,
      created_at: "2026-12-15T08:00:00.000Z",
      published_at: null,
      rolled_back_at: null,
    });
    installFetchMock((url) => {
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectItem] } };
      if (url.startsWith("/api/rules/pipeline/releases")) return { body: { items: [] } };
      if (url.startsWith("/api/rules/releases")) {
        return { body: { items: [release("rp-main-v1"), release("rp-main-v2")] } };
      }
      if (url.startsWith("/api/rules/rulesets")) {
        return {
          body: {
            items: [
              {
                id: "rs_main",
                project_id: "proj-1",
                slug: "main",
                name: "主站规则",
                active_ruleset_version: "rp-main-v1",
                next_seq: 3,
                created_at: "2026-12-15T08:00:00.000Z",
                updated_at: "2026-12-15T08:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url.startsWith("/api/rules/pipeline/profiles")) return { body: { items: [] } };
      if (url.startsWith("/api/cases/clusters")) return { body: { items: [] } };
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountPage(ctx, "/rules/releases?tab=rulesets&version=rp-main-v2");
    activeWrapper = wrapper;
    await flushPromises();
    expect((field("releases-search-input").element as HTMLInputElement).value).toBe("rp-main-v2");
    const tableText = wrapper.find('[data-test="rules-releases-table"]').text();
    expect(tableText).toContain("rp-main-v2");
    expect(tableText).not.toContain("rp-main-v1");

    const ctx2 = createTestApp();
    const wrapper2 = await mountPage(ctx2, "/rules/sandbox?ruleset_id=rs_main&query=%E9%99%8D%E5%99%AA%E8%80%B3%E6%9C%BA");
    activeWrapper = wrapper2;
    await flushPromises();
    expect((wrapper2.find('[data-test="sandbox-query"]').element as HTMLInputElement).value).toBe(
      "降噪耳机",
    );
  });

  it("submits execution_target in single_target mode and renders round execution summary and config/hits tab", async () => {
    let createdBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectItem] } };
      if (url.startsWith("/api/platform/query-sets?")) {
        return {
          body: {
            items: [
              {
                id: "qs_single",
                tenant_id: "tenant-1",
                project_id: "proj-1",
                name: "核心词集",
                slug: "core",
                kind: "regression",
                method: "manual",
                version: 1,
                item_count: 1,
                created_at: "2026-12-25T00:00:00.000Z",
                updated_at: "2026-12-25T00:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url === "/api/platform/query-sets/qs_single") {
        return {
          body: {
            item: {
              id: "qs_single",
              tenant_id: "tenant-1",
              project_id: "proj-1",
              name: "核心词集",
              slug: "core",
              kind: "regression",
              method: "manual",
              version: 1,
              created_at: "2026-12-25T00:00:00.000Z",
              updated_at: "2026-12-25T00:00:00.000Z",
            },
            items: [{ id: "qsi_1", query: "蓝牙耳机", category: "数码", daily_pv: 100 }],
          },
        };
      }
      if (url.startsWith("/api/rules/eligible-options")) {
        return {
          body: {
            default_pipeline: {
              profile_id: "rpp_live",
              slug: "main-search",
              name: "主搜管线",
              version: "pl-live-v1",
              is_system_preset: false,
            },
            main_active_version: "rp-live-v1",
            pipelines: [
              {
                profile_id: "rpp_live",
                slug: "main-search",
                name: "主搜管线",
                version: "pl-live-v1",
                status: "active",
                is_system_preset: false,
                is_default: true,
                tunables_by_stage: {},
              },
              {
                profile_id: "rpp_cand",
                slug: "ltr-rank",
                name: "LTR 精排管线",
                version: "pl-ltr-v1",
                status: "published_experiment",
                is_system_preset: false,
                is_default: false,
                tunables_by_stage: {},
              },
            ],
            rulesets: [
              {
                ruleset_id: "rs_live",
                ruleset_slug: "main",
                ruleset_name: "主搜规则集",
                ruleset_version: "rp-live-v1",
                status: "active",
              },
            ],
          },
        };
      }
      if (url === "/api/eval/projects/proj-1/rounds" && method === "POST") {
        createdBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          status: 201,
          body: {
            round: {
              id: "evr_single",
              tenant_id: "tenant-1",
              project_id: "proj-1",
              name: "单目标管线测评",
              status: "draft",
              mode: "human",
              config: "{}",
              created_at: "2026-12-25T00:00:00.000Z",
              completed_at: null,
            },
            queries: [],
            judgments: [],
          },
        };
      }
      if (url === "/api/eval/rounds/evr_single") {
        return {
          body: {
            round: {
              id: "evr_single",
              tenant_id: "tenant-1",
              project_id: "proj-1",
              name: "单目标管线测评",
              status: "draft",
              mode: "human",
              config: "{}",
              created_at: "2026-12-25T00:00:00.000Z",
              completed_at: null,
            },
            execution_snapshot: {
              source_mode: "connector",
              connector_id: "conn_1",
              connector_name: "Demo Search",
              env: "primary",
              top_k: 10,
              eval_mode: "single_target",
              query_set_id: "qs_single",
              query_set_name: "核心词集",
              pipeline: {
                profile_id: "rpp_cand",
                profile: "ltr-rank",
                name: "LTR 精排管线",
                version: "pl-ltr-v1",
                source: "override",
              },
              ruleset: {
                ruleset_id: "rs_live",
                name: "主搜规则集",
                version: "rp-live-v1",
                source: "live_active",
              },
            },
            query_traces: {
              q1: {
                query_id: "q1",
                query: "蓝牙耳机",
                effective_query: "蓝牙耳机 无线",
                expanded_queries: ["降噪耳机"],
                matched_rules: [
                  {
                    rule_id: "rul_1",
                    type: "boost",
                    match_mode: "contains",
                    match_pattern: "耳机",
                    ruleset_id: "rs_live",
                    ruleset_version: "rp-live-v1",
                    ruleset_name: "主搜规则集",
                  },
                ],
              },
            },
            matched_rules_summary: [
              {
                rule_id: "rul_1",
                type: "boost",
                match_mode: "contains",
                match_pattern: "耳机",
                ruleset_id: "rs_live",
                ruleset_version: "rp-live-v1",
                ruleset_name: "主搜规则集",
                query_count: 1,
                item_count: 1,
              },
            ],
            queries: [
              {
                id: "q1",
                tenant_id: "tenant-1",
                project_id: "proj-1",
                text: "蓝牙耳机",
                query_hash: "h1",
                category: "数码",
                daily_pv: 100,
                created_at: "2026-12-25T00:00:00.000Z",
                items: [
                  {
                    id: "i1",
                    tenant_id: "tenant-1",
                    round_id: "evr_single",
                    query_id: "q1",
                    item_id: "sku_1",
                    title: "蓝牙耳机 Pro",
                    category: "数码",
                    image_url: null,
                    price: "199",
                    attrs: JSON.stringify({
                      _eval_trace: {
                        score: 0.88,
                        matched_rules: [
                          {
                            rule_id: "rul_1",
                            type: "boost",
                            match_mode: "contains",
                            match_pattern: "耳机",
                          },
                        ],
                      },
                    }),
                    rank: 1,
                    fingerprint: "fp_1",
                    created_at: "2026-12-25T00:00:00.000Z",
                  },
                ],
              },
            ],
            judgments: [],
          },
        };
      }
      if (url.startsWith("/api/eval/rounds/evr_single/low-score-queries")) {
        return { body: { total: 0, queries: [], next_cursor: null } };
      }
      if (url === "/api/eval/rounds/evr_single/judgments") return { body: { items: [] } };
      if (url === "/api/eval/projects/proj-1/rounds" && method === "GET") {
        return { body: { items: [] } };
      }
      if (url === "/api/eval/projects/proj-1/config") return { body: projectConfig };
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountPage(ctx, "/eval/rounds");
    activeWrapper = wrapper;
    await flushPromises();
    await wrapper.find('[data-test="round-create"]').trigger("click");
    await flushPromises();

    // Live config echoed cleanly in Step 1.
    const liveConfig = wrapper.find('[data-test="wizard-live-config"]');
    expect(liveConfig.text()).toContain("主搜管线");
    expect(liveConfig.text()).toContain("rp-live-v1");

    const querySetSelect = wrapper.findComponent('[data-test="wizard-query-set"]');
    querySetSelect.vm.$emit("update:modelValue", "qs_single");
    querySetSelect.vm.$emit("change", "qs_single");
    await flushPromises();
    await setBodyField("wizard-name", "单目标管线测评");
    const pipelineSelect = wrapper.findComponent('[data-test="wizard-comparison-pipeline"]');
    pipelineSelect.vm.$emit("update:modelValue", "ltr-rank::pl-ltr-v1");
    await flushPromises();

    await wrapper.find('[data-test="wizard-next"]').trigger("click");
    await flushPromises();
    await wrapper.find('[data-test="wizard-mode-human"]').trigger("click");
    await wrapper.find('[data-test="wizard-next"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="wizard-review-pipeline"]').text()).toContain("pl-ltr-v1");
    await wrapper.find('[data-test="wizard-submit"]').trigger("click");
    await flushPromises();

    expect(createdBody?.execution_target).toEqual({
      type: "pipeline",
      profile: "ltr-rank",
      version: "pl-ltr-v1",
      profile_id: "rpp_cand",
    });
    expect(createdBody?.comparison_target).toBeUndefined();

    // Round detail renders summary strip with links and config/hits tab.
    const summaryBar = wrapper.find('[data-test="round-execution-summary"]');
    expect(summaryBar.exists()).toBe(true);
    expect(summaryBar.text()).toContain("LTR 精排管线");
    expect(summaryBar.text()).toContain("rp-live-v1");
    expect(summaryBar.find('[data-test="round-summary-pipeline"] a').attributes("href")).toBe(
      "/rules/pipelines/rpp_cand",
    );
    expect(summaryBar.find('[data-test="round-summary-ruleset"] a').attributes("href")).toBe(
      "/rules/rulesets/rs_live",
    );

    const configPanel = wrapper.find('[data-test="round-config-panel"]');
    expect(configPanel.exists()).toBe(true);
    expect(configPanel.find('[data-test="round-matched-rules-table"]').text()).toContain("rul_1");
    expect(configPanel.find('[data-test="round-query-hits-list"]').text()).toContain("蓝牙耳机 无线");
  });
});
