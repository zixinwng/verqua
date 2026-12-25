import type { ParsedQuery, QueryEntityType, UserContext } from "@verqua/shared";
import { withPromiseTimeout } from "../pipeline/providers.js";
import type { FetchLike } from "../types.js";

export const DEFAULT_QU_TIMEOUT_MS = 150;

const VALID_ENTITY_TYPES = new Set<QueryEntityType>([
  "product",
  "category",
  "brand",
  "model",
  "attribute",
  "modifier",
  "stopword",
]);

export interface QuProviderInput {
  query: string;
  raw_query: string;
  user_context?: UserContext;
}

export interface QuProvider {
  parse(input: QuProviderInput): Promise<ParsedQuery>;
}

export interface HttpQuProviderConfig {
  endpoint_url: string;
  auth_header?: string | null;
  timeout_ms?: number;
  fetch?: FetchLike;
}

function isValidParsedQuery(value: unknown): value is ParsedQuery {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  if (!Array.isArray(obj.terms)) return false;
  return obj.terms.every((term) => {
    if (!term || typeof term !== "object" || Array.isArray(term)) return false;
    const t = term as Record<string, unknown>;
    return (
      typeof t.text === "string" &&
      typeof t.entity_type === "string" &&
      VALID_ENTITY_TYPES.has(t.entity_type as QueryEntityType) &&
      typeof t.required === "boolean" &&
      typeof t.weight === "number" &&
      Number.isFinite(t.weight)
    );
  });
}

/**
 * External HTTP QU Provider for customers with self-hosted NER / intent / LLM
 * query understanding services. Strict timeout protection (default 150ms).
 */
export function createHttpQuProvider(config: HttpQuProviderConfig): QuProvider {
  const fetchImpl = config.fetch ?? fetch;
  const timeoutMs = config.timeout_ms ?? DEFAULT_QU_TIMEOUT_MS;

  return {
    async parse(input: QuProviderInput): Promise<ParsedQuery> {
      const controller = new AbortController();
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (config.auth_header) {
        headers.authorization = config.auth_header;
      }

      const operation = (async () => {
        const response = await fetchImpl(config.endpoint_url, {
          method: "POST",
          headers,
          body: JSON.stringify({
            query: input.query,
            raw_query: input.raw_query,
            ...(input.user_context ? { user_context: input.user_context } : {}),
          }),
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`external QU responded with HTTP ${response.status}`);
        }
        const payload = await response.json();
        const candidate =
          payload && typeof payload === "object" && "parsed_query" in payload
            ? (payload as { parsed_query: unknown }).parsed_query
            : payload;
        if (!isValidParsedQuery(candidate)) {
          throw new Error("external QU returned invalid ParsedQuery payload");
        }
        return {
          ...candidate,
          raw_query: candidate.raw_query ?? input.raw_query,
          normalized_query: candidate.normalized_query ?? input.query,
        };
      })();

      return withPromiseTimeout(operation, timeoutMs, () => {
        controller.abort();
        return new Error(`external QU timed out after ${timeoutMs}ms`);
      });
    },
  };
}
