import { flushPromises, mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "vue-i18n";
import ElementPlus from "element-plus";
import type { UIMessage } from "ai";
import AssistantMessageList from "./components/assistant/AssistantMessageList.vue";
import AssistantToolStepCard from "./components/assistant/AssistantToolStepCard.vue";
import AutopilotRuleTuneDialog from "./components/autopilot/AutopilotRuleTuneDialog.vue";
import AutopilotRunProgressCard from "./components/autopilot/AutopilotRunProgressCard.vue";
import AdminProjectsPage from "./pages/admin/AdminProjectsPage.vue";
import { useProjectStore } from "./stores/project";
import enUS from "./locales/en-US";
import zhCN from "./locales/zh-CN";
import { createTestApp, defaultMockHandler, installFetchMock, mountAt } from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function makeI18n() {
  return createI18n({
    legacy: false,
    locale: "zh-CN",
    messages: { "zh-CN": zhCN, "en-US": enUS },
  });
}

describe("home AI assistant and project AI capability UI", () => {
  it("renders empty assistant home with live status pulse bar and quick prompts", async () => {
    installFetchMock((url) => {
      if (url.startsWith("/api/platform/llm-providers")) {
        return {
          body: {
            items: [
              {
                id: "llm_1",
                name: "Default",
                kind: "openai_compatible",
                base_url: "https://api.example.com/v1",
                model: "gpt-4o-mini",
                is_default: true,
                has_api_key: true,
              },
            ],
          },
        };
      }
      if (url.startsWith("/api/overview")) {
        return {
          body: {
            health: {
              ctr: { value: 0.145 },
              zero_result_rate: { value: 0.032 },
              guardrail_alerts: [{ alert_id: "a1" }],
            },
            inbox: { items: [], total: 4 },
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/assistant");
    await flushPromises();

    expect(wrapper.find('[data-test="assistant-home-page"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="assistant-empty-state"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="assistant-pulse-bar"]').text()).toContain("14.5%");
    expect(wrapper.find('[data-test="assistant-pulse-bar"]').text()).toContain("3.2%");
    expect(wrapper.find('[data-test="assistant-quick-prompt-urgent"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="assistant-quick-prompt-eval"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="assistant-quick-prompt-report"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="assistant-quick-prompt-zero"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="assistant-view-overview"]').attributes("href")).toBe(
      "/overview",
    );
    // Sidebar shows both AI 助手 and 健康度总览
    expect(wrapper.findAll(".sl-nav__link").map((l) => l.text())).toEqual([
      "AI 助手",
      "健康度总览",
    ]);
  });

  it("shows degraded banner and disables input when LLM provider is not configured", async () => {
    installFetchMock((url) => {
      if (url.startsWith("/api/platform/llm-providers")) {
        return { body: { items: [] } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/assistant");
    await flushPromises();

    expect(wrapper.find('[data-test="assistant-llm-missing-banner"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="assistant-input"]').attributes("disabled")).toBeDefined();
  });

  it("shows AI disabled banner when active project master AI switch is off", async () => {
    installFetchMock((url) => {
      if (url.startsWith("/api/platform/projects")) {
        return {
          body: {
            items: [
              {
                id: "proj_demo_main",
                tenant_id: "tenant-1",
                slug: "main",
                name: "主搜",
                description: null,
                primary_connector_id: null,
                staging_connector_id: null,
                field_mapping: {},
                ai_capabilities: {
                  enabled: false,
                  autopilot: true,
                  diagnosis: true,
                  eval_assist: true,
                  experiment_assist: true,
                  search_ai_answer: false,
                },
                status: "active",
                is_default: true,
                created_at: "2026-01-01T00:00:00.000Z",
                updated_at: "2026-01-01T00:00:00.000Z",
              },
            ],
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/assistant");
    await flushPromises();

    expect(wrapper.find('[data-test="assistant-ai-disabled-banner"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="assistant-input"]').attributes("disabled")).toBeDefined();
  });

  it("renders collapsible L0 tool step and interactive L1 approval confirmation card", async () => {
    const i18n = makeI18n();
    const step = mount(AssistantToolStepCard, {
      props: {
        part: {
          type: "tool-get_overview_summary",
          toolCallId: "tc_read_1",
          state: "output-available",
          input: { days: 7 },
          output: { ok: true },
        },
      },
      global: { plugins: [i18n, ElementPlus] },
    });
    expect(step.find('[data-test="assistant-tool-step"]').text()).toContain("获取搜索概览摘要");
    expect(step.find("details").attributes("open")).toBeUndefined();

    const approval = mount(AssistantToolStepCard, {
      props: {
        projectName: "主搜",
        part: {
          type: "tool-create_eval_round",
          toolCallId: "tc_write_1",
          state: "approval-requested",
          input: { name: "Regression Round", mode: "human" },
          approval: { id: "apr_1" },
        },
      },
      global: { plugins: [i18n, ElementPlus] },
    });
    expect(approval.find('[data-test="assistant-tool-approval-card"]').exists()).toBe(true);
    await approval.find('[data-test="assistant-tool-approve"]').trigger("click");
    expect(approval.emitted("approve")).toEqual([["apr_1"]]);
    await approval.find('[data-test="assistant-tool-deny"]').trigger("click");
    expect(approval.emitted("deny")).toEqual([["apr_1"]]);
  });

  it("renders Markdown report actions and strips unsafe HTML", () => {
    const i18n = makeI18n();
    const longReport =
      "## 7 日报告\n\n| 指标 | 数值 |\n| --- | --- |\n| CTR | 14.5% |\n\n<script>alert(1)</script>\n\n" +
      "A".repeat(260);
    const messages: UIMessage[] = [
      { id: "m1", role: "assistant", parts: [{ type: "text", text: longReport }] },
    ];
    const wrapper = mount(AssistantMessageList, {
      props: { messages },
      global: {
        plugins: [i18n, ElementPlus, createPinia()],
        mocks: { $router: { push: vi.fn() } },
        stubs: { RouterLink: true },
      },
    });
    expect(wrapper.html()).not.toContain("<script>");
    expect(wrapper.find("table").exists()).toBe(true);
    expect(wrapper.find('[data-test="assistant-copy-markdown"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="assistant-export-markdown"]').exists()).toBe(true);
  });

  it("renders project AI capability status badge and preserves sub-switches when toggling master off", async () => {
    installFetchMock((url) => {
      if (url.startsWith("/api/platform/projects")) {
        return {
          body: {
            items: [
              {
                id: "proj_1",
                tenant_id: "tenant-1",
                slug: "main",
                name: "主搜",
                description: null,
                primary_connector_id: null,
                staging_connector_id: null,
                field_mapping: {},
                ai_capabilities: {
                  enabled: true,
                  autopilot: false,
                  diagnosis: true,
                  eval_assist: true,
                  experiment_assist: true,
                  search_ai_answer: false,
                },
                status: "active",
                is_default: true,
                created_at: "2026-01-01T00:00:00.000Z",
                updated_at: "2026-01-01T00:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url.startsWith("/api/platform/connectors")) return { body: { items: [] } };
      if (url.startsWith("/api/platform/llm-providers")) return { body: { items: [] } };
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/projects");
    await flushPromises();
    expect(wrapper.find('[data-test="admin-projects-ai-main"]').text()).toContain("部分开启（3/5）");
    await wrapper.find('[data-test="admin-project-edit-main"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="admin-project-ai-no-llm"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="admin-project-ai-enabled"]').exists()).toBe(true);
    expect(AdminProjectsPage).toBeTruthy();
  });

  it("disables Autopilot resume and tune save buttons when autopilot AI capability is off", async () => {
    const pinia = createPinia();
    const i18n = makeI18n();
    const projectStore = useProjectStore(pinia);
    projectStore.projects = [
      {
        id: "proj_off",
        tenant_id: "tenant-1",
        slug: "off",
        name: "Disabled AI",
        description: null,
        primary_connector_id: null,
        staging_connector_id: null,
        field_mapping: {},
        ai_capabilities: {
          enabled: true,
          autopilot: false,
          diagnosis: true,
          eval_assist: true,
          experiment_assist: true,
          search_ai_answer: false,
        },
        status: "active",
        is_default: true,
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
      },
    ];
    projectStore.activeProjectId = "proj_off";

    const card = mount(AutopilotRunProgressCard, {
      props: {
        run: {
          run_id: "run_1",
          tenant_id: "tenant-1",
          project_id: "proj_off",
          ruleset_id: "rs_1",
          status: "waiting_gate",
          steps: [],
          created_at: "2026-01-01T00:00:00.000Z",
          updated_at: "2026-01-01T00:00:00.000Z",
        } as any,
      },
      global: { plugins: [pinia, i18n, ElementPlus], stubs: { RouterLink: true } },
    });
    expect(card.find('[data-test="autopilot-resume-run_1"]').attributes("disabled")).toBeDefined();

    const tune = mount(AutopilotRuleTuneDialog, {
      props: {
        visible: true,
        rules: [
          {
            index: 0,
            type: "synonym",
            match: { mode: "exact", pattern: "phone" },
            priority: 10,
            payload: { terms: ["mobile"] },
            confidence: 0.9,
            needs_review: false,
            reason: "test",
            source_case_id: null,
          },
        ],
      },
      global: {
        plugins: [pinia, i18n, ElementPlus],
        stubs: { ElDialog: { template: '<div><slot /><slot name="footer" /></div>' } },
      },
    });
    expect(tune.find('[data-test="autopilot-tune-save"]').attributes("disabled")).toBeDefined();
  });

  it("collapses multi-step reasoning and read tools into one disclosure while keeping approval cards top-level", async () => {
    const i18n = makeI18n();
    const messages: UIMessage[] = [
      {
        id: "m_multi",
        role: "assistant",
        parts: [
          { type: "step-start" },
          { type: "reasoning", text: "Checking overview first." },
          {
            type: "tool-get_overview_summary",
            toolCallId: "tc_1",
            state: "output-available",
            input: { days: 7 },
            output: { ok: true },
          },
          { type: "step-start" },
          { type: "reasoning", text: "Now checking clusters." },
          {
            type: "tool-list_clusters",
            toolCallId: "tc_2",
            state: "output-available",
            input: { limit: 8 },
            output: { items: [] },
          },
          {
            type: "tool-create_eval_round",
            toolCallId: "tc_apr",
            state: "approval-requested",
            input: { name: "Regression Round" },
            approval: { id: "apr_top" },
          },
          { type: "text", text: "Here is the summary." },
        ] as unknown as UIMessage["parts"],
      },
    ];

    const wrapper = mount(AssistantMessageList, {
      props: { messages, projectName: "主搜" },
      global: {
        plugins: [i18n, ElementPlus, createPinia()],
        mocks: { $router: { push: vi.fn() } },
        stubs: { RouterLink: true },
      },
    });

    const groups = wrapper.findAll('[data-test="assistant-process-group"]');
    expect(groups).toHaveLength(1);
    expect(groups[0]!.attributes("open")).toBeUndefined();
    expect(groups[0]!.find('[data-test="assistant-process-summary"]').text()).toContain(
      "已调用 2 个工具",
    );
    expect(groups[0]!.find('[data-test="assistant-process-summary"]').text()).toContain(
      "含思考过程",
    );

    // Approval card remains top-level, outside the collapsed process group.
    expect(wrapper.find('[data-test="assistant-tool-approval-card"]').exists()).toBe(true);
    expect(groups[0]!.find('[data-test="assistant-tool-approval-card"]').exists()).toBe(false);

    // Expanding reveals reasoning blocks and tool steps.
    const detailsEl = groups[0]!.element as HTMLDetailsElement;
    detailsEl.open = true;
    await groups[0]!.trigger("toggle");
    expect(groups[0]!.findAll('[data-test="assistant-reasoning-block"]')).toHaveLength(2);
    expect(groups[0]!.findAll('[data-test="assistant-tool-step"]')).toHaveLength(2);
  });

  it("shows incomplete notice with retry when tools finish without trailing text, and hides it while streaming or awaiting approval", async () => {
    const i18n = makeI18n();
    const toolOnlyMessage: UIMessage[] = [
      {
        id: "m_incomplete",
        role: "assistant",
        parts: [
          { type: "text", text: "我来查一下。" },
          {
            type: "tool-list_clusters",
            toolCallId: "tc_only",
            state: "output-available",
            input: { limit: 8 },
            output: { items: [] },
          },
        ] as unknown as UIMessage["parts"],
      },
    ];

    const incompleteWrapper = mount(AssistantMessageList, {
      props: { messages: toolOnlyMessage, streaming: false, hasError: false },
      global: {
        plugins: [i18n, ElementPlus, createPinia()],
        mocks: { $router: { push: vi.fn() } },
        stubs: { RouterLink: true },
      },
    });
    expect(incompleteWrapper.find('[data-test="assistant-incomplete-notice"]').exists()).toBe(true);
    await incompleteWrapper.find('[data-test="assistant-incomplete-regenerate"]').trigger("click");
    expect(incompleteWrapper.emitted("regenerate")).toEqual([[]]);

    const streamingWrapper = mount(AssistantMessageList, {
      props: { messages: toolOnlyMessage, streaming: true, hasError: false },
      global: {
        plugins: [i18n, ElementPlus, createPinia()],
        mocks: { $router: { push: vi.fn() } },
        stubs: { RouterLink: true },
      },
    });
    expect(streamingWrapper.find('[data-test="assistant-incomplete-notice"]').exists()).toBe(false);
    expect(streamingWrapper.find('[data-test="assistant-streaming-indicator"]').exists()).toBe(true);

    const approvalMessages: UIMessage[] = [
      {
        id: "m_apr",
        role: "assistant",
        parts: [
          {
            type: "tool-create_eval_round",
            toolCallId: "tc_apr_only",
            state: "approval-requested",
            input: { name: "Eval" },
            approval: { id: "apr_only" },
          },
        ] as unknown as UIMessage["parts"],
      },
    ];
    const approvalWrapper = mount(AssistantMessageList, {
      props: { messages: approvalMessages, streaming: false, hasError: false },
      global: {
        plugins: [i18n, ElementPlus, createPinia()],
        mocks: { $router: { push: vi.fn() } },
        stubs: { RouterLink: true },
      },
    });
    expect(approvalWrapper.find('[data-test="assistant-incomplete-notice"]').exists()).toBe(false);
  });

  it("does not submit chat message when pressing Enter during IME composition", async () => {
    const fetchMock = installFetchMock((url) => {
      if (url.startsWith("/api/platform/llm-providers")) {
        return {
          body: {
            items: [
              {
                id: "llm_1",
                name: "Default",
                kind: "openai_compatible",
                base_url: "https://api.example.com/v1",
                model: "gpt-4o-mini",
                is_default: true,
                has_api_key: true,
              },
            ],
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/assistant");
    await flushPromises();

    const textarea = wrapper.find('[data-test="assistant-input"]');
    await textarea.setValue("搜索质量诊断");
    await textarea.trigger("keydown", { key: "Enter", isComposing: true });
    await textarea.trigger("keydown", { key: "Enter", keyCode: 229 });
    await flushPromises();

    const chatCalls = fetchMock.mock.calls.filter(([input]) =>
      String(input).includes("/api/platform/assistant/chat"),
    );
    expect(chatCalls).toHaveLength(0);
    expect((textarea.element as HTMLTextAreaElement).value).toBe("搜索质量诊断");
  });
});
