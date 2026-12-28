import type {
  AdMixProvider,
  AdMixProviderInput,
  CandidateView,
  FetchLike,
  RankOrderEntry,
  RankOutput,
  RankProvider,
  RankProviderInput,
  RankingProviderMode,
  RerankProvider,
} from "@verqua/runtime";
import { filterUserContextForRankingEndpoint } from "@verqua/runtime";
import { AdapterError } from "./errors.js";
import { resolvePath } from "./paths.js";
import { isRecord, requestJson } from "./protocol.js";

export interface RankingTransformConfig {
  request_query_path?: string;
  request_candidates_path?: string;
  response_order_path?: string;
  response_item_id_field?: string;
  response_score_field?: string;
  triton_model_name?: string;
  health_path?: string;
}

export interface HttpProviderConfig {
  endpoint: string;
  token?: string;
  timeoutMs?: number;
  headers?: Record<string, string>;
  fetch?: FetchLike;
  providerMode?: RankingProviderMode;
  featureFields?: string[];
  supportsPersonalization?: boolean;
  profileFields?: string[];
  modelVersion?: string;
  projectId?: string;
  transformConfig?: RankingTransformConfig;
}

export interface RankingHealthProbeResult {
  ok: boolean;
  status: number | null;
  latency_ms: number;
  runtime: string | null;
  loaded_models: string[];
  error?: string;
}

function providerHeaders(config: HttpProviderConfig): Record<string, string> {
  return {
    "content-type": "application/json",
    ...(config.token ? { authorization: `Bearer ${config.token}` } : {}),
    ...(config.headers ?? {}),
  };
}

function filterCandidateAttributes(
  attributes: Record<string, unknown>,
  whitelist: string[] | undefined,
): Record<string, unknown> {
  if (!whitelist || whitelist.length === 0) return { ...attributes };
  const out: Record<string, unknown> = {};
  for (const field of whitelist) {
    if (field in attributes) {
      out[field] = attributes[field];
    }
  }
  return out;
}

function prepareCandidates(
  candidates: CandidateView[],
  whitelist: string[] | undefined,
): Array<Record<string, unknown>> {
  return candidates.map((candidate) => ({
    item_id: candidate.item_id,
    title: candidate.title,
    score: candidate.score,
    base_score: candidate.score,
    source_order: candidate.source_order,
    category: candidate.category,
    brand: candidate.brand,
    shop_id: candidate.shop_id,
    price: candidate.price,
    origin: candidate.origin,
    attributes: filterCandidateAttributes(candidate.attributes, whitelist),
    ...(candidate.demoted ? { demoted: true } : {}),
  }));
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

function buildScoringPayload(
  config: HttpProviderConfig,
  input: RankProviderInput,
  defaultStageKind: "rank" | "rerank",
): unknown {
  const whitelist =
    config.featureFields && config.featureFields.length > 0
      ? config.featureFields
      : input.feature_fields;
  const mode = config.providerMode ?? "verqua_ranker";
  const userContext = filterUserContextForRankingEndpoint(input.user_context, {
    supports_personalization: config.supportsPersonalization,
    profile_fields: config.profileFields,
  });

  if (mode === "cohere_compatible") {
    return {
      query: input.query,
      documents: input.candidates.map((candidate) => candidate.title || candidate.item_id),
      ...(input.top_n !== undefined ? { top_n: input.top_n } : {}),
      ...(config.modelVersion || input.model_version
        ? { model: config.modelVersion ?? input.model_version }
        : {}),
      ...(config.supportsPersonalization && userContext ? { user_context: userContext } : {}),
    };
  }

  if (mode === "triton_v2") {
    const modelName =
      config.transformConfig?.triton_model_name ??
      config.modelVersion ??
      input.model_version ??
      "verqua_ranker";
    const prepared = prepareCandidates(input.candidates, whitelist);
    return {
      id: input.trace_id ?? "trc_unknown",
      inputs: [
        {
          name: "query",
          shape: [1],
          datatype: "BYTES",
          data: [input.query],
        },
        {
          name: "item_ids",
          shape: [prepared.length],
          datatype: "BYTES",
          data: prepared.map((c) => String(c.item_id)),
        },
        {
          name: "base_scores",
          shape: [prepared.length],
          datatype: "FP64",
          data: prepared.map((c) => Number(c.base_score ?? 0)),
        },
        {
          name: "features_json",
          shape: [prepared.length],
          datatype: "BYTES",
          data: prepared.map((c) => JSON.stringify(c)),
        },
      ],
      parameters: {
        model_name: modelName,
        ...(input.top_n !== undefined ? { top_n: input.top_n } : {}),
        ...(input.params ?? {}),
        ...(config.supportsPersonalization && userContext
          ? { user_context_json: JSON.stringify(userContext) }
          : {}),
      },
    };
  }

  const candidates = prepareCandidates(input.candidates, whitelist);
  const queryPath = config.transformConfig?.request_query_path;
  const candidatesPath = config.transformConfig?.request_candidates_path;
  if (queryPath || candidatesPath) {
    const custom: Record<string, unknown> = {
      [queryPath || "query"]: input.query,
      [candidatesPath || "candidates"]: candidates,
      ...(input.top_n !== undefined ? { top_n: input.top_n } : {}),
      params: input.params,
      ...(userContext ? { user_context: userContext } : {}),
    };
    return custom;
  }

  const payload: Record<string, unknown> = {
    protocol_version: "1.0",
    ...(input.trace_id ? { trace_id: input.trace_id } : {}),
    ...(config.projectId || input.project_id
      ? { project_id: config.projectId ?? input.project_id }
      : {}),
    stage_kind: input.stage_kind ?? defaultStageKind,
    ...(config.modelVersion || input.model_version
      ? { model_version: config.modelVersion ?? input.model_version }
      : {}),
    query: input.query,
    candidates,
    ...(input.top_n !== undefined ? { top_n: input.top_n } : {}),
    params: input.params,
    ...(userContext ? { user_context: userContext } : {}),
  };
  return payload;
}

function parseSubScores(raw: unknown): Record<string, number> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "number" && Number.isFinite(v)) {
      out[k] = v;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function parseRankOutput(
  response: unknown,
  input: RankProviderInput,
  label: string,
  config: HttpProviderConfig,
): RankOutput {
  if (!isRecord(response)) {
    throw new AdapterError("invalid_response", `${label} response must be an object`);
  }
  const mode = config.providerMode ?? "verqua_ranker";
  const knownIds = new Set(input.candidates.map((candidate) => candidate.item_id));

  if (mode === "cohere_compatible") {
    if (!Array.isArray(response.results)) {
      throw new AdapterError("invalid_response", `${label} cohere response must contain results array`);
    }
    const order: RankOrderEntry[] = [];
    for (const entry of response.results) {
      if (!isRecord(entry)) {
        throw new AdapterError("invalid_response", `${label} cohere result entry must be an object`);
      }
      const idx = entry.index;
      const score = entry.relevance_score;
      if (typeof idx !== "number" || !Number.isInteger(idx) || idx < 0 || idx >= input.candidates.length) {
        throw new AdapterError("invalid_response", `${label} cohere result has invalid index`);
      }
      if (typeof score !== "number" || !Number.isFinite(score)) {
        throw new AdapterError("invalid_response", `${label} cohere result has non-finite score`);
      }
      const candidate = input.candidates[idx]!;
      order.push({ item_id: candidate.item_id, score });
    }
    return {
      order,
      ...(typeof response.model === "string" ? { model_version: response.model } : {}),
    };
  }

  if (mode === "triton_v2") {
    if (!Array.isArray(response.outputs)) {
      throw new AdapterError("invalid_response", `${label} triton_v2 response must contain outputs array`);
    }
    const scoreOutput = response.outputs.find(
      (entry) => isRecord(entry) && (entry.name === "scores" || entry.name === "score"),
    ) as { data?: unknown } | undefined;
    const idOutput = response.outputs.find(
      (entry) => isRecord(entry) && (entry.name === "item_ids" || entry.name === "ids"),
    ) as { data?: unknown } | undefined;
    if (!scoreOutput || !Array.isArray(scoreOutput.data)) {
      throw new AdapterError("invalid_response", `${label} triton_v2 response missing scores output`);
    }
    const order: RankOrderEntry[] = [];
    for (let i = 0; i < scoreOutput.data.length; i += 1) {
      const score = scoreOutput.data[i];
      if (typeof score !== "number" || !Number.isFinite(score)) {
        throw new AdapterError("invalid_response", `${label} triton_v2 returned non-finite score`);
      }
      const itemId =
        idOutput && Array.isArray(idOutput.data) && typeof idOutput.data[i] === "string"
          ? (idOutput.data[i] as string)
          : input.candidates[i]?.item_id;
      if (!itemId || !knownIds.has(itemId)) {
        throw new AdapterError("invalid_response", `${label} triton_v2 returned unknown item_id`);
      }
      order.push({ item_id: itemId, score });
    }
    order.sort((a, b) => b.score - a.score);
    return {
      order,
      ...(typeof response.model_version === "string" ? { model_version: response.model_version } : {}),
    };
  }

  const orderPath = config.transformConfig?.response_order_path;
  const itemIdField = config.transformConfig?.response_item_id_field || "item_id";
  const scoreField = config.transformConfig?.response_score_field || "score";
  const rawOrder = orderPath ? resolvePath(response, orderPath) : response.order;

  if (!Array.isArray(rawOrder)) {
    throw new AdapterError("invalid_response", `${label} response must contain an order array`);
  }
  const order: RankOrderEntry[] = [];
  for (const entry of rawOrder) {
    if (!isRecord(entry)) {
      throw new AdapterError("invalid_response", `${label} order entry must be an object`);
    }
    const itemId = entry[itemIdField];
    const score = entry[scoreField];
    if (typeof itemId !== "string" || itemId === "") {
      throw new AdapterError("invalid_response", `${label} order entry requires ${itemIdField}`);
    }
    if (!knownIds.has(itemId)) {
      throw new AdapterError(
        "invalid_response",
        `${label} returned unknown item_id: ${itemId}`,
      );
    }
    if (typeof score !== "number" || !Number.isFinite(score)) {
      throw new AdapterError(
        "invalid_response",
        `${label} returned non-finite score for ${itemId}`,
      );
    }
    const subScores = parseSubScores(entry.sub_scores);
    order.push(subScores ? { item_id: itemId, score, sub_scores: subScores } : { item_id: itemId, score });
  }
  const out: RankOutput = { order };
  if (typeof response.model_version === "string" && response.model_version.trim() !== "") {
    out.model_version = response.model_version;
  }
  if (typeof response.took_ms === "number" && Number.isFinite(response.took_ms)) {
    out.took_ms = response.took_ms;
  }
  return out;
}

export function deriveRankingHealthUrl(
  endpointUrl: string,
  healthPath?: string,
): string {
  const parsed = new URL(endpointUrl);
  const path =
    healthPath && healthPath.trim() !== ""
      ? healthPath.startsWith("/")
        ? healthPath.trim()
        : `/${healthPath.trim()}`
      : "/healthz";
  return `${parsed.origin}${path}`;
}

export async function probeRankingEndpointHealth(
  config: HttpProviderConfig,
): Promise<RankingHealthProbeResult> {
  const started = Date.now();
  let healthUrl: string;
  try {
    healthUrl = deriveRankingHealthUrl(config.endpoint, config.transformConfig?.health_path);
  } catch (error) {
    return {
      ok: false,
      status: null,
      latency_ms: 0,
      runtime: null,
      loaded_models: [],
      error: error instanceof Error ? error.message : "invalid endpoint url",
    };
  }
  const timeoutMs = config.timeoutMs ?? 2000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = { accept: "application/json" };
    if (config.token) headers.authorization = `Bearer ${config.token}`;
    if (config.headers) Object.assign(headers, config.headers);
    const response = await (config.fetch ?? fetch)(healthUrl, {
      method: "GET",
      headers,
      signal: controller.signal,
    });
    const latency = Math.max(0, Date.now() - started);
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        latency_ms: latency,
        runtime: null,
        loaded_models: [],
        error: `HTTP ${response.status}`,
      };
    }
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    const ok = payload.ok !== false;
    return {
      ok,
      status: response.status,
      latency_ms: latency,
      runtime: typeof payload.runtime === "string" ? payload.runtime : null,
      loaded_models: Array.isArray(payload.loaded_models)
        ? payload.loaded_models.filter((m): m is string => typeof m === "string")
        : [],
    };
  } catch (error) {
    const latency = Math.max(0, Date.now() - started);
    return {
      ok: false,
      status: null,
      latency_ms: latency,
      runtime: null,
      loaded_models: [],
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timer);
  }
}

export function createHttpRankProvider(config: HttpProviderConfig): RankProvider {
  return {
    async rank(input) {
      const response = await postProviderJson(
        config,
        buildScoringPayload(config, input, "rank"),
        "rank",
      );
      return parseRankOutput(response, input, "rank", config);
    },
  };
}

export function createHttpRerankProvider(config: HttpProviderConfig): RerankProvider {
  return {
    async rerank(input) {
      const response = await postProviderJson(
        config,
        buildScoringPayload(config, input, "rerank"),
        "rerank",
      );
      return parseRankOutput(response, input, "rerank", config);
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
