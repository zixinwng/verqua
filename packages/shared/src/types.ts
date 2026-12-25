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
}

/* ------------------------------------------------------------------ */
/* Search adapter protocol (CONTRACTS.md §3.5.A)                      */
/* ------------------------------------------------------------------ */

export interface SearchRequest {
  query: string;
  top_k?: number;
  offset?: number;
  filters?: Record<string, unknown>;
  boost_clauses?: unknown[];
  exclude_item_ids?: string[];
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
}

export interface BuryPayload extends MutableMatchFields {
  mode: "multiply" | "demote_to_bottom";
  multiplier?: number;
}

export interface PinPayload {
  pins: Array<{ item_id: string; position: number }>;
}

export interface BlockPayload {
  item_ids?: string[];
  categories?: string[];
  shops?: string[];
  attr_match?: Record<string, string | number | Array<string | number>>;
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
