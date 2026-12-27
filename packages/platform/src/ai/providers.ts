import { randomId } from "../ids.js";
import {
  createTimeoutSignal,
  DEFAULT_LLM_MAX_TOKENS,
  DEFAULT_LLM_TIMEOUT_MS,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_WORKERS_AI_MODEL,
  LlmError,
  MAX_LLM_MAX_TOKENS,
  parseStructured,
  type LlmClient,
  type LlmStructuredRequest,
  type LlmStructuredResult,
  type WorkersAiBinding,
} from "./types.js";

const OPENCODE_HOST = "opencode.ai";
// Generated lazily inside request handling: Workers forbids crypto random
// generation in the global scope during module evaluation.
let defaultOpenCodeSessionId: string | null = null;

function openCodeSessionId(): string {
  defaultOpenCodeSessionId ??= randomId("ses");
  return defaultOpenCodeSessionId;
}

/**
 * OpenCode Go and Console inference gateways require the `x-opencode-session`
 * header to route chat-completion requests. Other OpenAI-compatible providers
 * should receive the standard headers only.
 */
export function isOpenCodeGatewayUrl(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === OPENCODE_HOST || host.endsWith(`.${OPENCODE_HOST}`);
  } catch {
    return false;
  }
}

export function openAiCompatibleHeaders(
  baseUrl: string,
  apiKey: string,
  sessionId?: string,
): Record<string, string> {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${apiKey}`,
    ...(isOpenCodeGatewayUrl(baseUrl)
      ? { "x-opencode-session": sessionId ?? openCodeSessionId() }
      : {}),
  };
}

export interface OpenAiCompatibleClientOptions {
  baseUrl: string;
  apiKey: string;
  model?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface OpenAiResponseBody {
  choices?: Array<{
    finish_reason?: string;
    message?: { content?: string | Array<{ text?: string }>; reasoning_content?: string };
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

function resolveMaxTokens(requested: number | undefined): number {
  if (requested === undefined) return DEFAULT_LLM_MAX_TOKENS;
  if (!Number.isFinite(requested)) return DEFAULT_LLM_MAX_TOKENS;
  const value = Math.trunc(requested);
  if (value < 1) return DEFAULT_LLM_MAX_TOKENS;
  return Math.min(value, MAX_LLM_MAX_TOKENS);
}

function contentOf(body: OpenAiResponseBody): string {
  const content = body.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((part) => part.text ?? "").join("");
  return "";
}

function isAbort(error: unknown): boolean {
  return (error as { name?: string } | undefined)?.name === "AbortError";
}

export function createOpenAiCompatibleClient(
  options: OpenAiCompatibleClientOptions,
): LlmClient {
  const baseUrl = options.baseUrl.replace(/\/+$/u, "");
  const model = options.model ?? DEFAULT_OPENAI_MODEL;
  const fetchImpl = options.fetchImpl ?? fetch;

  async function call<T>(
    request: LlmStructuredRequest<T>,
  ): Promise<LlmStructuredResult<T>> {
    const startedAt = Date.now();
    const timeoutMs = request.timeoutMs ?? options.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
    const { signal, clear } = createTimeoutSignal(timeoutMs, request.signal);
    try {
      const response = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: openAiCompatibleHeaders(baseUrl, options.apiKey),
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: request.system },
            { role: "user", content: request.user },
          ],
          temperature: request.temperature ?? 0.1,
          max_tokens: resolveMaxTokens(request.maxTokens),
          response_format: { type: "json_object" },
        }),
        signal,
      });
      const text = await response.text();
      if (!response.ok) {
        throw new LlmError(
          "upstream_error",
          `OpenAI-compatible endpoint responded ${response.status}`,
        );
      }
      let body: OpenAiResponseBody;
      try {
        body = JSON.parse(text) as OpenAiResponseBody;
      } catch {
        throw new LlmError("invalid_response", "Upstream response body is not JSON");
      }
      const content = contentOf(body);
      if (!content) {
        const finishReason = body.choices?.[0]?.finish_reason;
        throw new LlmError(
          "invalid_response",
          `Upstream response has no message content${
            typeof finishReason === "string" ? ` (finish_reason=${finishReason})` : ""
          }`,
        );
      }
      const data = parseStructured(content, request.parse);
      return {
        data,
        raw: content,
        provider: "openai_compatible",
        model,
        latencyMs: Math.max(0, Date.now() - startedAt),
        ...(body.usage
          ? {
              usage: {
                input: body.usage.prompt_tokens ?? 0,
                output: body.usage.completion_tokens ?? 0,
              },
            }
          : {}),
      };
    } catch (error) {
      if (error instanceof LlmError) throw error;
      if (isAbort(error)) {
        throw new LlmError("timeout", "LLM provider timed out");
      }
      throw new LlmError(
        "upstream_error",
        error instanceof Error ? error.message : "LLM provider request failed",
      );
    } finally {
      clear();
    }
  }

  return { provider: "openai_compatible", model, generateStructured: call };
}

export interface WorkersAiClientOptions {
  binding: WorkersAiBinding;
  model?: string;
  timeoutMs?: number;
}

export function createWorkersAiClient(options: WorkersAiClientOptions): LlmClient {
  const model = options.model ?? DEFAULT_WORKERS_AI_MODEL;

  async function call<T>(
    request: LlmStructuredRequest<T>,
  ): Promise<LlmStructuredResult<T>> {
    const startedAt = Date.now();
    const timeoutMs = request.timeoutMs ?? options.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
    const { signal, clear } = createTimeoutSignal(timeoutMs, request.signal);
    try {
      const pending = options.binding.run(model, {
        messages: [
          { role: "system", content: request.system },
          { role: "user", content: request.user },
        ],
        temperature: request.temperature ?? 0.1,
        max_tokens: resolveMaxTokens(request.maxTokens),
        response_format: { type: "json_object" },
      });
      const response = await new Promise<unknown>((resolve, reject) => {
        const onAbort = () =>
          reject(new LlmError("timeout", "Workers AI provider timed out"));
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
        pending.then(
          (value) => {
            signal.removeEventListener("abort", onAbort);
            resolve(value);
          },
          (error: unknown) => {
            signal.removeEventListener("abort", onAbort);
            reject(error);
          },
        );
      });
      const unwrapped =
        response && typeof response === "object" && "response" in response
          ? (response as { response: unknown }).response
          : response;
      const raw =
        typeof unwrapped === "string" ? unwrapped : JSON.stringify(unwrapped ?? "");
      const data = parseStructured(unwrapped, request.parse);
      return {
        data,
        raw,
        provider: "workers_ai",
        model,
        latencyMs: Math.max(0, Date.now() - startedAt),
      };
    } catch (error) {
      if (error instanceof LlmError) throw error;
      if (isAbort(error)) {
        throw new LlmError("timeout", "Workers AI provider timed out");
      }
      throw new LlmError(
        "upstream_error",
        error instanceof Error ? error.message : "Workers AI request failed",
      );
    } finally {
      clear();
    }
  }

  return { provider: "workers_ai", model, generateStructured: call };
}
