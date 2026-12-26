import type {
  CompiledBlocklist,
  CompiledRuleset,
  LocalAssignment,
  RuntimeLogger,
  RuntimeSearchRequest,
  SearchAdapter,
  SearchAdapterItem,
  SearchItem,
  SearchWarning,
  UserContext,
} from "../types.js";

export type PipelineStageKind = "recall" | "fusion" | "rank" | "rerank" | "ad_mix" | "rule_hook";

export type FusionStrategy = "rrf" | "weighted" | "max_score";

export type RuleHookName = "pre_recall" | "post_recall" | "score_adjust" | "finalize";

export type FailurePolicy = "required" | "fail_open";

export interface PipelineTunableSpec {
  type: "number" | "boolean" | "string";
  default: number | boolean | string;
  min?: number;
  max?: number;
  enum?: string[];
}

export interface PipelineStageDefinition {
  stage_id: string;
  kind: PipelineStageKind;
  /** Required for non-hook stages (optional for fusion, defaults to "rrf"). */
  provider?: string;
  /** Required for rule_hook stages. */
  hook?: RuleHookName;
  /** Optional wave identifier for contiguous parallel recall stages. */
  parallel_group?: string;
  max_candidates?: number;
  timeout_ms?: number;
  failure_policy?: FailurePolicy;
  tunables?: Record<string, PipelineTunableSpec>;
  config?: Record<string, unknown>;
}

export interface PipelineBudget {
  max_candidates?: number;
  timeout_ms?: number;
}

export interface PipelineDefinition {
  schema_version: "1.0";
  pipeline_id: string;
  pipeline_version: string;
  stages: PipelineStageDefinition[];
  budget?: PipelineBudget;
}

export interface Candidate {
  item: SearchItem;
  source: string;
  source_order: number;
  score: number;
  origin: "organic" | "ad";
  demoted?: boolean;
  stage_scores?: Record<string, number>;
  sub_scores?: Record<string, number>;
}

export interface CandidateView {
  item_id: string;
  title: string;
  score: number;
  category: string | null;
  brand: string | null;
  shop_id: string | null;
  price: number | null;
  attributes: Record<string, unknown>;
  origin: "organic" | "ad";
  source_order: number;
  demoted?: boolean;
}

export interface RecallProviderInput {
  query: string;
  expanded_queries: string[];
  top_k: number;
  offset: number;
  request: RuntimeSearchRequest;
  stage: PipelineStageDefinition;
}

export interface RecallProviderResult {
  items: SearchAdapterItem[];
  total?: number;
  took_ms?: number;
}

export interface RecallProvider {
  search(input: RecallProviderInput): Promise<RecallProviderResult>;
}

export interface RankProviderInput {
  query: string;
  candidates: CandidateView[];
  top_n?: number;
  params: Record<string, unknown>;
  stage: PipelineStageDefinition;
  trace_id?: string;
  project_id?: string;
  stage_kind?: "rank" | "rerank";
  model_version?: string;
  user_context?: UserContext;
  feature_fields?: string[];
}

export interface RankOrderEntry {
  item_id: string;
  score: number;
  sub_scores?: Record<string, number>;
}

export interface RankOutput {
  order: RankOrderEntry[];
  model_version?: string;
  took_ms?: number;
}

export type RankingProviderMode =
  | "verqua_ranker"
  | "external_http"
  | "triton_v2"
  | "cohere_compatible";

export interface DeliveredRankingEndpoint {
  slug: string;
  stage_kind: "rank" | "rerank";
  provider_mode: RankingProviderMode;
  endpoint_url: string;
  auth_header?: string | null;
  timeout_ms: number;
  failure_policy: "fail_open" | "required";
  feature_fields: string[];
  transform_config?: Record<string, unknown>;
  model_version?: string | null;
}

export interface RankProvider {
  rank(input: RankProviderInput): Promise<RankOutput>;
}

export interface RerankProvider {
  rerank(input: RankProviderInput): Promise<RankOutput>;
}

export interface AdMixProviderInput {
  query: string;
  user_context?: UserContext;
  slots: number;
  max_ads: number;
  params: Record<string, unknown>;
  stage: PipelineStageDefinition;
}

export interface AdMixProvider {
  fetchAds(input: AdMixProviderInput): Promise<{ items: SearchAdapterItem[] }>;
}

export interface ProviderRegistry {
  recall?: Record<string, RecallProvider>;
  rank?: Record<string, RankProvider>;
  rerank?: Record<string, RerankProvider>;
  ad_mix?: Record<string, AdMixProvider>;
}

export interface StageTrace {
  stage_id: string;
  kind: PipelineStageKind;
  status: "ok" | "failed_open" | "skipped";
  duration_ms: number;
  input_count: number;
  output_count: number;
  parallel_group?: string;
  warning_code?: string;
}

export interface RuntimePipelineConfig {
  profiles?: Record<string, PipelineDefinition>;
  defaultProfile?: string;
  providers?: ProviderRegistry;
}

export interface PipelineRunInput {
  definition: PipelineDefinition;
  request: RuntimeSearchRequest;
  providers: ProviderRegistry;
  adapter: SearchAdapter;
  top_k: number;
  normalized_query: string;
  trace_id: string;
  query_hash: string;
  assignment: LocalAssignment | null;
  ruleset: CompiledRuleset | null;
  blocklist: CompiledBlocklist | null;
  warnings: SearchWarning[];
  applied: Set<string>;
  candidate_multiplier?: number;
  candidate_cap?: number;
  upstream_timeout_ms?: number;
  now?: () => number;
  logger?: RuntimeLogger;
}

export interface PipelineRunResult {
  items: SearchItem[];
  total_candidates: number;
  effective_query: string;
  expanded_queries: string[];
  pipeline_id: string;
  pipeline_version: string;
  stage_traces: StageTrace[];
  blocked_item_ids: string[];
}
