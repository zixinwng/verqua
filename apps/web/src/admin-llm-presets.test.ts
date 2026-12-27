import { flushPromises, type DOMWrapper, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LLM_PROVIDER_PRESETS } from "./pages/admin/llmProviderPresets";
import { createTestApp, defaultMockHandler, installFetchMock, mountAt, setControlValue, controlValue } from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function field(wrapper: VueWrapper, testId: string): DOMWrapper<Element> {
  const root = wrapper.find(`[data-test="${testId}"]`);
  expect(root.exists(), `missing field ${testId}`).toBe(true);
  const tag = root.element.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA") return root;
  const inner = root.find("input, textarea");
  if (inner.exists()) return inner;
  return root;
}

function fieldValue(wrapper: VueWrapper, testId: string): string {
  return String(controlValue(wrapper, testId) ?? "");
}

async function setField(wrapper: VueWrapper, testId: string, value: string) {
  await setControlValue(wrapper, testId, value);
}

async function selectOption(wrapper: VueWrapper, testId: string, label: string) {
  const root = wrapper.find(`[data-test="${testId}"]`);
  expect(root.exists(), `missing select ${testId}`).toBe(true);
  await root.find(".el-select__wrapper").trigger("click");
  await flushPromises();
  const options = Array.from(
    document.body.querySelectorAll(".el-select-dropdown__item"),
  ) as HTMLElement[];
  const target = options.find((item) => item.textContent?.trim() === label);
  expect(target, `option ${label} not found for ${testId}`).toBeTruthy();
  target!.click();
  await flushPromises();
}

describe("LLM provider presets", () => {
  it("ships built-in presets for common providers including DeepSeek and Kimi", () => {
    const ids = LLM_PROVIDER_PRESETS.map((preset) => preset.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "openai",
        "deepseek",
        "kimi",
        "opencode",
        "opencode_go",
        "qwen",
        "zhipu",
        "siliconflow",
      ]),
    );
    expect(LLM_PROVIDER_PRESETS.find((preset) => preset.id === "deepseek")).toMatchObject({
      kind: "openai_compatible",
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-flash",
    });
    expect(LLM_PROVIDER_PRESETS.find((preset) => preset.id === "kimi")).toMatchObject({
      kind: "openai_compatible",
      baseUrl: "https://api.moonshot.cn/v1",
      model: "kimi-k3.1-pro",
    });
    expect(LLM_PROVIDER_PRESETS.find((preset) => preset.id === "opencode")).toMatchObject({
      kind: "openai_compatible",
      baseUrl: "https://opencode.ai/inference/openai/v1",
      model: "deepseek-v4.1-flash",
    });
    expect(LLM_PROVIDER_PRESETS.find((preset) => preset.id === "opencode_go")).toMatchObject({
      kind: "openai_compatible",
      baseUrl: "https://opencode.ai/inference/go/openai/v1",
      model: "deepseek-v4.1-flash",
    });
  });

  it("fills DeepSeek and Kimi presets in the create dialog and submits them", async () => {
    const createdBodies: Array<Record<string, unknown>> = [];
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/platform/llm-providers" && method === "POST" && init.body) {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        createdBodies.push(body);
        return {
          body: {
            item: {
              id: `llm-${createdBodies.length}`,
              name: body.name,
              kind: body.kind,
              model: body.model,
              base_url: body.base_url ?? null,
              is_default: body.is_default,
              has_api_key: Boolean(body.api_key),
              created_at: "2026-12-24T08:00:00.000Z",
            },
          },
        };
      }
      if (url === "/api/platform/llm-providers") {
        return { body: { items: [] } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/llm");
    await wrapper.find('[data-test="llm-create"]').trigger("click");
    await flushPromises();

    await selectOption(wrapper, "llm-form-preset", "DeepSeek");
    expect(fieldValue(wrapper, "llm-form-name")).toBe("DeepSeek");
    expect(fieldValue(wrapper, "llm-form-base-url")).toBe("https://api.deepseek.com");
    expect(fieldValue(wrapper, "llm-form-model")).toBe("deepseek-flash");

    await selectOption(wrapper, "llm-form-preset", "Kimi");
    expect(fieldValue(wrapper, "llm-form-name")).toBe("Kimi");
    expect(fieldValue(wrapper, "llm-form-base-url")).toBe("https://api.moonshot.cn/v1");
    expect(fieldValue(wrapper, "llm-form-model")).toBe("kimi-k3.1-pro");

    await selectOption(wrapper, "llm-form-preset", "OpenCode");
    expect(fieldValue(wrapper, "llm-form-name")).toBe("OpenCode");
    expect(fieldValue(wrapper, "llm-form-base-url")).toBe(
      "https://opencode.ai/inference/openai/v1",
    );
    expect(fieldValue(wrapper, "llm-form-model")).toBe("deepseek-v4.1-flash");

    await selectOption(wrapper, "llm-form-preset", "OpenCode Go");
    expect(fieldValue(wrapper, "llm-form-name")).toBe("OpenCode Go");
    expect(fieldValue(wrapper, "llm-form-base-url")).toBe(
      "https://opencode.ai/inference/go/openai/v1",
    );
    expect(fieldValue(wrapper, "llm-form-model")).toBe("deepseek-v4.1-flash");

    await selectOption(wrapper, "llm-form-preset", "Kimi");
    await setField(wrapper, "llm-form-api-key", "sk-kimi-secret");
    await wrapper.find('[data-test="llm-form-submit"]').trigger("click");
    await flushPromises();

    expect(createdBodies).toHaveLength(1);
    expect(createdBodies[0]).toMatchObject({
      name: "Kimi",
      kind: "openai_compatible",
      model: "kimi-k3.1-pro",
      base_url: "https://api.moonshot.cn/v1",
      api_key: "sk-kimi-secret",
      is_default: true,
    });
  });

  it("does not auto-default a new provider when a usable default already exists", async () => {
    const createdBodies: Array<Record<string, unknown>> = [];
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/platform/llm-providers" && method === "POST" && init.body) {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        createdBodies.push(body);
        return {
          body: {
            item: {
              id: "llm-new",
              name: body.name,
              kind: body.kind,
              model: body.model,
              base_url: body.base_url ?? null,
              is_default: body.is_default,
              has_api_key: Boolean(body.api_key),
              created_at: "2026-12-24T08:00:00.000Z",
            },
          },
        };
      }
      if (url === "/api/platform/llm-providers") {
        return {
          body: {
            items: [
              {
                id: "llm-existing",
                name: "Existing Default",
                kind: "openai_compatible",
                base_url: "https://api.example.com/v1",
                model: "existing-model",
                is_default: true,
                has_api_key: true,
                created_at: "2026-12-20T08:00:00.000Z",
              },
            ],
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/llm");
    await wrapper.find('[data-test="llm-create"]').trigger("click");
    await flushPromises();
    await selectOption(wrapper, "llm-form-preset", "DeepSeek");
    await setField(wrapper, "llm-form-api-key", "sk-second-secret");
    await wrapper.find('[data-test="llm-form-submit"]').trigger("click");
    await flushPromises();

    expect(createdBodies).toHaveLength(1);
    expect(createdBodies[0]).toMatchObject({ is_default: false });
  });
});
