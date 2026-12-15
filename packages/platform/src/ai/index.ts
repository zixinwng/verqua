import {
  createOpenAiCompatibleClient,
  createWorkersAiClient,
} from "./providers.js";
import {
  LlmError,
  type LlmClient,
  type LlmClientConfig,
  type LlmClientDependencies,
  type LlmStructuredRequest,
  type LlmStructuredResult,
} from "./types.js";

export * from "./types.js";
export * from "./providers.js";

/**
 * Resolves an LLM client from configuration. Returns `null` when nothing is
 * configured so callers can degrade gracefully instead of crashing.
 */
export function resolveLlmClient(
  config: LlmClientConfig | null | undefined,
  deps: LlmClientDependencies = {},
): LlmClient | null {
  if (!config) return null;
  const provider = config.provider ?? config.kind;
  if (!provider) return null;
  if (provider === "openai_compatible") {
    const baseUrl = config.baseUrl ?? "";
    const apiKey = config.apiKey ?? "";
    if (!baseUrl || !apiKey) return null;
    return createOpenAiCompatibleClient({
      baseUrl,
      apiKey,
      ...(config.model ? { model: config.model } : {}),
      ...(config.timeoutMs !== undefined ? { timeoutMs: config.timeoutMs } : {}),
      ...(deps.timeoutMs !== undefined && config.timeoutMs === undefined
        ? { timeoutMs: deps.timeoutMs }
        : {}),
      ...(config.fetchImpl || deps.fetchImpl
        ? { fetchImpl: config.fetchImpl ?? deps.fetchImpl! }
        : {}),
    });
  }
  if (provider === "workers_ai") {
    const binding = config.binding ?? deps.binding;
    if (!binding) return null;
    return createWorkersAiClient({
      binding,
      ...(config.model ? { model: config.model } : {}),
      ...(config.timeoutMs !== undefined ? { timeoutMs: config.timeoutMs } : {}),
      ...(deps.timeoutMs !== undefined && config.timeoutMs === undefined
        ? { timeoutMs: deps.timeoutMs }
        : {}),
    });
  }
  return null;
}

export const createLlmClient = resolveLlmClient;

export type LlmAttempt<T> =
  | { ok: true; result: LlmStructuredResult<T> }
  | { ok: false; error: { code: string; message: string } };

/**
 * Degradation-friendly wrapper: `null` client or provider failures become a
 * structured `{ ok: false }` result rather than throwing.
 */
export async function tryGenerateStructured<T>(
  client: LlmClient | null | undefined,
  request: LlmStructuredRequest<T>,
): Promise<LlmAttempt<T>> {
  if (!client) {
    return {
      ok: false,
      error: { code: "not_configured", message: "No LLM provider is configured" },
    };
  }
  try {
    const result = await client.generateStructured(request);
    return { ok: true, result };
  } catch (error) {
    if (error instanceof LlmError) {
      return { ok: false, error: { code: error.code, message: error.message } };
    }
    return {
      ok: false,
      error: {
        code: "upstream_error",
        message: error instanceof Error ? error.message : "LLM request failed",
      },
    };
  }
}
