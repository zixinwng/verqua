import { describe, expect, it } from "vitest";
import {
  createWorkersAiClient,
  DEFAULT_LLM_MAX_TOKENS,
  encryptSecret,
  extractJsonObject,
  isUsableLlmProvider,
  LlmError,
  MAX_LLM_MAX_TOKENS,
  resolveLlmClient,
  resolveRuntimeLlmClient,
  resolveTenantDefaultLlmClient,
  tryGenerateStructured,
  type LlmClient,
} from "../src/index.js";
import { createTestDb, seedTenant, TEST_ENCRYPTION_KEY, TENANT_ID } from "./helpers.js";

describe("LLM provider abstraction", () => {
  it("degrades gracefully when unconfigured", async () => {
    expect(resolveLlmClient(undefined)).toBeNull();
    expect(resolveLlmClient(null)).toBeNull();
    expect(resolveLlmClient({ provider: "openai_compatible" })).toBeNull();
    expect(resolveLlmClient({ provider: "openai_compatible", baseUrl: "https://x" })).toBeNull();
    expect(resolveLlmClient({ provider: "workers_ai" })).toBeNull();

    const attempt = await tryGenerateStructured(null, { system: "s", user: "u" });
    expect(attempt.ok).toBe(false);
    if (!attempt.ok) expect(attempt.error.code).toBe("not_configured");
  });

  it("calls openai-compatible endpoints, parses fenced JSON and usage", async () => {
    let received: { url: string; init: RequestInit } | null = null;
    const fetchImpl: typeof fetch = async (input, init) => {
      received = { url: String(input), init: init ?? {} };
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: 'Here you go:\n```json\n{"label":"good","score":0.9}\n```',
              },
            },
          ],
          usage: { prompt_tokens: 11, completion_tokens: 7 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const client = resolveLlmClient(
      {
        provider: "openai_compatible",
        baseUrl: "https://llm.example/v1/",
        apiKey: "sk-test",
        model: "test-model",
      },
      { fetchImpl },
    );
    expect(client).not.toBeNull();
    const result = await client!.generateStructured({
      system: "Return JSON",
      user: "Classify this",
    });
    expect(result).toMatchObject({
      provider: "openai_compatible",
      model: "test-model",
      data: { label: "good", score: 0.9 },
      usage: { input: 11, output: 7 },
    });
    expect(received!.url).toBe("https://llm.example/v1/chat/completions");
    expect((received!.init.headers as Record<string, string>).authorization).toBe(
      "Bearer sk-test",
    );
    const payload = JSON.parse(String(received!.init.body)) as {
      model: string;
      response_format: { type: string };
    };
    expect(payload.model).toBe("test-model");
    expect(payload.response_format.type).toBe("json_object");
  });

  it("sends x-opencode-session to OpenCode gateway hosts only", async () => {
    const calls: Array<{ headers: Record<string, string> }> = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      calls.push({ headers: (init?.headers ?? {}) as Record<string, string> });
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }),
        { status: 200 },
      );
    };
    const opencode = resolveLlmClient(
      {
        provider: "openai_compatible",
        baseUrl: "https://opencode.ai/inference/go/openai/v1",
        apiKey: "oc_sk_test",
        model: "deepseek-v4.1-flash",
      },
      { fetchImpl },
    );
    await opencode!.generateStructured({ system: "s", user: "u" });
    await opencode!.generateStructured({ system: "s", user: "u" });
    expect(calls[0]!.headers["x-opencode-session"]).toMatch(/^ses_[0-9a-f]+$/u);
    expect(calls[1]!.headers["x-opencode-session"]).toBe(
      calls[0]!.headers["x-opencode-session"],
    );

    const other = resolveLlmClient(
      {
        provider: "openai_compatible",
        baseUrl: "https://llm.example/v1",
        apiKey: "sk-test",
      },
      { fetchImpl },
    );
    await other!.generateStructured({ system: "s", user: "u" });
    expect(calls[2]!.headers["x-opencode-session"]).toBeUndefined();
  });

  it("applies a custom parse/validation function", async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"label":"bad"}' } }],
        }),
        { status: 200 },
      );
    const client = resolveLlmClient(
      {
        provider: "openai_compatible",
        baseUrl: "https://llm.example",
        apiKey: "k",
      },
      { fetchImpl },
    );
    const result = await client!.generateStructured({
      system: "s",
      user: "u",
      parse: (value) => {
        const record = value as { label?: unknown };
        if (record.label !== "good" && record.label !== "bad") {
          throw new Error("label must be good or bad");
        }
        return record.label;
      },
    });
    expect(result.data).toBe("bad");
  });

  it("surfaces upstream, invalid-response, validation and timeout errors", async () => {
    const upstream = resolveLlmClient(
      {
        provider: "openai_compatible",
        baseUrl: "https://llm.example",
        apiKey: "k",
      },
      { fetchImpl: async () => new Response("boom", { status: 503 }) },
    );
    await expect(
      upstream!.generateStructured({ system: "s", user: "u" }),
    ).rejects.toMatchObject({ code: "upstream_error" });

    const invalid = resolveLlmClient(
      {
        provider: "openai_compatible",
        baseUrl: "https://llm.example",
        apiKey: "k",
      },
      { fetchImpl: async () => new Response(JSON.stringify({ choices: [] }), { status: 200 }) },
    );
    await expect(
      invalid!.generateStructured({ system: "s", user: "u" }),
    ).rejects.toMatchObject({ code: "invalid_response" });

    const timeoutFetch: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      });
    const timeoutClient = resolveLlmClient(
      {
        provider: "openai_compatible",
        baseUrl: "https://llm.example",
        apiKey: "k",
        timeoutMs: 5,
      },
      { fetchImpl: timeoutFetch },
    );
    await expect(
      timeoutClient!.generateStructured({ system: "s", user: "u" }),
    ).rejects.toMatchObject({ code: "timeout" });

    const attempt = await tryGenerateStructured(upstream, { system: "s", user: "u" });
    expect(attempt).toMatchObject({ ok: false, error: { code: "upstream_error" } });
  });

  it("supports Cloudflare Workers AI bindings", async () => {
    const binding = {
      async run(model: string, input: Record<string, unknown>) {
        expect(model).toBe("@cf/test/model");
        expect(Array.isArray(input.messages)).toBe(true);
        return { response: '{"answer":"42"}' };
      },
    };
    const client = resolveLlmClient({
      provider: "workers_ai",
      model: "@cf/test/model",
      binding,
    });
    expect(client).not.toBeNull();
    const result = await client!.generateStructured({ system: "s", user: "u" });
    expect(result.data).toEqual({ answer: "42" });
    expect(result.provider).toBe("workers_ai");
  });

  it("uses a reasoning-friendly token budget and clamps it to the hard upper limit", async () => {
    const budgets: number[] = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { max_tokens: number };
      budgets.push(body.max_tokens);
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }),
        { status: 200 },
      );
    };
    const client = resolveLlmClient(
      {
        provider: "openai_compatible",
        baseUrl: "https://llm.example/v1",
        apiKey: "k",
      },
      { fetchImpl },
    );
    await client!.generateStructured({ system: "s", user: "u" });
    await client!.generateStructured({ system: "s", user: "u", maxTokens: 1024 });
    await client!.generateStructured({ system: "s", user: "u", maxTokens: 99_999 });
    expect(budgets).toEqual([DEFAULT_LLM_MAX_TOKENS, 1024, MAX_LLM_MAX_TOKENS]);
    expect(DEFAULT_LLM_MAX_TOKENS).toBeGreaterThanOrEqual(4096);
  });

  it("reports truncated or empty reasoning responses with finish_reason details", async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "length",
              message: { content: "", reasoning_content: "reasoning consumed the budget" },
            },
          ],
        }),
        { status: 200 },
      );
    const client = resolveLlmClient(
      {
        provider: "openai_compatible",
        baseUrl: "https://llm.example/v1",
        apiKey: "k",
      },
      { fetchImpl },
    );
    await expect(client!.generateStructured({ system: "s", user: "u" })).rejects.toMatchObject({
      code: "invalid_response",
      message: expect.stringContaining("length"),
    });
  });

  it("times out Workers AI bindings and extracts JSON from prose", async () => {
    const slow = createWorkersAiClient({
      model: "m",
      timeoutMs: 5,
      binding: {
        run: () => new Promise(() => {}),
      },
    });
    await expect(slow.generateStructured({ system: "s", user: "u" })).rejects.toBeInstanceOf(
      LlmError,
    );
    await expect(slow.generateStructured({ system: "s", user: "u" })).rejects.toMatchObject({
      code: "timeout",
    });
    expect(extractJsonObject("prefix {\"a\":1} suffix")).toEqual({ a: 1 });
    expect(() => extractJsonObject("no json")).toThrowError(LlmError);
  });
});

describe("tenant default LLM resolution", () => {
  async function createDb() {
    const db = await createTestDb();
    await seedTenant(db);
    return db;
  }

  async function insertProvider(
    db: Awaited<ReturnType<typeof createTestDb>>,
    input: {
      id?: string;
      tenantId?: string;
      kind?: string;
      baseUrl?: string | null;
      encryptedApiKey?: string | null;
      isDefault?: boolean;
    } = {},
  ) {
    const at = "2026-12-15T00:00:00.000Z";
    await db.run(
      `INSERT INTO llm_providers
         (id, tenant_id, name, kind, base_url, model, encrypted_api_key, is_default, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.id ?? "llm_test",
        input.tenantId ?? TENANT_ID,
        "Tenant Model",
        input.kind ?? "openai_compatible",
        input.baseUrl === undefined ? "https://api.example/v1" : input.baseUrl,
        "tenant-model",
        input.encryptedApiKey === undefined
          ? await encryptSecret(TEST_ENCRYPTION_KEY, "sk-tenant")
          : input.encryptedApiKey,
        input.isDefault ?? true,
        at,
      ],
    );
  }

  it("matches the usability rule used by the web console", () => {
    expect(
      isUsableLlmProvider({
        kind: "openai_compatible",
        base_url: "https://api.example/v1",
        encrypted_api_key: "enc:v1:key",
      }),
    ).toBe(true);
    expect(
      isUsableLlmProvider({
        kind: "openai_compatible",
        base_url: "   ",
        encrypted_api_key: "enc:v1:key",
      }),
    ).toBe(false);
    expect(
      isUsableLlmProvider({
        kind: "openai_compatible",
        base_url: "https://api.example/v1",
        encrypted_api_key: null,
      }),
    ).toBe(false);
    expect(
      isUsableLlmProvider({
        kind: "workers_ai",
        base_url: null,
        encrypted_api_key: null,
      }),
    ).toBe(true);
  });

  it("resolves only a usable default provider for the matching tenant", async () => {
    const db = await createDb();
    await seedTenant(db, { tenantId: "ten_other", ownerId: "usr_other" });
    expect(await resolveTenantDefaultLlmClient(db, TEST_ENCRYPTION_KEY, TENANT_ID)).toBeNull();

    await insertProvider(db, { id: "llm_non_default", isDefault: false });
    expect(await resolveTenantDefaultLlmClient(db, TEST_ENCRYPTION_KEY, TENANT_ID)).toBeNull();

    await insertProvider(db, { id: "llm_incomplete", isDefault: true, encryptedApiKey: null });
    await insertProvider(db, { id: "llm_other_tenant", tenantId: "ten_other" });
    expect(await resolveTenantDefaultLlmClient(db, TEST_ENCRYPTION_KEY, TENANT_ID)).toBeNull();

    await db.run("DELETE FROM llm_providers WHERE id = ?", ["llm_incomplete"]);
    expect(await resolveTenantDefaultLlmClient(db, TEST_ENCRYPTION_KEY, TENANT_ID)).toBeNull();

    await insertProvider(db, { id: "llm_default" });
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init: init ?? {} });
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"ok":true}' } }],
        }),
        { status: 200 },
      );
    };
    const client = await resolveTenantDefaultLlmClient(
      db,
      TEST_ENCRYPTION_KEY,
      TENANT_ID,
      { fetchImpl },
    );
    expect(client).not.toBeNull();
    expect(client!.model).toBe("tenant-model");
    const result = await client!.generateStructured({ system: "s", user: "u" });
    expect(result.data).toEqual({ ok: true });
    expect(calls[0]!.url).toBe("https://api.example/v1/chat/completions");
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe(
      "Bearer sk-tenant",
    );
  });

  it("prefers the tenant resolver, falls back to injected clients and degrades on errors", async () => {
    const staticClient: LlmClient = {
      provider: "openai_compatible",
      model: "static",
      async generateStructured<T>() {
        throw new Error("unused");
      },
    };
    const tenantClient: LlmClient = {
      provider: "openai_compatible",
      model: "tenant",
      async generateStructured<T>() {
        throw new Error("unused");
      },
    };
    let resolverCalls = 0;
    let resolved: LlmClient | null = tenantClient;
    const resolver = async () => {
      resolverCalls += 1;
      return resolved;
    };
    expect(
      await resolveRuntimeLlmClient(
        { llmClient: staticClient, llmClientResolver: resolver },
        TENANT_ID,
      ),
    ).toBe(tenantClient);
    expect(resolverCalls).toBe(1);

    resolved = null;
    expect(
      await resolveRuntimeLlmClient(
        { llmClient: staticClient, llmClientResolver: resolver },
        TENANT_ID,
      ),
    ).toBe(staticClient);
    expect(resolverCalls).toBe(2);

    expect(
      await resolveRuntimeLlmClient(
        { llmClient: null, llmClientResolver: resolver },
        TENANT_ID,
      ),
    ).toBeNull();
    expect(resolverCalls).toBe(2);

    expect(
      await resolveRuntimeLlmClient(
        {
          llmClientResolver: async () => {
            throw new Error("db down");
          },
        },
        TENANT_ID,
      ),
    ).toBeNull();
    expect(
      await resolveRuntimeLlmClient(
        {
          llmClient: staticClient,
          llmClientResolver: async () => {
            throw new Error("db down");
          },
        },
        TENANT_ID,
      ),
    ).toBe(staticClient);
  });
});
