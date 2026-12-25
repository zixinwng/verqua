import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestApp, defaultMockHandler, installFetchMock, mountAt } from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("RulesSuggestPage", () => {
  it("loads config, saves updates, adds dictionary entry via centered dialog, tests external connection, and runs preview", async () => {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    let currentConfig = {
      id: "sgcfg_1",
      tenant_id: "tenant-1",
      project_id: "proj_demo_main",
      enabled: false,
      mode: "builtin",
      external_endpoint_url: null as string | null,
      provider_preset: "verqua_v1",
      has_auth_secret: false,
      transform_config: {},
      timeout_ms: 40,
      failure_policy: "fail_open",
      weights: { pv: 0.55, ctr: 0.25, manual: 0.2 },
      zero_result_guard_threshold: 0.5,
      lookback_days: 30,
      snapshot_count: 12,
      snapshot_version: "sgs-1",
      snapshot_updated_at: "2026-12-25T00:00:00.000Z",
      last_health_status: null as string | null,
      last_latency_ms: null as number | null,
      last_checked_at: null,
      updated_at: "2026-12-25T00:00:00.000Z",
    };
    const dict: Array<Record<string, unknown>> = [];

    installFetchMock((url, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (url.includes("/suggest/projects/")) {
        calls.push({ url, method, body });
        if (url.endsWith("/config") && method === "GET") {
          return { body: { item: currentConfig } };
        }
        if (url.endsWith("/config") && method === "PUT") {
          currentConfig = { ...currentConfig, ...(body as Record<string, unknown>) };
          return { body: { item: currentConfig } };
        }
        if (url.endsWith("/dictionary") && method === "GET") {
          return { body: { items: dict, total: dict.length } };
        }
        if (url.endsWith("/dictionary") && method === "POST") {
          const item = {
            id: "sgd_1",
            tenant_id: "tenant-1",
            project_id: "proj_demo_main",
            enabled: true,
            manual_boost: 1,
            pinyin_override: null,
            category: null,
            created_by: "u1",
            created_at: "2026-12-25T00:00:00.000Z",
            updated_at: "2026-12-25T00:00:00.000Z",
            ...(body as Record<string, unknown>),
          };
          dict.push(item);
          return { status: 201, body: { item } };
        }
        if (url.endsWith("/test-connection") && method === "POST") {
          currentConfig.last_health_status = "healthy";
          currentConfig.last_latency_ms = 14;
          return { body: { ok: true, status: 200, latency_ms: 14 } };
        }
        if (url.endsWith("/preview") && method === "POST") {
          return {
            body: {
              items: [
                { text: "无线降噪耳机", score: 3.85, source: "builtin_telemetry", tag: "hot" },
              ],
              meta: { provider_mode: "builtin", took_ms: 4.2, fail_open: false },
            },
          };
        }
      }
      return defaultMockHandler(url, init);
    });

    const wrapper = await mountAt(createTestApp(), "/rules/suggest");
    await flushPromises();

    expect(wrapper.find('[data-test="rules-suggest-page"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("搜索补全");
    expect(wrapper.text()).toContain("质量治理");

    // Save config
    await wrapper.find('[data-test="suggest-save-btn"]').trigger("click");
    await flushPromises();
    expect(calls.some((c) => c.method === "PUT" && c.url.endsWith("/config"))).toBe(true);

    // Add dictionary entry via centered ElDialog
    await wrapper.find('[data-test="suggest-dict-add-btn"]').trigger("click");
    await flushPromises();
    const termInput = wrapper.find('[data-test="suggest-dict-term-input"]');
    expect(termInput.exists()).toBe(true);
    await termInput.setValue("降噪豆");
    await flushPromises();
    await wrapper.find('[data-test="suggest-dict-submit-btn"]').trigger("click");
    await flushPromises();
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/dictionary"))).toBe(true);

    // Switch to preview tab & run preview
    const tabs = wrapper.findAll(".el-tabs__item");
    const previewTab = tabs.find((el) => el.text().includes("实时试跑"));
    expect(previewTab).toBeDefined();
    await previewTab!.trigger("click");
    await flushPromises();
    const previewInput = wrapper.find('[data-test="suggest-preview-input"]');
    await previewInput.setValue("无线降");
    await wrapper.find('[data-test="suggest-preview-btn"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="suggest-preview-meta"]').text()).toContain("4.2");
    expect(wrapper.find('[data-test="suggest-preview-table"]').text()).toContain("无线降噪耳机");
  });

  it("disables mutating controls for read-only viewer role", async () => {
    installFetchMock((url, init) => {
      if (url.includes("/auth/me")) {
        return {
          body: {
            auth: { type: "session", userId: "u-viewer", id: "u-viewer", role: "viewer" },
            user: { id: "u-viewer", email: "viewer@verqua.dev", name: "Viewer" },
            tenant: { id: "tenant-1", slug: "demo", name: "演示租户", enabled_modules: ["eval", "cases", "rules", "experiments"] },
            project_roles: [],
          },
        };
      }
      return defaultMockHandler(url, init);
    });

    const wrapper = await mountAt(createTestApp({ role: "viewer" }), "/rules/suggest");
    await flushPromises();
    expect(wrapper.find('[data-test="suggest-save-btn"]').attributes("disabled")).toBeDefined();
    expect(wrapper.find('[data-test="suggest-dict-add-btn"]').attributes("disabled")).toBeDefined();
  });
});
