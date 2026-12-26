import { flushPromises, type DOMWrapper, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestApp, defaultMockHandler, installFetchMock, mountAt, setControlValue } from "./test/helpers";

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
  await setControlValue(wrapper, testId, value);
}

describe("Admin full CRUD pages", () => {
  it("creates a connector through the dialog and calls the connector test endpoint", async () => {
    let createdBody: Record<string, unknown> | null = null;
    const connectors: Array<Record<string, unknown>> = [
      {
        id: "con-1",
        name: "Demo Search",
        type: "demo",
        config: { baseUrl: "http://127.0.0.1:7801" },
        is_default: true,
        has_secret: false,
        created_at: "2026-12-15T08:00:00.000Z",
        updated_at: "2026-12-15T08:00:00.000Z",
      },
    ];
    const fetchMock = installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/platform/connectors" && method === "POST" && init.body) {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        createdBody = body;
        const item = {
          id: "con-2",
          name: body.name,
          type: body.type,
          config: body.config,
          is_default: body.is_default,
          has_secret: Boolean(body.secrets),
          created_at: "2026-12-16T08:00:00.000Z",
          updated_at: "2026-12-16T08:00:00.000Z",
        };
        connectors.push(item);
        return { body: { item } };
      }
      if (url === "/api/platform/connectors") {
        return { body: { items: connectors } };
      }
      if (url === "/api/platform/connectors/con-1/test" && method === "POST") {
        return { body: { ok: true, type: "demo", message: "ready" } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/connectors");
    expect(wrapper.find("h1").text()).toBe("连接器");
    expect(wrapper.text()).toContain("Demo Search");

    await wrapper.find('[data-test="connector-create"]').trigger("click");
    await flushPromises();
    await setField(wrapper, "connector-form-name", "测试 Elasticsearch");
    await setField(
      wrapper,
      "connector-form-config",
      '{"baseUrl":"https://search.example.com"}',
    );
    await setField(wrapper, "connector-form-secrets", '{"token":"secret-token"}');
    await wrapper.find('[data-test="connector-form-submit"]').trigger("click");
    await flushPromises();

    expect(createdBody).toMatchObject({
      name: "测试 Elasticsearch",
      type: "demo",
      config: { baseUrl: "https://search.example.com" },
      secrets: { token: "secret-token" },
      is_default: false,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/platform/connectors",
      expect.objectContaining({ method: "POST" }),
    );
    expect(wrapper.text()).toContain("测试 Elasticsearch");

    await wrapper.find('[data-test="connector-test-con-1"]').trigger("click");
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/platform/connectors/con-1/test",
      expect.objectContaining({ method: "POST" }),
    );
    expect(document.body.textContent ?? "").toContain("连接测试");
  });

  it("creates a token, shows the one-time plaintext token dialog, and copies it", async () => {
    let createdBody: Record<string, unknown> | null = null;
    const tokens: Array<Record<string, unknown>> = [
      {
        id: "tok-1",
        name: "CI Token",
        token_prefix: "vq_abc",
        scopes: ["eval:read"],
        expires_at: null,
        revoked_at: null,
        created_by: "u1",
        created_at: "2026-12-15T08:00:00.000Z",
      },
    ];
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const fetchMock = installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/platform/api-tokens" && method === "POST" && init.body) {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        createdBody = body;
        const item = {
          id: "tok-2",
          name: body.name,
          token_prefix: "vq_once",
          scopes: body.scopes,
          expires_at: body.expires_at ?? null,
          revoked_at: null,
          created_by: "u1",
          created_at: "2026-12-16T08:00:00.000Z",
        };
        tokens.push(item);
        return { body: { token: "vq_one_time_plaintext_secret_987654", item } };
      }
      if (url === "/api/platform/api-tokens") {
        return { body: { items: tokens } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/tokens");
    expect(wrapper.find("h1").text()).toBe("API Token");
    expect(wrapper.text()).toContain("CI Token");

    await wrapper.find('[data-test="token-create"]').trigger("click");
    await flushPromises();
    await setField(wrapper, "token-form-name", "发布 Token");
    await setField(
      wrapper,
      "token-form-expires",
      "2026-12-31T23:59:59Z",
    );
    const scopeInput = wrapper.find('[data-test="token-scope-experiments:read"] input');
    expect(scopeInput.exists()).toBe(true);
    await scopeInput.setValue(true);
    const adminInput = wrapper.find('[data-test="token-scope-admin"] input');
    await adminInput.setValue(true);
    await wrapper.find('[data-test="token-form-submit"]').trigger("click");
    await flushPromises();

    expect(createdBody).toMatchObject({
      name: "发布 Token",
      expires_at: "2026-12-31T23:59:59Z",
    });
    expect((createdBody!.scopes as string[]).sort()).toEqual(["admin", "experiments:read"]);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/platform/api-tokens",
      expect.objectContaining({ method: "POST" }),
    );

    const oneTime = wrapper.find('[data-test="token-one-time-dialog"]');
    expect(oneTime.exists()).toBe(true);
    expect(oneTime.text()).toContain("vq_one_time_plaintext_secret_987654");
    expect(oneTime.text()).toContain("仅显示一次");

    await wrapper.find('[data-test="token-one-time-copy"]').trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith("vq_one_time_plaintext_secret_987654");
  });

  it("creates an LLM provider through the dialog", async () => {
    let createdBody: Record<string, unknown> | null = null;
    const providers: Array<Record<string, unknown>> = [];
    const fetchMock = installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/platform/llm-providers" && method === "POST" && init.body) {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        createdBody = body;
        const item = {
          id: "llm-1",
          name: body.name,
          kind: body.kind,
          model: body.model,
          base_url: body.base_url ?? null,
          is_default: body.is_default,
          has_api_key: Boolean(body.api_key),
          created_at: "2026-12-16T08:00:00.000Z",
        };
        providers.push(item);
        return { body: { item } };
      }
      if (url === "/api/platform/llm-providers") {
        return { body: { items: providers } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/llm");
    expect(wrapper.find("h1").text()).toBe("LLM 提供方");

    await wrapper.find('[data-test="llm-create"]').trigger("click");
    await flushPromises();
    await setField(wrapper, "llm-form-name", "主模型");
    await setField(wrapper, "llm-form-model", "gpt-4o-mini");
    await setField(wrapper, "llm-form-base-url", "https://api.example.com/v1");
    await setField(wrapper, "llm-form-api-key", "sk-test-secret");
    await wrapper.find('[data-test="llm-form-submit"]').trigger("click");
    await flushPromises();

    expect(createdBody).toMatchObject({
      name: "主模型",
      kind: "openai_compatible",
      model: "gpt-4o-mini",
      base_url: "https://api.example.com/v1",
      api_key: "sk-test-secret",
      is_default: false,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/platform/llm-providers",
      expect.objectContaining({ method: "POST" }),
    );
    expect(wrapper.text()).toContain("主模型");
    expect(wrapper.text()).toContain("已配置");
  });

  it("filters audit logs and opens the detail drawer with actor metadata and JSON details", async () => {
    const auditRequests: string[] = [];
    const fetchMock = installFetchMock((url, init) => {
      if (url.startsWith("/api/platform/audit-logs")) {
        auditRequests.push(url);
        return {
          body: {
            items: [
              {
                id: "aud-1",
                tenant_id: "tenant-1",
                actor_id: "usr-admin",
                actor_type: "user",
                action: "connector.created",
                resource_type: "connector",
                resource_id: "con-1",
                detail: { type: "demo", nested: { ok: true } },
                created_at: "2026-12-15T08:00:00.000Z",
              },
            ],
            limit: 20,
            offset: 0,
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/audit");
    expect(wrapper.find("h1").text()).toBe("审计日志");
    expect(wrapper.text()).toContain("connector.created");

    await setField(wrapper, "audit-filter-action", "connector.created");
    await setField(wrapper, "audit-filter-resource-type", "connector");
    await wrapper.find('[data-test="audit-filter-submit"]').trigger("click");
    await flushPromises();

    const last = auditRequests[auditRequests.length - 1] ?? "";
    expect(last).toContain("/api/platform/audit-logs");
    expect(last).toContain("action=connector.created");
    expect(last).toContain("resource_type=connector");
    expect(last).toContain("limit=20");
    expect(last).toContain("offset=0");
    expect(fetchMock).toHaveBeenCalled();

    await wrapper.find('[data-test="audit-detail-aud-1"]').trigger("click");
    await flushPromises();
    const text = `${wrapper.text()} ${document.body.textContent ?? ""}`;
    expect(text).toContain("审计详情");
    expect(text).toContain("usr-admin");
    expect(text).toContain('"nested"');
  });
});
