import type { MetricsReader } from "@verqua/shared";
import {
  aggregateOnlineMetrics,
  emptyOnlineMetrics,
  loadQueryMetricSummaries,
  resolveMetricsWindow,
  type ClusterOnlineMetrics,
  type MetricsWindow,
} from "./metrics.js";
import {
  createOfflineMetricsLoader,
  emptyOfflineMetrics,
  type CaseOfflineMetrics,
} from "./offline-metrics.js";
import {
  attributionMetaFromCluster,
  createProvenanceLoader,
  ticketLink,
  type AttributionMeta,
  type CaseProvenance,
  type ProvenanceLink,
} from "./provenance.js";
import {
  emptyAttributionMeta,
  buildFallbackPipeline,
} from "./provenance.js";
import type {
  CaseAttributionRow,
  CaseClusterRow,
  CaseItemRow,
  CasesRuntime,
} from "./model.js";

export interface CaseInsightExtras {
  stored_affected_pv: number;
  pv: number;
  pv_source: "live" | "stored";
  metrics: ClusterOnlineMetrics;
  metrics_window: MetricsWindow;
  offline_metrics: CaseOfflineMetrics;
  provenance: CaseProvenance;
}

export interface CaseInsightsResult {
  window: MetricsWindow;
  extras: Map<string, CaseInsightExtras>;
}

export interface CaseInsightsOptions {
  metricsReader?: MetricsReader | undefined;
  days?: number | undefined;
  now?: Date | undefined;
}

function inClause(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

async function safeAll<T>(
  runtime: CasesRuntime,
  sql: string,
  params: unknown[],
): Promise<T[]> {
  try {
    return await runtime.db.all<T>(sql, params);
  } catch {
    return [];
  }
}

interface TicketRowShape {
  id: string;
  cluster_id: string;
  title: string | null;
}

export async function computeCaseInsights(
  runtime: CasesRuntime,
  tenantId: string,
  cases: CaseItemRow[],
  options: CaseInsightsOptions = {},
): Promise<CaseInsightsResult> {
  const now = options.now ?? (runtime.now ? runtime.now() : new Date());
  const window = resolveMetricsWindow(options.days, now);
  const extras = new Map<string, CaseInsightExtras>();
  if (cases.length === 0) return { window, extras };

  const byProject = new Map<string, CaseItemRow[]>();
  for (const row of cases) {
    const list = byProject.get(row.project_id) ?? [];
    list.push(row);
    byProject.set(row.project_id, list);
  }

  for (const [projectId, projectCases] of byProject) {
    const hashes = [...new Set(projectCases.map((row) => row.query_hash).filter(Boolean))];
    const summaries = await loadQueryMetricSummaries(options.metricsReader, {
      tenantId,
      projectId,
      queryHashes: hashes,
      window,
    });
    const offlineLoader = createOfflineMetricsLoader(runtime, tenantId, projectId);
    const provenanceLoader = createProvenanceLoader(runtime, tenantId, projectId);
    const defaultLlm = await provenanceLoader.defaultLlm();
    const activePipeline = await provenanceLoader.activePipeline();

    const clusterIds = [
      ...new Set(projectCases.map((row) => row.cluster_id).filter((id): id is string => Boolean(id))),
    ];
    const attributionByCluster = new Map<string, AttributionMeta>();
    const ticketLinksByCluster = new Map<string, ProvenanceLink[]>();
    if (clusterIds.length > 0) {
      const clusterRows = await safeAll<CaseClusterRow>(
        runtime,
        `SELECT * FROM case_clusters
         WHERE tenant_id = ? AND id IN (${inClause(clusterIds.length)})`,
        [tenantId, ...clusterIds],
      );
      const clusterById = new Map(clusterRows.map((row) => [row.id, row]));
      const attributions = await safeAll<CaseAttributionRow>(
        runtime,
        `SELECT * FROM case_attributions
         WHERE tenant_id = ? AND cluster_id IN (${inClause(clusterIds.length)})
         ORDER BY created_at DESC, id DESC`,
        [tenantId, ...clusterIds],
      );
      const byCluster = new Map<string, CaseAttributionRow[]>();
      for (const row of attributions) {
        if (!row.cluster_id) continue;
        const list = byCluster.get(row.cluster_id) ?? [];
        list.push(row);
        byCluster.set(row.cluster_id, list);
      }
      for (const clusterId of clusterIds) {
        const clusterRow = clusterById.get(clusterId);
        if (clusterRow) {
          attributionByCluster.set(
            clusterId,
            attributionMetaFromCluster(clusterRow, byCluster.get(clusterId) ?? [], defaultLlm),
          );
        }
      }
      const tickets = await safeAll<TicketRowShape>(
        runtime,
        `SELECT id, cluster_id, title FROM case_action_tickets
         WHERE tenant_id = ? AND cluster_id IN (${inClause(clusterIds.length)})
         ORDER BY updated_at DESC, id DESC`,
        [tenantId, ...clusterIds],
      );
      for (const ticket of tickets) {
        const list = ticketLinksByCluster.get(ticket.cluster_id) ?? [];
        if (list.length < 3) {
          list.push(ticketLink(ticket.cluster_id, ticket.id, ticket.title ?? ticket.id));
        }
        ticketLinksByCluster.set(ticket.cluster_id, list);
      }
    }

    for (const row of projectCases) {
      const metrics = aggregateOnlineMetrics([row.query_hash], summaries);
      const stored = Number(row.affected_pv ?? 0);
      const live = metrics.known && metrics.pv !== null;
      const offline = await offlineLoader.forCase(row);
      let provenance = await provenanceLoader.buildCaseProvenance(row, {
        clusterId: row.cluster_id,
        clusterAttribution: row.cluster_id
          ? attributionByCluster.get(row.cluster_id) ?? null
          : null,
        extraLinks: row.cluster_id ? ticketLinksByCluster.get(row.cluster_id) ?? [] : [],
      });
      // Use the same active pipeline descriptor when the diagnosis metadata has none.
      if (!provenance.pipeline || !provenance.pipeline.version) {
        provenance = { ...provenance, pipeline: activePipeline };
      }
      extras.set(row.id, {
        stored_affected_pv: stored,
        pv: live ? metrics.pv! : stored,
        pv_source: live ? "live" : "stored",
        metrics,
        metrics_window: window,
        offline_metrics: offline,
        provenance,
      });
    }
  }

  return { window, extras };
}

export function emptyCaseExtras(row: CaseItemRow): CaseInsightExtras {
  const stored = Number(row.affected_pv ?? 0);
  return {
    stored_affected_pv: stored,
    pv: stored,
    pv_source: "stored",
    metrics: emptyOnlineMetrics(),
    metrics_window: resolveMetricsWindow(undefined, new Date()),
    offline_metrics: emptyOfflineMetrics(),
    provenance: {
      source_type: row.source,
      round: null,
      experiment: null,
      pipeline: buildFallbackPipeline(),
      ruleset: row.linked_ruleset_version
        ? {
            ruleset_id: null,
            slug: null,
            version: row.linked_ruleset_version,
            name: null,
            status: null,
            href: `/rules/releases?ruleset_version=${encodeURIComponent(row.linked_ruleset_version)}`,
          }
        : null,
      disposition_links: row.cluster_id
        ? [
            {
              kind: "cluster",
              target_id: row.cluster_id,
              label: row.cluster_id,
              to: `/cases/clusters/${encodeURIComponent(row.cluster_id)}`,
            },
          ]
        : [],
      attribution: emptyAttributionMeta(),
    },
  };
}
