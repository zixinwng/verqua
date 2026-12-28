import { SearchError } from "../errors.js";
import { unrefTimer } from "../http.js";
import { BUILTIN_LIGHTWEIGHT_RERANK_PROVIDER } from "../personalization/rerank.js";
import type {
  RuntimeSearchRequest,
  SearchAdapter,
  SearchAdapterResponse,
  SearchRequest,
} from "../types.js";
import type {
  ProviderRegistry,
  RankProvider,
  RecallProvider,
  RecallProviderInput,
} from "./types.js";

export const DEFAULT_UPSTREAM_TIMEOUT_MS = 800;

export function withPromiseTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutError: () => Error,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(timeoutError());
    }, timeoutMs);
    unrefTimer(timer);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function adapterRequest(
  request: RuntimeSearchRequest,
  query: string,
  topK: number,
  expandedQueries: string[],
  input?: Partial<RecallProviderInput>,
): SearchRequest {
  const extra: Record<string, unknown> = {
    ...(request.extra ?? {}),
    expanded_queries: expandedQueries,
    ...(input?.cursor_pagination ? { cursor_pagination: true } : {}),
  };
  return {
    ...request,
    query,
    top_k: topK,
    offset: input?.offset ?? request.offset ?? 0,
    exclude_item_ids: [...(request.exclude_item_ids ?? [])],
    ...(input?.exclude_filters && input.exclude_filters.length > 0
      ? { exclude_filters: input.exclude_filters }
      : {}),
    ...(input?.score_boosts && input.score_boosts.length > 0
      ? { score_boosts: input.score_boosts }
      : {}),
    ...(input?.parsed_query ? { parsed_query: input.parsed_query } : {}),
    ...(input?.search_after ? { search_after: input.search_after } : {}),
    ...(input?.pit_id ? { pit_id: input.pit_id } : {}),
    extra,
  };
}

export async function callAdapter(
  adapter: SearchAdapter,
  request: RuntimeSearchRequest,
  query: string,
  topK: number,
  expandedQueries: string[],
  timeoutMs: number,
  input?: Partial<RecallProviderInput>,
): Promise<SearchAdapterResponse> {
  const upstreamRequest = adapterRequest(request, query, topK, expandedQueries, input);
  const label = `adapter:${query}`;
  try {
    return await withPromiseTimeout(
      adapter.search(upstreamRequest),
      timeoutMs,
      () =>
        new SearchError("UPSTREAM_TIMEOUT", `upstream request to ${label} timed out`, {
          retryable: true,
        }),
    );
  } catch (error) {
    if (error instanceof SearchError) throw error;
    throw new SearchError("UPSTREAM_FAILED", "upstream search failed", {
      cause: error,
      retryable: true,
    });
  }
}

export function createAdapterRecallProvider(
  adapter: SearchAdapter,
  timeoutMs = DEFAULT_UPSTREAM_TIMEOUT_MS,
): RecallProvider {
  return {
    async search(input: RecallProviderInput) {
      const supportsExpansion = adapter.capabilities?.synonym_expansion === true;
      if (input.expanded_queries.length === 0 || supportsExpansion) {
        const response = await callAdapter(
          adapter,
          input.request,
          input.query,
          input.top_k,
          input.expanded_queries,
          timeoutMs,
          input,
        );
        return {
          items: response.items,
          total: response.total,
          took_ms: response.took_ms,
          ...(response.pushed_down_rule_ids
            ? { pushed_down_rule_ids: response.pushed_down_rule_ids }
            : {}),
          ...(response.es_sort_values ? { es_sort_values: response.es_sort_values } : {}),
          ...(response.pit_id ? { pit_id: response.pit_id } : {}),
          ...(response.dsl_preview ? { dsl_preview: response.dsl_preview } : {}),
          ...(response.warnings ? { warnings: response.warnings } : {}),
        };
      }
      const primary = await callAdapter(
        adapter,
        input.request,
        input.query,
        input.top_k,
        [],
        timeoutMs,
        input,
      );
      const items = [...primary.items];
      for (const expansion of input.expanded_queries.slice(0, 3)) {
        const response = await callAdapter(
          adapter,
          input.request,
          expansion,
          input.top_k,
          [],
          timeoutMs,
          input,
        );
        items.push(...response.items);
      }
      return {
        items,
        total: primary.total,
        took_ms: primary.took_ms,
        ...(primary.pushed_down_rule_ids
          ? { pushed_down_rule_ids: primary.pushed_down_rule_ids }
          : {}),
        ...(primary.es_sort_values ? { es_sort_values: primary.es_sort_values } : {}),
        ...(primary.pit_id ? { pit_id: primary.pit_id } : {}),
        ...(primary.dsl_preview ? { dsl_preview: primary.dsl_preview } : {}),
        ...(primary.warnings ? { warnings: primary.warnings } : {}),
      };
    },
  };
}

export const BASELINE_RANK_PROVIDER: RankProvider = {
  async rank(input) {
    const sorted = [...input.candidates].sort((left, right) => {
      const leftDemoted = left.demoted ? 1 : 0;
      const rightDemoted = right.demoted ? 1 : 0;
      if (leftDemoted !== rightDemoted) return leftDemoted - rightDemoted;
      if (right.score !== left.score) return right.score - left.score;
      return left.source_order - right.source_order;
    });
    return {
      order: sorted.map((candidate) => ({
        item_id: candidate.item_id,
        score: candidate.score,
      })),
    };
  },
};

const CJK_RUN_PATTERN = /[\u4e00-\u9fff]+/g;
const MAX_BROAD_SUB_QUERIES = 3;

export const DEFAULT_BROAD_SCORE_SCALE = 0.85;

/**
 * Pure-TS heuristic sub-query relaxation for built-in secondary recall.
 * Handles spaced Latin/CJK tokens, alphanumeric merges (e.g. iphone16pro),
 * and unspaced CJK phrases (e.g. 无线降噪耳机, 防晒冰袖男).
 */
export function deriveBroadSubQueries(query: string): string[] {
  const trimmed = query.trim().replace(/\s+/g, " ");
  if (!trimmed) return [];

  const lowerOriginal = trimmed.toLowerCase();
  const candidates: string[] = [];
  const push = (raw: string) => {
    const norm = raw.trim().replace(/\s+/g, " ");
    if (!norm) return;
    if (norm.toLowerCase() === lowerOriginal) return;
    if (!candidates.some((entry) => entry.toLowerCase() === norm.toLowerCase())) {
      candidates.push(norm);
    }
  };

  // 1. Alphanumeric boundary splitting (e.g. "iphone16pro" -> "iphone 16 pro", "iphone").
  const alphaSplit = trimmed
    .replace(/([a-zA-Z])(\d)/g, "$1 $2")
    .replace(/(\d)([a-zA-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
  if (alphaSplit.toLowerCase() !== lowerOriginal) {
    push(alphaSplit);
  }

  // 2. Spaced/punctuated multi-token query relaxation.
  const tokens = alphaSplit
    .split(/[\s,，、/|+_-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  if (tokens.length >= 2) {
    push(tokens.slice(0, tokens.length - 1).join(" "));
    const longTokens = tokens.filter((t) => t.length >= 2);
    if (longTokens.length >= 2) {
      push(longTokens[longTokens.length - 1]!);
      push(longTokens[0]!);
    } else if (longTokens.length === 1) {
      push(longTokens[0]!);
    }
  }

  // 3. Unspaced CJK run slicing (prefix / suffix / core windows).
  const cjkRuns = trimmed.match(CJK_RUN_PATTERN) ?? [];
  for (const run of cjkRuns) {
    if (run.length >= 5) {
      push(run.slice(-3));
      push(run.slice(0, 2));
      push(run.slice(1, 3));
    } else if (run.length >= 4) {
      push(run.slice(-2));
      push(run.slice(0, 2));
    } else if (run.length === 3 && tokens.length === 1) {
      push(run.slice(-2));
      push(run.slice(0, 2));
    }
  }

  if (candidates.length === 0) return [trimmed];
  return candidates.slice(0, MAX_BROAD_SUB_QUERIES);
}

export function createBroadAdapterRecallProvider(
  adapter: SearchAdapter,
  timeoutMs = DEFAULT_UPSTREAM_TIMEOUT_MS,
): RecallProvider {
  return {
    async search(input: RecallProviderInput) {
      const subQueries = deriveBroadSubQueries(input.query);
      const rawScale = input.stage.config?.score_scale;
      const scoreScale =
        typeof rawScale === "number" && Number.isFinite(rawScale) && rawScale > 0
          ? rawScale
          : DEFAULT_BROAD_SCORE_SCALE;
      const effectiveTimeout =
        typeof input.stage.timeout_ms === "number" &&
        Number.isFinite(input.stage.timeout_ms) &&
        input.stage.timeout_ms > 0
          ? input.stage.timeout_ms
          : timeoutMs;

      const settled = await Promise.allSettled(
        subQueries.map((subQuery) =>
          callAdapter(
            adapter,
            input.request,
            subQuery,
            input.top_k,
            [],
            effectiveTimeout,
          ),
        ),
      );

      let firstError: unknown = null;
      let anySuccess = false;
      let tookMs = 0;
      const byId = new Map<string, { item: SearchAdapterResponse["items"][number]; score: number }>();

      for (const outcome of settled) {
        if (outcome.status === "rejected") {
          if (firstError === null) firstError = outcome.reason;
          continue;
        }
        anySuccess = true;
        if (typeof outcome.value.took_ms === "number" && outcome.value.took_ms > tookMs) {
          tookMs = outcome.value.took_ms;
        }
        for (const raw of outcome.value.items) {
          if (!raw || typeof raw.item_id !== "string" || raw.item_id === "") continue;
          const baseScore =
            typeof raw.score === "number" && Number.isFinite(raw.score) ? raw.score : 0;
          const existing = byId.get(raw.item_id);
          if (!existing || baseScore > existing.score) {
            byId.set(raw.item_id, { item: raw, score: baseScore });
          }
        }
      }

      if (!anySuccess && firstError !== null) {
        throw firstError;
      }

      const items = [...byId.values()]
        .map(({ item, score }) => ({
          ...item,
          score: Math.round(score * scoreScale * 1_000_000) / 1_000_000,
        }))
        .sort((left, right) => {
          if (right.score !== left.score) return right.score - left.score;
          return left.item_id.localeCompare(right.item_id);
        });

      return { items, total: items.length, took_ms: tookMs };
    },
  };
}

export function createDefaultProviders(
  adapter: SearchAdapter,
  timeoutMs = DEFAULT_UPSTREAM_TIMEOUT_MS,
): ProviderRegistry {
  return {
    recall: {
      adapter: createAdapterRecallProvider(adapter, timeoutMs),
      adapter_broad: createBroadAdapterRecallProvider(adapter, timeoutMs),
    },
    rank: { baseline: BASELINE_RANK_PROVIDER },
    rerank: { builtin_lightweight: BUILTIN_LIGHTWEIGHT_RERANK_PROVIDER },
    ad_mix: {},
  };
}

export function mergeProviderRegistries(
  base: ProviderRegistry,
  extra?: ProviderRegistry,
): ProviderRegistry {
  return {
    query_understanding: {
      ...(base.query_understanding ?? {}),
      ...(extra?.query_understanding ?? {}),
    },
    recall: { ...(base.recall ?? {}), ...(extra?.recall ?? {}) },
    rank: { ...(base.rank ?? {}), ...(extra?.rank ?? {}) },
    rerank: { ...(base.rerank ?? {}), ...(extra?.rerank ?? {}) },
    ad_mix: { ...(base.ad_mix ?? {}), ...(extra?.ad_mix ?? {}) },
  };
}
