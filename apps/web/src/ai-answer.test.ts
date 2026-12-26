import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createI18n } from "vue-i18n";
import { describe, expect, it, vi } from "vitest";
import enUS from "./locales/en-US";
import zhCN from "./locales/zh-CN";
import { buildSidebarSections } from "./navigation";
import RulesAiAnswersPage from "./pages/rules/RulesAiAnswersPage.vue";
import { useProjectStore } from "./stores/project";

vi.mock("vue-router", () => ({
  useRoute: () => ({ query: {} }),
  useRouter: () => ({ push: vi.fn() }),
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
});
