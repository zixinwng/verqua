import type { MetricsReader, QueryMetricsItem } from "@verqua/shared";
import type {
  ClusterRootCauseCategory,
  ClusterSignalBucket,
  ClusterStatus,
} from "./db/schema.shared.js";
import {
  runtimeNow,
  type CaseClusterRow,
  type CaseItemRow,
  type CasesRuntime,
} from "./model.js";

export const OVERVIEW_SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type OverviewSeverity = (typeof OVERVIEW_SEVERITIES)[number];

const SEVERITY_RANK: Record<OverviewSeverity, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

const SIGNAL_BUCKETS: readonly ClusterSignalBucket[] = [
  "zero_result",
  "low_relevance",
  "low_ctr",
  "feedback",
  "mixed",
  "policy_risk",
];

const STATUS_ORDER: readonly ClusterStatus[] = [
  "open",
  "attributed",
  "fixing",
  "verified",
  "closed",
];

const DEFAULT_DAYS = 7;
const MAX_DAYS = 90;
const METRICS_BATCH_SIZE = 200;
const TOP_CLUSTER_LIMIT = 12;

export interface OverviewMetricsWindow {
  from: string;
  to: string;
  days: number;
  granularity: "day";
}

export interface OverviewClusterMetrics {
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

export interface OverviewTypeDistribution {
  signal_bucket: ClusterSignalBucket;
  cluster_count: number;
  cluster_share: number;
  badcase_count: number;
  pv: number;
  pv_share: number;
  severity: OverviewSeverity;
}

export interface OverviewStatusProgress {
  status: ClusterStatus;
  cluster_count: number;
  share: number;
  pv: number;
  pv_share: number;
}

export interface OverviewRepresentativeQuery {
  case_id: string;
  query: string;
  query_hash: string;
  affected_pv: number;
}

export interface OverviewTopCluster {
  cluster_id: string;
  title: string;
  status: ClusterStatus;
  signal_bucket: ClusterSignalBucket;
  root_cause_category: ClusterRootCauseCategory | null;
  root_cause_summary: string | null;
  case_count: number;
  stored_affected_pv: number;
  pv: number;
  pv_source: "live" | "stored";
  pv_share: number;
  severity: OverviewSeverity;
  representative_queries: OverviewRepresentativeQuery[];
  metrics: OverviewClusterMetrics;
  linked_ruleset_version: string | null;
  linked_experiment_id: string | null;
  updated_at: string;
}

export interface CasesOverviewKpis {
  active_clusters: number;
  total_clusters: number;
  active_badcases: number;
  total_badcases: number;
  clustered_badcases: number;
  average_cases_per_cluster: number;
  active_pv: number;
  resolved_clusters: number;
  resolution_rate: number;
  live_metrics_clusters: number;
  live_metrics_coverage: number;
}

export interface CasesOverviewResult {
  project_id: string;
  generated_at: string;
  window: OverviewMetricsWindow;
  kpis: CasesOverviewKpis;
  type_distribution: OverviewTypeDistribution[];
  status_progress: OverviewStatusProgress[];
  top_clusters: OverviewTopCluster[];
}

export interface CasesOverviewOptions {
  metricsReader?: MetricsReader;
  days?: number;
}

interface QueryMetricSummary {
  pv: number;
  clicks: number;
  conversions: number;
  zeroResults: number;
  sources: string[];
  updatedAt: string | null;
}

function dayWindow(days: number, now: Date): OverviewMetricsWindow {
  const todayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const from = new Date(todayMs - (days - 1) * 24 * 60 * 60 * 1000).toISOString();
  const to = new Date(todayMs + 24 * 60 * 60 * 1000).toISOString();
  return { from, to, days, granularity: "day" };
}

function queryMetricSummary(item: QueryMetricsItem | undefined): QueryMetricSummary | null {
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

async function loadQueryMetrics(
  reader: MetricsReader | undefined,
  input: {
    tenantId: string;
    projectId: string;
    queryHashes: string[];
    window: OverviewMetricsWindow;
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

function isValidSeverity(value: unknown): value is OverviewSeverity {
  return value === "low" || value === "medium" || value === "high" || value === "critical";
}

function severityOfMembers(cases: CaseItemRow[]): OverviewSeverity {
  if (cases.length === 0) return "medium";
  let best: OverviewSeverity = "low";
  for (const row of cases) {
    const severity = row.severity as string;
    const normalized: OverviewSeverity =
      severity === "critical" || severity === "high" || severity === "medium" || severity === "low"
        ? severity
        : "medium";
    if (SEVERITY_RANK[normalized] > SEVERITY_RANK[best]) best = normalized;
  }
  return best;
}

function maxSeverity(left: OverviewSeverity, right: OverviewSeverity): OverviewSeverity {
  return SEVERITY_RANK[right] > SEVERITY_RANK[left] ? right : left;
}

function emptyMetrics(): OverviewClusterMetrics {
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

function aggregateClusterMetrics(
  queryHashes: string[],
  queryMetrics: Map<string, QueryMetricSummary>,
): OverviewClusterMetrics {
  if (queryHashes.length === 0) return emptyMetrics();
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
    return {
      ...emptyMetrics(),
      coverage: 0,
    };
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

export async function getCasesOverview(
  runtime: CasesRuntime,
  tenantId: string,
  projectId: string,
  options: CasesOverviewOptions = {},
): Promise<CasesOverviewResult> {
  const daysRaw = options.days ?? DEFAULT_DAYS;
  const days = Number.isFinite(daysRaw) ? Math.trunc(daysRaw) : DEFAULT_DAYS;
  if (days < 1 || days > MAX_DAYS) {
    throw new Error("days must be between 1 and 90");
  }
  const now = runtime.now ? runtime.now() : new Date();
  const window = dayWindow(days, now);

  const clusters = await runtime.db.all<CaseClusterRow>(
    `SELECT * FROM case_clusters
     WHERE tenant_id = ? AND project_id = ?
     ORDER BY affected_pv DESC, case_count DESC, id ASC`,
    [tenantId, projectId],
  );
  const cases = await runtime.db.all<CaseItemRow>(
    `SELECT * FROM case_items
     WHERE tenant_id = ? AND project_id = ?
     ORDER BY affected_pv DESC, id ASC`,
    [tenantId, projectId],
  );

  const casesByCluster = new Map<string, CaseItemRow[]>();
  for (const row of cases) {
    if (!row.cluster_id) continue;
    const list = casesByCluster.get(row.cluster_id) ?? [];
    list.push(row);
    casesByCluster.set(row.cluster_id, list);
  }

  const allQueryHashes = new Set<string>();
  for (const row of cases) {
    if (row.cluster_id && row.query_hash) allQueryHashes.add(row.query_hash);
  }
  const queryMetrics = await loadQueryMetrics(options.metricsReader, {
    tenantId,
    projectId,
    queryHashes: [...allQueryHashes],
    window,
  });

  interface EnrichedCluster {
    row: CaseClusterRow;
    members: CaseItemRow[];
    queryHashes: string[];
    metrics: OverviewClusterMetrics;
    storedPv: number;
    pv: number;
    pvSource: "live" | "stored";
    caseCount: number;
    severity: OverviewSeverity;
  }

  const enriched: EnrichedCluster[] = clusters.map((row) => {
    const members = casesByCluster.get(row.id) ?? [];
    const queryHashes = [...new Set(members.map((item) => item.query_hash).filter(Boolean))];
    const metrics = aggregateClusterMetrics(queryHashes, queryMetrics);
    const storedPv = Number(row.affected_pv ?? 0);
    const pv = metrics.known && metrics.pv !== null ? metrics.pv : storedPv;
    return {
      row,
      members,
      queryHashes,
      metrics,
      storedPv,
      pv,
      pvSource: metrics.known ? "live" : "stored",
      caseCount: members.length > 0 ? members.length : Number(row.case_count ?? 0),
      severity:
        row.severity_source === "human" && isValidSeverity(row.severity)
          ? (row.severity as OverviewSeverity)
          : severityOfMembers(members),
    };
  });

  const activeClusters = enriched.filter((entry) => entry.row.status !== "closed");
  const activeTotalPv = activeClusters.reduce((sum, entry) => sum + entry.pv, 0);
  const totalAllPv = enriched.reduce((sum, entry) => sum + entry.pv, 0);
  const activeClusterCount = activeClusters.length;
  const totalClusterCount = enriched.length;
  const activeBadcases = cases.filter((row) => row.status !== "closed").length;
  const clusteredBadcases = cases.filter((row) => Boolean(row.cluster_id)).length;
  const resolvedClusters = enriched.filter(
    (entry) => entry.row.status === "verified" || entry.row.status === "closed",
  ).length;
  const liveMetricsClusters = activeClusters.filter((entry) => entry.metrics.known).length;

  const kpis: CasesOverviewKpis = {
    active_clusters: activeClusterCount,
    total_clusters: totalClusterCount,
    active_badcases: activeBadcases,
    total_badcases: cases.length,
    clustered_badcases: clusteredBadcases,
    average_cases_per_cluster:
      totalClusterCount > 0 ? clusteredBadcases / totalClusterCount : 0,
    active_pv: activeTotalPv,
    resolved_clusters: resolvedClusters,
    resolution_rate: totalClusterCount > 0 ? resolvedClusters / totalClusterCount : 0,
    live_metrics_clusters: liveMetricsClusters,
    live_metrics_coverage: activeClusterCount > 0 ? liveMetricsClusters / activeClusterCount : 0,
  };

  const typeDistribution: OverviewTypeDistribution[] = SIGNAL_BUCKETS.map((bucket) => {
    const list = activeClusters.filter((entry) => entry.row.signal_bucket === bucket);
    const pv = list.reduce((sum, entry) => sum + entry.pv, 0);
    const badcaseCount = list.reduce((sum, entry) => sum + entry.caseCount, 0);
    const severity = list.reduce<OverviewSeverity>(
      (current, entry) => maxSeverity(current, entry.severity),
      "low",
    );
    return {
      signal_bucket: bucket,
      cluster_count: list.length,
      cluster_share: activeClusterCount > 0 ? list.length / activeClusterCount : 0,
      badcase_count: badcaseCount,
      pv,
      pv_share: activeTotalPv > 0 ? pv / activeTotalPv : 0,
      severity: list.length > 0 ? severity : "low",
    };
  }).filter((entry) => entry.cluster_count > 0);

  const statusProgress: OverviewStatusProgress[] = STATUS_ORDER.map((status) => {
    const list = enriched.filter((entry) => entry.row.status === status);
    const pv = list.reduce((sum, entry) => sum + entry.pv, 0);
    return {
      status,
      cluster_count: list.length,
      share: totalClusterCount > 0 ? list.length / totalClusterCount : 0,
      pv,
      pv_share: totalAllPv > 0 ? pv / totalAllPv : 0,
    };
  });

  const topClusters: OverviewTopCluster[] = activeClusters
    .slice()
    .sort(
      (left, right) =>
        right.pv - left.pv ||
        right.caseCount - left.caseCount ||
        left.row.id.localeCompare(right.row.id),
    )
    .slice(0, TOP_CLUSTER_LIMIT)
    .map((entry) => ({
      cluster_id: entry.row.id,
      title: entry.row.title,
      status: entry.row.status as ClusterStatus,
      signal_bucket: entry.row.signal_bucket as ClusterSignalBucket,
      root_cause_category: entry.row.root_cause_category as ClusterRootCauseCategory | null,
      root_cause_summary: entry.row.root_cause_summary,
      case_count: entry.caseCount,
      stored_affected_pv: entry.storedPv,
      pv: entry.pv,
      pv_source: entry.pvSource,
      pv_share: activeTotalPv > 0 ? entry.pv / activeTotalPv : 0,
      severity: entry.severity,
      representative_queries: entry.members.slice(0, 3).map((member) => ({
        case_id: member.id,
        query: member.query,
        query_hash: member.query_hash,
        affected_pv: Number(member.affected_pv ?? 0),
      })),
      metrics: entry.metrics,
      linked_ruleset_version: entry.row.linked_ruleset_version,
      linked_experiment_id: entry.row.linked_experiment_id,
      updated_at: entry.row.updated_at,
    }));

  return {
    project_id: projectId,
    generated_at: runtimeNow(runtime),
    window,
    kpis,
    type_distribution: typeDistribution,
    status_progress: statusProgress,
    top_clusters: topClusters,
  };
}
