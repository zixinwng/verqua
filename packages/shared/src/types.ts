/** Shared contract types and enums (CONTRACTS.md v2.0.1). */

export type EnabledModule = "eval" | "cases" | "rules" | "experiments";

export const ENABLED_MODULES: readonly EnabledModule[] = [
  "eval",
  "cases",
  "rules",
  "experiments",
] as const;

export type AssignmentUnit = "user" | "session" | "query" | "request";

export interface UserContext {
  user_id?: string;
  session_id?: string;
  device?: string;
  locale?: string;
  market?: string;
  user_id_hash?: string;
  cohort?: string;
  profile?: import("./personalization.js").UserProfileV1;
  realtime_events?: import("./personalization.js").UserRealtimeEventV1[];
  extra?: Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/* REQ-01: Connector logical field schema                             */
/* ------------------------------------------------------------------ */

export const CORE_LOGICAL_FIELDS = [
  "item_id",
  "title",
  "category",
  "brand",
  "shop_id",
  "price",
  "image_url",
] as const;

export type CoreLogicalField = (typeof CORE_LOGICAL_FIELDS)[number];

export type LogicalFieldType =
  | "keyword"
  | "text"
  | "number"
  | "boolean"
  | "date"
  | "nested";

export interface FieldTransformConfig {
  /** Numeric scaling factor: raw * scale on read, target / scale on pushdown. E.g. cent -> yuan: 0.01 */
  scale?: number;
  /** Split string value into an array by delimiter. */
  split?: string;
  /** Pick the Nth item from an array value. */
  array_index?: number;
  /** Enum / boolean value mapping. */
  value_map?: Record<string, string | number | boolean>;
  /** Date format used for range and freshness pushdown. */
  date_format?: "epoch_millis" | "epoch_seconds" | "iso8601";
}

export interface ConnectorFieldMapping {
  logical_name: string;
  display_name?: string;
  source_path: string;
  query_field?: string;
  es_type: LogicalFieldType;
  nested_path?: string;
  is_array?: boolean;
  searchable?: boolean;
  search_weight?: number;
  filterable?: boolean;
  feature_eligible?: boolean;
  transform?: FieldTransformConfig;
}

/* ------------------------------------------------------------------ */
/* REQ-02: Engine-agnostic pushdown instructions                      */
/* ------------------------------------------------------------------ */

export interface FieldCondition {
  field: string;
  op: "eq" | "in" | "range" | "exists";
  values?: Array<string | number | boolean>;
  gte?: number | string;
  lte?: number | string;
}

export interface PushdownExcludeFilter {
  rule_id: string;
  item_ids?: string[];
  conditions?: FieldCondition[];
}

export interface PushdownScoreBoost {
  rule_id: string;
  conditions?: FieldCondition[];
  item_ids?: string[];
  mode: "multiply" | "add";
  value: number;
}

export type RuleApplyStage = "auto" | "recall_pushdown" | "post_rank";

/* ------------------------------------------------------------------ */
/* REQ-03: Tiered pagination mode                                     */
/* ------------------------------------------------------------------ */

export type PaginationMode =
  | "rank_window_cache"
  | "cursor_deep_page"
  | "offset_legacy";

/* ------------------------------------------------------------------ */
/* REQ-04: Query understanding (QU) protocol                          */
/* ------------------------------------------------------------------ */

export type QueryEntityType =
  | "product"
  | "category"
  | "brand"
  | "model"
  | "attribute"
  | "modifier"
  | "stopword";

export interface ParsedQueryTerm {
  text: string;
  entity_type: QueryEntityType;
  required: boolean;
  weight: number;
  target_fields?: string[];
  synonyms?: string[];
}

export interface ParsedQuery {
  raw_query: string;
  normalized_query: string;
  terms: ParsedQueryTerm[];
  extracted_filters?: FieldCondition[];
  extracted_sort?: { field: string; order: "asc" | "desc" } | null;
}

export type QuMode = "builtin" | "external" | "hybrid";

export interface QuDictionaryEntry {
  id?: string;
  term: string;
  entity_type: QueryEntityType;
  required: boolean;
  weight: number;
  target_fields?: string[];
  sort_field?: string | null;
  sort_order?: "asc" | "desc" | null;
  enabled?: boolean;
}

export interface DeliveredQuConfig {
  project_id: string;
  enabled: boolean;
  mode: QuMode;
  external_endpoint_url?: string | null;
  auth_header?: string | null;
  timeout_ms: number;
  min_recall_fallback: number;
  dictionary: QuDictionaryEntry[];
  version?: string;
}

/* ------------------------------------------------------------------ */
/* Search adapter protocol (CONTRACTS.md §3.5.A)                      */
/* ------------------------------------------------------------------ */

export interface SearchRequest {
  query: string;
  top_k?: number;
  offset?: number;
  cursor?: string;
  session_id?: string;
  filters?: Record<string, unknown>;
  boost_clauses?: unknown[];
  exclude_item_ids?: string[];
  exclude_filters?: PushdownExcludeFilter[];
  score_boosts?: PushdownScoreBoost[];
  parsed_query?: ParsedQuery;
  search_after?: unknown[];
  pit_id?: string;
  sort?: Array<Record<string, unknown>>;
  user_context?: UserContext;
  extra?: Record<string, unknown>;
}

export interface SearchResultItem {
  item_id: string;
  title: string;
  score: number;
  rank: number;
  category: string | null;
  brand: string | null;
  shop_id: string | null;
  price: number | null;
  image_url: string | null;
  attributes: Record<string, unknown>;
  raw: Record<string, unknown>;
  /** Present only on ad-mixed items; organic items omit this field. */
  source?: "ad";
  /** Optional model sub-scores (e.g. ctr, cvr, gmv) emitted by ranking/reranking providers. */
  sub_scores?: Record<string, number>;
}

export interface SearchResponse {
  total: number;
  took_ms: number;
  items: SearchResultItem[];
}

/* ------------------------------------------------------------------ */
/* RulePilot compiled envelopes (CONTRACTS.md §3.5.B)                 */
/* ------------------------------------------------------------------ */

export type RuleType =
  | "rewrite"
  | "synonym"
  | "fallback"
  | "boost"
  | "bury"
  | "pin"
  | "block";

export type MatchMode = "exact" | "contains" | "regex" | "any";

export interface RuleMatch {
  mode: MatchMode;
  pattern?: string;
}

export interface RewritePayload {
  target_query: string;
}

export interface SynonymPayload {
  direction: "one_way" | "two_way";
  terms: string[];
}

export interface FallbackPayload {
  min_results: number;
  strategy: "inject_items" | "fallback_query";
  fallback_item_ids?: string[];
  fallback_query?: string | null;
}

export type MutableMatchFields = {
  item_ids?: string[];
  categories?: string[];
  brands?: string[];
  shops?: string[];
  attr_match?: Record<string, string | number | Array<string | number>>;
  /** Hierarchical category scope: parent (L1) plus selected subcategories. */
  parent_category?: string;
  sub_categories?: string[];
};

export interface BoostPayload extends MutableMatchFields {
  mode: "multiply" | "add";
  multiplier?: number;
  add?: number;
  apply_stage?: RuleApplyStage;
  field_conditions?: FieldCondition[];
}

export interface BuryPayload extends MutableMatchFields {
  mode: "multiply" | "demote_to_bottom";
  multiplier?: number;
  apply_stage?: RuleApplyStage;
  field_conditions?: FieldCondition[];
}

export interface PinPayload {
  pins: Array<{ item_id: string; position: number }>;
}

export interface BlockPayload {
  item_ids?: string[];
  categories?: string[];
  brands?: string[];
  shops?: string[];
  attr_match?: Record<string, string | number | Array<string | number>>;
  field_conditions?: FieldCondition[];
}

export type RulePayload =
  | RewritePayload
  | SynonymPayload
  | FallbackPayload
  | BoostPayload
  | BuryPayload
  | PinPayload
  | BlockPayload;

export interface RuleConditions {
  device?: string[];
  category_l1?: string[];
  user_segment?: string[];
}

export type RulePatchOp = "add" | "override" | "disable";

export type RulesetKind = "main" | "overlay";

export interface CompiledRule {
  rule_id: string;
  type: RuleType;
  match: RuleMatch;
  priority: number;
  starts_at: string | null;
  expires_at: string | null;
  payload: RulePayload;
  conditions?: RuleConditions;
  source_ruleset_version?: string;
  op?: RulePatchOp;
  target_main_rule_id?: string | null;
}

export interface CompiledRulesetEnvelope {
  schema_version: "2.0";
  ruleset_id: string;
  ruleset_slug: string;
  ruleset_version: string;
  status: string;
  compiled_at: string;
  rules: CompiledRule[];
  ruleset_kind?: RulesetKind;
  base_main_version?: string | null;
  main_version?: string | null;
  overlay_versions?: string[];
}

export interface BlockedQueryEntry {
  entry_id: string;
  mode: "exact" | "contains";
  pattern: string;
}

export interface CompiledGlobalBlocklistEnvelope {
  schema_version: "2.0";
  blocklist_version: string;
  compiled_at: string;
  blocked_queries: BlockedQueryEntry[];
  blocked_items: string[];
  blocked_categories: string[];
  blocked_shops: string[];
}
