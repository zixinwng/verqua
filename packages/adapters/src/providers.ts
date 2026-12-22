import type {
  AdMixProvider,
  AdMixProviderInput,
  FetchLike,
  RankOutput,
  RankProvider,
  RankProviderInput,
  RerankProvider,
} from "@verqua/runtime";
import { AdapterError } from "./errors.js";
import { isRecord, requestJson } from "./protocol.js";

export interface HttpProviderConfig {
  endpoint: string;
  token?: string;
  timeoutMs?: number;
  headers?: Record<string, string>;
  fetch?: FetchLike;
}

function providerHeaders(config: HttpProviderConfig): Record<string, string> {
  return {
    "content-type": "application/json",
    ...(config.token ? { authorization: `Bearer ${config.token}` } : {}),
    ...(config.headers ?? {}),
  };
}

async function postProviderJson(
  config: HttpProviderConfig,
  body: unknown,
  label: string,
): Promise<unknown> {
  if (!config.endpoint || typeof config.endpoint !== "string") {
    throw new AdapterError("config_error", `${label} endpoint is required`);
  }
  return requestJson(
    config.fetch ?? fetch,
    config.endpoint,
    {
      method: "POST",
      headers: providerHeaders(config),
      body: JSON.stringify(body),
    },
    { label, ...(config.timeoutMs !== undefined ? { timeoutMs: config.timeoutMs } : {}) },
  );
}

function parseRankOutput(
  response: unknown,
  input: RankProviderInput,
  label: string,
): RankOutput {
  if (!isRecord(response) || !Array.isArray(response.order)) {
    throw new AdapterError("invalid_response", `${label} response must contain an order array`);
  }
  const knownIds = new Set(input.candidates.map((candidate) => candidate.item_id));
  const order: RankOutput["order"] = [];
  for (const entry of response.order) {
    if (!isRecord(entry)) {
      throw new AdapterError("invalid_response", `${label} order entry must be an object`);
    }
    if (typeof entry.item_id !== "string" || entry.item_id === "") {
      throw new AdapterError("invalid_response", `${label} order entry requires item_id`);
    }
    if (!knownIds.has(entry.item_id)) {
      throw new AdapterError(
        "invalid_response",
        `${label} returned unknown item_id: ${entry.item_id}`,
      );
    }
    if (typeof entry.score !== "number" || !Number.isFinite(entry.score)) {
      throw new AdapterError(
        "invalid_response",
        `${label} returned non-finite score for ${entry.item_id}`,
      );
    }
    order.push({ item_id: entry.item_id, score: entry.score });
  }
  return { order };
}

export function createHttpRankProvider(config: HttpProviderConfig): RankProvider {
  return {
    async rank(input) {
      const response = await postProviderJson(
        config,
        {
          query: input.query,
          candidates: input.candidates,
          ...(input.top_n !== undefined ? { top_n: input.top_n } : {}),
          params: input.params,
        },
        "rank",
      );
      return parseRankOutput(response, input, "rank");
    },
  };
}

export function createHttpRerankProvider(config: HttpProviderConfig): RerankProvider {
  return {
    async rerank(input) {
      const response = await postProviderJson(
        config,
        {
          query: input.query,
          candidates: input.candidates,
          ...(input.top_n !== undefined ? { top_n: input.top_n } : {}),
          params: input.params,
        },
        "rerank",
      );
      return parseRankOutput(response, input, "rerank");
    },
  };
}

export function createHttpAdMixProvider(config: HttpProviderConfig): AdMixProvider {
  return {
    async fetchAds(input: AdMixProviderInput) {
      const response = await postProviderJson(
        config,
        {
          query: input.query,
          ...(input.user_context ? { user_context: input.user_context } : {}),
          slots: input.slots,
          max_ads: input.max_ads,
          params: input.params,
        },
        "ad_mix",
      );
      if (!isRecord(response) || !Array.isArray(response.items)) {
        throw new AdapterError("invalid_response", "ad_mix response must contain an items array");
      }
      const items = response.items.map((entry) => {
        if (!isRecord(entry) || typeof entry.item_id !== "string" || entry.item_id === "") {
          throw new AdapterError("invalid_response", "ad_mix item requires item_id");
        }
        return entry as { item_id: string };
      });
      return { items: items as never };
    },
  };
}
