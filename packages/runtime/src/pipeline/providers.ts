import { SearchError } from "../errors.js";
import { unrefTimer } from "../http.js";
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
): SearchRequest {
  return {
    ...request,
    query,
    top_k: topK,
    offset: request.offset ?? 0,
    exclude_item_ids: [...(request.exclude_item_ids ?? [])],
    extra: { ...(request.extra ?? {}), expanded_queries: expandedQueries },
  };
}

export async function callAdapter(
  adapter: SearchAdapter,
  request: RuntimeSearchRequest,
  query: string,
  topK: number,
  expandedQueries: string[],
  timeoutMs: number,
): Promise<SearchAdapterResponse> {
  const upstreamRequest = adapterRequest(request, query, topK, expandedQueries);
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
        );
        return { items: response.items, total: response.total, took_ms: response.took_ms };
      }
      const primary = await callAdapter(
        adapter,
        input.request,
        input.query,
        input.top_k,
        [],
        timeoutMs,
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
        );
        items.push(...response.items);
      }
      return { items, total: primary.total, took_ms: primary.took_ms };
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

export function createDefaultProviders(
  adapter: SearchAdapter,
  timeoutMs = DEFAULT_UPSTREAM_TIMEOUT_MS,
): ProviderRegistry {
  return {
    recall: { adapter: createAdapterRecallProvider(adapter, timeoutMs) },
    rank: { baseline: BASELINE_RANK_PROVIDER },
    rerank: {},
    ad_mix: {},
  };
}

export function mergeProviderRegistries(
  base: ProviderRegistry,
  extra?: ProviderRegistry,
): ProviderRegistry {
  return {
    recall: { ...(base.recall ?? {}), ...(extra?.recall ?? {}) },
    rank: { ...(base.rank ?? {}), ...(extra?.rank ?? {}) },
    rerank: { ...(base.rerank ?? {}), ...(extra?.rerank ?? {}) },
    ad_mix: { ...(base.ad_mix ?? {}), ...(extra?.ad_mix ?? {}) },
  };
}
