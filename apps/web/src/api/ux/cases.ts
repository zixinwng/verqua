import {
  apiRequest,
  type CaseCluster,
  type CaseItem,
  type CaseListPage,
  type CasesOverviewResult,
  type CasesOverviewTopCluster,
  type ClusterListPage,
} from "../client";

/* ------------------------------------------------------------------ */
/* UX Cases read models (additive over the shared client types)        */
/* ------------------------------------------------------------------ */

export interface UxMetricsWindow {
  from: string;
  to: string;
  days: number;
  granularity: "day";
}

export interface UxOnlineMetrics {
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

export interface UxCaseOfflineMetrics {
  known: boolean;
  round_id: string | null;
  round_name: string | null;
  round_status: string | null;
  gate_run_id: string | null;
  ndcg: number | null;
  topk_avg_score: number | null;
  low_score_count: number | null;
  low_score_rate: number | null;
  avg_relevance_score: number | null;
  item_count: number | null;
  source: "eval_round" | "metadata" | "none";
}

export interface UxOfflineRoundLink {
  round_id: string;
  round_name: string | null;
  status: string | null;
  href: string;
}

export interface UxClusterOfflineAggregate {
  known: boolean;
  coverage: number;
  case_count: number;
  known_case_count: number;
  avg_ndcg: number | null;
  avg_relevance_score: number | null;
  low_score_rate: number | null;
  low_score_count: number;
  topk_avg_score: number | null;
  round_ids: string[];
  rounds: UxOfflineRoundLink[];
}

export interface UxProvenanceLink {
  kind: string;
  target_id: string;
  label: string | null;
  to: string;
}

export interface UxAttributionMeta {
  source: "llm" | "heuristic" | "human" | "none";
  model: string | null;
  provider: string | null;
  attributed_at: string | null;
  confidence: number | null;
}

export interface UxPipelineProvenance {
  profile_id: string | null;
  slug: string | null;
  name: string | null;
  version: string | null;
  href: string;
}

export interface UxRulesetProvenance {
  ruleset_id: string | null;
  slug: string | null;
  version: string;
  name: string | null;
  status: string | null;
  href: string;
}

export interface UxExperimentProvenance {
  experiment_id: string;
  name: string | null;
  status: string | null;
  variant_key?: string | null;
  arm?: "treatment" | "control" | "unknown" | null;
  href: string;
}

export interface UxRoundProvenance {
  round_id: string;
  name: string | null;
  status: string | null;
  href: string;
}

export interface UxCaseProvenance {
  source_type: string;
  round: UxRoundProvenance | null;
  experiment: UxExperimentProvenance | null;
  pipeline: UxPipelineProvenance;
  ruleset: UxRulesetProvenance | null;
  disposition_links: UxProvenanceLink[];
  attribution: UxAttributionMeta | null;
}

export interface UxClusterProvenance {
  source_type: string;
  round: UxRoundProvenance | null;
  experiment: UxExperimentProvenance | null;
  pipeline: UxPipelineProvenance;
  ruleset: UxRulesetProvenance | null;
  disposition_links: UxProvenanceLink[];
}

export interface UxStageInfo {
  key: string;
  track: string;
  main_status: string;
  sub_stage: string | null;
  links: UxProvenanceLink[];
  reason: string | null;
  target_cluster_id: string | null;
  target_cluster_title: string | null;
  ticket_status: string | null;
}

export interface UxCaseItem extends CaseItem {
  stored_affected_pv?: number;
  pv?: number;
  pv_source?: "live" | "stored";
  metrics?: UxOnlineMetrics;
  metrics_window?: UxMetricsWindow;
  offline_metrics?: UxCaseOfflineMetrics;
  provenance?: UxCaseProvenance;
}

export interface UxOccupyingItemDiagnostic {
  item_id: string;
  query_hash: string;
  query: string | null;
  viewable_impressions: number;
  clicks: number;
  ctr: number;
  smoothed_ctr: number | null;
  avg_rank: number | null;
  sources: string[];
  updated_at: string | null;
}

export interface UxOccupyingItemThresholds {
  min_viewable_impressions: number;
  max_ctr: number;
  max_avg_rank: number;
}

export interface UxCaseCluster extends CaseCluster {
  stored_affected_pv?: number;
  pv?: number;
  pv_source?: "live" | "stored";
  metrics?: UxOnlineMetrics;
  offline_metrics?: UxClusterOfflineAggregate;
  stage?: UxStageInfo;
  provenance?: UxClusterProvenance;
  attribution_meta?: UxAttributionMeta;
  metrics_window?: UxMetricsWindow;
  occupying_items?: UxOccupyingItemDiagnostic[];
  occupying_items_known?: boolean;
  occupying_item_thresholds?: UxOccupyingItemThresholds;
}

export interface UxClusterListPage extends ClusterListPage {
  items: UxCaseCluster[];
  pending_unclustered_badcases?: number;
  window?: UxMetricsWindow;
}

export interface UxCaseListPage extends CaseListPage {
  items: UxCaseItem[];
  window?: UxMetricsWindow;
}

export interface UxOverviewTopCluster extends CasesOverviewTopCluster {
  offline_metrics?: UxClusterOfflineAggregate;
  stage?: UxStageInfo;
  attribution_meta?: UxAttributionMeta;
}

export interface UxCasesOverviewResult extends Omit<CasesOverviewResult, "top_clusters"> {
  top_clusters: UxOverviewTopCluster[];
}

export interface UxSimilarPreviewItem {
  rank: number | null;
  item_id: string | null;
  title: string | null;
  score: number | null;
  category: string | null;
  price: string | number | null;
}

export interface UxSimilarProbe {
  available: boolean;
  env: string;
  result_count: number;
  effective_query: string;
  snapshot_items: UxSimilarPreviewItem[];
  matched_rule_ids: string[];
  metrics_known: boolean;
  online_pv: number | null;
  reason: string | null;
}

export interface UxSimilarCandidate {
  query: string;
  query_hash: string;
  origin: string;
  origins: string[];
  reasons: string[];
  real_pv: number | null;
  real_pv_known: boolean;
  real_pv_source: "live" | "snapshot" | "none";
  exists_as_case: boolean;
  high_risk: boolean;
  risk_flags: string[];
  top3: UxSimilarPreviewItem[];
  probe: UxSimilarProbe | null;
  suggested_signal_type: CaseItem["signal_type"];
  suggested_severity: CaseItem["severity"];
}

export interface UxDiscoverSimilarResult {
  project_id: string;
  cluster_id: string | null;
  case_id: string | null;
  seed_queries: string[];
  expansion_source: "llm" | "heuristic";
  fallback: boolean;
  llm_error?: string;
  window: UxMetricsWindow;
  candidates: UxSimilarCandidate[];
  scanned_library: number;
  probed: number;
  probe_errors: number;
}

export interface UxExpandedQueriesBody {
  project_id?: string;
  queries: Array<{
    query: string;
    signal_type?: CaseItem["signal_type"];
    severity?: CaseItem["severity"];
    affected_pv?: number;
    reasons?: string[];
    symptom_tags?: string[];
    snapshot_items?: Array<Record<string, unknown>>;
  }>;
  add_to_query_set?: boolean;
  query_set_name?: string;
}

export interface UxExpandedBadcasesResult {
  cluster_id: string;
  created: number;
  deduplicated: number;
  assigned: number;
  skipped_existing: number;
  case_ids: string[];
  queries: string[];
  query_set?: { query_set_id: string; name: string; item_count: number };
  cluster: { cluster_id: string; case_count: number; affected_pv: number };
}

function seg(value: string): string {
  return encodeURIComponent(value);
}

export const uxCasesApi = {
  getCasesOverview(query: { project_id?: string; days?: number } = {}) {
    return apiRequest<UxCasesOverviewResult>("/api/cases/overview", { query });
  },
  listClusters(
    query: {
      project_id?: string;
      status?: string;
      queue?: string;
      sort?: string;
      search?: string;
      signal?: string;
      root_cause?: string;
      severity?: string;
      days?: number;
      limit?: number;
      offset?: number;
    } = {},
  ) {
    return apiRequest<UxClusterListPage>("/api/cases/clusters", { query });
  },
  getCluster(clusterId: string, query: { days?: number } = {}) {
    return apiRequest<UxCaseCluster>(`/api/cases/clusters/${seg(clusterId)}`, { query });
  },
  listCases(
    query: {
      project_id?: string;
      status?: string;
      cluster_id?: string;
      search?: string;
      signal_type?: string;
      severity?: string;
      days?: number;
      limit?: number;
      offset?: number;
    } = {},
  ) {
    return apiRequest<UxCaseListPage>("/api/cases/cases", { query });
  },
  getCase(caseId: string, query: { days?: number } = {}) {
    return apiRequest<UxCaseItem>(`/api/cases/cases/${seg(caseId)}`, { query });
  },
  discoverSimilarForCluster(
    clusterId: string,
    body: { env?: "primary" | "staging"; limit?: number; days?: number } = {},
  ) {
    return apiRequest<UxDiscoverSimilarResult>(
      `/api/cases/clusters/${seg(clusterId)}/discover-similar`,
      { method: "POST", body },
    );
  },
  discoverSimilarForCase(
    caseId: string,
    body: { env?: "primary" | "staging"; limit?: number; days?: number } = {},
  ) {
    return apiRequest<UxDiscoverSimilarResult>(
      `/api/cases/cases/${seg(caseId)}/discover-similar`,
      { method: "POST", body },
    );
  },
  createExpandedBadcases(clusterId: string, body: UxExpandedQueriesBody) {
    return apiRequest<UxExpandedBadcasesResult>(
      `/api/cases/clusters/${seg(clusterId)}/expanded-badcases`,
      { method: "POST", body },
    );
  },
};
