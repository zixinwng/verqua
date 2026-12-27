export type LlmProviderKind = "openai_compatible" | "workers_ai";

export type LlmErrorCode =
  | "not_configured"
  | "invalid_config"
  | "timeout"
  | "invalid_response"
  | "upstream_error";

export class LlmError extends Error {
  readonly code: LlmErrorCode;

  constructor(code: LlmErrorCode, message: string) {
    super(message);
    this.name = "LlmError";
    this.code = code;
  }
}

export interface WorkersAiBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export interface LlmUsage {
  input: number;
  output: number;
}

export interface LlmStructuredRequest<T = unknown> {
  system: string;
  user: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Optional validator/transformer applied after JSON parsing. */
  parse?: (value: unknown) => T;
}

export interface LlmStructuredResult<T = unknown> {
  data: T;
  raw: string;
  provider: LlmProviderKind;
  model: string;
  latencyMs: number;
  usage?: LlmUsage;
}

export interface LlmClient {
  readonly provider: LlmProviderKind;
  readonly model: string;
  generateStructured<T = unknown>(
    request: LlmStructuredRequest<T>,
  ): Promise<LlmStructuredResult<T>>;
}

export interface LlmClientConfig {
  provider?: LlmProviderKind;
  kind?: LlmProviderKind;
  baseUrl?: string | null;
  apiKey?: string | null;
  model?: string | null;
  binding?: WorkersAiBinding;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface LlmClientDependencies {
  fetchImpl?: typeof fetch;
  binding?: WorkersAiBinding;
  timeoutMs?: number;
}

export const DEFAULT_LLM_TIMEOUT_MS = 60_000;
export const DEFAULT_LLM_MAX_TOKENS = 4096;
/** Hard upper bound for completion tokens (including reasoning tokens). */
export const MAX_LLM_MAX_TOKENS = 8192;
export const DEFAULT_OPENAI_MODEL = "gpt-4o-mini";
export const DEFAULT_WORKERS_AI_MODEL = "@cf/meta/llama-3.1-8b-instruct";

export interface TimeoutHandle {
  signal: AbortSignal;
  clear(): void;
}

export function createTimeoutSignal(
  timeoutMs: number,
  outer?: AbortSignal,
): TimeoutHandle {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  const onAbort = () => controller.abort();
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    clear() {
      clearTimeout(timer);
      outer?.removeEventListener("abort", onAbort);
    },
  };
}

/** Extracts a JSON object from a model response, tolerating fences/prose. */
export function extractJsonObject(value: unknown): unknown {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value !== "string") {
    throw new LlmError("invalid_response", "Model response is not JSON");
  }
  const text = value.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(text);
  const candidate = fenced ? fenced[1]!.trim() : text;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    throw new LlmError("invalid_response", "Model response does not contain a JSON object");
  }
  try {
    return JSON.parse(candidate.slice(start, end + 1)) as unknown;
  } catch {
    throw new LlmError("invalid_response", "Model response is not valid JSON");
  }
}

export function parseStructured<T>(
  content: unknown,
  parse?: (value: unknown) => T,
): T {
  const raw = unwrapContent(content);
  const extracted = extractJsonObject(raw);
  if (!parse) return extracted as T;
  try {
    return parse(extracted);
  } catch (error) {
    throw new LlmError(
      "invalid_response",
      error instanceof Error
        ? `Model response failed validation: ${error.message}`
        : "Model response failed validation",
    );
  }
}

function unwrapContent(value: unknown): unknown {
  if (value && typeof value === "object" && !Array.isArray(value) && "response" in value) {
    return (value as { response: unknown }).response;
  }
  return value;
}

export function parseLlmJsonResponse<T>(
  content: string,
  parse?: (value: unknown) => T,
): T {
  return parseStructured(content, parse);
}
