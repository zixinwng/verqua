import {
  decryptSecret,
  resolveLlmClient,
  type EncryptionKeyInput,
  type LlmClient,
  type LlmProviderRow,
  type PlatformDatabase,
} from "@verqua/platform";

export interface ResolvedAiAnswerLlm {
  client: LlmClient | null;
  providerId: string | null;
  providerName: string | null;
  baseUrl: string | null;
  apiKey: string | null;
  model: string | null;
  kind: string | null;
}

/**
 * Resolves the active LLM provider from the tenant's `/admin/llm` database
 * table (`llm_providers`), respecting an optional `providerId` and `model`
 * override from a Prompt version snapshot. Falls back to `fallbackClient`
 * (e.g. injected test double) when no DB provider exists.
 */
export async function resolveAiAnswerLlmFromDb(
  db: PlatformDatabase,
  encryptionKey: EncryptionKeyInput,
  tenantId: string,
  options: {
    providerId?: string | null;
    model?: string | null;
    fallbackClient?: LlmClient | null;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<ResolvedAiAnswerLlm> {
  let row: LlmProviderRow | undefined;
  if (options.providerId && options.providerId.trim()) {
    row = await db.get<LlmProviderRow>(
      `SELECT id, tenant_id, name, kind, base_url, model, encrypted_api_key, is_default, created_at
       FROM llm_providers
       WHERE tenant_id = ? AND id = ?
       LIMIT 1`,
      [tenantId, options.providerId.trim()],
    );
  }
  if (!row) {
    row = await db.get<LlmProviderRow>(
      `SELECT id, tenant_id, name, kind, base_url, model, encrypted_api_key, is_default, created_at
       FROM llm_providers
       WHERE tenant_id = ?
       ORDER BY is_default DESC, created_at ASC
       LIMIT 1`,
      [tenantId],
    );
  }
  if (!row) {
    return {
      client: options.fallbackClient ?? null,
      providerId: null,
      providerName: options.fallbackClient?.provider ?? null,
      baseUrl: null,
      apiKey: null,
      model: options.model ?? options.fallbackClient?.model ?? null,
      kind: options.fallbackClient?.provider ?? null,
    };
  }

  let apiKey: string | null = null;
  if (row.encrypted_api_key) {
    try {
      apiKey = await decryptSecret(encryptionKey, row.encrypted_api_key);
    } catch {
      apiKey = null;
    }
  }
  const effectiveModel = (options.model && options.model.trim()) || row.model || null;
  const client = resolveLlmClient(
    {
      kind: row.kind as "openai_compatible" | "workers_ai",
      baseUrl: row.base_url,
      apiKey: apiKey ?? undefined,
      model: effectiveModel ?? undefined,
      fetchImpl: options.fetchImpl,
    },
    options.fetchImpl ? { fetchImpl: options.fetchImpl } : {},
  );

  return {
    client: client ?? options.fallbackClient ?? null,
    providerId: row.id,
    providerName: row.name,
    baseUrl: row.base_url ?? null,
    apiKey,
    model: effectiveModel,
    kind: row.kind,
  };
}

/**
 * Creates a true incremental streaming generator backed by an OpenAI-compatible
 * `/chat/completions` (`stream: true`) endpoint resolved from `llm_providers`.
 */
export function createOpenAiStreamingCallback(
  resolved: ResolvedAiAnswerLlm,
  fetchImpl: typeof fetch = globalThis.fetch,
):
  | ((input: {
      systemPrompt: string;
      userPrompt: string;
      temperature?: number;
      maxTokens?: number;
      model?: string | null;
      signal?: AbortSignal;
    }) => AsyncGenerator<string, { tokens?: number; costUsd?: number } | void, void>)
  | undefined {
  if (
    resolved.kind !== "openai_compatible" ||
    !resolved.baseUrl ||
    !resolved.apiKey ||
    !resolved.model
  ) {
    return undefined;
  }
  const endpoint = `${resolved.baseUrl.replace(/\/+$/u, "")}/chat/completions`;
  const apiKey = resolved.apiKey;
  const defaultModel = resolved.model;

  return async function* (input) {
    const res = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
        accept: "text/event-stream",
      },
      body: JSON.stringify({
        model: (input.model && input.model.trim()) || defaultModel,
        stream: true,
        temperature: input.temperature ?? 0.2,
        max_tokens: input.maxTokens ?? 512,
        messages: [
          { role: "system", content: input.systemPrompt },
          { role: "user", content: input.userPrompt },
        ],
      }),
      signal: input.signal,
    });
    if (!res.ok) {
      throw new Error(`llm_http_${res.status}`);
    }
    const contentType = res.headers.get("content-type") ?? "";
    if (!contentType.includes("text/event-stream") || !res.body) {
      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { total_tokens?: number };
      };
      const text = json.choices?.[0]?.message?.content ?? "";
      if (text) yield text;
      return {
        ...(typeof json.usage?.total_tokens === "number"
          ? { tokens: json.usage.total_tokens }
          : {}),
      };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let totalTokens: number | undefined;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/u);
        buffer = lines.pop() ?? "";
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (data === "[DONE]") return totalTokens ? { tokens: totalTokens } : undefined;
          try {
            const parsed = JSON.parse(data) as {
              choices?: Array<{ delta?: { content?: string } }>;
              usage?: { total_tokens?: number };
            };
            const delta = parsed.choices?.[0]?.delta?.content;
            if (typeof delta === "string" && delta.length > 0) {
              yield delta;
            }
            if (typeof parsed.usage?.total_tokens === "number") {
              totalTokens = parsed.usage.total_tokens;
            }
          } catch {
            // ignore malformed SSE chunk
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
    return totalTokens ? { tokens: totalTokens } : undefined;
  };
}
