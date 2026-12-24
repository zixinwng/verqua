import type {
  MetricGranularity,
  MetricsReader,
  QueryMetricsItem,
} from "@verqua/shared";
import { EvalError } from "./errors.js";

export const TELEMETRY_QUERY_SET_PRESETS = [
  "top_pv",
  "zero_result",
  "low_ctr",
] as const;
export type TelemetryQuerySetPreset =
  (typeof TELEMETRY_QUERY_SET_PRESETS)[number];

export const TELEMETRY_QUERY_SET_MAX_WINDOW_DAYS = 92;
export const TELEMETRY_QUERY_SET_DEFAULT_LIMIT = 100;
export const TELEMETRY_QUERY_SET_MAX_LIMIT = 500;
export const TELEMETRY_QUERY_SET_DEFAULT_MIN_PV = 1;
export const TELEMETRY_QUERY_SET_DEFAULT_ZERO_RESULT_RATE = 0.3;
export const TELEMETRY_QUERY_SET_DEFAULT_MAX_CTR = 0.05;

export interface TelemetryQuerySetFilterInput {
  preset?: unknown;
  limit?: unknown;
  min_pv?: unknown;
  min_zero_result_rate?: unknown;
  max_ctr?: unknown;
  cluster_id?: unknown;
}

export interface TelemetryQuerySetRawInput {
  from?: unknown;
  to?: unknown;
  granularity?: unknown;
  env?: unknown;
  source?: unknown;
  preset?: unknown;
  limit?: unknown;
  min_pv?: unknown;
  min_zero_result_rate?: unknown;
  max_ctr?: unknown;
  cluster_id?: unknown;
  filter?: unknown;
}

export interface NormalizedTelemetryQuerySetParams {
  from: string;
  to: string;
  granularity: MetricGranularity;
  env: string;
  source: string | null;
  preset: TelemetryQuerySetPreset;
  limit: number;
  min_pv: number;
  min_zero_result_rate: number | null;
  max_ctr: number | null;
  cluster_id: string | null;
}

export interface ClusterQueriesResolution {
  cluster_id: string;
  title: string;
  query_hashes: string[];
}

export type ResolveClusterQueriesResult =
  | { ok: true; cluster: ClusterQueriesResolution }
  | { ok: false; reason: "not_found" | "cross_project" };

export type ResolveClusterQueries = (input: {
  tenantId: string;
  projectId: string;
  clusterId: string;
}) => Promise<ResolveClusterQueriesResult>;

export interface TelemetryQuerySetCandidate {
  query: string;
  query_hash: string;
  category: string | null;
  daily_pv: number;
  window_pv: number;
  zero_result_count: number;
  zero_result_rate: number;
  clicks: number;
  conversions: number;
  ctr: number;
  cvr: number;
  known: true;
  source: string;
  provenance: { sources: string[]; updated_at: string | null };
}

export interface TelemetryQuerySetPreview {
  project_id: string;
  window: {
    from: string;
    to: string;
    granularity: MetricGranularity;
    env: string;
    source: string | null;
    days: number;
  };
  filter: {
    preset: TelemetryQuerySetPreset;
    limit: number;
    min_pv: number;
    min_zero_result_rate: number | null;
    max_ctr: number | null;
    cluster_id: string | null;
  };
  known: boolean;
  items: TelemetryQuerySetCandidate[];
  total_known: number;
  unknown_count: number;
  provenance: { sources: string[]; updated_at: string | null };
  cluster: { cluster_id: string; title: string } | null;
  generated_at: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseOptionalNumber(
  raw: unknown,
  field: string,
  bounds: { min: number; max?: number },
): { ok: true; value: number | undefined } | { ok: false; detail: string; field: string } {
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true, value: undefined };
  }
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return { ok: false, field, detail: `${field} must be a finite number` };
  }
  if (raw < bounds.min || (bounds.max !== undefined && raw > bounds.max)) {
    return {
      ok: false,
      field,
      detail:
        bounds.max === undefined
          ? `${field} must be >= ${bounds.min}`
          : `${field} must be between ${bounds.min} and ${bounds.max}`,
    };
  }
  return { ok: true, value: raw };
}

export function parseTelemetryQuerySetParams(
  raw: TelemetryQuerySetRawInput,
):
  | { ok: true; value: NormalizedTelemetryQuerySetParams }
  | { ok: false; detail: string; field?: string } {
  const filterRaw = isRecord(raw.filter) ? raw.filter : {};
  const pick = (key: keyof TelemetryQuerySetRawInput): unknown =>
    raw[key] !== undefined ? raw[key] : filterRaw[key];

  if (typeof raw.from !== "string" || typeof raw.to !== "string") {
    return { ok: false, field: "from", detail: "from and to are required ISO timestamps" };
  }
  const fromMs = Date.parse(raw.from);
  const toMs = Date.parse(raw.to);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) {
    return { ok: false, field: "from", detail: "from and to must be ISO-8601 timestamps" };
  }
  if (fromMs >= toMs) {
    return { ok: false, field: "from", detail: "from must be before to" };
  }
  const windowDays = (toMs - fromMs) / 86_400_000;
  if (windowDays > TELEMETRY_QUERY_SET_MAX_WINDOW_DAYS + 1e-9) {
    return {
      ok: false,
      field: "to",
      detail: `window must be at most ${TELEMETRY_QUERY_SET_MAX_WINDOW_DAYS} days`,
    };
  }
  const granularityRaw = raw.granularity === undefined ? "day" : raw.granularity;
  if (granularityRaw !== "hour" && granularityRaw !== "day") {
    return { ok: false, field: "granularity", detail: "granularity must be hour or day" };
  }
  const presetRaw = pick("preset");
  if (
    typeof presetRaw !== "string" ||
    !(TELEMETRY_QUERY_SET_PRESETS as readonly string[]).includes(presetRaw)
  ) {
    return {
      ok: false,
      field: "preset",
      detail: "preset must be one of top_pv, zero_result, low_ctr",
    };
  }
  const preset = presetRaw as TelemetryQuerySetPreset;
  const limitParsed = parseOptionalNumber(pick("limit"), "limit", {
    min: 1,
    max: TELEMETRY_QUERY_SET_MAX_LIMIT,
  });
  if (!limitParsed.ok) return limitParsed;
  if (limitParsed.value !== undefined && !Number.isInteger(limitParsed.value)) {
    return { ok: false, field: "limit", detail: "limit must be an integer" };
  }
  const minPvParsed = parseOptionalNumber(pick("min_pv"), "min_pv", { min: 0 });
  if (!minPvParsed.ok) return minPvParsed;
  const minZeroParsed = parseOptionalNumber(
    pick("min_zero_result_rate"),
    "min_zero_result_rate",
    { min: 0, max: 1 },
  );
  if (!minZeroParsed.ok) return minZeroParsed;
  const maxCtrParsed = parseOptionalNumber(pick("max_ctr"), "max_ctr", {
    min: 0,
    max: 1,
  });
  if (!maxCtrParsed.ok) return maxCtrParsed;
  const clusterIdRaw = pick("cluster_id");
  let clusterId: string | null = null;
  if (clusterIdRaw !== undefined && clusterIdRaw !== null && clusterIdRaw !== "") {
    if (typeof clusterIdRaw !== "string" || clusterIdRaw.trim() === "") {
      return { ok: false, field: "cluster_id", detail: "cluster_id must be a non-empty string" };
    }
    clusterId = clusterIdRaw.trim();
  }
  const sourceRaw = raw.source;
  let source: string | null = null;
  if (sourceRaw !== undefined && sourceRaw !== null && sourceRaw !== "") {
    if (typeof sourceRaw !== "string" || sourceRaw.trim() === "") {
      return { ok: false, field: "source", detail: "source must be a non-empty string" };
    }
    source = sourceRaw.trim();
  }
  const envRaw = raw.env;
  let env = "production";
  if (envRaw !== undefined && envRaw !== null && envRaw !== "") {
    if (typeof envRaw !== "string" || envRaw.trim() === "") {
      return { ok: false, field: "env", detail: "env must be a non-empty string" };
    }
    env = envRaw.trim();
  }
  return {
    ok: true,
    value: {
      from: new Date(fromMs).toISOString(),
      to: new Date(toMs).toISOString(),
      granularity: granularityRaw,
      env,
      source,
      preset,
      limit: limitParsed.value ?? TELEMETRY_QUERY_SET_DEFAULT_LIMIT,
      min_pv: minPvParsed.value ?? TELEMETRY_QUERY_SET_DEFAULT_MIN_PV,
      min_zero_result_rate:
        minZeroParsed.value ??
        (preset === "zero_result"
          ? TELEMETRY_QUERY_SET_DEFAULT_ZERO_RESULT_RATE
          : null),
      max_ctr:
        maxCtrParsed.value ??
        (preset === "low_ctr" ? TELEMETRY_QUERY_SET_DEFAULT_MAX_CTR : null),
      cluster_id: clusterId,
    },
  };
}

interface AggregatedMetrics {
  query: string;
  query_hash: string;
  window_pv: number;
  zero_result_count: number;
  clicks: number;
  conversions: number;
  source: string;
  updated_at: string | null;
}

function aggregateItem(item: QueryMetricsItem): AggregatedMetrics | null {
  if (!item.known || item.buckets.length === 0) return null;
  const query = typeof item.query === "string" ? item.query.trim() : "";
  if (!query) return null;
  const bySource = new Map<string, typeof item.buckets>();
  for (const bucket of item.buckets) {
    const source = typeof bucket.source === "string" && bucket.source.trim() !== ""
      ? bucket.source
      : "embedded";
    const list = bySource.get(source) ?? [];
    list.push(bucket);
    bySource.set(source, list);
  }
  let bestSource = "";
  let bestPv = -1;
  for (const [source, buckets] of bySource) {
    const pv = buckets.reduce((sum, bucket) => sum + Number(bucket.pv ?? 0), 0);
    if (pv > bestPv || (pv === bestPv && (bestSource === "" || source < bestSource))) {
      bestPv = pv;
      bestSource = source;
    }
  }
  if (bestSource === "") return null;
  const buckets = bySource.get(bestSource) ?? [];
  const updatedAt = buckets.reduce<string | null>(
    (latest, bucket) =>
      latest === null || bucket.updated_at > latest ? bucket.updated_at : latest,
    null,
  );
  return {
    query,
    query_hash: item.query_hash,
    window_pv: buckets.reduce((sum, bucket) => sum + Number(bucket.pv ?? 0), 0),
    zero_result_count: buckets.reduce(
      (sum, bucket) => sum + Number(bucket.zero_result_count ?? 0),
      0,
    ),
    clicks: buckets.reduce((sum, bucket) => sum + Number(bucket.clicks ?? 0), 0),
    conversions: buckets.reduce(
      (sum, bucket) => sum + Number(bucket.conversions ?? 0),
      0,
    ),
    source: bestSource,
    updated_at: updatedAt,
  };
}

function candidateFor(
  aggregated: AggregatedMetrics,
  windowDays: number,
): TelemetryQuerySetCandidate {
  const pv = aggregated.window_pv;
  return {
    query: aggregated.query,
    query_hash: aggregated.query_hash,
    category: null,
    daily_pv: Math.max(0, Math.round(pv / Math.max(1, windowDays))),
    window_pv: pv,
    zero_result_count: aggregated.zero_result_count,
    zero_result_rate: pv > 0 ? aggregated.zero_result_count / pv : 0,
    clicks: aggregated.clicks,
    conversions: aggregated.conversions,
    ctr: pv > 0 ? aggregated.clicks / pv : 0,
    cvr: pv > 0 ? aggregated.conversions / pv : 0,
    known: true,
    source: aggregated.source,
    provenance: {
      sources: [aggregated.source],
      updated_at: aggregated.updated_at,
    },
  };
}

export async function previewTelemetryQuerySet(input: {
  tenantId: string;
  projectId: string;
  params: NormalizedTelemetryQuerySetParams;
  metricsReader: MetricsReader;
  resolveClusterQueries?: ResolveClusterQueries;
  now?: Date;
}): Promise<TelemetryQuerySetPreview> {
  const { params } = input;
  let cluster: { cluster_id: string; title: string } | null = null;
  let queryHashes: string[] | undefined;
  if (params.cluster_id) {
    if (!input.resolveClusterQueries) {
      throw new EvalError(503, "cluster_resolver_unavailable");
    }
    const resolved = await input.resolveClusterQueries({
      tenantId: input.tenantId,
      projectId: input.projectId,
      clusterId: params.cluster_id,
    });
    if (!resolved.ok) {
      if (resolved.reason === "cross_project") {
        throw new EvalError(
          400,
          "cross_project_operation_forbidden",
          "cluster belongs to another project",
        );
      }
      throw new EvalError(404, "cluster_not_found");
    }
    cluster = {
      cluster_id: resolved.cluster.cluster_id,
      title: resolved.cluster.title,
    };
    queryHashes = resolved.cluster.query_hashes;
    if (queryHashes.length === 0) {
      return {
        project_id: input.projectId,
        window: {
          from: params.from,
          to: params.to,
          granularity: params.granularity,
          env: params.env,
          source: params.source,
          days: Math.max(
            1,
            (Date.parse(params.to) - Date.parse(params.from)) / 86_400_000,
          ),
        },
        filter: {
          preset: params.preset,
          limit: params.limit,
          min_pv: params.min_pv,
          min_zero_result_rate: params.min_zero_result_rate,
          max_ctr: params.max_ctr,
          cluster_id: params.cluster_id,
        },
        known: false,
        items: [],
        total_known: 0,
        unknown_count: 0,
        provenance: { sources: [], updated_at: null },
        cluster,
        generated_at: (input.now ?? new Date()).toISOString(),
      };
    }
  }

  const result = await input.metricsReader.getQueryMetrics({
    tenantId: input.tenantId,
    projectId: input.projectId,
    from: params.from,
    to: params.to,
    granularity: params.granularity,
    env: params.env,
    ...(params.source ? { source: params.source } : {}),
    ...(queryHashes ? { queryHashes } : {}),
  });

  const windowMs = Date.parse(params.to) - Date.parse(params.from);
  const windowDays = Math.max(1, windowMs / 86_400_000);
  let unknownCount = 0;
  const knownCandidates: TelemetryQuerySetCandidate[] = [];
  for (const item of result.items) {
    const aggregated = aggregateItem(item);
    if (!aggregated) {
      unknownCount += 1;
      continue;
    }
    knownCandidates.push(candidateFor(aggregated, windowDays));
  }

  const sources = new Set<string>();
  let updatedAt: string | null = null;
  for (const candidate of knownCandidates) {
    for (const source of candidate.provenance.sources) sources.add(source);
    if (
      candidate.provenance.updated_at &&
      (!updatedAt || candidate.provenance.updated_at > updatedAt)
    ) {
      updatedAt = candidate.provenance.updated_at;
    }
  }

  let filtered = knownCandidates.filter((item) => item.window_pv >= params.min_pv);
  if (params.preset === "zero_result") {
    const threshold = params.min_zero_result_rate ?? 0;
    filtered = filtered.filter((item) => item.zero_result_rate >= threshold - 1e-12);
    filtered.sort(
      (a, b) =>
        b.zero_result_rate - a.zero_result_rate ||
        b.window_pv - a.window_pv ||
        a.query_hash.localeCompare(b.query_hash),
    );
  } else if (params.preset === "low_ctr") {
    const threshold = params.max_ctr ?? 1;
    filtered = filtered.filter((item) => item.ctr <= threshold + 1e-12);
    filtered.sort(
      (a, b) =>
        a.ctr - b.ctr ||
        b.window_pv - a.window_pv ||
        a.query_hash.localeCompare(b.query_hash),
    );
  } else {
    filtered.sort(
      (a, b) =>
        b.window_pv - a.window_pv ||
        b.zero_result_rate - a.zero_result_rate ||
        a.query_hash.localeCompare(b.query_hash),
    );
  }

  return {
    project_id: input.projectId,
    window: {
      from: params.from,
      to: params.to,
      granularity: params.granularity,
      env: params.env,
      source: params.source,
      days: windowDays,
    },
    filter: {
      preset: params.preset,
      limit: params.limit,
      min_pv: params.min_pv,
      min_zero_result_rate: params.min_zero_result_rate,
      max_ctr: params.max_ctr,
      cluster_id: params.cluster_id,
    },
    known: knownCandidates.length > 0,
    items: filtered.slice(0, params.limit),
    total_known: knownCandidates.length,
    unknown_count: unknownCount,
    provenance: {
      sources: [...sources].sort(),
      updated_at: updatedAt,
    },
    cluster,
    generated_at: (input.now ?? new Date()).toISOString(),
  };
}
