import type { MetricsReader } from "@verqua/shared";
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
import {
  computeClusterInsights,
  type ClusterInsightExtras,
} from "./cluster-insights.js";
import {
  emptyOnlineMetrics,
  resolveMetricsWindow,
  type ClusterOnlineMetrics,
  type MetricsWindow,
} from "./metrics.js";
import type { ClusterOfflineAggregate } from "./offline-metrics.js";
import type { AttributionMeta } from "./provenance.js";
import type { ClusterStageInfo } from "./stage.js";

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

const TOP_CLUSTER_LIMIT = 12;

export type OverviewMetricsWindow = MetricsWindow;
export type OverviewClusterMetrics = ClusterOnlineMetrics;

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
  offline_metrics?: ClusterOfflineAggregate;
  stage?: ClusterStageInfo;
  attribution_meta?: AttributionMeta;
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

export async function getCasesOverview(
  runtime: CasesRuntime,
  tenantId: string,
  projectId: string,
  options: CasesOverviewOptions = {},
): Promise<CasesOverviewResult> {
  const now = runtime.now ? runtime.now() : new Date();
  const window = resolveMetricsWindow(options.days, now);
  const days = window.days;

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

  // Share the exact live-PV window, source selection and offline/stage enrichment
  // with the cluster list so both surfaces agree on PV values and ordering.
  const insights = await computeClusterInsights(runtime, tenantId, clusters, {
    ...(options.metricsReader ? { metricsReader: options.metricsReader } : {}),
    days,
    now,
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
    extras: ClusterInsightExtras | undefined;
  }

  const enriched: EnrichedCluster[] = clusters.map((row) => {
    const members = casesByCluster.get(row.id) ?? [];
    const queryHashes = [...new Set(members.map((item) => item.query_hash).filter(Boolean))];
    const extras = insights.extras.get(row.id);
    const metrics = extras?.metrics ?? emptyOnlineMetrics();
    const storedPv = Number(row.affected_pv ?? 0);
    const pv = extras?.pv ?? storedPv;
    const pvSource = extras?.pv_source ?? "stored";
    return {
      row,
      members,
      queryHashes,
      metrics,
      storedPv,
      pv,
      pvSource,
      caseCount:
        extras?.resolved_case_count ??
        (members.length > 0 ? members.length : Number(row.case_count ?? 0)),
      severity:
        row.severity_source === "human" && isValidSeverity(row.severity)
          ? (row.severity as OverviewSeverity)
          : severityOfMembers(members),
      extras,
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
      ...(entry.extras?.stage ? { stage: entry.extras.stage } : {}),
      ...(entry.extras?.offline_metrics
        ? { offline_metrics: entry.extras.offline_metrics }
        : {}),
      ...(entry.extras?.attribution_meta
        ? { attribution_meta: entry.extras.attribution_meta }
        : {}),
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
