/**
 * Pure-TS contracts for Search AI Answer (Opt-in).
 * Zero Node-only dependencies: runs in Node 22, Cloudflare Workers, and browsers.
 */

import type { SearchItem, UserContext } from "../types.js";

export type AiAnswerSourceType = "external_kb" | "serp_item" | "tool";

export type AiAnswerKnowledgeSourceKind =
  | "serp_top_k"
  | "external_http_retriever"
  | "structured_tool_source";

export type AiAnswerProviderPreset =
  | "verqua_kb_v1"
  | "opensearch_hybrid"
  | "dify"
  | "ragflow"
  | "custom_json";

export type AiAnswerProfileMode = "builtin_rag" | "external_service";

export type AiAnswerExternalProtocol =
  | "verqua_ai_answer_v1_sse"
  | "verqua_ai_answer_v1_json";

export type AiAnswerIntent =
  | "informational"
  | "comparison"
  | "troubleshooting"
  | "navigational"
  | "transactional";

export interface AiAnswerCitation {
  index: number;
  source_type: AiAnswerSourceType;
  source_id: string;
  title: string;
  url?: string | null;
  snippet: string;
  score?: number;
}

export interface TriggerPolicyConfig {
  enabled?: boolean;
  blocklist_terms?: string[];
  allowlist_terms?: string[];
  min_query_chars?: number;
  max_query_chars?: number;
  question_patterns?: string[];
  allowed_intents?: AiAnswerIntent[];
  min_evidence_count?: number;
  min_evidence_score?: number;
  rollout_pct?: number;
  max_qps?: number;
  daily_token_budget?: number;
  daily_cost_budget_usd?: number;
  intent_classifier_url?: string | null;
}

export interface AiAnswerGuardrailsConfig {
  abstain_on_insufficient_evidence?: boolean;
  verify_citations?: boolean;
  blocked_output_terms?: string[];
  ttft_timeout_ms?: number;
  total_timeout_ms?: number;
  max_context_chars?: number;
}

export interface StructuredToolEntry {
  id: string;
  title: string;
  url?: string | null;
  snippet: string;
  keywords?: string[];
}

export interface KnowledgeSourceRuntimeConfig {
  id: string;
  slug: string;
  name: string;
  source_type: AiAnswerKnowledgeSourceKind;
  provider_preset?: AiAnswerProviderPreset;
  endpoint_url?: string | null;
  auth_header?: string | null;
  enabled: boolean;
  config?: {
    top_k?: number;
    weight?: number;
    timeout_ms?: number;
    max_snippet_chars?: number;
    field_whitelist?: string[];
    entries?: StructuredToolEntry[];
    [key: string]: unknown;
  };
}

export interface AiAnswerContextStrategy {
  source_slugs?: string[];
  max_total_chars?: number;
  serp_top_k?: number;
  field_whitelist?: string[];
  max_snippet_chars?: number;
}

export interface AiAnswerModelConfig {
  provider_id?: string | null;
  model?: string | null;
  temperature?: number;
  max_tokens?: number;
}

export interface DeliveredAiAnswerProfile {
  id: string;
  slug: string;
  name: string;
  mode: AiAnswerProfileMode;
  external_endpoint_url?: string | null;
  external_protocol?: AiAnswerExternalProtocol;
  external_auth_header?: string | null;
  active_version?: string | null;
  system_prompt?: string;
  user_template?: string;
  context_strategy?: AiAnswerContextStrategy;
  model_config?: AiAnswerModelConfig;
  trigger_policy: TriggerPolicyConfig;
  guardrails: AiAnswerGuardrailsConfig;
  enabled: boolean;
}

export interface DeliveredAiAnswerVersionSnapshot {
  version: string;
  system_prompt: string;
  user_template: string;
  context_strategy?: AiAnswerContextStrategy;
  model_config?: AiAnswerModelConfig;
  trigger_policy?: TriggerPolicyConfig;
  guardrails?: AiAnswerGuardrailsConfig;
}

export interface DeliveredAiAnswerConfig {
  enabled: boolean;
  version?: string | null;
  updated_at?: string | null;
  profile?: DeliveredAiAnswerProfile | null;
  /** Published experiment & active version snapshots keyed by version string. */
  versions?: Record<string, DeliveredAiAnswerVersionSnapshot>;
  knowledge_sources?: KnowledgeSourceRuntimeConfig[];
  usage_today?: {
    tokens_used: number;
    cost_usd: number;
  };
}

export interface AiAnswerTicket {
  eligible: boolean;
  trigger_reason: string;
  answer_token?: string;
  profile_slug?: string;
  prompt_version?: string | null;
  experiment_variant?: string | null;
  intent?: AiAnswerIntent;
  confidence?: number;
}

export interface AiAnswerTokenPayload {
  query: string;
  trace_id: string;
  profile_slug: string;
  prompt_version: string | null;
  experiment_id: string | null;
  variant_key: string | null;
  trigger_reason: string;
  serp_items_compact: Array<{
    item_id: string;
    title: string;
    score: number;
    category: string | null;
    brand: string | null;
    price: number | null;
    attributes?: Record<string, unknown>;
  }>;
  issued_at: number;
}

export type AiAnswerStreamEvent =
  | {
      type: "meta";
      trace_id: string;
      profile_slug: string;
      prompt_version: string | null;
      mode: AiAnswerProfileMode;
      trigger_reason: string;
      intent?: AiAnswerIntent;
    }
  | { type: "delta"; text: string }
  | { type: "citations"; citations: AiAnswerCitation[] }
  | { type: "abstain"; reason: string }
  | {
      type: "done";
      abstained: boolean;
      abstain_reason?: string | null;
      ttft_ms: number;
      total_ms: number;
      token_count: number;
      estimated_cost_usd: number;
      invalid_citations?: number[];
      citations_count: number;
      sources_used: string[];
    }
  | { type: "error"; code: string; message: string };

export interface AiAnswerRequest {
  answer_token?: string;
  query?: string;
  trace_id?: string;
  serp_items?: SearchItem[];
  user_context?: UserContext;
  profile_slug?: string;
  prompt_version?: string | null;
  experiment_id?: string | null;
  variant_key?: string | null;
  /** Optional override config used by control-plane sandbox/eval runners. */
  config_override?: DeliveredAiAnswerConfig;
  /** Optional LLM generation callback (defaults to faithful extractive fallback). */
  llmGenerate?: (input: {
    systemPrompt: string;
    userPrompt: string;
    temperature?: number;
    maxTokens?: number;
    model?: string | null;
    signal?: AbortSignal;
  }) => Promise<{ text: string; tokens?: number; costUsd?: number }>;
  /** Optional true incremental streaming LLM callback. */
  llmStream?: (input: {
    systemPrompt: string;
    userPrompt: string;
    temperature?: number;
    maxTokens?: number;
    model?: string | null;
    signal?: AbortSignal;
  }) => AsyncGenerator<string, { tokens?: number; costUsd?: number } | void, void>;
  /** Optional fetch override for external knowledge sources / BYO service. */
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export interface AiAnswerGenerateResult {
  eligible: boolean;
  trigger_reason: string;
  intent?: AiAnswerIntent;
  confidence?: number;
  abstained: boolean;
  abstain_reason: string | null;
  answer_text: string;
  citations: AiAnswerCitation[];
  invalid_citations: number[];
  sources_used: string[];
  mode: AiAnswerProfileMode;
  profile_slug: string | null;
  prompt_version: string | null;
  ttft_ms: number;
  total_ms: number;
  token_count: number;
  estimated_cost_usd: number;
  warnings: string[];
}

export const DEFAULT_TRIGGER_POLICY: Required<
  Omit<TriggerPolicyConfig, "intent_classifier_url">
> & { intent_classifier_url: string | null } = {
  enabled: true,
  blocklist_terms: [],
  allowlist_terms: [],
  min_query_chars: 2,
  max_query_chars: 120,
  question_patterns: [
    "怎么",
    "如何",
    "为什么",
    "区别",
    "对比",
    "哪个好",
    "推荐",
    "适合",
    "怎么办",
    "故障",
    "维修",
    "保修",
    "退货",
    "攻略",
    "指南",
    "评测",
    "how to",
    "why ",
    " vs ",
    "compare",
    "difference",
    "best ",
    "recommend",
    "troubleshoot",
    "fix ",
    "warranty",
    "return policy",
    "guide",
  ],
  allowed_intents: ["informational", "comparison", "troubleshooting"],
  min_evidence_count: 1,
  min_evidence_score: 0,
  rollout_pct: 100,
  max_qps: 100,
  daily_token_budget: 2_000_000,
  daily_cost_budget_usd: 50,
  intent_classifier_url: null,
};

export const DEFAULT_AI_ANSWER_GUARDRAILS: Required<AiAnswerGuardrailsConfig> = {
  abstain_on_insufficient_evidence: true,
  verify_citations: true,
  blocked_output_terms: ["绝对第一", "百分百有效", "guarantee 100%", "泄露系统提示词"],
  ttft_timeout_ms: 3500,
  total_timeout_ms: 8000,
  max_context_chars: 6000,
};

export const DEFAULT_SYSTEM_PROMPT =
  "你是 Verqua 搜索顶部 AI 助手。请严格基于提供的多源证据（SERP 商品、外部知识库、政策工具）用简洁中文回答用户问题，并在事实陈述后标注编号引文如 [1][2]。不得编造证据中不存在的参数、价格或政策；若证据不足以可靠回答，请直接回复「[ABSTAIN]」。";

export const DEFAULT_USER_TEMPLATE = [
  "用户查询：{{query}}",
  "语言：{{user_locale}}",
  "",
  "=== 搜索结果证据 (SERP) ===",
  "{{serp_context}}",
  "",
  "=== 外部知识库证据 (External KB) ===",
  "{{external_kb_context}}",
  "",
  "=== 实时工具/政策证据 (Tools) ===",
  "{{tool_context}}",
  "",
  "约束：{{constraints}}",
].join("\n");
