import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createI18n } from "vue-i18n";
import { describe, expect, it, vi } from "vitest";
import enUS from "./locales/en-US";
import zhCN from "./locales/zh-CN";
import { buildSidebarSections } from "./navigation";
import InboxReleasePanel from "./components/inbox/InboxReleasePanel.vue";
import RulesAiAnswersPage from "./pages/rules/RulesAiAnswersPage.vue";
import { useProjectStore } from "./stores/project";
import { aiAnswerApi } from "./api/ai-answer";
import type { InboxItem } from "./api/ux/inbox";

vi.mock("vue-router", () => ({
  useRoute: () => ({ query: {} }),
  useRouter: () => ({ push: vi.fn() }),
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
});
