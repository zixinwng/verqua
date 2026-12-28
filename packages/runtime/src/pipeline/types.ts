import type {
  DeliveredQuConfig,
  FieldCondition,
  ItemPersonalizationTrace,
  ParsedQuery,
  ProfileResolutionStatus,
  PushdownExcludeFilter,
  PushdownScoreBoost,
} from "@verqua/shared";
import type { QuProvider } from "../qu/external.js";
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

export type PipelineStageKind =
  | "query_understanding"
  | "recall"
  | "fusion"
  | "rank"
  | "rerank"
  | "ad_mix"
  | "rule_hook";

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
  /** Number of top candidates pulled & ranked for Tier 1 session-cache pagination (50..1000). */
  rank_window_size?: number;
  /** TTL in seconds for Tier 1 session-cache entries (default 180). */
  session_cache_ttl_sec?: number;
  /** Maximum allowed offset for Tier 2 `search_after` deep pagination (default 5000). */
  max_deep_page_offset?: number;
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
  exclude_filters?: PushdownExcludeFilter[];
  score_boosts?: PushdownScoreBoost[];
  parsed_query?: ParsedQuery | null;
  search_after?: unknown[];
  pit_id?: string;
  cursor_pagination?: boolean;
}

export interface RecallProviderResult {
  items: SearchAdapterItem[];
  total?: number;
  took_ms?: number;
  pushed_down_rule_ids?: string[];
  es_sort_values?: unknown[];
  pit_id?: string;
  dsl_preview?: Record<string, unknown>;
  warnings?: SearchWarning[];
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
  parsed_query?: ParsedQuery | null;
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
  /** Optional personalization scoring breakdown consumed by the shared rerank guard. */
  personalization?: {
    skipped?: boolean;
    skipped_reason?: string;
    details?: Record<
      string,
      { personalization_score: number; personalization_reasons: string[] }
    >;
  };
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
  supports_personalization?: boolean;
  profile_fields?: string[];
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
  query_understanding?: Record<string, QuProvider>;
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
  /** Present on active personalization stages or profile-resolved searches. */
  profile_status?: ProfileResolutionStatus;
  /** Present when personalization intentionally skipped reranking (cold start, off, no signals). */
  skipped_reason?: string;
  /** Per-item score/rank explainability for executed personalization rerank stages. */
  personalization_items?: ItemPersonalizationTrace[];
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
  qu_config?: DeliveredQuConfig | null;
  qu_provider?: QuProvider | null;
  deep_page?: boolean;
  search_after?: unknown[];
  pit_id?: string;
  seen_ids?: string[];
  cursor_pagination?: boolean;
  /** Profile resolution status for this search, propagated to personalization traces. */
  profileStatus?: ProfileResolutionStatus;
  now?: () => number;
  logger?: RuntimeLogger;
}

export interface PipelineRunResult {
  items: SearchItem[];
  /** Full finalized ranked list before slicing to `top_k` (for Tier 1 session cache). */
  all_candidates: SearchItem[];
  total_candidates: number;
  upstream_total: number;
  effective_query: string;
  expanded_queries: string[];
  pipeline_id: string;
  pipeline_version: string;
  stage_traces: StageTrace[];
  blocked_item_ids: string[];
  pushed_down_rule_ids: string[];
  es_sort_values?: unknown[];
  pit_id?: string;
  parsed_query?: ParsedQuery | null;
  es_dsl_preview?: Record<string, unknown> | null;
}

export type { FieldCondition };
