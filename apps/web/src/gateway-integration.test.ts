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

function baseProjects() {
  return [
    {
      id: "proj_main",
      tenant_id: "tenant-1",
      slug: "main-search",
      name: "主搜",
      description: "主搜索项目",
      primary_connector_id: "con_demo_main",
      staging_connector_id: null,
      field_mapping: {},
      gateway_public_url: null,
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
      created_at: "2026-12-16T00:00:00.000Z",
      updated_at: "2026-12-16T00:00:00.000Z",
    },
    {
      id: "proj_ai",
      tenant_id: "tenant-1",
      slug: "ai-shop",
      name: "AI 导购",
      description: "开启 AI 回答项目",
      primary_connector_id: "con_demo_main",
      staging_connector_id: null,
      field_mapping: {},
      gateway_public_url: "https://gw-ai.verqua.internal",
      ai_capabilities: {
        enabled: true,
        autopilot: true,
        diagnosis: true,
        eval_assist: true,
        experiment_assist: true,
        search_ai_answer: true,
      },
      status: "active",
      is_default: false,
      created_at: "2026-12-16T00:00:00.000Z",
      updated_at: "2026-12-16T00:00:00.000Z",
    },
  ];
}

describe("gateway integration guide", () => {
  it("hides AI Answer endpoints/tab when search_ai_answer is off and shows fallback/suggest status", async () => {
    installFetchMock((url) => {
      if (url.includes("/api/platform/projects?") || url === "/api/platform/projects") {
        return { body: { items: baseProjects() } };
      }
      if (url === "/api/platform/gateways") return { body: { items: [] } };
      if (url.includes("/search-keys")) return { body: { items: [] } };
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/gateways?tab=integration&project=main-search");
    await flushPromises();

    expect(wrapper.find('[data-test="integration-fallback-alert"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="endpoint-url-search"]').text()).toBe(
      "http://127.0.0.1:8787/v1/projects/main-search/search",
    );
    expect(wrapper.find('[data-test="endpoint-url-ai-answer-stream"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="endpoint-url-ai-answer"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="suggest-disabled-link"]').attributes("href")).toContain(
      "/rules/suggest",
    );
    expect(wrapper.find('[data-test="integration-snippet-code"]').text()).toContain(
      "/v1/projects/main-search/search",
    );
    expect(wrapper.find('[data-test="integration-scenario-tabs"]').text()).not.toContain(
      "AI 回答流式渲染",
    );
  });

  it("shows AI Answer endpoints & tab when enabled and supports preview URL, saving URL, keys, and try-it", async () => {
    let patchedBody: Record<string, unknown> | null = null;
    let tryItBody: Record<string, unknown> | null = null;
    let revokedKeyId: string | null = null;
    const keys: Array<Record<string, unknown>> = [];

    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.includes("/api/platform/projects?") || url === "/api/platform/projects") {
        return { body: { items: baseProjects() } };
      }
      if (url === "/api/platform/projects/proj_ai" && method === "PATCH") {
        patchedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          body: {
            item: {
              ...baseProjects()[1],
              gateway_public_url: patchedBody.gateway_public_url,
            },
          },
        };
      }
      if (url === "/api/platform/projects/proj_ai/search-keys" && method === "GET") {
        return { body: { items: keys } };
      }
      if (url === "/api/platform/projects/proj_ai/search-keys" && method === "POST") {
        const req = JSON.parse(String(init.body)) as Record<string, unknown>;
        const item = {
          id: "sak_1",
          tenant_id: "tenant-1",
          project_id: "proj_ai",
          name: req.name,
          key_prefix: "vq_live_12345678",
          scopes: req.scopes,
          status: "active",
          expires_at: null,
          revoked_at: null,
          last_used_at: null,
          created_by: "u1",
          created_at: "2026-12-16T00:00:00.000Z",
        };
        keys.push(item);
        return { status: 201, body: { item, key: "vq_live_12345678abcdef" } };
      }
      if (url === "/api/platform/projects/proj_ai/search-keys/sak_1" && method === "DELETE") {
        revokedKeyId = "sak_1";
        keys[0] = { ...keys[0], status: "revoked" };
        return { body: { id: "sak_1", revoked: true, revoked_at: "2026-12-16T01:00:00.000Z", invalidated_gateways: 0 } };
      }
      if (url === "/api/platform/gateways/test-search" && method === "POST") {
        tryItBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          body: {
            ok: true,
            status: 200,
            target_url: "https://gw-ai.verqua.internal/v1/projects/ai-shop/search",
            latency_ms: 14,
            trace_id: "tr_live_99",
            headers: { "x-searchlab-trace-id": "tr_live_99", "content-type": "application/json" },
            summary: {
              took_ms: 12,
              total: 1,
              items_count: 1,
              ruleset_version: "rp-ai-v3",
              experiment_id: "exp_ai",
              variant_key: "treatment",
              ai_answer_eligible: true,
              has_ai_answer_ticket: true,
            },
            body: { total: 1, items: [{ item_id: "sku_ai_1", title: "XM5" }] },
          },
        };
      }
      if (url === "/api/platform/gateways") return { body: { items: [] } };
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/gateways?tab=integration&project=ai-shop");
    await flushPromises();

    // AI Answer endpoints & tab visible
    expect(wrapper.find('[data-test="endpoint-url-ai-answer-stream"]').text()).toBe(
      "https://gw-ai.verqua.internal/v1/projects/ai-shop/ai-answer/stream",
    );
    expect(wrapper.find('[data-test="endpoint-url-ai-answer"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="integration-scenario-tabs"]').text()).toContain(
      "AI 回答流式渲染",
    );

    // Live temporary preview URL override updates endpoints & snippets
    const previewInput = wrapper.find('[data-test="integration-preview-url-input"]');
    await previewInput.setValue("https://preview-gw.verqua.test");
    await flushPromises();
    expect(wrapper.find('[data-test="endpoint-url-search"]').text()).toBe(
      "https://preview-gw.verqua.test/v1/projects/ai-shop/search",
    );
    await wrapper.find('[data-test="integration-preview-url-reset"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="endpoint-url-search"]').text()).toBe(
      "https://gw-ai.verqua.internal/v1/projects/ai-shop/search",
    );

    // Save project gateway_public_url
    const savedInput = wrapper.find('[data-test="integration-saved-url-input"]');
    await savedInput.setValue("https://gw-prod.verqua.internal");
    await wrapper.find('[data-test="integration-saved-url-save"]').trigger("click");
    await flushPromises();
    expect(patchedBody).toEqual({ gateway_public_url: "https://gw-prod.verqua.internal" });

    // Create Search API Key -> one-time modal shown -> fill into Try-It
    await wrapper.find('[data-test="search-key-create-open"]').trigger("click");
    await flushPromises();
    await wrapper.find('[data-test="search-key-form-name"]').setValue("App Key");
    await wrapper.find('[data-test="search-key-form-submit"]').trigger("click");
    await flushPromises();

    const oneTimeInput = wrapper.find('[data-test="search-key-onetime-value"]');
    expect((oneTimeInput.element as HTMLInputElement).value).toBe("vq_live_12345678abcdef");
    await wrapper.find('[data-test="search-key-onetime-fill"]').trigger("click");
    await flushPromises();

    // Run Quick Try-It
    await wrapper.find('[data-test="try-it-submit"]').trigger("click");
    await flushPromises();
    expect(tryItBody).toMatchObject({
      project_id: "proj_ai",
      query: "降噪耳机",
      top_k: 5,
      api_key: "vq_live_12345678abcdef",
    });
    const resultText = wrapper.find('[data-test="try-it-result"]').text();
    expect(resultText).toContain("HTTP 200");
    expect(resultText).toContain("tr_live_99");
    expect(resultText).toContain("rp-ai-v3");
    expect(resultText).toContain("已签发");
    expect(wrapper.find('[data-test="try-it-raw-json"]').text()).toContain("sku_ai_1");

    expect(revokedKeyId).toBeNull();
  });

  it("AdminProjectsPage links directly to project integration guide", async () => {
    installFetchMock((url) => {
      if (url.includes("/api/platform/projects")) {
        return { body: { items: baseProjects() } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/projects");
    await flushPromises();

    await wrapper.find('[data-test="admin-project-integration-ai-shop"]').trigger("click");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/admin/gateways");
    expect(ctx.router.currentRoute.value.query).toMatchObject({
      tab: "integration",
      project: "ai-shop",
    });
  });
});
