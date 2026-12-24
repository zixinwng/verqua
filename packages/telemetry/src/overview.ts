import type {
  ProjectMetricDelta,
  ProjectMetricsDeltas,
  ProjectMetricsSnapshot,
  ProjectMetricsSummaryResult,
  ProjectMetricsWindowInput,
  ProjectMetricsWindowRange,
} from "@verqua/shared";
import { TEL_DEFAULT_ENV } from "./db/schema.shared.js";
import { TelemetryError } from "./errors.js";
import type { TelemetryRuntime } from "./model.js";

const DEFAULT_DAYS = 7;
const MAX_DAYS = 90;

interface RollupRow {
  project_id: string;
  query_hash: string;
  source: string;
  pv: number;
  zero_result_count: number;
  clicks: number;
  conversions: number;
  updated_at: string;
}

interface RollupGroup {
  pv: number;
  zeroResults: number;
  clicks: number;
  conversions: number;
  updatedAt: string | null;
}

interface LatencyRow {
  latency_ms: number;
  received_at: string;
}

interface WindowTotals {
  metricsKnown: boolean;
  pv: number;
  zeroResults: number;
  clicks: number;
  conversions: number;
  sources: string[];
  updatedAt: string | null;
  latencies: number[];
  latencySources: string[];
  latencyUpdatedAt: string | null;
}

function emptySnapshot(): ProjectMetricsSnapshot {
  return {
    known: false,
    pv: null,
    clicks: null,
    conversions: null,
    zero_results: null,
    ctr: null,
    cvr: null,
    zero_result_rate: null,
    p95_latency_ms: null,
    latency_known: false,
    latency_samples: 0,
    sources: [],
    updated_at: null,
  };
}

export function projectMetricsDayWindow(
  days: number,
  now: Date,
  offsetPeriods = 0,
): ProjectMetricsWindowRange {
  const todayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const dayMs = 24 * 60 * 60 * 1000;
  const endMs = todayMs + dayMs - offsetPeriods * days * dayMs;
  const startMs = endMs - days * dayMs;
  return {
    from: new Date(startMs).toISOString(),
    to: new Date(endMs).toISOString(),
    days,
    granularity: "day",
  };
}

export function percentile(values: number[], ratio: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(ratio * sorted.length) - 1));
  return sorted[index] ?? null;
}

async function loadWindowTotals(
  runtime: TelemetryRuntime,
  input: {
    tenantId: string;
    projectId?: string;
    env: string;
    window: ProjectMetricsWindowRange;
  },
): Promise<WindowTotals> {
  const clauses = [
    "tenant_id = ?",
    "env = ?",
    "bucket_start >= ?",
    "bucket_start < ?",
  ];
  const params: unknown[] = [input.tenantId, input.env, input.window.from, input.window.to];
  if (input.projectId) {
    clauses.push("project_id = ?");
    params.push(input.projectId);
  }
  const rows = await runtime.db.all<RollupRow>(
    `SELECT project_id, query_hash, source, pv, zero_result_count, clicks, conversions, updated_at
     FROM tel_query_metrics_daily
     WHERE ${clauses.join(" AND ")}`,
    params,
  );
  const grouped = new Map<string, Map<string, RollupGroup>>();
  for (const row of rows) {
    const key = `${row.project_id}:${row.query_hash}`;
    const sourceMap = grouped.get(key) ?? new Map<string, RollupGroup>();
    const current = sourceMap.get(row.source) ?? {
      pv: 0,
      zeroResults: 0,
      clicks: 0,
      conversions: 0,
      updatedAt: null,
    };
    current.pv += Number(row.pv ?? 0);
    current.zeroResults += Number(row.zero_result_count ?? 0);
    current.clicks += Number(row.clicks ?? 0);
    current.conversions += Number(row.conversions ?? 0);
    if (row.updated_at && (!current.updatedAt || row.updated_at > current.updatedAt)) {
      current.updatedAt = row.updated_at;
    }
    sourceMap.set(row.source, current);
    grouped.set(key, sourceMap);
  }
  let pv = 0;
  let zeroResults = 0;
  let clicks = 0;
  let conversions = 0;
  let updatedAt: string | null = null;
  const sourcesUsed = new Set<string>();
  for (const sourceMap of grouped.values()) {
    let bestSource = "";
    let bestPv = -1;
    for (const [source, entry] of sourceMap) {
      if (entry.pv > bestPv || (entry.pv === bestPv && (bestSource === "" || source < bestSource))) {
        bestPv = entry.pv;
        bestSource = source;
      }
    }
    const chosen = bestSource ? sourceMap.get(bestSource) : undefined;
    if (!chosen) continue;
    sourcesUsed.add(bestSource);
    pv += chosen.pv;
    zeroResults += chosen.zeroResults;
    clicks += chosen.clicks;
    conversions += chosen.conversions;
    if (chosen.updatedAt && (!updatedAt || chosen.updatedAt > updatedAt)) {
      updatedAt = chosen.updatedAt;
    }
  }

  const latencyClauses = [
    "tenant_id = ?",
    "occurred_at >= ?",
    "occurred_at < ?",
    "latency_ms IS NOT NULL",
  ];
  const latencyParams: unknown[] = [input.tenantId, input.window.from, input.window.to];
  if (input.projectId) {
    latencyClauses.push("project_id = ?");
    latencyParams.push(input.projectId);
  }
  const latencyRows = await runtime.db.all<LatencyRow>(
    `SELECT latency_ms, received_at FROM tel_events WHERE ${latencyClauses.join(" AND ")}`,
    latencyParams,
  );
  const latencies: number[] = [];
  let latencyUpdatedAt: string | null = null;
  for (const row of latencyRows) {
    const value = Number(row.latency_ms);
    if (!Number.isFinite(value) || value < 0) continue;
    latencies.push(value);
    if (row.received_at && (!latencyUpdatedAt || row.received_at > latencyUpdatedAt)) {
      latencyUpdatedAt = row.received_at;
    }
  }

  return {
    metricsKnown: grouped.size > 0,
    pv,
    zeroResults,
    clicks,
    conversions,
    sources: [...sourcesUsed].sort(),
    updatedAt,
    latencies,
    latencySources: latencies.length > 0 ? ["embedded"] : [],
    latencyUpdatedAt,
  };
}

function snapshotFromTotals(totals: WindowTotals): ProjectMetricsSnapshot {
  const latencyKnown = totals.latencies.length > 0;
  if (!totals.metricsKnown && !latencyKnown) return emptySnapshot();
  const sources = [...new Set([...totals.sources, ...totals.latencySources])].sort();
  const updatedCandidates = [totals.updatedAt, totals.latencyUpdatedAt].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  const updatedAt =
    updatedCandidates.length > 0 ? updatedCandidates.sort().at(-1) ?? null : null;
  if (!totals.metricsKnown) {
    return {
      known: latencyKnown,
      pv: null,
      clicks: null,
      conversions: null,
      zero_results: null,
      ctr: null,
      cvr: null,
      zero_result_rate: null,
      p95_latency_ms: percentile(totals.latencies, 0.95),
      latency_known: latencyKnown,
      latency_samples: totals.latencies.length,
      sources,
      updated_at: updatedAt,
    };
  }
  return {
    known: true,
    pv: totals.pv,
    clicks: totals.clicks,
    conversions: totals.conversions,
    zero_results: totals.zeroResults,
    ctr: totals.pv > 0 ? totals.clicks / totals.pv : 0,
    cvr: totals.pv > 0 ? totals.conversions / totals.pv : 0,
    zero_result_rate: totals.pv > 0 ? totals.zeroResults / totals.pv : 0,
    p95_latency_ms: percentile(totals.latencies, 0.95),
    latency_known: latencyKnown,
    latency_samples: totals.latencies.length,
    sources,
    updated_at: updatedAt,
  };
}

function deltaOf(current: number | null, previous: number | null): ProjectMetricDelta {
  if (
    current === null ||
    previous === null ||
    !Number.isFinite(current) ||
    !Number.isFinite(previous)
  ) {
    return { absolute: null, percent: null };
  }
  const absolute = current - previous;
  return {
    absolute,
    percent: previous > 0 ? absolute / previous : null,
  };
}

function computeDeltas(
  current: ProjectMetricsSnapshot,
  previous: ProjectMetricsSnapshot,
): ProjectMetricsDeltas {
  return {
    pv: deltaOf(current.pv, previous.pv),
    ctr: deltaOf(current.ctr, previous.ctr),
    cvr: deltaOf(current.cvr, previous.cvr),
    zero_result_rate: deltaOf(current.zero_result_rate, previous.zero_result_rate),
    p95_latency_ms: deltaOf(current.p95_latency_ms, previous.p95_latency_ms),
  };
}

export async function getProjectMetricsSummary(
  runtime: TelemetryRuntime,
  input: ProjectMetricsWindowInput,
): Promise<ProjectMetricsSummaryResult> {
  const rawDays = input.days ?? DEFAULT_DAYS;
  if (!Number.isInteger(rawDays) || rawDays < 1 || rawDays > MAX_DAYS) {
    throw new TelemetryError(422, "invalid_params", "days must be an integer between 1 and 90");
  }
  const now = input.now ?? (runtime.now ? runtime.now() : new Date());
  const env = input.env?.trim() || TEL_DEFAULT_ENV;
  const window = projectMetricsDayWindow(rawDays, now, 0);
  const previousWindow = projectMetricsDayWindow(rawDays, now, 1);
  const base = {
    tenantId: input.tenantId,
    ...(input.projectId ? { projectId: input.projectId } : {}),
    env,
  };
  const [currentTotals, previousTotals] = await Promise.all([
    loadWindowTotals(runtime, { ...base, window }),
    loadWindowTotals(runtime, { ...base, window: previousWindow }),
  ]);
  const current = snapshotFromTotals(currentTotals);
  const previousSnapshot = snapshotFromTotals(previousTotals);
  const previous = previousSnapshot.known ? previousSnapshot : emptySnapshot();
  const sources = [...new Set([...current.sources, ...previous.sources])].sort();
  const updatedCandidates = [current.updated_at, previous.updated_at].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  return {
    window,
    previous_window: previousWindow,
    known: current.known,
    metrics_known: current.pv !== null,
    latency_known: current.latency_known,
    current,
    previous,
    deltas: computeDeltas(current, previous),
    sources,
    updated_at: updatedCandidates.length > 0 ? updatedCandidates.sort().at(-1) ?? null : null,
    ...(current.known ? {} : { reason: "no_data" as const }),
  };
}
