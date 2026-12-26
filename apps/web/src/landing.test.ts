import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "./i18n";
import { createTestApp, defaultMockHandler, installFetchMock, mountAt } from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setLocale("zh-CN");
  document.documentElement.classList.remove("dark");
  window.localStorage.clear();
});

describe("LandingPage AI-Native & Human-in-the-Loop redesign", () => {
  it("renders key value proposition, pillars, 5-stage loop, and GitHub links in zh-CN and en-US", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp({ authenticated: false });
    const wrapper = await mountAt(ctx, "/");

    expect(wrapper.find("h1").text()).toBe("1–2 个人，撑起整支搜索质量团队。");
    expect(wrapper.find('[data-test="landing-ai-showcase"]').exists()).toBe(true);
    for (const pillar of ["gate", "confirm", "approval"]) {
      expect(wrapper.find(`[data-test="landing-pillar-${pillar}"]`).exists()).toBe(true);
    }
    for (const key of ["eval", "cases", "rules", "experiments", "gateway"]) {
      expect(wrapper.find(`[data-test="landing-feature-${key}"]`).exists()).toBe(true);
    }
    for (const id of ["landing-github-nav", "landing-github-hero", "landing-github-cta"]) {
      const link = wrapper.find(`[data-test="${id}"]`);
      expect(link.exists()).toBe(true);
      expect(link.attributes("href")).toBe("https://github.com/zixinwng/verqua");
      expect(link.attributes("target")).toBe("_blank");
      expect(link.attributes("rel")).toBe("noopener noreferrer");
    }

    await wrapper.find('[data-test="locale-toggle"]').trigger("click");
    await flushPromises();
    expect(wrapper.find("h1").text()).toBe("Run a full search quality team with 1–2 engineers.");
    expect(wrapper.find('[data-test="landing-demo-login"]').text()).toContain("Launch Live Demo");
  });

  it("switches AI showcase tabs with real MCP tool names and write_confirm gate", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp({ authenticated: false });
    const wrapper = await mountAt(ctx, "/");

    const assistantPane = wrapper.find('[data-test="landing-ai-pane-assistant"]');
    expect(assistantPane.exists()).toBe(true);
    expect(assistantPane.text()).toContain("get_overview_summary");
    expect(assistantPane.text()).toContain('auto_diagnose_query("iphone16pro")');
    expect(assistantPane.text()).toContain("suggest_rules");
    expect(assistantPane.text()).toContain('preview_sandbox("iphone16pro")');
    expect(assistantPane.text()).toContain("write_confirm");

    await wrapper.find('[data-test="landing-ai-tab-autopilot"] input').setValue();
    await flushPromises();
    const autopilotPane = wrapper.find('[data-test="landing-ai-pane-autopilot"]');
    expect(autopilotPane.exists()).toBe(true);
    expect(autopilotPane.text()).toContain("NDCG@10 +0.18");
    expect(autopilotPane.text()).toContain("iphone16pro");

    await wrapper.find('[data-test="landing-ai-tab-ai_answer"] input').setValue();
    await flushPromises();
    const aiAnswerPane = wrapper.find('[data-test="landing-ai-pane-ai_answer"]');
    expect(aiAnswerPane.exists()).toBe(true);
    expect(aiAnswerPane.text()).toContain("TTFT 310ms");
    expect(aiAnswerPane.text()).toContain("防虹吸护栏");
  });

  it("switches self-host code tabs and copies the active snippet", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp({ authenticated: false });
    const wrapper = await mountAt(ctx, "/");

    expect(wrapper.find('[data-test="landing-selfhost-code"]').text()).toContain(
      "docker compose --profile demo up -d --build",
    );

    await wrapper.find('[data-test="landing-selfhost-tab-local"] input').setValue();
    await flushPromises();
    expect(wrapper.find('[data-test="landing-selfhost-code"]').text()).toContain(
      "pnpm dev:fullstack",
    );

    await wrapper.find('[data-test="landing-selfhost-tab-sdk"] input').setValue();
    await flushPromises();
    const sdkCode = wrapper.find('[data-test="landing-selfhost-code"]').text();
    expect(sdkCode).toContain("createVerquaClient");
    expect(sdkCode).toContain("trackGatewayClick");
    expect(sdkCode).toContain("serp.meta.trace_id");

    await wrapper.find('[data-test="landing-selfhost-copy"]').trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith(sdkCode);
  });

  it("toggles dark theme and persists verqua-theme in localStorage", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp({ authenticated: false });
    const wrapper = await mountAt(ctx, "/");

    expect(document.documentElement.classList.contains("dark")).toBe(false);
    await wrapper.find('[data-test="landing-theme-toggle"]').trigger("click");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(window.localStorage.getItem("verqua-theme")).toBe("dark");

    await wrapper.find('[data-test="landing-theme-toggle"]').trigger("click");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(window.localStorage.getItem("verqua-theme")).toBe("light");
  });

  it("routes authenticated console CTA to /assistant", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp({ authenticated: true });
    const wrapper = await mountAt(ctx, "/");

    await wrapper.find('[data-test="landing-console"]').trigger("click");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/assistant");
  });
});
