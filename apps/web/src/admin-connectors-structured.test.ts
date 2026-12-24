import { flushPromises, type DOMWrapper, type VueWrapper } from "@vue/test-utils";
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

function field(wrapper: VueWrapper, testId: string): DOMWrapper<Element> {
  const root = wrapper.find(`[data-test="${testId}"]`);
  expect(root.exists(), `missing field ${testId}`).toBe(true);
  const tag = root.element.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA") return root;
  const inner = root.find("input, textarea");
  if (inner.exists()) return inner;
  return root;
}

async function setField(wrapper: VueWrapper, testId: string, value: string) {
  await field(wrapper, testId).setValue(value);
}

function fieldValue(wrapper: VueWrapper, testId: string): string {
  return (field(wrapper, testId).element as HTMLInputElement | HTMLTextAreaElement).value;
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

async function mountConnectors(
  connectors: Array<Record<string, unknown>> = [],
): Promise<{
  wrapper: VueWrapper;
  createdBodies: Array<Record<string, unknown>>;
  updatedBodies: Array<{ id: string; body: Record<string, unknown> }>;
}> {
  const createdBodies: Array<Record<string, unknown>> = [];
  const updatedBodies: Array<{ id: string; body: Record<string, unknown> }> = [];
  installFetchMock((url, init) => {
    const method = init.method ?? "GET";
    if (url === "/api/platform/connectors" && method === "POST" && init.body) {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      createdBodies.push(body);
      return {
        body: {
          item: {
            id: `con-created-${createdBodies.length}`,
            name: body.name,
            type: body.type,
            config: body.config,
            is_default: body.is_default,
            has_secret: Boolean(body.secrets),
            created_at: "2026-12-24T00:00:00.000Z",
            updated_at: "2026-12-24T00:00:00.000Z",
          },
        },
      };
    }
    if (url.startsWith("/api/platform/connectors/") && method === "PATCH" && init.body) {
      const id = url.split("/")[4]!;
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      updatedBodies.push({ id, body });
      return {
        body: {
          item: {
            ...connectors.find((item) => item.id === id),
            ...body,
            has_secret: Boolean(body.secrets),
            updated_at: "2026-12-24T00:00:00.000Z",
          },
        },
      };
    }
    if (url === "/api/platform/connectors") {
      return { body: { items: connectors } };
    }
    return defaultMockHandler(url);
  });
  const ctx = createTestApp();
  const wrapper = await mountAt(ctx, "/admin/connectors");
  return { wrapper, createdBodies, updatedBodies };
}

describe("Admin connectors structured form", () => {
  it("switches default templates on create and submits elasticsearch structured config", async () => {
    const { wrapper, createdBodies } = await mountConnectors();
    await wrapper.find('[data-test="connector-create"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="connector-structured-form"]').exists()).toBe(true);
    expect(fieldValue(wrapper, "connector-form-base-url")).toBe("http://127.0.0.1:7801");
    expect(wrapper.find('[data-test="connector-form-index"]').exists()).toBe(false);

    await selectOption(wrapper, "connector-form-type", "elasticsearch");
    expect(fieldValue(wrapper, "connector-form-base-url")).toBe("http://127.0.0.1:9200");
    expect(fieldValue(wrapper, "connector-form-index")).toBe("products");
    expect(fieldValue(wrapper, "connector-form-timeout")).toBe("5000");
    expect(JSON.parse(fieldValue(wrapper, "connector-form-config"))).toMatchObject({
      baseUrl: "http://127.0.0.1:9200",
      index: "products",
      timeoutMs: 5000,
    });

    await setField(wrapper, "connector-form-name", "ES 主集群");
    await setField(wrapper, "connector-form-base-url", "https://es.example.com");
    await selectOption(wrapper, "connector-form-auth-mode", "API Key");
    await setField(wrapper, "connector-form-api-key", "es-secret-key");
    await wrapper.find('[data-test="connector-form-submit"]').trigger("click");
    await flushPromises();

    expect(createdBodies).toHaveLength(1);
    expect(createdBodies[0]).toMatchObject({
      name: "ES 主集群",
      type: "elasticsearch",
      config: {
        baseUrl: "https://es.example.com",
        index: "products",
        timeoutMs: 5000,
      },
      secrets: { api_key: "es-secret-key" },
      is_default: false,
    });
  });

  it("builds valid rest_json config from endpoint, path, method and custom header fields", async () => {
    const { wrapper, createdBodies } = await mountConnectors();
    await wrapper.find('[data-test="connector-create"]').trigger("click");
    await flushPromises();

    await selectOption(wrapper, "connector-form-type", "rest_json");
    expect(fieldValue(wrapper, "connector-form-base-url")).toBe("http://127.0.0.1:8080");
    expect(fieldValue(wrapper, "connector-form-path")).toBe("/search");
    expect(fieldValue(wrapper, "connector-form-timeout")).toBe("5000");

    await setField(wrapper, "connector-form-name", "REST 搜索");
    await setField(wrapper, "connector-form-base-url", "https://api.example.com");
    await setField(wrapper, "connector-form-path", "/v2/search");
    await selectOption(wrapper, "connector-form-method", "GET");
    await selectOption(wrapper, "connector-form-auth-mode", "自定义 Header");
    await setField(wrapper, "connector-form-header-name", "X-API-Key");
    await setField(wrapper, "connector-form-header-value", "header-secret");
    await wrapper.find('[data-test="connector-form-submit"]').trigger("click");
    await flushPromises();

    expect(createdBodies).toHaveLength(1);
    const body = createdBodies[0]!;
    expect(body).toMatchObject({
      name: "REST 搜索",
      type: "rest_json",
      config: {
        endpoint: "https://api.example.com/v2/search",
        request: {
          url: "https://api.example.com/v2/search",
          method: "GET",
        },
        response: {
          items_path: "items",
          fields: { item_id: "item_id", title: "title", price: "price" },
        },
        headers: { "X-API-Key": "header-secret" },
        timeoutMs: 5000,
      },
      is_default: false,
    });
    expect(body.secrets ?? null).toBeNull();
  });

  it("hydrates structured fields on edit, maps basic auth secrets and preserves custom keys", async () => {
    const { wrapper, updatedBodies } = await mountConnectors([
      {
        id: "con-es",
        name: "旧 ES",
        type: "elasticsearch",
        config: {
          base_url: "https://old.example.com",
          index: "catalog",
          timeoutMs: 3000,
          custom_flag: true,
          search_fields: ["title^2", "keywords"],
        },
        is_default: true,
        has_secret: true,
        created_at: "2026-12-15T00:00:00.000Z",
        updated_at: "2026-12-15T00:00:00.000Z",
      },
    ]);

    await wrapper.find('[data-test="connector-edit-con-es"]').trigger("click");
    await flushPromises();

    expect(fieldValue(wrapper, "connector-form-base-url")).toBe("https://old.example.com");
    expect(fieldValue(wrapper, "connector-form-index")).toBe("catalog");
    expect(fieldValue(wrapper, "connector-form-timeout")).toBe("3000");

    await setField(wrapper, "connector-form-base-url", "https://new.example.com");
    await selectOption(wrapper, "connector-form-auth-mode", "基础认证");
    await setField(wrapper, "connector-form-username", "elastic");
    await setField(wrapper, "connector-form-password", "pw-secret");
    await wrapper.find('[data-test="connector-form-submit"]').trigger("click");
    await flushPromises();

    expect(updatedBodies).toHaveLength(1);
    const update = updatedBodies[0]!;
    expect(update.id).toBe("con-es");
    expect(update.body).toMatchObject({
      name: "旧 ES",
      type: "elasticsearch",
      config: {
        baseUrl: "https://new.example.com",
        index: "catalog",
        timeoutMs: 3000,
        custom_flag: true,
        search_fields: ["title^2", "keywords"],
      },
      secrets: { username: "elastic", password: "pw-secret" },
      is_default: true,
    });
    const config = update.body.config as Record<string, unknown>;
    expect(config.base_url).toBeUndefined();
  });

  it("toggles advanced JSON mode, hydrates structured fields and honors custom raw JSON", async () => {
    const { wrapper, createdBodies } = await mountConnectors();
    await wrapper.find('[data-test="connector-create"]').trigger("click");
    await flushPromises();

    const advancedSwitch = wrapper.find('[data-test="connector-form-advanced-mode"] input');
    expect(advancedSwitch.exists()).toBe(true);
    await advancedSwitch.setValue(true);
    await flushPromises();
    expect(
      wrapper.find('[data-test="connector-structured-form"]').attributes("style") ?? "",
    ).toContain("display: none");

    const customConfig = {
      baseUrl: "https://custom.example.com",
      mode: "in-process",
      extra: { nested: [1, 2] },
    };
    await setField(wrapper, "connector-form-config", JSON.stringify(customConfig));
    await flushPromises();

    await wrapper.find('[data-test="connector-form-advanced-mode"] input').setValue(false);
    await flushPromises();
    expect(fieldValue(wrapper, "connector-form-base-url")).toBe("https://custom.example.com");

    await setField(wrapper, "connector-form-name", "自定义 Demo");
    await wrapper.find('[data-test="connector-form-submit"]').trigger("click");
    await flushPromises();

    expect(createdBodies).toHaveLength(1);
    expect(createdBodies[0]).toMatchObject({
      name: "自定义 Demo",
      type: "demo",
      config: customConfig,
    });
  });
});
