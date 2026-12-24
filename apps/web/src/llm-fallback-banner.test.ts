import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createTestApp,
  defaultMockHandler,
  installFetchMock,
  mountAt,
} from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

const completeDefaultProvider = {
  id: "llm-1",
  name: "主模型",
  kind: "openai_compatible",
  base_url: "https://api.example.com/v1",
  model: "gpt-4o-mini",
  is_default: true,
  has_api_key: true,
  created_at: "2026-12-15T08:00:00.000Z",
};

function mockProviders(items: Array<Record<string, unknown>>) {
  const requestedUrls: string[] = [];
  installFetchMock((url) => {
    requestedUrls.push(url);
    if (url.startsWith("/api/platform/llm-providers")) {
      return { body: { items } };
    }
    return defaultMockHandler(url);
  });
  return requestedUrls;
}

describe("LLM fallback guidance banner", () => {
  it("shows fallback guidance with an admin config link on overview when no default provider exists", async () => {
    const requestedUrls = mockProviders([]);
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");
    await flushPromises();

    const banner = wrapper.find('[data-test="llm-fallback-banner"]');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toContain("启发式兜底");
    const link = banner.find('[data-test="llm-config-link"]');
    expect(link.exists()).toBe(true);
    expect(link.attributes("href")).toBe("/admin/llm");
    expect(requestedUrls.some((url) => url.startsWith("/api/platform/llm-providers"))).toBe(true);
  });

  it("hides the config link for non-admin roles", async () => {
    mockProviders([]);
    const ctx = createTestApp({ role: "editor" });
    const wrapper = await mountAt(ctx, "/overview");
    await flushPromises();

    const banner = wrapper.find('[data-test="llm-fallback-banner"]');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toContain("启发式兜底");
    expect(banner.find('[data-test="llm-config-link"]').exists()).toBe(false);
  });

  it("hides the banner when a usable default provider exists", async () => {
    mockProviders([completeDefaultProvider]);
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");
    await flushPromises();

    expect(wrapper.find('[data-test="llm-fallback-banner"]').exists()).toBe(false);
  });

  it("shows the guidance on autopilot and inside the smart-add dialog", async () => {
    mockProviders([]);
    const autopilotCtx = createTestApp();
    const autopilot = await mountAt(autopilotCtx, "/overview/autopilot");
    await flushPromises();
    expect(autopilot.find('[data-test="llm-fallback-banner"]').exists()).toBe(true);

    const casesCtx = createTestApp();
    const cases = await mountAt(casesCtx, "/cases/items");
    await flushPromises();
    await cases.find('[data-test="badcase-smart-add-button"]').trigger("click");
    await flushPromises();
    const dialog = cases.find('[data-test="smart-add-dialog"]');
    expect(dialog.exists()).toBe(true);
    const banner = dialog.find('[data-test="llm-fallback-banner"]');
    expect(banner.exists()).toBe(true);
    expect(banner.text()).toContain("启发式兜底");
  });
});
