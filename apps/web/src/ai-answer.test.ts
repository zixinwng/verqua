import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createI18n } from "vue-i18n";
import { describe, expect, it, vi } from "vitest";
import enUS from "./locales/en-US";
import zhCN from "./locales/zh-CN";
import { buildSidebarSections } from "./navigation";
import InboxReleasePanel from "./components/inbox/InboxReleasePanel.vue";
import RoundCreateWizard from "./components/eval/RoundCreateWizard.vue";
import RulesAiAnswersPage from "./pages/rules/RulesAiAnswersPage.vue";
import { useProjectStore } from "./stores/project";
import { aiAnswerApi } from "./api/ai-answer";
import { platformApi, rulesApi } from "./api/client";
import type { InboxItem } from "./api/ux/inbox";

const routerPushMock = vi.fn();
vi.mock("vue-router", () => ({
  useRoute: () => ({ query: {} }),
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
});
