import { readFileSync } from "node:fs";
import { join } from "node:path";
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

describe("LandingPage plain-language AI-Native layout", () => {
  it("renders minimal header, accessible plain-language copy, trace card, comparison section, 5-stage loop, and GitHub links", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp({ authenticated: false });
    const wrapper = await mountAt(ctx, "/");

    // Minimal header: no center nav links, no OSS chip
    expect(wrapper.find(".landing__nav-links").exists()).toBe(false);
    expect(wrapper.find(".landing__oss-chip").exists()).toBe(false);

    // Hero copy: starts with Verqua, plain language, no "会用 AI" or engineer requirement
    expect(wrapper.find("h1").text()).toBe("Verqua 让 AI 驱动搜索质量优化，诊断、修复、实验一步闭环。");
    expect(wrapper.find(".landing__eyebrow").text()).toBe("AI 驱动的搜索质量平台");
    const heroSubtitle = wrapper.find(".landing__subtitle").text();
    expect(heroSubtitle).toContain("产品或运营 + AI");
    expect(heroSubtitle).not.toContain("会用 AI");
    expect(heroSubtitle).not.toContain("工程师");
    expect(wrapper.findAll(".landing__actions .el-button")).toHaveLength(2);
    expect(wrapper.find(".landing__demo-note").text()).toContain("在线 Demo");

    // Plain-language diagnostic card using latest iPhone 18 Pro (no technical jargon)
    const traceCard = wrapper.find('[data-test="landing-trace-card"]');
    expect(traceCard.exists()).toBe(true);
    expect(traceCard.text()).toContain("AI 搜索诊断");
    expect(traceCard.text()).toContain("iphone18pro");
    expect(traceCard.text()).toContain("iPhone 18 Pro");
    expect(traceCard.text()).not.toContain("iphone16pro");
    expect(traceCard.findAll(".landing__result")).toHaveLength(3);
    expect(traceCard.text()).toContain("AI 诊断");
    expect(traceCard.text()).toContain("怎么改好");
    expect(traceCard.text()).not.toContain("write_confirm");
    expect(traceCard.text()).not.toContain("NDCG@10");

    // Section 2: plain-language 2-column comparison
    expect(wrapper.find(".landing__compare-card--legacy").exists()).toBe(true);
    const verquaCard = wrapper.find(".landing__compare-card--verqua");
    expect(verquaCard.exists()).toBe(true);
    expect(verquaCard.text()).toContain("产品或运营 + AI，当天就能闭环");
    expect(verquaCard.text()).not.toContain("会用 AI");
    expect(wrapper.find("#ai-native .landing__section-title").text()).toBe(
      "原来一个团队的活，现在 1–2 个人就能干完。",
    );

    // Footer license appears once; disclaimer stays in footer
    const footerLicense = wrapper.find(".landing__footer-license").text();
    expect(footerLicense).toBe("主平台 AGPL-3.0 · SDK Apache-2.0");
    expect(footerLicense.match(/AGPL-3\.0/g)).toHaveLength(1);
    expect(wrapper.find(".landing__footer-disclaimer").text()).toContain("请勿录入真实密钥");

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
    expect(wrapper.find("h1").text()).toBe(
      "Verqua drives search quality with AI—diagnose, fix, and test in one loop.",
    );
    expect(wrapper.find("h1").classes()).toContain("landing__title--en");
    expect(wrapper.find('[data-test="landing-demo-login"]').text()).toContain("Launch Live Demo");

    // Guard against the scoped CSS bug that clamped <html> width in English mode
    const landingSource = readFileSync(join(process.cwd(), "src/pages/LandingPage.vue"), "utf8");
    expect(landingSource).not.toContain(':global(html[lang^="en"])');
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
    expect(sdkCode).toContain("iphone18pro");
    expect(sdkCode).not.toContain("iphone16pro");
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
