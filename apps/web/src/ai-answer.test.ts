import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createI18n } from "vue-i18n";
import { describe, expect, it, vi } from "vitest";
import enUS from "./locales/en-US";
import zhCN from "./locales/zh-CN";
import { buildSidebarSections } from "./navigation";
import InboxReleasePanel from "./components/inbox/InboxReleasePanel.vue";
import RoundCreateWizard from "./components/eval/RoundCreateWizard.vue";
import EvalTasksPage from "./pages/eval/EvalTasksPage.vue";
import EvalArbitrationPage from "./pages/eval/EvalArbitrationPage.vue";
import EvalGateDetailPage from "./pages/eval/EvalGateDetailPage.vue";
import RulesAiAnswersPage from "./pages/rules/RulesAiAnswersPage.vue";
import { useProjectStore } from "./stores/project";
import { aiAnswerApi } from "./api/ai-answer";
import { evalApi, platformApi, rulesApi } from "./api/client";
import type { InboxItem } from "./api/ux/inbox";

const routerPushMock = vi.fn();
vi.mock("vue-router", () => ({
  useRoute: () => ({ query: {}, params: { id: "gate_ai_1" } }),
  useRouter: () => ({ push: routerPushMock }),
  RouterLink: { props: ["to"], template: '<a :href="String(to)"><slot /></a>' },
}));

describe("Search AI Answer opt-in Web console", () => {
  it("hides the AI Answers sidebar entry by default and reveals it only when opted in", () => {
    const t = (k: string) => k;
    const defaultSections = buildSidebarSections("governance", t, {}, {
      isModuleEnabled: () => true,
    });
    const defaultIds = defaultSections.flatMap((s) => s.items.map((i) => i.id));
    expect(defaultIds).not.toContain("rules-ai-answers");

    const optInSections = buildSidebarSections("governance", t, {}, {
      isModuleEnabled: () => true,
      isAiCapabilityEnabled: (key) => key === "search_ai_answer",
    });
    const optInIds = optInSections.flatMap((s) => s.items.map((i) => i.id));
    expect(optInIds).toContain("rules-ai-answers");
  });

  it("renders the opt-in disabled empty state when search_ai_answer is off", async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useProjectStore();
    store.projects = [
      {
        id: "proj_1",
        tenant_id: "ten_1",
        slug: "main",
        name: "Main",
        description: null,
        primary_connector_id: null,
        staging_connector_id: null,
        field_mapping: {},
        approval_policy: { mode: "dual_review" },
        ai_capabilities: {
          enabled: true,
          autopilot: true,
          diagnosis: true,
          eval_assist: true,
          experiment_assist: true,
          search_ai_answer: false,
        },
        status: "active",
        is_default: true,
        created_at: "",
        updated_at: "",
      },
    ];
    store.activeProjectId = "proj_1";

    const i18n = createI18n({
      legacy: false,
      locale: "zh-CN",
      messages: { "zh-CN": zhCN, "en-US": enUS },
    });

    const wrapper = mount(RulesAiAnswersPage, {
      global: { plugins: [pinia, i18n] },
    });
    await flushPromises();
    expect(wrapper.find('[data-test="ai-answer-opt-in-disabled"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="ai-answer-tabs"]').exists()).toBe(false);
  });

  it("loads AI Answer version diff and approves via InboxReleasePanel", async () => {
    const diffSpy = vi.spyOn(aiAnswerApi, "diffVersion").mockResolvedValue({
      base_version: "aa-main-v1",
      target_version: "aa-main-v2",
      changed_count: 1,
      system_prompt_lines: [
        { kind: "same", line: "You are a search assistant." },
        { kind: "remove", line: "Keep answers short." },
        { kind: "add", line: "Always cite source indices [1]." },
      ],
    });
    const approveSpy = vi.spyOn(aiAnswerApi, "approveVersion").mockResolvedValue({
      item: {} as never,
    });

    const i18n = createI18n({
      legacy: false,
      locale: "zh-CN",
      messages: { "zh-CN": zhCN, "en-US": enUS },
    });

    const inboxItem: InboxItem = {
      id: "ai_answer_version:ver_2",
      category: "release",
      sub_type: "ai_answer_version",
      priority: "P1",
      title: "aa-main-v2",
      summary: "AI Answer Prompt (pending_approval)",
      project_id: "proj_1",
      project_name: "Main",
      submitted_by: "usr_author",
      created_at: new Date().toISOString(),
      status: "pending_approval",
      can_act: true,
      target_route: "/rules/ai-answers?tab=versions&version=ver_2",
      meta: {
        profile_id: "prof_1",
        version_id: "ver_2",
        version: "aa-main-v2",
        approval_policy_mode: "dual_review",
      },
    };

    const wrapper = mount(InboxReleasePanel, {
      props: { item: inboxItem },
      global: { plugins: [i18n] },
    });
    await flushPromises();

    expect(diffSpy).toHaveBeenCalledWith("proj_1", "prof_1", "ver_2", "active");
    const diffEl = wrapper.find('[data-test="inbox-ai-answer-diff"]');
    expect(diffEl.exists()).toBe(true);
    expect(diffEl.text()).toContain("+ Always cite source indices [1].");

    await wrapper.find('[data-test="inbox-release-approve"]').trigger("click");
    await flushPromises();

    expect(approveSpy).toHaveBeenCalledWith("proj_1", "prof_1", "ver_2", undefined);
    expect(wrapper.emitted("acted")?.[0]).toEqual(["ai_answer_version:ver_2"]);

    diffSpy.mockRestore();
    approveSpy.mockRestore();
  });

  it("exposes AI Answer target in RoundCreateWizard only when opted in and submits to aiAnswerApi.createEvalRound", async () => {
    const provSpy = vi.spyOn(platformApi, "listLlmProviders").mockResolvedValue([]);
    const qsSpy = vi.spyOn(platformApi, "listQuerySets").mockResolvedValue([]);
    const eligSpy = vi
      .spyOn(rulesApi, "getEligibleOptions")
      .mockResolvedValue({ pipelines: [], rulesets: [] });
    const profSpy = vi.spyOn(aiAnswerApi, "listProfiles").mockResolvedValue({
      items: [
        {
          id: "prof_1",
          slug: "main-answer",
          name: "Main Answer",
          description: null,
          mode: "builtin_rag",
          external_endpoint_url: null,
          external_protocol: "verqua_ai_answer_v1_sse",
          active_version_id: "ver_1",
          active_version: "ap-main-answer-v1",
          trigger_policy: {},
          guardrails: {},
          enabled: true,
        },
      ],
    });
    const verSpy = vi.spyOn(aiAnswerApi, "listVersions").mockResolvedValue({
      items: [
        {
          id: "ver_1",
          profile_id: "prof_1",
          version: "ap-main-answer-v1",
          seq: 1,
          status: "active",
          system_prompt: "sys",
          user_template: "usr",
          context_strategy: {},
          model_config: {},
          gate_run_id: null,
          gate_status: null,
          submitted_by: null,
          approved_by: null,
          review_note: null,
          created_at: "",
        },
      ],
    });
    const createSpy = vi.spyOn(aiAnswerApi, "createEvalRound").mockResolvedValue({
      item: {
        round_id: "evr_ai_new",
        name: "AI Eval Test",
        created_at: "",
        summary: {
          item_count: 1,
          avg_faithfulness: 1,
          avg_citation_accuracy: 1,
          avg_relevance_completeness: 1,
          avg_trigger_appropriateness: 1,
          avg_safety_tone: 1,
          avg_overall_score: 1,
          severe_hallucination_count: 0,
          p95_ttft_ms: 10,
          avg_cost_usd: 0,
        },
      },
    });
    routerPushMock.mockClear();

    const makeProject = (enabled: boolean) => ({
      id: "proj_1",
      tenant_id: "ten_1",
      slug: "main",
      name: "Main",
      description: null,
      primary_connector_id: null,
      staging_connector_id: null,
      field_mapping: {},
      approval_policy: { mode: "dual_review" as const },
      ai_capabilities: {
        enabled: true,
        autopilot: true,
        diagnosis: true,
        eval_assist: true,
        experiment_assist: true,
        search_ai_answer: enabled,
      },
      status: "active" as const,
      is_default: true,
      created_at: "",
      updated_at: "",
    });

    const i18n = createI18n({
      legacy: false,
      locale: "zh-CN",
      messages: { "zh-CN": zhCN, "en-US": enUS },
    });

    // Opt-in OFF: target switcher must NOT render
    const piniaOff = createPinia();
    setActivePinia(piniaOff);
    const storeOff = useProjectStore();
    storeOff.projects = [makeProject(false)];
    storeOff.activeProjectId = "proj_1";
    const wrapperOff = mount(RoundCreateWizard, {
      props: { modelValue: true },
      global: { plugins: [piniaOff, i18n] },
    });
    await flushPromises();
    expect(wrapperOff.find('[data-test="wizard-eval-target"]').exists()).toBe(false);
    wrapperOff.unmount();

    // Opt-in ON: switch to ai_answer, pick queries, complete wizard
    const piniaOn = createPinia();
    setActivePinia(piniaOn);
    const storeOn = useProjectStore();
    storeOn.projects = [makeProject(true)];
    storeOn.activeProjectId = "proj_1";
    const wrapperOn = mount(RoundCreateWizard, {
      props: {
        modelValue: true,
        defaultName: "AI Eval Test",
        prefillQueries: ["降噪耳机怎么选"],
      },
      global: { plugins: [piniaOn, i18n] },
    });
    await flushPromises();

    const radioGroup = wrapperOn
      .findAllComponents({ name: "ElRadioGroup" })
      .find((c) => c.attributes("data-test") === "wizard-eval-target");
    expect(radioGroup).toBeDefined();
    await radioGroup!.vm.$emit("update:modelValue", "ai_answer");
    await flushPromises();

    expect(wrapperOn.find('[data-test="wizard-ai-answer-version-field"]').exists()).toBe(true);
    await wrapperOn.find('[data-test="wizard-next"]').trigger("click");
    await flushPromises();
    expect(wrapperOn.find('[data-test="wizard-ai-answer-rubric"]').exists()).toBe(true);
    await wrapperOn.find('[data-test="wizard-next"]').trigger("click");
    await flushPromises();
    await wrapperOn.find('[data-test="wizard-submit"]').trigger("click");
    await flushPromises();

    expect(createSpy).toHaveBeenCalledWith("proj_1", {
      name: "AI Eval Test",
      queries: ["降噪耳机怎么选"],
    });
    expect(routerPushMock).toHaveBeenCalledWith("/eval/rounds/evr_ai_new");

    wrapperOn.unmount();
    provSpy.mockRestore();
    qsSpy.mockRestore();
    eligSpy.mockRestore();
    profSpy.mockRestore();
    verSpy.mockRestore();
    createSpy.mockRestore();
  });

  it("supports AI Answer blind rating in EvalTasksPage, disagreement arbitration in EvalArbitrationPage, and ai_answer_5dim in EvalGateDetailPage", async () => {
    const cfgSpy = vi.spyOn(evalApi, "getProjectConfig").mockResolvedValue({} as never);
    const roundsSpy = vi.spyOn(evalApi, "listProjectRounds").mockResolvedValue([
      {
        id: "evr_ai_1",
        tenant_id: "ten_1",
        project_id: "proj_1",
        name: "AI Eval Round",
        status: "rating",
        mode: "ai_answer_5dim",
        eval_target: "ai_answer",
        config: "{}",
        created_at: "",
        completed_at: null,
      },
    ]);
    const taskSpy = vi.spyOn(aiAnswerApi, "getNextRatingTask").mockResolvedValue({
      task: {
        round_id: "evr_ai_1",
        round_name: "AI Eval Round",
        item_id: "eai_1",
        query: "降噪耳机怎么选",
        prompt_version: "ap-main-answer-v1",
        triggered: true,
        trigger_reason: "qa_intent",
        abstained: false,
        answer_text: "推荐 40dB 以上头戴式降噪耳机 [1]。",
        citations: [{ index: 1, source_type: "external_kb", source_id: "kb1", title: "指南", snippet: "40dB+" }],
        context_sources: ["faq-help-kb"],
        ttft_ms: 320,
        estimated_cost_usd: 0.0015,
      },
      pending_count: 1,
    });
    const scoreSpy = vi.spyOn(aiAnswerApi, "submitEvalScore").mockResolvedValue({
      id: "eas_1",
      overall_score: 0.9,
    });
    const arbNextSpy = vi.spyOn(aiAnswerApi, "getNextArbitrationCase").mockResolvedValue({
      case: {
        round_id: "evr_ai_1",
        round_name: "AI Eval Round",
        item_id: "eai_2",
        query: "保修政策",
        prompt_version: "ap-main-answer-v1",
        abstained: false,
        answer_text: "一年联保 [1]。",
        citations: [{ index: 1, source_type: "tool", source_id: "t1", title: "政策", snippet: "一年联保" }],
        disagreement_type: "llm_human_disagreement",
        ballots: [
          {
            label: "A",
            source: "llm",
            annotator_id: null,
            faithfulness: 0.95,
            citation_accuracy: 1,
            relevance_completeness: 0.9,
            trigger_appropriateness: 1,
            safety_tone: 1,
            severe_hallucination: false,
            overall_score: 0.96,
            rationale: "Grounded",
          },
          {
            label: "B",
            source: "human",
            annotator_id: "usr_1",
            faithfulness: 0.4,
            citation_accuracy: 0.5,
            relevance_completeness: 0.7,
            trigger_appropriateness: 1,
            safety_tone: 1,
            severe_hallucination: true,
            overall_score: 0.66,
            rationale: "Mismatch",
          },
        ],
      },
      pending_count: 1,
    });
    const arbSubmitSpy = vi.spyOn(aiAnswerApi, "submitArbitrationScore").mockResolvedValue({
      id: "eas_arb",
      overall_score: 0.85,
    });
    const gateSpy = vi.spyOn(evalApi, "getGate").mockResolvedValue({
      id: "gate_ai_1",
      gate_run_id: "gate_ai_1",
      tenant_id: "ten_1",
      project_id: "proj_1",
      mode: "ai_answer_5dim",
      status: "completed",
      verdict: "passed",
      source_ref: { kind: "ai_answer", prompt_version: "ap-main-answer-v1" },
      thresholds: { min_faithfulness: 0.8, max_severe_hallucinations: 0, min_relevance: 0.7, max_ttft_ms: 3500, max_cost_per_query_usd: 0.05 },
      metrics: { avg_faithfulness: 0.92, severe_hallucination_count: 0, avg_relevance_completeness: 0.88, p95_ttft_ms: 320, avg_cost_usd: 0.0015 },
      failed_checks: [],
      regressed_queries: [],
      created_at: "",
      updated_at: "",
    } as never);

    const pinia = createPinia();
    setActivePinia(pinia);
    const store = useProjectStore();
    store.projects = [
      {
        id: "proj_1",
        tenant_id: "ten_1",
        slug: "main",
        name: "Main",
        description: null,
        primary_connector_id: null,
        staging_connector_id: null,
        field_mapping: {},
        approval_policy: { mode: "dual_review" },
        ai_capabilities: {
          enabled: true,
          autopilot: true,
          diagnosis: true,
          eval_assist: true,
          experiment_assist: true,
          search_ai_answer: true,
        },
        status: "active",
        is_default: true,
        created_at: "",
        updated_at: "",
      },
    ];
    store.activeProjectId = "proj_1";
    store.loaded = true;

    const i18n = createI18n({
      legacy: false,
      locale: "zh-CN",
      messages: { "zh-CN": zhCN, "en-US": enUS },
    });

    // 1. EvalTasksPage AI Answer blind mode
    const tasksW = mount(EvalTasksPage, { global: { plugins: [pinia, i18n] } });
    await flushPromises();
    const taskRadio = tasksW
      .findAllComponents({ name: "ElRadioGroup" })
      .find((c) => c.attributes("data-test") === "tasks-target-switch");
    expect(taskRadio).toBeDefined();
    await taskRadio!.vm.$emit("update:modelValue", "ai_answer");
    await flushPromises();
    expect(tasksW.find('[data-test="ai-answer-task-card"]').exists()).toBe(true);
    await tasksW.find('[data-test="ai-answer-task-submit"]').trigger("click");
    await flushPromises();
    expect(scoreSpy).toHaveBeenCalledTimes(1);
    tasksW.unmount();

    // 2. EvalArbitrationPage AI Answer mode
    const arbW = mount(EvalArbitrationPage, { global: { plugins: [pinia, i18n] } });
    await flushPromises();
    const arbRadio = arbW
      .findAllComponents({ name: "ElRadioGroup" })
      .find((c) => c.attributes("data-test") === "arb-target-switch");
    expect(arbRadio).toBeDefined();
    await arbRadio!.vm.$emit("update:modelValue", "ai_answer");
    await flushPromises();
    expect(arbW.find('[data-test="ai-answer-arb-card"]').exists()).toBe(true);
    expect(arbW.find('[data-test="ai-arb-ballot-A"]').exists()).toBe(true);
    expect(arbW.find('[data-test="ai-arb-ballot-B"]').exists()).toBe(true);
    await arbW.find('[data-test="ai-answer-arb-rationale"]').setValue("Verified against tool policy");
    await arbW.find('[data-test="ai-answer-arb-submit"]').trigger("click");
    await flushPromises();
    expect(arbSubmitSpy).toHaveBeenCalledTimes(1);
    arbW.unmount();

    // 3. EvalGateDetailPage AI Answer 5-dim mode
    const gateW = mount(EvalGateDetailPage, { global: { plugins: [pinia, i18n] } });
    await flushPromises();
    expect(gateW.find('[data-test="gate-ai-answer-kpis"]').exists()).toBe(true);
    expect(gateW.find('[data-test="gate-create-ai-experiment-link"]').exists()).toBe(true);
    gateW.unmount();

    cfgSpy.mockRestore();
    roundsSpy.mockRestore();
    taskSpy.mockRestore();
    scoreSpy.mockRestore();
    arbNextSpy.mockRestore();
    arbSubmitSpy.mockRestore();
    gateSpy.mockRestore();
  });

  it("prefixes every aiAnswerApi request with /api/ and avoids double JSON.stringify", async () => {
    const calls: Array<{ url: string; body?: string }> = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      calls.push({
        url: String(input),
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    try {
      await aiAnswerApi.getNextRatingTask("proj_1", "evr_1");
      await aiAnswerApi.getNextArbitrationCase("proj_1");
      await aiAnswerApi.getResolutionMetrics("proj_1", 7);
      await aiAnswerApi.submitArbitrationScore("proj_1", "evr_1", "item_1", {
        faithfulness: 0.8,
        citation_accuracy: 1,
        relevance_completeness: 0.9,
        trigger_appropriateness: 1,
        safety_tone: 1,
        rationale: "confirmed",
      });

      expect(calls.map((c) => c.url)).toEqual([
        "/api/ai-answer/projects/proj_1/eval/tasks/next?round_id=evr_1",
        "/api/ai-answer/projects/proj_1/eval/arbitration/next",
        "/api/telemetry/metrics/ai-answer?project_id=proj_1&days=7",
        "/api/ai-answer/projects/proj_1/eval/rounds/evr_1/items/item_1/arbitrate",
      ]);
      const parsedBody = JSON.parse(calls[3]!.body!);
      expect(typeof parsedBody).toBe("object");
      expect(parsedBody.rationale).toBe("confirmed");
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
