import { DOMWrapper, flushPromises, mount, type VueWrapper } from "@vue/test-utils";
const DOMWrapperClass = DOMWrapper;
import { afterEach, describe, expect, it, vi } from "vitest";
import GradingWorkbenchCard from "./components/eval/GradingWorkbenchCard.vue";
import CaseDetailDialog from "./pages/cases/CaseDetailDialog.vue";
import {
  createTestApp,
  defaultMockHandler,
  installFetchMock,
  mountAt,
} from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function personaFixture() {
  return {
    id: "evp_1",
    tenant_id: "t1",
    project_id: "proj_demo_main",
    name: "跑者画像卡",
    description: "偏好 Asics 跑鞋",
    cohort: "active",
    profile: {
      source: "request_inline" as const,
      preferred_brands: [{ key: "Asics", weight: 1 }],
      preferred_categories: [{ key: "running_shoes", weight: 0.8 }],
      tags: [],
    },
    realtime_events: [],
    source: "manual" as const,
    user_id_hash: null,
    created_at: "2026-12-28T00:00:00.000Z",
    updated_at: "2026-12-28T00:00:00.000Z",
  };
}

describe("personalization eval and badcase UI", () => {
  it("GradingWorkbenchCard groups 0-2 fit scoring inside Persona card and emits personalization_fit only in persona mode", async () => {
    const ctx = createTestApp();
    const personaWrapper = mount(GradingWorkbenchCard, {
      global: { plugins: [ctx.pinia, ctx.i18n] },
      props: {
        queryText: "跑鞋",
        product: { item_id: "sku_1", title: "Shoe", category: "shoes", image_url: null, price: "500", attrs: null },
        gradingLevels: 4,
        persona: personaFixture(),
      },
    });
    expect(personaWrapper.find('[data-test="persona-card"]').exists()).toBe(true);
    expect(personaWrapper.find('[data-test="personalization-fit-radio"]').exists()).toBe(true);
    const personaCard = personaWrapper.find('[data-test="persona-card"]');
    expect(personaCard.find('[data-test="personalization-fit-radio"]').exists()).toBe(true);
    expect(personaCard.find('[data-test="personalization-fit-block"]').exists()).toBe(true);
    expect(personaWrapper.find('[data-test="gwc-fit-btn-1"]').classes()).toContain("is-active");
    await personaWrapper.find('[data-test="gwc-fit-btn-0"]').trigger("click");
    expect(personaWrapper.find('[data-test="gwc-fit-btn-0"]').classes()).toContain("is-active");
    expect(personaWrapper.find('[data-test="gwc-fit-btn-0"]').classes()).toContain("is-fit-0");
    expect(personaWrapper.find('[data-test="gwc-fit-btn-1"]').classes()).not.toContain("is-active");
    await personaWrapper.find('[data-test="gwc-grade-btn-3"]').trigger("click");
    await personaWrapper.find('[data-test="gwc-submit-btn"]').trigger("click");
    const emitted = personaWrapper.emitted("submit") as Array<[Record<string, unknown>]>;
    expect(emitted.length).toBe(1);
    expect(emitted[0]![0]).toMatchObject({ grade: 3, personalization_fit: 0 });
    personaWrapper.unmount();

    const normalWrapper = mount(GradingWorkbenchCard, {
      global: { plugins: [ctx.pinia, ctx.i18n] },
      props: {
        queryText: "跑鞋",
        product: { item_id: "sku_1", title: "Shoe", category: "shoes", image_url: null, price: "500", attrs: null },
        gradingLevels: 4,
      },
    });
    expect(normalWrapper.find('[data-test="persona-card"]').exists()).toBe(false);
    await normalWrapper.find('[data-test="gwc-grade-btn-2"]').trigger("click");
    await normalWrapper.find('[data-test="gwc-submit-btn"]').trigger("click");
    const normalEmitted = normalWrapper.emitted("submit") as Array<[Record<string, unknown>]>;
    expect("personalization_fit" in normalEmitted[0]![0]).toBe(false);
    normalWrapper.unmount();
  });

  it("EvalTasksPage submits personalization_fit from persona task via workbench API", async () => {
    let submitBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      if (url.includes("/tasks/next")) {
        return {
          body: {
            task: {
              assignment_id: "item:round_p:row_p",
              round_id: "round_p",
              round_name: "Persona 轮次",
              query: { text: "跑鞋" },
              product: { item_id: "sku_1", title: "Asics 跑鞋", category: "shoes", image_url: null, price: "600", attrs: null },
              grading: { levels: 4 },
              persona_id: "evp_1",
              persona: personaFixture(),
            },
            qualification: "exempt",
            pending_count: 1,
          },
        };
      }
      if (url.includes("/tasks/") && url.endsWith("/submit") && (init.method ?? "GET") === "POST") {
        submitBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return { body: { recorded: true } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/eval/tasks");
    await flushPromises();
    expect(wrapper.find('[data-test="persona-card"]').exists()).toBe(true);
    await wrapper.find('[data-test="gwc-grade-btn-3"]').trigger("click");
    await wrapper.find('[data-test="gwc-submit-btn"]').trigger("click");
    await flushPromises();
    expect(submitBody).not.toBeNull();
    expect(submitBody!.personalization_fit).toBe(1);
    expect(submitBody!.grade).toBe(3);
    wrapper.unmount();
  });

  it("CaseDetailDialog replay button routes to sandbox and sandbox preview sends user_context", async () => {
    const snapshot = {
      user_id_hash: "a".repeat(64),
      cohort: "warm",
      profile: personaFixture().profile,
      realtime_events: [],
    };
    const previewBodies: Array<Record<string, unknown>> = [];
    installFetchMock((url, init) => {
      if (url.includes("/rules/sandbox/preview") && (init.method ?? "GET") === "POST") {
        previewBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return {
          body: {
            ruleset: {},
            applied_rulesets: [],
            blocklist: { schema_version: "2.0", blocklist_version: "gb-v1", compiled_at: "", blocked_queries: [], blocked_items: [], blocked_categories: [], blocked_shops: [] },
            conflicts: { blocking: [], warnings: [], conflicts: [] },
            before_items: [],
            result: {
              items: [{ item_id: "a", title: "A", score: 2, rank: 1 }],
              effective_query: "跑鞋",
              expanded_queries: [],
              blocked_item_ids: [],
              warnings: [],
              pipeline_id: "default",
              pipeline_version: "pl-default-v1",
              stage_traces: [],
            },
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const caseItem = {
      id: "cas_p",
      project_id: "proj_demo_main",
      query: "跑鞋",
      query_hash: "h",
      title: "个性化翻车",
      description: null,
      source: "online_signal",
      status: "new",
      severity: "high",
      signal_type: "low_relevance",
      affected_pv: 10,
      occurrence_count: 1,
      recurrence_count: 0,
      symptom_tags: [],
      reasons: [],
      snapshot_items: [],
      user_context_snapshot: snapshot,
      personalization_trace: [{ item_id: "sku_1", base_rank: 1, final_rank: 4, rank_delta: -3, personalization_reasons: ["brand_affinity"] }],
      metadata: null,
      created_at: "2026-12-28T00:00:00.000Z",
      updated_at: "2026-12-28T00:00:00.000Z",
    };
    const dialogWrapper = mount(CaseDetailDialog, {
      global: { plugins: [ctx.pinia, ctx.i18n, ctx.router] },
      props: { modelValue: true, item: caseItem as never },
    });
    await flushPromises();
    const findByTestId = (id: string) => {
      const local = dialogWrapper.find(`[data-test="${id}"]`);
      if (local.exists()) return local;
      return new (awaitImportDomWrapper())(document.body.querySelector(`[data-test="${id}"]`) as Element);
    };
    function awaitImportDomWrapper() {
      return DOMWrapperClass;
    }
    const snapEl = dialogWrapper.find('[data-test="badcase-persona-snapshot"]');
    expect(snapEl.exists() || document.body.querySelector('[data-test="badcase-persona-snapshot"]') !== null).toBe(true);
    const btnLocal = dialogWrapper.find('[data-test="replay-with-persona-btn"]');
    if (btnLocal.exists()) await btnLocal.trigger("click");
    else (document.body.querySelector('[data-test="replay-with-persona-btn"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/rules/sandbox");
    expect(typeof ctx.router.currentRoute.value.query.persona_context).toBe("string");
    const fullUrl = ctx.router.currentRoute.value.fullPath;
    dialogWrapper.unmount();

    // Now mount at that sandbox URL with a fresh app context to confirm user_context forwarding
    const ctx2 = createTestApp();
    const wrapper = await mountAt(ctx2, fullUrl);
    await flushPromises();
    expect(wrapper.find('[data-test="replay-user-context-banner"]').exists()).toBe(true);
    const runBtn = wrapper.find('[data-test="sandbox-run"]');
    expect(runBtn.exists()).toBe(true);
    // Ensure query input has query text
    const queryInput = wrapper.find('[data-test="sandbox-query"]');
    if (queryInput.exists()) {
      await queryInput.setValue("跑鞋");
    }
    await wrapper.find('[data-test="sandbox-run"]').trigger("click");
    await flushPromises();
    expect(previewBodies.length).toBeGreaterThan(0);
    const sent = previewBodies[previewBodies.length - 1]!;
    expect(sent.user_context).toBeTruthy();
    expect((sent.user_context as Record<string, unknown>).user_id_hash).toBe("a".repeat(64));
    wrapper.unmount();
  });

  it("ExperimentsDetailPage renders personalization segment slices table with Welch p and CI", async () => {
    installFetchMock((url, init) => {
      if (url.endsWith("/api/experiments/experiments/exp-p") && (init.method ?? "GET") === "GET") {
        return {
          body: {
            id: "exp-p",
            name: "个性化实验",
            status: "running",
            experiment_profile: "pure_search",
            variants: [
              { variant_key: "control", is_control: true },
              { variant_key: "treatment", is_control: false },
            ],
          },
        };
      }
      if (url.includes("/api/experiments/experiments/exp-p/report")) {
        return {
          body: {
            experiment_id: "exp-p",
            name: "个性化实验",
            status: "running",
            config_version: 1,
            variants: [
              { variant_key: "control", is_control: true },
              { variant_key: "treatment", is_control: false },
            ],
            ctr: { variants: [] },
            conversion_rate: { variants: [] },
            metrics: [],
            guardrail_results: [],
            diagnostic_slices: { query_bucket: [] },
            personalization_slices: {
              user_maturity: [
                {
                  dimension: "user_maturity",
                  segment: "cold_start",
                  variant_key: "control",
                  is_control: true,
                  exposures: 100,
                  clicks: 20,
                  conversions: 5,
                  gmv: 500,
                  zero_results: 2,
                  ctr: 0.2,
                  cvr: 0.05,
                  gmv_per_exposure: 5,
                  zero_result_rate: 0.02,
                  vs_control: { ctr: null, cvr: null, gmv: null },
                },
                {
                  dimension: "user_maturity",
                  segment: "cold_start",
                  variant_key: "treatment",
                  is_control: false,
                  exposures: 100,
                  clicks: 30,
                  conversions: 8,
                  gmv: 900,
                  zero_results: 1,
                  ctr: 0.3,
                  cvr: 0.08,
                  gmv_per_exposure: 9,
                  zero_result_rate: 0.01,
                  vs_control: {
                    ctr: { p_value: 0.0123, ci95_low: 0.02, ci95_high: 0.18, significant: true, diff: 0.1, relative_lift: 0.5 },
                    cvr: null,
                    gmv: null,
                  },
                },
              ],
              profile_coverage: [],
              query_intent: [],
            },
            segment_breakdown: [],
            segments: [],
            daily_series: [],
            trend_series: { granularity: "day", points: [] },
            srm: { chi2: 0, p_value: 1, breached: false, df: 1, total_exposures: 200, expected: {} },
            alerts: [],
            suggested_conclusion: { type: "rollout", variant_key: "treatment", reason: "继续观察" },
            guardrails: { breached: false, breached_types: [] },
            guardrail_zero_result: { breached: false },
            ai_answer_summary: null,
          },
        };
      }
      if (url.includes("/api/experiments/ai/interpret")) {
        return {
          body: {
            recommendation: "rollout",
            variant_key: "control",
            confidence: "low",
            reasons: ["样本量仍在积累"],
            slice_highlights: [],
            source: "deterministic",
            degraded: false,
            overridden: false,
          },
        };
      }
      if (url.includes("/alerts") || url.includes("/lifecycle-events") || url.includes("/layers")) {
        return { body: { items: [] } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper: VueWrapper = await mountAt(ctx, "/experiments/exp-p");
    await flushPromises();
    const panel = wrapper.find('[data-test="personalization-slices-panel"]');
    expect(panel.exists()).toBe(true);
    expect(panel.text()).toContain("30.00%");
    expect(panel.text()).toContain("0.0123");
    wrapper.unmount();
  });
  it("EvalRoundDetailPage renders persona round metrics and subsequent sections without render abort", async () => {
    installFetchMock((url) => {
      if (/\/api\/eval\/rounds\/evr_pers_ui(\?|$)/.test(url)) {
        return {
          body: {
            round: {
              id: "evr_pers_ui",
              tenant_id: "t1",
              project_id: "p1",
              name: "个性化测评",
              status: "rating",
              mode: "human",
              source_mode: "connector",
              eval_target: "search",
              config: '{"eval_mode":"persona"}',
              created_at: "2026-12-28T09:00:00.000Z",
            },
            eval_mode: "persona",
            personas: [{ id: "per1", name: "画像A", cohort: "cold_start", profile: { source: "request_inline", preferred_brands: [], preferred_categories: [], tags: [] } }],
            personalization_metrics: {
              source: "eval_persona_judgments",
              known: true,
              updated_at: "2026-12-28T09:01:00.000Z",
              pair_count: 10,
              ndcg_personalized_at_10: 0.8631,
              relevance_floor_violation_rate: 0.1,
              inter_persona_diversity: null,
              cold_start_parity: 0.02,
            },
            queries: [],
            judgments: [],
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/eval/rounds/evr_pers_ui");
    await flushPromises();

    expect(wrapper.find('[data-test="personalization-metrics-panel"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="metric-ndcg-pers"]').text()).toBe("0.8631");
    expect(wrapper.find('[data-test="metric-floor-rate"]').text()).toBe("10.0%");
    expect(wrapper.find('[data-test="metric-cold-parity"]').text()).toBe("0.0200");
    expect(wrapper.text()).toContain("概览与漏斗");
    wrapper.unmount();
  });


});
