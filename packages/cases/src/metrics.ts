import type { MetricsReader, QueryMetricsItem } from "@verqua/shared";
import { CasesError } from "./errors.js";

export const DEFAULT_METRICS_DAYS = 7;
export const MAX_METRICS_DAYS = 90;
export const METRICS_BATCH_SIZE = 200;

export interface MetricsWindow {
  from: string;
  to: string;
  days: number;
  granularity: "day";
}

export interface QueryMetricSummary {
  pv: number;
  clicks: number;
  conversions: number;
  zeroResults: number;
  sources: string[];
  updatedAt: string | null;
}

export interface ClusterOnlineMetrics {
  known: boolean;
  coverage: number;
  pv: number | null;
  clicks: number | null;
  conversions: number | null;
  ctr: number | null;
  cvr: number | null;
  zero_result_rate: number | null;
  sources: string[];
  updated_at: string | null;
}

export function parseDaysParam(raw: unknown, fallback = DEFAULT_METRICS_DAYS): number {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const parsed = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_METRICS_DAYS) {
    throw new CasesError(422, "invalid_params", "days must be an integer between 1 and 90");
  }
  return parsed;
}

export function resolveMetricsWindow(daysRaw: number | undefined, now: Date): MetricsWindow {
  const days =
    daysRaw === undefined
      ? DEFAULT_METRICS_DAYS
      : Number.isFinite(daysRaw)
        ? Math.trunc(daysRaw)
        : DEFAULT_METRICS_DAYS;
  if (days < 1 || days > MAX_METRICS_DAYS) {
    throw new CasesError(422, "invalid_params", "days must be an integer between 1 and 90");
  }
  const dayMs = 24 * 60 * 60 * 1000;
  const todayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const from = new Date(todayMs - (days - 1) * dayMs).toISOString();
  const to = new Date(todayMs + dayMs).toISOString();
  return { from, to, days, granularity: "day" };
}

export function queryMetricSummary(item: QueryMetricsItem | undefined): QueryMetricSummary | null {
  if (!item || !item.known || item.buckets.length === 0) return null;
  const bySource = new Map<string, QueryMetricsItem["buckets"]>();
  for (const bucket of item.buckets) {
    const list = bySource.get(bucket.source) ?? [];
    list.push(bucket);
    bySource.set(bucket.source, list);
  }
  let bestSource = "";
  let bestPv = -1;
  for (const [source, buckets] of bySource) {
    const pv = buckets.reduce((sum, bucket) => sum + bucket.pv, 0);
    if (pv > bestPv || (pv === bestPv && source < bestSource)) {
      bestPv = pv;
      bestSource = source;
    }
  }
  const buckets = bySource.get(bestSource) ?? [];
  const updatedAt = buckets.reduce<string | null>(
    (latest, bucket) =>
      latest === null || bucket.updated_at > latest ? bucket.updated_at : latest,
    null,
  );
  return {
    pv: buckets.reduce((sum, bucket) => sum + bucket.pv, 0),
    clicks: buckets.reduce((sum, bucket) => sum + bucket.clicks, 0),
    conversions: buckets.reduce((sum, bucket) => sum + bucket.conversions, 0),
    zeroResults: buckets.reduce((sum, bucket) => sum + bucket.zero_result_count, 0),
    sources: [bestSource],
    updatedAt,
  };
}

export async function loadQueryMetricSummaries(
  reader: MetricsReader | undefined,
  input: {
    tenantId: string;
    projectId: string;
    queryHashes: string[];
    window: MetricsWindow;
  },
): Promise<Map<string, QueryMetricSummary>> {
  const out = new Map<string, QueryMetricSummary>();
  if (!reader || input.queryHashes.length === 0) return out;
  for (let offset = 0; offset < input.queryHashes.length; offset += METRICS_BATCH_SIZE) {
    const chunk = input.queryHashes.slice(offset, offset + METRICS_BATCH_SIZE);
    try {
      const result = await reader.getQueryMetrics({
        tenantId: input.tenantId,
        projectId: input.projectId,
        queryHashes: chunk,
        from: input.window.from,
        to: input.window.to,
        granularity: "day",
      });
      for (const item of result.items) {
        const summary = queryMetricSummary(item);
        if (summary) out.set(item.query_hash, summary);
      }
    } catch {
      // Metrics unavailable: callers fall back to stored affected_pv.
    }
  }
  return out;
}

export function emptyOnlineMetrics(): ClusterOnlineMetrics {
  return {
    known: false,
    coverage: 0,
    pv: null,
    clicks: null,
    conversions: null,
    ctr: null,
    cvr: null,
    zero_result_rate: null,
    sources: [],
    updated_at: null,
  };
}

export function aggregateOnlineMetrics(
  queryHashes: string[],
  queryMetrics: Map<string, QueryMetricSummary>,
): ClusterOnlineMetrics {
  if (queryHashes.length === 0) return emptyOnlineMetrics();
  let knownCount = 0;
  let pv = 0;
  let clicks = 0;
  let conversions = 0;
  let zeroResults = 0;
  const sources = new Set<string>();
  let updatedAt: string | null = null;
  for (const hash of queryHashes) {
    const summary = queryMetrics.get(hash);
    if (!summary) continue;
    knownCount += 1;
    pv += summary.pv;
    clicks += summary.clicks;
    conversions += summary.conversions;
    zeroResults += summary.zeroResults;
    for (const source of summary.sources) sources.add(source);
    if (summary.updatedAt && (!updatedAt || summary.updatedAt > updatedAt)) {
      updatedAt = summary.updatedAt;
    }
  }
  if (knownCount === 0) {
    return { ...emptyOnlineMetrics(), coverage: 0 };
  }
  return {
    known: true,
    coverage: knownCount / queryHashes.length,
    pv,
    clicks,
    conversions,
    ctr: pv > 0 ? clicks / pv : 0,
    cvr: pv > 0 ? conversions / pv : 0,
    zero_result_rate: pv > 0 ? zeroResults / pv : 0,
    sources: [...sources].sort(),
    updated_at: updatedAt,
  };
}

export function resolveClusterPv(
  storedPv: number,
  metrics: ClusterOnlineMetrics,
): { pv: number; pv_source: "live" | "stored" } {
  const stored = Number.isFinite(storedPv) ? storedPv : 0;
  if (metrics.known && metrics.pv !== null) {
    return { pv: metrics.pv, pv_source: "live" };
  }
  return { pv: stored, pv_source: "stored" };
}
