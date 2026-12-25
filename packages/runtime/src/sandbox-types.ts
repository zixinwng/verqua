import type {
  MatchMode,
  ParsedQuery,
  PushdownExcludeFilter,
  PushdownScoreBoost,
  RuleConditions,
  RuleType,
} from "@verqua/shared";

export interface SandboxSearchRequest {
  query: string;
  top_k: number;
  offset: number;
  filters: Record<string, string[]>;
  boost_clauses: unknown[];
  exclude_item_ids: string[];
  exclude_filters?: PushdownExcludeFilter[];
  score_boosts?: PushdownScoreBoost[];
  parsed_query?: ParsedQuery;
  user_context: Record<string, unknown>;
  extra: Record<string, unknown>;
}

export interface SandboxSearchItem {
  item_id: string;
  title: string;
  score: number;
  rank: number;
  category: string;
  brand: string;
  shop_id: string;
  price: number;
  image_url: string;
  attributes: Record<string, unknown>;
  raw: Record<string, unknown>;
  source?: "ad";
  sub_scores?: Record<string, number>;
}

export interface SandboxSearchResponse {
  total: number;
  took_ms: number;
  items: SandboxSearchItem[];
  pushed_down_rule_ids?: string[];
  dsl_preview?: Record<string, unknown>;
  warnings?: Array<{ code: string; message: string; item_id?: string; rule_id?: string }>;
}

export interface SandboxSearchAdapter {
  search(request: SandboxSearchRequest): Promise<SandboxSearchResponse>;
  /** Optional local metadata lookup used by sandbox pin/fallback resolution. */
  resolveItemIds?(itemIds: string[]): Promise<SandboxSearchItem[]>;
  capabilities?: {
    synonym_expansion?: boolean;
    [capability: string]: unknown;
  };
}

export interface SandboxCompiledRule {
  rule_id: string;
  type: RuleType;
  match: { mode: MatchMode; pattern: string };
  priority: number;
  starts_at: string | null;
  expires_at: string | null;
  payload: Record<string, unknown>;
  conditions?: RuleConditions;
}

export interface SandboxCompiledRulesetEnvelope {
  schema_version: "2.0";
  ruleset_id: string;
  ruleset_slug: string;
  ruleset_version: string;
  status: string;
  compiled_at: string;
  rules: SandboxCompiledRule[];
}
