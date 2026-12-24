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

function provider(overrides: Record<string, unknown> = {}) {
  return {
    id: "llm-1",
    name: "主模型",
    kind: "openai_compatible",
    base_url: "https://api.example.com/v1",
    model: "gpt-4o-mini",
    is_default: true,
    has_api_key: true,
    created_at: "2026-12-15T08:00:00.000Z",
    ...overrides,
  };
}

describe("Admin LLM provider connectivity test", () => {
  it("shows successful latency feedback and calls the provider test endpoint", async () => {
    const testedIds: string[] = [];
    const fetchMock = installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/platform/llm-providers" && method === "GET") {
        return { body: { items: [provider()] } };
      }
      if (url === "/api/platform/llm-providers/llm-1/test" && method === "POST") {
        testedIds.push("llm-1");
        return {
          body: { ok: true, latency_ms: 137, model: "gpt-4o-mini", status: 200 },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/llm");
    expect(wrapper.find("h1").text()).toBe("LLM 提供方");

    const testButton = wrapper.find('[data-test="llm-test-llm-1"]');
    expect(testButton.exists()).toBe(true);
    await testButton.trigger("click");
    await flushPromises();

    expect(testedIds).toEqual(["llm-1"]);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/platform/llm-providers/llm-1/test",
      expect.objectContaining({ method: "POST" }),
    );
    const text = `${wrapper.text()} ${document.body.textContent ?? ""}`;
    expect(text).toContain("连接成功");
    expect(text).toContain("137");
  });

  it("shows clear reasons for invalid key, missing model and timeout failures", async () => {
    const results: Record<string, Record<string, unknown>> = {
      "llm-401": {
        ok: false,
        latency_ms: 25,
        model: "gpt-4o-mini",
        error: "invalid_api_key",
        status: 401,
      },
      "llm-404": {
        ok: false,
        latency_ms: 30,
        model: "missing-model",
        error: "model_not_found",
        status: 404,
      },
      "llm-timeout": {
        ok: false,
        latency_ms: 8000,
        model: "gpt-4o-mini",
        error: "timeout",
      },
    };
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/platform/llm-providers" && method === "GET") {
        return {
          body: {
            items: [
              provider({ id: "llm-401", name: "密钥错误" }),
              provider({ id: "llm-404", name: "模型不存在" }),
              provider({ id: "llm-timeout", name: "超时模型" }),
            ],
          },
        };
      }
      const match = /^\/api\/platform\/llm-providers\/([^/]+)\/test$/u.exec(url);
      if (match && method === "POST") {
        return { body: results[match[1]!] ?? { ok: false, error: "unknown" } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/llm");

    await wrapper.find('[data-test="llm-test-llm-401"]').trigger("click");
    await flushPromises();
    expect(document.body.textContent ?? "").toContain("401 密钥无效");

    await wrapper.find('[data-test="llm-test-llm-404"]').trigger("click");
    await flushPromises();
    expect(document.body.textContent ?? "").toContain("404 模型不存在");

    await wrapper.find('[data-test="llm-test-llm-timeout"]').trigger("click");
    await flushPromises();
    expect(document.body.textContent ?? "").toContain("请求超时");
  });
});
