/** Runtime types built on the shared Verqua contracts. */

import type {
  AssignmentUnit,
  BlockedQueryEntry,
  BlockPayload,
  BoostPayload,
  BuryPayload,
  CompiledGlobalBlocklistEnvelope,
  CompiledRule,
  CompiledRulesetEnvelope,
  FallbackPayload,
  MatchMode,
  MutableMatchFields,
  PaginationMode,
  ParsedQuery,
  PinPayload,
  PushdownExcludeFilter,
  PushdownScoreBoost,
  RewritePayload,
  RuleApplyStage,
  RuleMatch,
  RulePayload,
  RuleType,
  SearchRequest,
  SearchResponse as SharedSearchResponse,
  SearchResultItem,
  SynonymPayload,
  UserContext,
} from "@verqua/shared";

export type {
  AssignmentUnit,
  BlockedQueryEntry,
  BlockPayload,
  BoostPayload,
  BuryPayload,
  CompiledGlobalBlocklistEnvelope,
  CompiledRule,
  CompiledRulesetEnvelope,
  FallbackPayload,
  MatchMode,
  MutableMatchFields,
  PaginationMode,
  ParsedQuery,
  PinPayload,
  PushdownExcludeFilter,
  PushdownScoreBoost,
  RewritePayload,
  RuleApplyStage,
  RuleMatch,
  RulePayload,
  RuleType,
  SearchRequest,
  SearchResultItem,
  SynonymPayload,
  UserContext,
};

export type CompiledRuleset = CompiledRulesetEnvelope;
export type CompiledBlocklist = CompiledGlobalBlocklistEnvelope;
export type SearchItem = SearchResultItem;

export interface RuntimeSearchRequest extends SearchRequest {
  /** Optional caller supplied trace id (`x-searchlab-trace-id`). */
  trace_id?: string;
  /** Internal-only override; validated as `rp-<slug>-v<seq>`. */
  override_ruleset_version?: string;
  /** Optional single overlay patch version composed on top of Main. */
  override_overlay_ruleset_version?: string;
  /** Optional ordered overlay patch versions composed on top of Main. */
  override_overlay_ruleset_versions?: string[];
}

export type SearchAdapterItem = Partial<Omit<SearchItem, "item_id">> & { item_id: string };

export interface SearchAdapterResponse {
  total: number;
  took_ms: number;
  items: SearchAdapterItem[];
  /** Rule IDs successfully compiled & pushed down by the adapter (prevents double-boosting). */
  pushed_down_rule_ids?: string[];
  /** Sort values of the final hit for cursor-based `search_after` pagination. */
  es_sort_values?: unknown[];
  /** Optional Point-In-Time handle returned by ES/OpenSearch. */
  pit_id?: string;
  /** Optional compiled DSL preview for diagnostics & sandbox inspection. */
  dsl_preview?: Record<string, unknown>;
  /** Non-fatal warnings emitted during adapter query compilation/execution. */
  warnings?: SearchWarning[];
}

export interface AdapterHealth {
  healthy: boolean;
  details?: Record<string, unknown>;
}

export interface SearchAdapter {
  search(request: SearchRequest): Promise<SearchAdapterResponse>;
  healthCheck?(): Promise<AdapterHealth>;
  fetchByIds?(ids: string[]): Promise<SearchAdapterItem[]>;
  capabilities?: {
    fetchByIds?: boolean;
    exclude_item_ids?: boolean;
    synonym_expansion?: boolean;
    category_filter?: boolean;
    pushdown_block_filters?: boolean;
    pushdown_boost_bury?: boolean;
    structured_query_terms?: boolean;
    cursor_pagination?: boolean;
    [capability: string]: unknown;
  };
}

export interface SearchWarning {
  code: string;
  message: string;
  item_id?: string;
  rule_id?: string;
}

export interface SearchMeta {
  trace_id: string;
  query_hash: string;
  experiment_id: string | null;
  variant_key: string | null;
  ruleset_version: string | null;
  main_ruleset_version?: string | null;
  overlay_ruleset_versions?: string[];
  blocklist_version: string | null;
  policy_blocked: boolean;
  applied_rules_count: number;
  warnings: SearchWarning[];
  expanded_queries: string[];
  pipeline_id: string;
  pipeline_version: string;
  stage_traces: import("./pipeline/types.js").StageTrace[];
  next_cursor?: string | null;
  has_more?: boolean;
  pagination_mode?: PaginationMode;
  parsed_query?: ParsedQuery | null;
  es_dsl_preview?: Record<string, unknown> | null;
  /** Present only when the project opts into `search_ai_answer`. */
  ai_answer?: import("./ai-answer/types.js").AiAnswerTicket;
}

export interface SearchResponse extends SharedSearchResponse {
  meta: SearchMeta;
}

export interface RuntimeLogger {
  debug?(message: string, fields?: Record<string, unknown>): void;
  warn?(message: string, fields?: Record<string, unknown>): void;
  error?(message: string, fields?: Record<string, unknown>): void;
}

export type FetchLike = typeof fetch;

/* ------------------------------------------------------------------ */
/* TrafficLab assignment config (CONTRACTS.md v2.0.1 §3.5.C)           */
/* ------------------------------------------------------------------ */

export interface QueryMatchTargeting {
  mode: "exact" | "contains" | "regex" | "query_set_hashes";
  patterns?: string[];
  query_hashes?: string[];
}

export interface TargetingConfig {
  query_match?: QueryMatchTargeting | null;
}

/** Frozen query-set membership shipped by TrafficLab for `local_resolve`. */
export interface QuerySetConfig {
  id?: string;
  version?: number;
  query_hashes: string[];
  holdout_hashes: string[];
}

export interface VariantConfig {
  variant_key: string;
  weight?: number;
  /** TrafficLab sub-range (camelCase `subStart` / `subEnd` on the wire). */
  sub_start?: number;
  sub_end?: number;
  is_control?: boolean;
  ruleset_version?: string | null;
  overlay_ruleset_version?: string | null;
  payload?: Record<string, unknown> | null;
  algorithm_params?: Record<string, unknown> | null;
}

export interface ExperimentConfig {
  experiment_id: string;
  layer_id: string;
  salt: string;
  assignment_unit: AssignmentUnit;
  status?: string;
  experiment_mode?: string;
  range_start?: number;
  range_end?: number;
  unallocated?: string;
  config_version?: number;
  targeting?: TargetingConfig | null;
  trigger?: { type?: string } | null;
  query_set?: QuerySetConfig | null;
  requiresServerResolve?: boolean;
  variants: VariantConfig[];
}

export interface AssignmentConfig {
  config_version: number;
  salt?: string;
  experiments: ExperimentConfig[];
}

export interface LocalAssignment {
  experiment_id: string;
  variant_key: string;
  config_version: number;
  unit_id: string;
  layer_id: string;
  bucket: number;
  ruleset_version: string | null;
  overlay_ruleset_version?: string | null;
  payload: Record<string, unknown> | null;
  algorithm_params?: Record<string, unknown> | null;
  requiresServerResolve: boolean;
  source: "local" | "server" | "fallback";
}

/* ------------------------------------------------------------------ */
/* Telemetry events (CONTRACTS.md v2.0.1 §3.5.C)                       */
/* ------------------------------------------------------------------ */

export type TelemetryEventName = "exposure" | "zero_result" | "click" | "conversion" | "error";

export interface TelemetryEvent {
  event: TelemetryEventName;
  experiment_id?: string | null;
  variant_key?: string | null;
  unit_id?: string | null;
  config_version?: number | null;
  ruleset_version?: string | null;
  query_hash?: string | null;
  result_count?: number | null;
  took_ms?: number | null;
  trace_id?: string | null;
  rank?: number | null;
  item_id?: string | null;
  props?: Record<string, unknown> | null;
  context?: Record<string, unknown> | null;
  [key: string]: unknown;
}

/* ------------------------------------------------------------------ */
/* CaseLoop zero-result ingest (CONTRACTS.md v2.0.1 §3.2)              */
/* ------------------------------------------------------------------ */

export interface ZeroResultReportInput {
  query: string;
  query_hash: string;
  trace_id: string;
  experiment_id: string | null;
  variant_key: string | null;
  ruleset_version: string | null;
}

export interface ZeroResultIngestItem {
  query: string;
  signal_type: "zero_result";
  severity: "high";
  affected_pv: number;
  description: string;
  symptom_tags: string[];
  reasons: string[];
  experiment_id: string | null;
  variant_key: string | null;
  ruleset_version: string | null;
  round_id: null;
  snapshot_items: Array<Record<string, unknown>>;
  metadata: Record<string, unknown>;
}

export interface ZeroResultIngestBatch {
  source: "online_signal";
  batch_id: string;
  items: ZeroResultIngestItem[];
}
