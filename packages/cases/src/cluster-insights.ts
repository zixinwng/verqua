import type { MetricsReader } from "@verqua/shared";
import {
  aggregateOnlineMetrics,
  emptyOnlineMetrics,
  loadQueryMetricSummaries,
  resolveClusterPv,
  resolveMetricsWindow,
  type ClusterOnlineMetrics,
  type MetricsWindow,
} from "./metrics.js";
import {
  aggregateOfflineMetrics,
  createOfflineMetricsLoader,
  emptyOfflineAggregate,
  type CaseOfflineMetrics,
  type ClusterOfflineAggregate,
} from "./offline-metrics.js";
import {
  attributionMetaFromCluster,
  createProvenanceLoader,
  dedupeLinks,
  experimentLink,
  extractMemberExperimentId,
  extractMemberPipeline,
  extractMemberRoundId,
  extractMemberRulesetVersion,
  roundLink,
  rulesetLink,
  type AttributionMeta,
  type ClusterProvenance,
  type ExperimentInfo,
  type GateInfo,
  type ReleaseInfo,
  type RoundInfo,
} from "./provenance.js";
import {
  resolveClusterStage,
  type ClusterStageInfo,
  type StageHistoryEvent,
  type StageTicket,
} from "./stage.js";
import {
  defaultOccupyingItemThresholds,
  loadOccupyingItems,
  OCCUPYING_ITEM_DEFAULT_LIMIT,
  type OccupyingItemDiagnostic,
  type OccupyingItemThresholds,
} from "./item-diagnostics.js";
import type { CaseAttributionRow, CaseClusterRow, CaseItemRow, CasesRuntime } from "./model.js";
import { safeJson, isRecord } from "./model.js";

export interface ClusterInsightExtras {
  stored_affected_pv: number;
  pv: number;
  pv_source: "live" | "stored";
  metrics: ClusterOnlineMetrics;
  offline_metrics: ClusterOfflineAggregate;
  stage: ClusterStageInfo;
  provenance: ClusterProvenance;
  attribution_meta: AttributionMeta;
  resolved_case_count: number;
  occupying_items: OccupyingItemDiagnostic[];
  occupying_items_known: boolean;
  occupying_item_thresholds: OccupyingItemThresholds;
}

export interface ClusterInsightsResult {
  window: MetricsWindow;
  extras: Map<string, ClusterInsightExtras>;
}

export interface ClusterInsightsOptions {
  metricsReader?: MetricsReader | undefined;
  days?: number | undefined;
  now?: Date | undefined;
}

interface TicketRowShape {
  id: string;
  cluster_id: string;
  status: string;
  title: string | null;
  kind: string | null;
  external_ref: string | null;
  updated_at: string | null;
}

interface HistoryRowShape {
  cluster_id: string | null;
  actor_type: string | null;
  kind: string | null;
  from_status: string | null;
  to_status: string | null;
  payload_json: string | null;
  created_at: string | null;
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

async function safeGet<T>(
  runtime: CasesRuntime,
  sql: string,
  params: unknown[],
): Promise<T | null> {
  try {
    const row = await runtime.db.get<T>(sql, params);
    return row ?? null;
  } catch {
    return null;
  }
}

export async function computeClusterInsights(
  runtime: CasesRuntime,
  tenantId: string,
  clusters: CaseClusterRow[],
  options: ClusterInsightsOptions = {},
): Promise<ClusterInsightsResult> {
  const now = options.now ?? (runtime.now ? runtime.now() : new Date());
  const window = resolveMetricsWindow(options.days, now);
  const extras = new Map<string, ClusterInsightExtras>();
  if (clusters.length === 0) return { window, extras };

  const byProject = new Map<string, CaseClusterRow[]>();
  for (const row of clusters) {
    const list = byProject.get(row.project_id) ?? [];
    list.push(row);
    byProject.set(row.project_id, list);
  }

  for (const [projectId, projectClusters] of byProject) {
    const clusterIds = projectClusters.map((row) => row.id);
    const members = await safeAll<CaseItemRow>(
      runtime,
      `SELECT * FROM case_items
       WHERE tenant_id = ? AND cluster_id IN (${inClause(clusterIds.length)})
       ORDER BY affected_pv DESC, id ASC`,
      [tenantId, ...clusterIds],
    );
    const membersByCluster = new Map<string, CaseItemRow[]>();
    const allHashes = new Set<string>();
    for (const member of members) {
      if (!member.cluster_id) continue;
      const list = membersByCluster.get(member.cluster_id) ?? [];
      list.push(member);
      membersByCluster.set(member.cluster_id, list);
      if (member.query_hash) allHashes.add(member.query_hash);
    }

    const summaries = await loadQueryMetricSummaries(options.metricsReader, {
      tenantId,
      projectId,
      queryHashes: [...allHashes],
      window,
    });

    const queryTextByHash = new Map<string, string | null>();
    for (const member of members) {
      if (!member.query_hash) continue;
      const text = typeof member.query === "string" && member.query.trim() ? member.query.trim() : null;
      if (text && !queryTextByHash.has(member.query_hash)) {
        queryTextByHash.set(member.query_hash, text);
      } else if (!queryTextByHash.has(member.query_hash)) {
        queryTextByHash.set(member.query_hash, null);
      }
    }
    const occupying = await loadOccupyingItems(options.metricsReader, {
      tenantId,
      projectId,
      queryHashes: [...allHashes],
      window,
      ...(queryTextByHash.size > 0 ? { queryTextByHash } : {}),
    });
    const queryHashesWithData = new Set(occupying.query_hashes_with_data);

    const offlineLoader = createOfflineMetricsLoader(runtime, tenantId, projectId);
    const offlineByCase = new Map<string, CaseOfflineMetrics>();
    for (const member of members) {
      if (offlineByCase.has(member.id)) continue;
      offlineByCase.set(member.id, await offlineLoader.forCase(member));
    }

    const tickets = await safeAll<TicketRowShape>(
      runtime,
      `SELECT id, cluster_id, status, title, kind, external_ref, updated_at
       FROM case_action_tickets
       WHERE tenant_id = ? AND cluster_id IN (${inClause(clusterIds.length)})
       ORDER BY updated_at DESC, id DESC`,
      [tenantId, ...clusterIds],
    );
    const ticketsByCluster = new Map<string, StageTicket[]>();
    for (const ticket of tickets) {
      const list = ticketsByCluster.get(ticket.cluster_id) ?? [];
      list.push({
        id: ticket.id,
        status: ticket.status,
        title: ticket.title,
        kind: ticket.kind,
        external_ref: ticket.external_ref,
        updated_at: ticket.updated_at,
      });
      ticketsByCluster.set(ticket.cluster_id, list);
    }

    const history = await safeAll<HistoryRowShape>(
      runtime,
      `SELECT cluster_id, actor_type, kind, from_status, to_status, payload_json, created_at
       FROM case_history_events
       WHERE tenant_id = ? AND cluster_id IN (${inClause(clusterIds.length)})
       ORDER BY created_at DESC, id DESC LIMIT 2000`,
      [tenantId, ...clusterIds],
    );
    const historyByCluster = new Map<string, StageHistoryEvent[]>();
    for (const event of history) {
      if (!event.cluster_id) continue;
      const list = historyByCluster.get(event.cluster_id) ?? [];
      list.push({
        actor_type: event.actor_type,
        kind: event.kind,
        from_status: event.from_status,
        to_status: event.to_status,
        payload_json: event.payload_json,
        created_at: event.created_at,
      });
      historyByCluster.set(event.cluster_id, list);
    }

    const attributions = await safeAll<CaseAttributionRow>(
      runtime,
      `SELECT * FROM case_attributions
       WHERE tenant_id = ? AND cluster_id IN (${inClause(clusterIds.length)})
       ORDER BY created_at DESC, id DESC`,
      [tenantId, ...clusterIds],
    );
    const attributionsByCluster = new Map<string, CaseAttributionRow[]>();
    for (const row of attributions) {
      if (!row.cluster_id) continue;
      const list = attributionsByCluster.get(row.cluster_id) ?? [];
      list.push(row);
      attributionsByCluster.set(row.cluster_id, list);
    }

    const provenanceLoader = createProvenanceLoader(runtime, tenantId, projectId);
    const defaultLlm = await provenanceLoader.defaultLlm();
    const activePipeline = await provenanceLoader.activePipeline();
    const clusterTitleCache = new Map<string, string | null>();
    const loadClusterTitle = async (id: string): Promise<string | null> => {
      if (clusterTitleCache.has(id)) return clusterTitleCache.get(id) ?? null;
      const row = await safeGet<{ title: string }>(
        runtime,
        "SELECT title FROM case_clusters WHERE id = ? AND tenant_id = ? LIMIT 1",
        [id, tenantId],
      );
      clusterTitleCache.set(id, row?.title ?? null);
      return row?.title ?? null;
    };

    for (const row of projectClusters) {
      const clusterMembers = membersByCluster.get(row.id) ?? [];
      const hashes = [
        ...new Set(clusterMembers.map((member) => member.query_hash).filter(Boolean)),
      ];
      const metrics = aggregateOnlineMetrics(hashes, summaries);
      const pvInfo = resolveClusterPv(Number(row.affected_pv ?? 0), metrics);
      const offlineMetrics = aggregateOfflineMetrics(
        clusterMembers
          .map((member) => offlineByCase.get(member.id))
          .filter((entry): entry is CaseOfflineMetrics => Boolean(entry)),
      );
      const clusterTickets = ticketsByCluster.get(row.id) ?? [];
      const clusterHistory = historyByCluster.get(row.id) ?? [];
      const clusterAttributions = attributionsByCluster.get(row.id) ?? [];
      const attributionMeta = attributionMetaFromCluster(
        row,
        clusterAttributions,
        defaultLlm,
      );

      const release: ReleaseInfo | null = row.linked_ruleset_version
        ? await provenanceLoader.resolveRelease(row.linked_ruleset_version)
        : null;
      const experimentId =
        row.linked_experiment_id ??
        release?.linked_experiment_id ??
        extractMemberExperimentId(clusterMembers);
      let experimentInfo: ExperimentInfo | null = null;
      if (experimentId) {
        experimentInfo =
          (await provenanceLoader.resolveExperiment(experimentId)) ?? {
            id: experimentId,
            name: null,
            status: null,
          };
      }
      const roundId = extractMemberRoundId(clusterMembers);
      let roundInfo: RoundInfo | null = null;
      if (roundId) {
        roundInfo =
          (await provenanceLoader.resolveRound(roundId)) ?? {
            id: roundId,
            name: null,
            status: null,
          };
      }
      let gateInfo: GateInfo | null = null;
      const gateId =
        release?.gate_run_id ??
        latestHistoryValue(clusterHistory, "gate_run_id") ??
        (roundId ? (await provenanceLoader.findGateForRound(roundId))?.id ?? null : null);
      if (gateId) {
        gateInfo =
          (await provenanceLoader.resolveGate(gateId)) ?? {
            id: gateId,
            status: null,
            verdict: null,
            candidate_round_id: roundId,
            baseline_round_id: null,
          };
      }
      const mergeTargetId = findMergeTargetId(clusterHistory);
      const mergeTargetTitle = mergeTargetId ? await loadClusterTitle(mergeTargetId) : null;

      const stage = resolveClusterStage({
        cluster: row,
        attributions: clusterAttributions,
        tickets: clusterTickets,
        history: clusterHistory,
        release,
        gate: gateInfo,
        experiment: experimentInfo,
        round: roundInfo,
        targetClusterTitle: mergeTargetTitle,
      });

      const primaryMemberExperiment = clusterMembers.find(
        (member) => member.experiment_id === experimentId,
      );
      const arm = experimentId
        ? await provenanceLoader.resolveVariantArm(
            experimentId,
            primaryMemberExperiment?.variant_key ?? null,
          )
        : null;
      const experiment = experimentId
        ? provenanceLoader.buildExperimentInfo(experimentId, experimentInfo, {
            variantKey: primaryMemberExperiment?.variant_key ?? null,
            arm,
          })
        : null;
      const round = roundId
        ? provenanceLoader.buildRoundInfo(roundId, roundInfo)
        : null;
      const rulesetVersion = row.linked_ruleset_version ?? extractMemberRulesetVersion(clusterMembers);
      const rulesetRelease = rulesetVersion
        ? release ?? (await provenanceLoader.resolveRelease(rulesetVersion))
        : null;
      const ruleset = rulesetVersion
        ? provenanceLoader.buildRulesetInfo(rulesetVersion, rulesetRelease)
        : null;
      const pipeline = extractMemberPipeline(clusterMembers) ?? activePipeline;
      const dispositionLinks = dedupeLinks([
        ...stage.links,
        experiment ? experimentLink(experiment.experiment_id, experiment.name) : null,
        round ? roundLink(round.round_id, round.name) : null,
        ruleset ? rulesetLink(ruleset.version, ruleset.name ?? ruleset.version) : null,
      ]);
      const provenance: ClusterProvenance = {
        source_type: experimentId
          ? "experiment"
          : roundId
            ? "eval_round"
            : "cluster",
        round,
        experiment,
        pipeline,
        ruleset,
        disposition_links: dispositionLinks,
      };

      const clusterHashSet = new Set(hashes);
      const clusterOccupyingItems = occupying.items
        .filter((item) => clusterHashSet.has(item.query_hash))
        .slice(0, OCCUPYING_ITEM_DEFAULT_LIMIT);

      extras.set(row.id, {
        stored_affected_pv: Number(row.affected_pv ?? 0),
        pv: pvInfo.pv,
        pv_source: pvInfo.pv_source,
        metrics,
        offline_metrics: offlineMetrics,
        stage,
        provenance,
        attribution_meta: attributionMeta,
        resolved_case_count:
          clusterMembers.length > 0 ? clusterMembers.length : Number(row.case_count ?? 0),
        occupying_items: clusterOccupyingItems,
        occupying_items_known: hashes.some((hash) => queryHashesWithData.has(hash)),
        occupying_item_thresholds: occupying.thresholds,
      });
    }
  }

  return { window, extras };
}

function latestHistoryValue(history: StageHistoryEvent[], field: string): string | null {
  for (const event of history) {
    let payload: unknown = event.payload;
    if (payload === undefined && event.payload_json) {
      payload = safeJson<unknown>(event.payload_json, null);
    }
    if (isRecord(payload)) {
      const value = payload[field];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
  }
  return null;
}

function findMergeTargetId(history: StageHistoryEvent[]): string | null {
  for (const event of history) {
    let payload: unknown = event.payload;
    if (payload === undefined && event.payload_json) {
      payload = safeJson<unknown>(event.payload_json, null);
    }
    const record = isRecord(payload) ? payload : {};
    if (
      event.from_status === "merged" ||
      record.type === "cluster.merged_into" ||
      (event.to_status === "closed" &&
        typeof record.target_cluster_id === "string" &&
        Boolean(record.target_cluster_id))
    ) {
      const value =
        typeof record.target_cluster_id === "string"
          ? record.target_cluster_id
          : typeof record.merged_into_cluster_id === "string"
            ? record.merged_into_cluster_id
            : null;
      if (value) return value;
    }
  }
  return null;
}

export function emptyClusterExtras(row: CaseClusterRow): ClusterInsightExtras {
  const stored = Number(row.affected_pv ?? 0);
  return {
    stored_affected_pv: stored,
    pv: stored,
    pv_source: "stored",
    metrics: emptyOnlineMetrics(),
    offline_metrics: emptyOfflineAggregate(Number(row.case_count ?? 0)),
    stage: resolveClusterStage({
      cluster: row,
      attributions: [],
      tickets: [],
      history: [],
      release: null,
      gate: null,
      experiment: null,
      round: null,
    }),
    provenance: {
      source_type: "cluster",
      round: null,
      experiment: null,
      pipeline: {
        profile_id: null,
        slug: "default",
        name: "default",
        version: "pl-default-v1",
        href: "/rules/pipeline",
      },
      ruleset: null,
      disposition_links: [],
    },
    attribution_meta: {
      source: "none",
      model: null,
      provider: null,
      attributed_at: null,
      confidence: row.confidence ?? null,
    },
    resolved_case_count: Number(row.case_count ?? 0),
    occupying_items: [],
    occupying_items_known: false,
    occupying_item_thresholds: defaultOccupyingItemThresholds(),
  };
}
