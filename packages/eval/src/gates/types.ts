/** Offline regression gate contract types (CONTRACTS.md §3.4). */

export type GateMode = "fast_llm" | "hybrid_async";
export type GateStatus = "queued" | "running" | "completed" | "failed";
export type GateVerdict = "pass" | "fail" | "inconclusive";
export type GateQueryRole = "target" | "guardrail";

export interface GateSourceRef {
  system: string;
  ruleset_id: string;
  ruleset_version: string;
  cluster_ids?: string[];
  query_set_id?: string;
}

export interface GateItem {
  rank: number;
  product_id: string;
  title: string;
  category: string | null;
  image_url: string | null;
  price: string | null;
  attrs: string | null;
}

export interface GateQueryInput {
  query: string;
  role: GateQueryRole;
  baseline_items: GateItem[];
  candidate_items: GateItem[];
}

export interface GateThresholds {
  max_ndcg_drop: number;
  max_single_query_drop: number;
  max_zero_result_rate_increase: number;
  min_improved_target_queries_ratio: number;
  max_relevance_floor_violation_rate?: number | null;
  min_inter_persona_diversity?: number | null;
  max_cold_start_parity_drop?: number | null;
}

export interface GateCreateInput {
  idempotency_key: string;
  source_ref: GateSourceRef;
  mode: GateMode;
  baseline_round_id?: string;
  query_set_id?: string;
  env?: "primary" | "staging";
  top_k?: number;
  thresholds: GateThresholds;
  callback_url?: string;
  queries: GateQueryInput[];
}

export interface GateReplayResolverInput {
  tenantId: string;
  projectId: string;
  env?: "primary" | "staging";
  topK?: number;
  rulesetId: string;
  rulesetVersion: string;
  queries: Array<{ query: string; role: GateQueryRole }>;
}

export type GateReplayResolver = (
  input: GateReplayResolverInput,
) => Promise<Array<{ query: string; baseline_items: GateItem[]; candidate_items: GateItem[] }>>;

export interface GateMetrics {
  k: 10;
  baseline_ndcg: number | null;
  candidate_ndcg: number | null;
  ndcg_delta: number | null;
  zero_result_rate_delta: number;
  target_improved_ratio: number | null;
  regressed_query_count: number;
  ndcg_personalized_at_10?: number | null;
  relevance_floor_violation_rate?: number | null;
  inter_persona_diversity?: number | null;
  cold_start_parity?: number | null;
}

export interface GateRegressedQuery {
  query_id: string;
  query: string;
  role: GateQueryRole;
  base_score: number;
  target_score: number;
  delta: number;
}

export interface GateVerdictResult {
  verdict: GateVerdict;
  metrics: GateMetrics;
  failedChecks: string[];
  regressedQueries: GateRegressedQuery[];
}

export interface GateQueryMeta {
  query_id: string;
  query: string;
  role: GateQueryRole;
}

export const GATE_K = 10;

export const DEFAULT_GATE_THRESHOLDS: GateThresholds = {
  max_ndcg_drop: 0,
  max_single_query_drop: 1,
  max_zero_result_rate_increase: 1,
  min_improved_target_queries_ratio: 0,
};
