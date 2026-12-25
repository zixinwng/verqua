import { describe, expect, it } from "vitest";
import {
  createWorkersAiClient,
  extractJsonObject,
  LlmError,
  resolveLlmClient,
  tryGenerateStructured,
} from "../src/index.js";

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
