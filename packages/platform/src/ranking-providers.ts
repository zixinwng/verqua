import {
  createHttpRankProvider,
  createHttpRerankProvider,
  probeRankingEndpointHealth,
  type HttpProviderConfig,
  type RankingHealthProbeResult,
  type RankingTransformConfig,
} from "@verqua/adapters";
import type {
  DeliveredRankingEndpoint,
  FetchLike,
  ProviderRegistry,
  RankOrderEntry,
} from "@verqua/runtime";

export interface BuildRankingProvidersOptions {
  fetch?: FetchLike;
}

function parseAuthHeader(authHeader: string | null | undefined): {
  token?: string;
  headers?: Record<string, string>;
} {
  if (!authHeader || !authHeader.trim()) return {};
  const trimmed = authHeader.trim();
  const bearerMatch = /^Bearer\s+(.+)$/iu.exec(trimmed);
  if (bearerMatch?.[1]) {
    return { token: bearerMatch[1].trim() };
  }
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx > 0) {
    const key = trimmed.slice(0, colonIdx).trim();
    const val = trimmed.slice(colonIdx + 1).trim();
    if (key && val) return { headers: { [key]: val } };
  }
  return { token: trimmed };
}

export function buildRankingProviderConfig(
  endpoint: DeliveredRankingEndpoint,
  options: BuildRankingProvidersOptions = {},
): HttpProviderConfig {
  const auth = parseAuthHeader(endpoint.auth_header);
  return {
    endpoint: endpoint.endpoint_url,
    ...auth,
    timeoutMs: endpoint.timeout_ms,
    providerMode: endpoint.provider_mode,
    ...(endpoint.feature_fields.length > 0 ? { featureFields: endpoint.feature_fields } : {}),
    supportsPersonalization: endpoint.supports_personalization === true,
    profileFields: endpoint.profile_fields ?? [],
    ...(endpoint.model_version ? { modelVersion: endpoint.model_version } : {}),
    ...(endpoint.transform_config
      ? { transformConfig: endpoint.transform_config as RankingTransformConfig }
      : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  };
}

/**
 * Converts control-plane delivered ranking endpoints into a runtime ProviderRegistry.
 * Safe to call from both `apps/api` and `apps/gateway`.
 */
export function buildRankingProvidersFromDelivered(
  endpoints: DeliveredRankingEndpoint[],
  options: BuildRankingProvidersOptions = {},
): ProviderRegistry {
  const registry: ProviderRegistry = { rank: {}, rerank: {} };
  for (const endpoint of endpoints) {
    const config = buildRankingProviderConfig(endpoint, options);
    if (endpoint.stage_kind === "rerank") {
      registry.rerank![endpoint.slug] = createHttpRerankProvider(config);
    } else {
      registry.rank![endpoint.slug] = createHttpRankProvider(config);
    }
  }
  return registry;
}

export interface RankingEndpointTestResult {
  health: RankingHealthProbeResult;
  score_test: {
    ok: boolean;
    latency_ms: number;
    order: RankOrderEntry[];
    model_version: string | null;
    sub_scores_present: boolean;
    error?: string;
  };
}

const DEFAULT_PROBE_CANDIDATES = [
  {
    item_id: "probe_item_1",
    title: "Wireless Noise Cancelling Headphones Pro",
    score: 12.4,
    category: "headphones",
    brand: "Sony",
    shop_id: "shop_probe",
    price: 2199,
    attributes: { sales_30d: 1820, ctr_7d: 0.142, cvr_7d: 0.038, in_stock: true },
    origin: "organic" as const,
    source_order: 0,
  },
  {
    item_id: "probe_item_2",
    title: "Bluetooth Earbuds Lite",
    score: 10.1,
    category: "headphones",
    brand: "Acme",
    shop_id: "shop_probe",
    price: 299,
    attributes: { sales_30d: 420, ctr_7d: 0.061, cvr_7d: 0.019, in_stock: true },
    origin: "organic" as const,
    source_order: 1,
  },
];

export async function testRankingEndpointConnection(
  endpoint: DeliveredRankingEndpoint,
  options: {
    fetch?: FetchLike;
    query?: string;
    candidates?: typeof DEFAULT_PROBE_CANDIDATES;
  } = {},
): Promise<RankingEndpointTestResult> {
  const config = buildRankingProviderConfig(endpoint, {
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  const health = await probeRankingEndpointHealth(config);

  const candidates = options.candidates ?? DEFAULT_PROBE_CANDIDATES;
  const query = options.query?.trim() || "wireless noise cancelling headphones";
  const started = Date.now();
  try {
    const stage = {
      stage_id: `probe_${endpoint.slug}`,
      kind: endpoint.stage_kind,
      provider: endpoint.slug,
      timeout_ms: endpoint.timeout_ms,
      failure_policy: endpoint.failure_policy,
    };
    const input = {
      query,
      candidates,
      top_n: candidates.length,
      params: {},
      stage,
      trace_id: "trc_endpoint_probe",
      stage_kind: endpoint.stage_kind,
      ...(endpoint.model_version ? { model_version: endpoint.model_version } : {}),
      ...(endpoint.feature_fields.length > 0 ? { feature_fields: endpoint.feature_fields } : {}),
    };
    const output =
      endpoint.stage_kind === "rerank"
        ? await createHttpRerankProvider(config).rerank(input)
        : await createHttpRankProvider(config).rank(input);
    const latency = Math.max(0, Date.now() - started);
    return {
      health,
      score_test: {
        ok: true,
        latency_ms: latency,
        order: output.order,
        model_version: output.model_version ?? null,
        sub_scores_present: output.order.some(
          (entry) => Boolean(entry.sub_scores && Object.keys(entry.sub_scores).length > 0),
        ),
      },
    };
  } catch (error) {
    return {
      health,
      score_test: {
        ok: false,
        latency_ms: Math.max(0, Date.now() - started),
        order: [],
        model_version: null,
        sub_scores_present: false,
        error: error instanceof Error ? error.message : String(error),
      },
    };
  }
}
