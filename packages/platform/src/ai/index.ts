import { decryptSecret, type EncryptionKeyInput } from "../crypto.js";
import type { PlatformDatabase } from "../db/database.js";
import type { LlmProviderRow } from "../types.js";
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
  type WorkersAiBinding,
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

export type LlmClientResolver = (tenantId: string) => Promise<LlmClient | null>;

export interface LlmProviderUsabilityFields {
  kind: string;
  base_url?: string | null;
  encrypted_api_key?: string | null;
}

/**
 * Shared usability rule for tenant default providers. Keep in sync with the web
 * console's `hasUsableDefaultLlm` helper.
 */
export function isUsableLlmProvider(provider: LlmProviderUsabilityFields): boolean {
  if (provider.kind === "workers_ai") return true;
  if (provider.kind !== "openai_compatible") return false;
  return Boolean(
    provider.base_url &&
      provider.base_url.trim().length > 0 &&
      provider.encrypted_api_key,
  );
}

export interface RuntimeLlmClientSource {
  llmClient?: LlmClient | null;
  llmClientResolver?: LlmClientResolver | null;
}

/**
 * Resolves the active LLM client for a tenant. A tenant's configured default
 * provider takes precedence; an explicitly injected client (such as a Workers
 * AI binding or a test double) is used as fallback when no DB provider exists.
 * Explicit `null` disables resolution.
 */
export async function resolveRuntimeLlmClient(
  source: RuntimeLlmClientSource,
  tenantId: string,
): Promise<LlmClient | null> {
  if (source.llmClient === null) return null;
  if (source.llmClientResolver) {
    try {
      const resolved = await source.llmClientResolver(tenantId);
      if (resolved) return resolved;
    } catch {
      // Fall through to an explicitly injected client when the resolver fails.
    }
  }
  return source.llmClient ?? null;
}

export interface ResolveTenantDefaultLlmOptions {
  fetchImpl?: typeof fetch;
  workersAiBinding?: WorkersAiBinding;
}

/**
 * Resolves the tenant's default LLM provider from the `llm_providers` table
 * (Admin → LLM Providers) into a ready-to-use client. Returns `null` when the
 * default row is missing, belongs to another tenant, is incomplete, cannot be
 * decrypted, or the provider kind cannot be constructed.
 */
export async function resolveTenantDefaultLlmClient(
  db: PlatformDatabase,
  encryptionKey: EncryptionKeyInput,
  tenantId: string,
  options: ResolveTenantDefaultLlmOptions = {},
): Promise<LlmClient | null> {
  try {
    const row = await db.get<LlmProviderRow>(
      `SELECT id, tenant_id, name, kind, base_url, model, encrypted_api_key, is_default, created_at
       FROM llm_providers
       WHERE tenant_id = ? AND is_default = ?
       ORDER BY created_at ASC, id ASC
       LIMIT 1`,
      [tenantId, true],
    );
    if (!row || !isUsableLlmProvider(row)) return null;
    if (row.kind === "workers_ai") {
      return resolveLlmClient({
        provider: "workers_ai",
        model: row.model,
        ...(options.workersAiBinding ? { binding: options.workersAiBinding } : {}),
      });
    }
    if (!row.base_url || !row.encrypted_api_key) return null;
    const apiKey = (await decryptSecret(encryptionKey, row.encrypted_api_key)).trim();
    if (!apiKey) return null;
    return resolveLlmClient(
      {
        provider: "openai_compatible",
        baseUrl: row.base_url.trim(),
        apiKey,
        model: row.model,
      },
      options.fetchImpl ? { fetchImpl: options.fetchImpl } : {},
    );
  } catch {
    return null;
  }
}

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
