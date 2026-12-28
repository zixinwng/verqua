/**
 * Exact TypeScript DTOs matching the Verqua backend HTTP responses.
 * Keep field names aligned with the API payloads (snake_case).
 */

export type EnabledModule = "eval" | "cases" | "rules" | "experiments";

export const ALL_MODULES: readonly EnabledModule[] = [
  "eval",
  "cases",
  "rules",
  "experiments",
];

export type UserRole = "owner" | "admin" | "editor" | "annotator" | "viewer";
export type ProjectRole = "project_admin" | "editor" | "annotator" | "viewer";

/* ------------------------------------------------------------------ */
/* Platform                                                            */
/* ------------------------------------------------------------------ */

export interface Tenant {
  id: string;
  slug: string;
  name: string;
  enabled_modules: EnabledModule[];
  settings: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  created_at: string;
}

export interface AuthActor {
  type: "user" | "token";
  id: string;
  tenantId: string;
  userId?: string;
  role?: UserRole;
  scopes?: string[];
}

export interface LoginResponse {
  token: string;
  token_type: string;
  expires_in: number;
  user: SessionUser;
  tenant: Tenant;
  role: UserRole;
}

export interface ProjectRoleAssignment {
  project_id: string;
  project_slug: string;
  project_name: string;
  role: ProjectRole;
}

export interface MeResponse {
  auth: AuthActor;
  user: SessionUser | null;
  tenant: Tenant;
  project_roles: ProjectRoleAssignment[];
}

export interface ChangePasswordBody {
  current_password: string;
  new_password: string;
}

export interface ChangePasswordResponse {
  ok: boolean;
  token: string;
  token_type: string;
  expires_in: number;
}

export interface ListResponse<T> {
  items: T[];
  total?: number;
  limit?: number;
  offset?: number;
}

export interface ApiToken {
  id: string;
  name: string;
  token_prefix: string;
  scopes: string[];
  expires_at: string | null;
  revoked_at: string | null;
  created_by: string | null;
  created_at: string;
}

export interface CreateApiTokenResponse {
  token: string;
  item: ApiToken;
}

export interface Connector {
  id: string;
  name: string;
  type: "demo" | "rest_json" | "elasticsearch" | "opensearch";
  config: Record<string, unknown>;
  is_default: boolean;
  has_secret: boolean;
  created_at: string;
  updated_at: string;
}

export interface ConnectorTestResult {
  ok: boolean;
  type?: string;
  status?: number;
  message?: string;
  error?: string;
}

export type ApprovalPolicyMode = "dual_review" | "self_review" | "gate_auto_admit";

export interface ProjectApprovalPolicy {
  mode: ApprovalPolicyMode;
}

export const PROJECT_AI_CAPABILITY_KEYS = [
  "autopilot",
  "diagnosis",
  "eval_assist",
  "experiment_assist",
  "search_ai_answer",
] as const;

export type ProjectAiCapabilityKey = (typeof PROJECT_AI_CAPABILITY_KEYS)[number];

export interface ProjectAiCapabilities {
  enabled: boolean;
  autopilot: boolean;
  diagnosis: boolean;
  eval_assist: boolean;
  experiment_assist: boolean;
  search_ai_answer: boolean;
}

export const DEFAULT_PROJECT_AI_CAPABILITIES: ProjectAiCapabilities = {
  enabled: true,
  autopilot: true,
  diagnosis: true,
  eval_assist: true,
  experiment_assist: true,
  search_ai_answer: false,
};

export interface SearchProject {
  id: string;
  tenant_id: string;
  slug: string;
  name: string;
  description: string | null;
  primary_connector_id: string | null;
  staging_connector_id: string | null;
  field_mapping: Record<string, unknown>;
  approval_policy?: ProjectApprovalPolicy;
  ai_capabilities?: ProjectAiCapabilities;
  gateway_public_url?: string | null;
  status: "active" | "archived";
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export interface CreateSearchProjectBody {
  slug: string;
  name: string;
  description?: string | null;
  primary_connector_id?: string | null;
  staging_connector_id?: string | null;
  field_mapping?: Record<string, unknown>;
  approval_policy?: ProjectApprovalPolicy;
  ai_capabilities?: Partial<ProjectAiCapabilities>;
  gateway_public_url?: string | null;
  status?: "active" | "archived";
  is_default?: boolean;
}

export interface UpdateSearchProjectBody {
  name?: string;
  description?: string | null;
  primary_connector_id?: string | null;
  staging_connector_id?: string | null;
  field_mapping?: Record<string, unknown>;
  approval_policy?: ProjectApprovalPolicy;
  ai_capabilities?: Partial<ProjectAiCapabilities>;
  gateway_public_url?: string | null;
  status?: "active" | "archived";
  is_default?: boolean;
}

export type SearchApiKeyScope = "search" | "suggest" | "ai_answer" | "events";

export const SEARCH_API_KEY_SCOPES: SearchApiKeyScope[] = [
  "search",
  "suggest",
  "ai_answer",
  "events",
];

export interface SearchApiKey {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  key_prefix: string;
  scopes: SearchApiKeyScope[];
  status: "active" | "expired" | "revoked";
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
  created_by: string | null;
  created_at: string;
}

export interface CreateSearchApiKeyBody {
  name: string;
  scopes?: SearchApiKeyScope[];
  expires_at?: string | null;
}

export interface CreateSearchApiKeyResponse {
  item: SearchApiKey;
  key: string;
}

export interface GatewayTestSearchBody {
  project_id?: string;
  query: string;
  top_k?: number;
  api_key?: string;
  gateway_url?: string;
}

export interface GatewayTestSearchResponse {
  ok: boolean;
  status: number;
  target_url: string;
  latency_ms: number;
  trace_id: string | null;
  headers: {
    "x-searchlab-trace-id": string | null;
    "content-type": string | null;
  };
  summary: {
    took_ms: number;
    total: number;
    items_count: number;
    ruleset_version: string | null;
    experiment_id: string | null;
    variant_key: string | null;
    ai_answer_eligible: boolean;
    has_ai_answer_ticket: boolean;
  };
  body: unknown;
}

export interface LlmProvider {
  id: string;
  name: string;
  kind: "openai_compatible" | "workers_ai";
  base_url: string | null;
  model: string;
  is_default: boolean;
  has_api_key: boolean;
  created_at: string;
}

export interface LlmProviderTestResult {
  ok: boolean;
  latency_ms: number;
  model: string;
  error?: string;
  status?: number;
}

export interface OutboundWebhook {
  id: string;
  name: string;
  url: string;
  events: string[];
  enabled: boolean;
  has_secret: boolean;
  created_at: string;
}

export interface AuditLog {
  id: string;
  tenant_id: string;
  actor_id: string | null;
  actor_type: string;
  action: string;
  resource_type: string;
  resource_id: string | null;
  detail: unknown;
  created_at: string;
}

export type ChangeRequestStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "expired"
  | "applied"
  | "failed";
export type ChangeRequestRiskLevel = "low" | "medium" | "high";
export type ChangeRequestProposerType = "user" | "ai" | "automation";

export interface ChangeRequest {
  id: string;
  tenant_id: string;
  project_id: string | null;
  kind: string;
  risk_level: ChangeRequestRiskLevel;
  title: string;
  summary: string | null;
  diff: unknown;
  payload: Record<string, unknown>;
  proposer_type: ChangeRequestProposerType;
  proposer_id: string | null;
  status: ChangeRequestStatus;
  expires_at: string | null;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  applied_by: string | null;
  applied_at: string | null;
  apply_result: unknown;
  apply_error: string | null;
  idempotency_key: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateChangeRequestBody {
  project_id?: string | null;
  kind: string;
  risk_level?: ChangeRequestRiskLevel;
  title: string;
  summary?: string | null;
  diff?: unknown;
  payload: Record<string, unknown>;
  expires_at?: string | null;
  idempotency_key?: string | null;
}

/* ------------------------------------------------------------------ */
/* Eval                                                                */
/* ------------------------------------------------------------------ */

export interface SymptomTagDefinition {
  key: string;
  label: string;
}

export interface SymptomTagsConfig {
  enabled: boolean;
  require_below_grade: number;
  tags: SymptomTagDefinition[];
}

export interface EvalQcConfig {
  kappa_threshold: number;
  require_exam: boolean;
  exam_size: number;
  exam_pass_score: number;
  golden_mix_ratio: number;
  breaker_consecutive_wrong: number;
  breaker_window_size: number;
  breaker_min_accuracy: number;
  breaker_action: "alert" | "suspend";
}

export interface EvalLockedPrompt {
  calibration_run_id: string;
  llm_config_id: string | null;
  model: string;
  prompt_version: string;
  prompt_sha256: string;
  kappa: number;
  kappa_threshold: number;
  locked_at: string;
}

export interface EvalProject {
  id: string;
  tenant_id: string;
  name: string;
  grading_levels: number;
  fingerprint_fields: string[];
  qc_ratio: number;
  qc_config: EvalQcConfig;
  symptom_tags_config: SymptomTagsConfig;
  scoring_guidelines?: string;
  llm_prompt?: string;
  prompt_version?: string;
  locked_prompt?: EvalLockedPrompt | null;
  created_at: string;
  updated_at: string;
}

export interface EvalComparisonPipelineTarget {
  profile: string;
  version: string;
  profile_id?: string;
}

export type EvalComparisonTarget =
  | {
      type: "ruleset";
      ruleset_id?: string;
      ruleset_version: string;
    }
  | ({
      type: "pipeline";
    } & EvalComparisonPipelineTarget)
  | {
      type: "combined";
      ruleset_id?: string;
      ruleset_version: string;
      pipeline: EvalComparisonPipelineTarget;
    };

export interface EvalRoundComparison {
  target: EvalComparisonTarget;
  baseline_round_id?: string;
  candidate_round_id?: string;
  env?: "primary" | "staging";
  top_k?: number;
  role?: "candidate" | "baseline";
  failed_queries?: Array<{ query: string; error: string }>;
}

export interface EvalRound {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  status: "draft" | "rating" | "arbitrating" | "done" | "collecting";
  mode: string;
  eval_target?: "search" | "ai_answer" | string;
  config: string;
  query_count?: number;
  item_count?: number;
  judged_count?: number;
  is_gate_round?: boolean;
  query_set_id?: string | null;
  query_set_name?: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface EvalQuery {
  id: string;
  tenant_id: string;
  project_id: string;
  text: string;
  query_hash: string;
  category: string | null;
  query_type?: string | null;
  daily_pv: number | null;
  created_at: string;
}

export interface EvalQueryLibraryItem {
  id: string;
  tenant_id?: string;
  project_id: string;
  text: string;
  query_hash: string;
  category: string | null;
  query_type: string | null;
  daily_pv: number | null;
  created_at: string;
}

export type SamplingMethod = "random" | "stratified" | "pps";

export interface SamplingFilters {
  category?: string | string[];
  query_type?: string | string[];
  q?: string;
  min_pv?: number;
  max_pv?: number;
}

export interface ManualStratumBoundary {
  key: string;
  min_freq: number;
}

export interface SamplingSpec {
  method: SamplingMethod;
  size?: number;
  seed?: number;
  filters?: SamplingFilters;
  strata?: {
    mode: "auto_quantile" | "manual";
    boundaries?: ManualStratumBoundary[];
    quota?: Record<string, number>;
  };
}

export interface SampledQueryItem {
  query_id: string;
  query: string;
  category: string | null;
  daily_pv: number | null;
  stratum: string | null;
  inclusion_prob: number;
}

export interface SamplingStats {
  frameSize: number;
  excludedNullFrequency: number;
  strata: Array<{ key: string; population: number; quota: number }>;
  boundaries?: ManualStratumBoundary[];
}

export interface SamplingPreviewResult {
  stats: SamplingStats;
  estimated_size: number;
  preview_items: SampledQueryItem[];
  spec: SamplingSpec & { seed: number };
}

export interface EvalItem {
  id: string;
  tenant_id: string;
  round_id: string;
  query_id: string;
  item_id: string;
  title: string;
  category: string | null;
  image_url: string | null;
  price: string | null;
  attrs: string | null;
  rank: number;
  fingerprint: string;
  created_at: string;
}

export interface EvalRuleHit {
  rule_id: string;
  type: string;
  match_mode?: string;
  match_pattern?: string;
  priority?: number;
  scope?: "query" | "item";
  payload?: Record<string, unknown> | null;
  ruleset_id?: string | null;
  ruleset_version?: string | null;
  ruleset_name?: string | null;
}

export interface EvalExecutionSnapshot {
  source_mode: "connector" | "manual";
  connector_id?: string | null;
  connector_name?: string | null;
  env?: "primary" | "staging";
  top_k?: number;
  eval_mode: "single_target" | "compare_baseline" | "manual";
  query_set_id?: string | null;
  query_set_name?: string | null;
  pipeline?: {
    profile_id?: string | null;
    profile: string;
    name?: string | null;
    version: string;
    source: "override" | "live_active" | "system_preset";
  } | null;
  ruleset?: {
    ruleset_id?: string | null;
    name?: string | null;
    version: string;
    source: "override" | "live_active";
  } | null;
}

export interface EvalQueryTrace {
  query_id: string;
  query: string;
  effective_query: string;
  expanded_queries: string[];
  matched_rules: EvalRuleHit[];
}

export interface EvalMatchedRuleSummary {
  rule_id: string;
  type: string;
  match_mode?: string;
  match_pattern?: string;
  ruleset_id?: string | null;
  ruleset_version?: string | null;
  ruleset_name?: string | null;
  query_count: number;
  item_count: number;
  payload?: Record<string, unknown> | null;
}

export interface EvalRoundDetail {
  round: EvalRound;
  eval_mode?: "query" | "persona";
  personas?: EvalPersonaDto[];
  personalization_metrics?: PersonalizationMetricsDto;
  queries: Array<EvalQuery & { items: EvalItem[] }>;
  judgments?: EvalJudgment[];
  comparison?: EvalRoundComparison | null;
  execution_snapshot?: EvalExecutionSnapshot | null;
  query_traces?: Record<string, EvalQueryTrace>;
  matched_rules_summary?: EvalMatchedRuleSummary[];
  ai_answer_summary?: {
    round_id: string;
    name: string;
    status: string;
    eval_target: string;
    summary: {
      item_count: number;
      avg_faithfulness: number;
      avg_citation_accuracy: number;
      avg_relevance_completeness: number;
      avg_trigger_appropriateness: number;
      avg_safety_tone: number;
      avg_overall_score: number;
      severe_hallucination_count: number;
      trigger_precision: number | null;
      trigger_recall: number | null;
      p95_ttft_ms: number;
      avg_cost_usd: number;
    };
    items: Array<{
      id: string;
      query_id: string;
      query: string;
      prompt_version: string | null;
      triggered: boolean;
      trigger_expected: boolean | null;
      trigger_reason: string | null;
      abstained: boolean;
      answer_text: string;
      citations: Array<{ index: number; source_type: string; source_id: string; title: string; snippet: string }>;
      context_sources: string[];
      ttft_ms: number;
      total_ms: number;
      token_count: number;
      estimated_cost_usd: number;
      score: {
        source: string;
        faithfulness: number;
        citation_accuracy: number;
        relevance_completeness: number;
        trigger_appropriateness: number;
        safety_tone: number;
        severe_hallucination: boolean;
        overall_score: number;
        rationale: string | null;
      } | null;
    }>;
  } | null;
}

export interface EvalJudgment {
  id: string;
  tenant_id: string;
  round_id: string;
  query_id: string;
  item_row_id: string;
  source: "human" | "arbitration" | "llm" | "reused" | "resample";
  grade: number;
  personalization_fit?: number | null;
  reason: string | null;
  confidence: number | null;
  symptom_tags: string[];
  annotator_id: string | null;
  llm_config_id: string | null;
  created_at: string;
}

export interface EvalLowScoreTopItem {
  rank: number;
  product_id: string;
  item_id: string;
  title: string;
  grade: number | null;
  symptom_tags: string[];
}

export interface EvalLowScoreQuery {
  query_id: string;
  query: string;
  query_hash: string;
  avg_score: number;
  zero_result: boolean;
  error_tags: string[];
  symptom_tags: string[];
  reasons: string[];
  daily_pv: number | null;
  category: string | null;
  top_k_items: EvalLowScoreTopItem[];
}

export interface EvalLowScoreResult {
  total: number;
  queries: EvalLowScoreQuery[];
  next_cursor: string | null;
}

export interface EvalPreannotateResult {
  round_id: string;
  annotated: number;
  source: "llm" | "fallback";
  llm_config_id: string | null;
  model: string;
  total: number;
  llm_annotated: number;
  judged: number;
  remaining: number;
  progress: number;
  prompt_version?: string;
  prompt_source?: "locked" | "config";
  prompt_sha256?: string;
  baseline_round_id?: string;
  baseline_annotated?: number;
}

export interface EvalAiInsights {
  round_id: string;
  summary: string;
  degradation_patterns: string[];
  recommended_actions: string[];
  source: "llm" | "heuristic";
  low_score_count: number;
  metrics: EvalGateMetrics | null;
  model: string;
}

export interface EvalPushToCasesResult {
  pushed: number;
  cluster_ids: string[];
}

export interface WorkbenchSummary {
  project_id: string;
  pending_tasks: number;
  pending_arbitrations: number;
  total_pending: number;
  can_arbitrate?: boolean;
}

export const TELEMETRY_QUERY_SET_PRESETS = [
  "top_pv",
  "zero_result",
  "low_ctr",
] as const;
export type TelemetryQuerySetPreset =
  (typeof TELEMETRY_QUERY_SET_PRESETS)[number];

export interface TelemetryQuerySetRequest {
  from: string;
  to: string;
  granularity?: "hour" | "day";
  env?: string;
  source?: string;
  preset: TelemetryQuerySetPreset;
  limit?: number;
  min_pv?: number;
  min_zero_result_rate?: number;
  max_ctr?: number;
  cluster_id?: string;
}

export interface TelemetryQuerySetCreateBody extends TelemetryQuerySetRequest {
  name: string;
  description?: string;
  kind?: QuerySetKind;
  slug?: string;
}

export interface TelemetryQuerySetCandidate {
  query: string;
  query_hash: string;
  category: string | null;
  daily_pv: number;
  window_pv: number;
  zero_result_count: number;
  zero_result_rate: number;
  clicks: number;
  conversions: number;
  ctr: number;
  cvr: number;
  known: true;
  source: string;
  provenance: { sources: string[]; updated_at: string | null };
}

export interface TelemetryQuerySetPreview {
  project_id: string;
  window: {
    from: string;
    to: string;
    granularity: "hour" | "day";
    env: string;
    source: string | null;
    days: number;
  };
  filter: {
    preset: TelemetryQuerySetPreset;
    limit: number;
    min_pv: number;
    min_zero_result_rate: number | null;
    max_ctr: number | null;
    cluster_id: string | null;
  };
  known: boolean;
  items: TelemetryQuerySetCandidate[];
  total_known: number;
  unknown_count: number;
  provenance: { sources: string[]; updated_at: string | null };
  cluster: { cluster_id: string; title: string } | null;
  generated_at: string;
}

export interface TelemetryQuerySetCreateResult extends QuerySetDetailResponse {
  summary: TelemetryQuerySetPreview;
}

export type GateMode = "fast_llm" | "hybrid_async" | "ai_answer_5dim";
export type GateStatus = "queued" | "running" | "completed" | "failed";
export type GateVerdict = "pass" | "passed" | "fail" | "failed" | "inconclusive";

export interface EvalGateMetrics {
  k: 10;
  baseline_ndcg: number | null;
  candidate_ndcg: number | null;
  ndcg_delta: number | null;
  zero_result_rate_delta: number;
  target_improved_ratio: number | null;
  regressed_query_count: number;
}

export interface EvalGateRegressedQuery {
  query_id: string;
  query: string;
  role: "target" | "guardrail";
  base_score: number;
  target_score: number;
  delta: number;
}

export interface EvalGateRun {
  id: string;
  gate_run_id: string;
  tenant_id: string;
  project_id: string;
  idempotency_key: string;
  request_fingerprint: string;
  mode: GateMode;
  status: GateStatus;
  verdict: GateVerdict | null;
  source_ref: Record<string, unknown>;
  baseline_round_id: string | null;
  candidate_round_id: string | null;
  thresholds: Record<string, unknown>;
  metrics: EvalGateMetrics | null;
  failed_checks: string[];
  regressed_queries: EvalGateRegressedQuery[];
  callback_url: string | null;
  error_code: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

/* ------------------------------------------------------------------ */
/* Cases                                                               */
/* ------------------------------------------------------------------ */

export interface CaseCluster {
  cluster_id: string;
  project_id?: string;
  title: string;
  status: "open" | "attributed" | "fixing" | "verified" | "closed";
  signal_bucket:
    | "zero_result"
    | "low_relevance"
    | "low_ctr"
    | "feedback"
    | "mixed"
    | "policy_risk";
  root_cause_category:
    | "tokenization"
    | "synonym"
    | "recall"
    | "ranking"
    | "data"
    | "frontend"
    | "other"
    | null;
  root_cause_summary: string | null;
  confidence: number | null;
  recommendation: string | null;
  affected_pv: number;
  case_count: number;
  representative_queries: Array<{
    case_id: string;
    query: string;
    query_hash: string;
    affected_pv: number;
    symptom_tags: string[];
  }>;
  linked_ruleset_version: string | null;
  linked_experiment_id: string | null;
  assignee_id: string | null;
  severity: "low" | "medium" | "high" | "critical";
  severity_source?: "derived" | "human" | string;
  attributions?: CaseAttribution[];
  created_at: string;
  updated_at: string;
}

export interface CaseItem {
  id: string;
  query: string;
  query_hash: string;
  title: string | null;
  description: string | null;
  source:
    | "manual"
    | "queryjudge"
    | "online_signal"
    | "feedback"
    | "gateway_zero_result"
    | "csv_import";
  status: "new" | "triaged" | "attributed" | "fixing" | "verified" | "closed" | "reopened";
  severity: "low" | "medium" | "high" | "critical";
  signal_type: "zero_result" | "low_relevance" | "low_ctr" | "feedback" | "other";
  affected_pv: number;
  occurrence_count: number;
  recurrence_count: number;
  symptom_tags: string[];
  reasons: string[];
  snapshot_items: unknown[];
  metadata: Record<string, unknown> | null;
  batch_id: string | null;
  cluster_id: string | null;
  source_round_id: string | null;
  experiment_id: string | null;
  variant_key: string | null;
  linked_ruleset_version: string | null;
  linked_experiment_id: string | null;
  created_at: string;
  updated_at: string;  user_context_snapshot?: Record<string, unknown> | null;
  personalization_trace?: Array<Record<string, unknown>> | null;

}

export interface CaseAttribution {
  id: string;
  cluster_id: string | null;
  case_id: string | null;
  category: CaseCluster["root_cause_category"];
  hypothesis: string;
  confidence: number | null;
  evidence: unknown;
  status: "proposed" | "confirmed" | "rejected";
  proposed_by: "human" | "agent" | "rule";
  created_at: string;
}

export interface CaseHistoryEvent {
  id: string;
  actor_type: string;
  actor_id: string | null;
  kind: string;
  from_status: string | null;
  to_status: string | null;
  payload: unknown;
  created_at: string;
}

export interface CaseIngestResult {
  ingested: number;
  deduplicated: number;
  cluster_ids: string[];
  batch_id: string;
  reopened?: number;
  duplicate?: boolean;
}

export interface CaseImportResult {
  dry_run: boolean;
  total: number;
  valid: number;
  invalid: number;
  created: number;
  deduplicated: number;
  reopened?: number;
  issues: Array<{ line?: number; row?: number; field?: string; message: string }>;
  cluster_ids: string[];
  batch_id: string;
  preview?: Record<string, unknown>[];
  duplicate?: boolean;
}

export interface CaseOrganizeCluster {
  cluster_id: string;
  title: string;
  case_ids: string[];
  created: boolean;
}

export interface CaseOrganizeResult {
  applied: boolean;
  source: "ai" | "deterministic" | "none";
  fallback: boolean;
  llm_error?: string;
  clusters: CaseOrganizeCluster[];
}

export interface CaseEvalImportQueryInput {
  query: string;
  query_hash?: string;
  avg_score?: number;
  zero_result?: boolean;
  signal_type?: CaseItem["signal_type"];
  severity?: CaseItem["severity"];
  symptom_tags?: string[];
  reasons?: string[];
  daily_pv?: number | null;
  top_k_items?: Array<Record<string, unknown>>;
  snapshot_items?: Array<Record<string, unknown>>;
  title?: string;
  description?: string;
}

export interface CaseEvalImportBody {
  project_id?: string;
  round_id: string;
  queries: CaseEvalImportQueryInput[];
  organize?: boolean;
}

export interface CaseEvalImportResult {
  ingest: CaseIngestResult;
  organization: CaseOrganizeResult;
}

export interface CaseAutoDiagnosisMetrics {
  known: boolean;
  pv: number | null;
  clicks: number | null;
  conversions: number | null;
  ctr: number | null;
  cvr: number | null;
  zero_result_rate: number | null;
  sources: string[];
  window: {
    from: string;
    to: string;
    granularity: "day" | "hour";
  } | null;
  updated_at: string | null;
  reason?: string;
}

export interface CaseAutoDiagnosisAnalysis {
  title: string;
  description: string;
  signal_type: CaseItem["signal_type"];
  severity: CaseItem["severity"];
  symptom_tags: string[];
  reasons: string[];
  source: "llm" | "heuristic";
  fallback: boolean;
  llm_error?: string;
}

export interface CaseAutoDiagnoseResult {
  case: CaseItem;
  analysis: CaseAutoDiagnosisAnalysis;
  evidence: {
    query: string;
    query_hash: string;
    env: string;
    snapshot_items: Array<Record<string, unknown>>;
    result_count: number;
    effective_query?: string;
    expanded_queries?: string[];
    matched_rules?: Array<Record<string, unknown>>;
    connector?: { name?: string; type?: string } | null;
    ruleset_version?: string | null;
    metrics: CaseAutoDiagnosisMetrics;
  };
  ingest: CaseIngestResult;
}

export type CasesOverviewSeverity = "low" | "medium" | "high" | "critical";

export interface CasesOverviewWindow {
  from: string;
  to: string;
  days: number;
  granularity: "day";
}

export interface CasesOverviewKpis {
  active_clusters: number;
  total_clusters: number;
  active_badcases: number;
  total_badcases: number;
  clustered_badcases: number;
  average_cases_per_cluster: number;
  active_pv: number;
  resolved_clusters: number;
  resolution_rate: number;
  live_metrics_clusters: number;
  live_metrics_coverage: number;
}

export interface CasesOverviewTypeDistribution {
  signal_bucket: CaseCluster["signal_bucket"];
  cluster_count: number;
  cluster_share: number;
  badcase_count: number;
  pv: number;
  pv_share: number;
  severity: CasesOverviewSeverity;
}

export interface CasesOverviewStatusProgress {
  status: CaseCluster["status"];
  cluster_count: number;
  share: number;
  pv: number;
  pv_share: number;
}

export interface CasesOverviewClusterMetrics {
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

export interface CasesOverviewTopCluster {
  cluster_id: string;
  title: string;
  status: CaseCluster["status"];
  signal_bucket: CaseCluster["signal_bucket"];
  root_cause_category: CaseCluster["root_cause_category"];
  root_cause_summary: string | null;
  case_count: number;
  stored_affected_pv: number;
  pv: number;
  pv_source: "live" | "stored";
  pv_share: number;
  severity: CasesOverviewSeverity;
  representative_queries: Array<{
    case_id: string;
    query: string;
    query_hash: string;
    affected_pv: number;
  }>;
  metrics: CasesOverviewClusterMetrics;
  linked_ruleset_version: string | null;
  linked_experiment_id: string | null;
  updated_at: string;
}

export interface CasesOverviewResult {
  project_id: string;
  generated_at: string;
  window: CasesOverviewWindow;
  kpis: CasesOverviewKpis;
  type_distribution: CasesOverviewTypeDistribution[];
  status_progress: CasesOverviewStatusProgress[];
  top_clusters: CasesOverviewTopCluster[];
}

export interface CaseListPage {
  items: CaseItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface ClusterQueueCounts {
  all: number;
  pending_attribution: number;
  merge_suggestion: number;
  handoff_sent: number;
  to_verify: number;
}

export interface ClusterListPage {
  items: CaseCluster[];
  total: number;
  limit: number;
  offset: number;
  queue_counts: ClusterQueueCounts;
}

export interface CaseBatchAssignResult {
  batch_id: string;
  target_cluster_id: string;
  updated: number;
  skipped: number;
  case_ids: string[];
  affected_cluster_ids: string[];
}

export interface CaseBatchCloseResult {
  batch_id: string;
  mode: "close" | "ignore";
  updated: number;
  skipped: number;
  case_ids: string[];
}

export interface CaseBatchEvalResult {
  batch_id: string;
  round_id: string;
  query_count: number;
  updated: number;
  case_ids: string[];
}

export interface TelemetryScanThresholds {
  zero_result_rate?: number;
  low_ctr_ratio?: number;
  high_rewrite_rate?: number;
}

export interface TelemetryScanRequest {
  project_id?: string;
  days?: number;
  env?: "primary" | "staging";
  thresholds?: TelemetryScanThresholds;
  min_pv?: number;
  limit?: number;
  dry_run?: boolean;
  idempotency_key?: string;
}

export interface TelemetryAnomalyFlag {
  code: "zero_result_rate" | "low_ctr_ratio" | "high_rewrite_rate";
  value: number;
  threshold: number;
}

export interface TelemetryScanCandidate {
  query: string;
  query_hash: string;
  signal_type: CaseItem["signal_type"];
  severity: CaseItem["severity"];
  affected_pv: number;
  pv: number;
  clicks: number;
  conversions: number;
  zero_result_count: number;
  ctr: number;
  zero_result_rate: number;
  rewrite_count: number | null;
  rewrite_rate: number | null;
  sources: string[];
  updated_at: string | null;
  anomaly_flags: TelemetryAnomalyFlag[];
  reasons: string[];
  title: string;
  description: string;
  duplicate?: boolean;
}

export interface TelemetryScanResult {
  project_id: string;
  generated_at: string;
  window: { from: string; to: string; days: number; granularity: "day"; env?: string };
  thresholds: Required<TelemetryScanThresholds>;
  baseline_ctr: number;
  scan_key: string;
  scan: {
    scanned: number;
    known: number;
    unknown: number;
    skipped_no_query: number;
    eligible: number;
    skipped_duplicates: number;
    reason?: string;
  };
  candidates: TelemetryScanCandidate[];
  ingested: number;
  deduplicated: number;
  reopened?: number;
  skipped_duplicates: number;
  skipped_unknown: number;
  cluster_ids: string[];
  batch_id: string;
  dry_run: boolean;
}

export interface MergeSuggestionCard {
  suggestion_id: string;
  status: "pending";
  similarity: number | null;
  reason_code: string | null;
  reason: string | null;
  target_cluster_id: string;
  created_at: string;
  a: CaseCluster;
  b: CaseCluster;
}

export interface MergeSuggestionPage {
  items: MergeSuggestionCard[];
  total: number;
}

export interface MergeSuggestionDecisionResult {
  suggestion_id: string;
  status: "accepted" | "ignored";
  merge?: {
    target: CaseCluster;
    moved_cases: number;
    source_cluster_ids: string[];
  };
}

export interface ConfirmAttributionBody {
  root_cause_category?: CaseCluster["root_cause_category"];
  severity?: CaseCluster["severity"];
  root_cause_summary?: string;
  recommendation?: string | null;
  assignee_id?: string | null;
  note?: string;
}

export interface ConfirmAttributionResult extends CaseCluster {
  attribution: CaseAttribution;
  changed_fields: string[];
  override: boolean;
}

export interface CaseSampleItem {
  item_id: string;
  title: string;
  rank: number | null;
  score: number | null;
  category: string | null;
  price: string | number | null;
  grade: number | null;
}

export interface ModelOptimizationBrief {
  track: "model";
  problem_pattern: string;
  root_cause_category: Exclude<CaseCluster["root_cause_category"], null>;
  root_cause_summary: string | null;
  recommendation: string | null;
  representative_queries: Array<{
    case_id: string;
    query: string;
    query_hash: string;
    affected_pv: number;
    symptom_tags: string[];
  }>;
  sample_pairs: Array<{
    case_id: string;
    query: string;
    query_hash: string;
    positive: CaseSampleItem[];
    negative: CaseSampleItem[];
    label_source: "grade" | "rank_score_heuristic";
  }>;
  feature_evidence: Array<{
    case_id: string;
    query: string;
    item_id: string;
    title: string;
    rank: number | null;
    score: number | null;
    category: string | null;
    price: string | number | null;
    sample_kind: "positive" | "negative" | "unlabeled";
  }>;
  expected_pv: number;
  sample_count: number;
  query_count: number;
}

export interface DataEngineeringBrief {
  track: "data_engineering";
  problem_pattern: string;
  root_cause_category: Exclude<CaseCluster["root_cause_category"], null>;
  root_cause_summary: string | null;
  recommendation: string | null;
  abnormal_items: Array<{
    case_id: string;
    query: string;
    item_id: string;
    title: string;
    rank: number | null;
    score: number | null;
    category: string | null;
  }>;
  serp_snapshots: Array<{
    case_id: string;
    query: string;
    captured_at: string;
    snapshot_items: Array<Record<string, unknown>>;
  }>;
  repro_queries: Array<{
    case_id: string;
    query: string;
    query_hash: string;
    affected_pv: number;
    symptom_tags: string[];
  }>;
  expected_pv: number;
  query_count: number;
}

export type DispositionTrack =
  | "rules"
  | "model"
  | "data_engineering"
  | "ai_answer_trigger"
  | "ai_answer_prompt"
  | "ai_answer_model"
  | "pending";

export interface ActionTicket {
  id: string;
  tenant_id: string;
  project_id: string;
  cluster_id: string;
  kind: "model_optimization" | "data_engineering";
  title: string;
  status: "open" | "in_progress" | "resolved" | "closed";
  assignee_id: string | null;
  external_ref: string | null;
  brief: Record<string, unknown>;
  query_set_id: string | null;
  outbound_event_id: string | null;
  webhook_scheduled: number;
  created_by: string | null;
  created_by_type: string | null;
  created_at: string;
  updated_at: string;
}

export interface ClusterRoutingResult {
  cluster_id: string;
  project_id: string;
  status: string;
  root_cause_category: CaseCluster["root_cause_category"];
  severity: CaseCluster["severity"];
  severity_source: string;
  assignee_id: string | null;
  affected_pv: number;
  routing: { track: DispositionTrack; ready: boolean };
  rules: { handoff_available: boolean; sandbox_path: string; autopilot_path: string };
  model_brief: ModelOptimizationBrief | null;
  data_brief: DataEngineeringBrief | null;
  autopilot_brief?: {
    brief_id: string | null;
    run_id: string | null;
    track: string | null;
    title: string | null;
    summary: string | null;
    root_cause_category: string | null;
    affected_pv: number | null;
    problem_patterns: string[];
    recommended_actions: string[];
    source: string | null;
    created_at: string | null;
  } | null;
  mitigation: {
    available: boolean;
    handoff_available: boolean;
    sandbox_path: string;
    autopilot_path: string;
  };
  tickets: ActionTicket[];
}

export interface ActionTicketCreateResult {
  ticket: ActionTicket;
  routing: ClusterRoutingResult;
  query_set?: { query_set_id: string; name: string; item_count: number };
  webhook: { event_id?: string; scheduled: number };
}

export interface ClusterQuerySetResult {
  query_set_id: string;
  name: string;
  item_count: number;
}

export interface ClusterExportResult {
  filename: string;
  format: string;
  content: string;
  row_count?: number;
}

export interface ClusterSerpSample {
  type?: string;
  query: string;
  query_hash: string;
  env: string;
  sampled_at: string;
  result_count: number;
  effective_query?: string;
  expanded_queries?: string[];
  matched_rules?: Array<Record<string, unknown>>;
  connector?: { name?: string; type?: string } | null;
  ruleset_version?: string | null;
  warnings?: unknown[];
  snapshot_items: Array<Record<string, unknown>>;
}

export interface ClusterVerificationMetrics {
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
  reason?: string;
}

export interface ClusterVerificationTrendDay {
  date: string;
  known: boolean;
  pv: number | null;
  clicks: number | null;
  conversions: number | null;
  zero_result_count: number | null;
  ctr: number | null;
  cvr: number | null;
  zero_result_rate: number | null;
  sources: string[];
  updated_at: string | null;
}

export interface ClusterVerificationSummary {
  cluster_id: string;
  project_id: string;
  status: string;
  root_cause_category: CaseCluster["root_cause_category"];
  severity: CaseCluster["severity"];
  assignee_id: string | null;
  stored_affected_pv: number;
  linked: {
    ruleset_version: string | null;
    experiment_id: string | null;
    links?: {
      ruleset_name?: string;
      ruleset_slug?: string;
      ruleset_status?: string;
      experiment_name?: string;
      experiment_status?: string;
    };
  };
  window: { from: string; to: string; days: number; granularity: "day"; env?: string };
  metrics: ClusterVerificationMetrics;
  trend: ClusterVerificationTrendDay[];
  latest_serp_sample: ClusterSerpSample | null;
}

export interface ConfirmClosureResult {
  cluster: CaseCluster;
  verification: ClusterVerificationSummary;
  already_closed: boolean;
}

/* ------------------------------------------------------------------ */
/* Rules                                                               */
/* ------------------------------------------------------------------ */

export type RuleType =
  | "rewrite"
  | "synonym"
  | "fallback"
  | "boost"
  | "bury"
  | "pin"
  | "block";

export interface ReferencingPipelineRef {
  profile_id: string;
  slug: string;
  name: string;
  active_version: string | null;
  priority_order: number;
}

export type RulesetKind = "main" | "overlay";
export type RulesetLifecycleStatus = "active" | "absorbed" | "archived";
export type RulePatchOp = "add" | "override" | "disable";
export type MergeBatchActionType = "absorb" | "revert_batch" | "split_edit";

export interface RuleSet {
  id: string;
  project_id?: string;
  slug: string;
  name: string;
  kind?: RulesetKind;
  lifecycle_status?: RulesetLifecycleStatus;
  base_main_version?: string | null;
  absorbed_into_version?: string | null;
  absorbed_batch_id?: string | null;
  absorbed_at?: string | null;
  is_ephemeral?: boolean;
  expires_at?: string | null;
  active_ruleset_version: string | null;
  next_seq: number;
  rule_count?: number;
  referencing_pipelines?: ReferencingPipelineRef[];
  created_at: string;
  updated_at: string;
}

export interface RuleItem {
  id: string;
  ruleset_id: string;
  type: RuleType;
  match: { mode: string; pattern: string };
  priority: number;
  payload: Record<string, unknown>;
  group_name?: string | null;
  conditions?: Record<string, string[]>;
  starts_at: string | null;
  expires_at: string | null;
  enabled: boolean;
  op?: RulePatchOp;
  target_main_rule_id?: string | null;
  source_batch_id?: string | null;
  source_overlay_ruleset_id?: string | null;
  source_cluster_id: string | null;
  source_case_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface RuleMergeRuleSnapshot {
  rule_id: string;
  type: RuleType;
  match_mode: string;
  match_pattern: string;
  priority: number;
  payload: Record<string, unknown>;
  group_name: string | null;
  conditions: Record<string, string[]>;
  starts_at: string | null;
  expires_at: string | null;
  enabled: boolean;
  source_cluster_id: string | null;
  source_case_id: string | null;
  source_batch_id: string | null;
  source_overlay_ruleset_id: string | null;
}

export interface RuleMergeDiffEntry {
  rule_id: string;
  op: RulePatchOp;
  before: RuleMergeRuleSnapshot | null;
  after: RuleMergeRuleSnapshot | null;
}

export interface RuleMergeDiffSummary {
  added: RuleMergeDiffEntry[];
  overridden: RuleMergeDiffEntry[];
  disabled: RuleMergeDiffEntry[];
}

export interface RuleMergeBatch {
  id: string;
  project_id: string;
  main_ruleset_id: string;
  target_main_version: string;
  base_main_version: string | null;
  source_overlay_ruleset_id: string | null;
  source_overlay_version: string | null;
  linked_experiment_id: string | null;
  action_type: MergeBatchActionType;
  diff_summary: RuleMergeDiffSummary;
  merged_by: string;
  approved_by: string | null;
  created_at: string;
}

export interface AbsorbPreviewResponse {
  overlay_ruleset_id: string;
  overlay_slug: string;
  overlay_name: string;
  overlay_version: string | null;
  main_ruleset_id: string;
  main_slug: string;
  current_main_version: string | null;
  base_main_version: string | null;
  drifted: boolean;
  drift_warnings: string[];
  diff_summary: RuleMergeDiffSummary;
  conflicts: {
    blocking: Array<Record<string, unknown>>;
    warnings: Array<Record<string, unknown>>;
    conflicts: Array<Record<string, unknown>>;
  };
  next_main_count: number;
}

export interface SubsequentBatchConflict {
  rule_id: string;
  op: RulePatchOp;
  reason: "modified_by_later_batch" | "deleted_by_later_batch" | "diverged_from_batch";
  batch_after: RuleMergeRuleSnapshot | null;
  current: RuleMergeRuleSnapshot | null;
  restore_before: RuleMergeRuleSnapshot | null;
}

export interface RevertBatchPreviewResponse {
  batch: RuleMergeBatch;
  subsequent_conflicts: SubsequentBatchConflict[];
  diff_summary: RuleMergeDiffSummary;
  conflicts: {
    blocking: Array<Record<string, unknown>>;
    warnings: Array<Record<string, unknown>>;
    conflicts: Array<Record<string, unknown>>;
  };
}

export interface RuleRelease {
  id: string;
  project_id?: string;
  ruleset_id: string;
  ruleset_slug: string;
  ruleset_version: string;
  seq: number;
  target: string;
  status:
    | "draft"
    | "pending_gate"
    | "pending_approval"
    | "published_experiment"
    | "active"
    | "superseded"
    | "rolled_back";
  compiled_payload: Record<string, unknown> | null;
  conflict_summary: {
    blocking: unknown[];
    warnings: unknown[];
    conflicts: unknown[];
  };
  preview_snapshot: unknown;
  gate_run_id: string | null;
  gate_mode: GateMode | null;
  gate_verdict: GateVerdict | null;
  gate_result: unknown;
  linked_experiment_id: string | null;
  merge_plan?: {
    action_type: MergeBatchActionType;
    source_overlay_ruleset_id?: string | null;
    source_overlay_version?: string | null;
    diff_summary?: RuleMergeDiffSummary;
  } | null;
  merge_batch_id?: string | null;
  approval_requested_by: string | null;
  approved_by: string | null;
  published_by: string | null;
  approval_status?: string | null;
  auto_admitted?: boolean;
  approval?: {
    id: string;
    status: string;
    requested_by: string;
    requested_at: string;
    approver_id: string | null;
    decided_at: string | null;
    comment: string | null;
  } | null;
  created_at: string;
  published_at: string | null;
  rolled_back_at: string | null;
}

export interface RuleBlocklistEntry {
  entry_id: string;
  dimension: string;
  value: string;
  match_mode: string;
  reason?: string;
  created_by?: string;
  created_at?: string;
}

export interface RuleBlocklistEntryDetail {
  id: string;
  scope: "org" | "project";
  project_id: string | null;
  dimension: "blocked_query" | "blocked_item" | "blocked_category" | "blocked_shop" | string;
  value: string;
  match_mode: "exact" | "contains" | string;
  reason: string;
  created_by: string;
  created_at: string;
}

export interface RuleBlocklistEntriesResponse {
  blocklist_version: string;
  compiled_at: string;
  entries: RuleBlocklistEntryDetail[];
}

export interface RuleBlocklistEnvelope {
  schema_version: string;
  blocklist_version: string;
  compiled_at: string;
  blocked_queries: Array<{ entry_id: string; mode: string; pattern: string }>;
  blocked_items: string[];
  blocked_categories: string[];
  blocked_shops: string[];
}

export interface SandboxStageTrace {
  stage_id: string;
  kind: string;
  status: "ok" | "failed_open" | "skipped" | string;
  duration_ms: number;
  input_count: number;
  output_count: number;
  parallel_group?: string;
  warning_code?: string;
  profile_status?: "hit" | "miss" | "timeout_fallback" | string;
  skipped_reason?: string;
  personalization_items?: ItemPersonalizationTrace[];
}

export interface SandboxResult extends Record<string, unknown> {
  pipeline_id?: string;
  pipeline_version?: string;
  stage_traces?: SandboxStageTrace[];
}

export interface AppliedRulesetInfo {
  ruleset_id: string;
  ruleset_slug: string;
  ruleset_version: string;
  binding_order: number;
}

export interface AppliedRuleInfo {
  rule_id: string;
  type: string;
  match: { mode: string; pattern: string };
  priority: number;
  group_name: string | null;
  ruleset_id?: string;
  ruleset_slug?: string;
  ruleset_version?: string;
  payload?: Record<string, unknown>;
}

export interface SerpRuleHit {
  rule_id: string;
  type: string;
  match_mode: string;
  match_pattern: string;
  priority: number;
  scope: "query" | "item" | "warning";
  payload?: Record<string, unknown>;
}

export interface SerpItemDiff {
  item_id: string;
  title: string;
  category: string;
  brand: string;
  shop_id: string;
  price: number;
  image_url: string;
  before_rank: number | null;
  after_rank: number | null;
  movement: "up" | "down" | "new" | "same" | "blocked";
  rank_delta: number | null;
  before_score: number | null;
  after_score: number | null;
  score_delta: number | null;
  sub_scores?: Record<string, number>;
  matched_rules: SerpRuleHit[];
}

export interface SerpQueryDiff {
  query: string;
  effective_query: string;
  expanded_queries: string[];
  items: SerpItemDiff[];
  blocked_items: SerpItemDiff[];
  matched_rules: SerpRuleHit[];
  conflicts: { blocking: unknown[]; warnings: unknown[]; conflicts: unknown[] };
  warnings: Array<Record<string, unknown>>;
  policy_blocked: boolean;
}

export type LogicalFieldType = "keyword" | "text" | "number" | "boolean" | "date" | "nested";

export interface FieldTransformConfig {
  scale?: number;
  split?: string;
  array_index?: number;
  value_map?: Record<string, string | number | boolean>;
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
  hint?: string;
  is_core?: boolean;
}

export interface ConnectorIntrospectResult {
  index: string;
  raw_fields: Array<{
    path: string;
    es_type: string;
    mapped_type: LogicalFieldType;
    query_field?: string;
    nested_path?: string;
    has_keyword_subfield?: boolean;
    sample_values: unknown[];
  }>;
  sample_docs: Record<string, unknown>[];
  recommended_schema: ConnectorFieldMapping[];
  warnings: string[];
}

export interface ConnectorDryRunResult {
  dsl: Record<string, unknown>;
  raw_hits: Array<{ _id?: string; _score?: number; _source: Record<string, unknown> }>;
  mapped_items: Array<{
    item_id: string;
    title?: string;
    score?: number;
    rank?: number;
    category?: string | null;
    brand?: string | null;
    shop_id?: string | null;
    price?: number | null;
    image_url?: string | null;
    attributes?: Record<string, unknown>;
  }>;
  total: number;
  took_ms: number;
  warnings: Array<{ code: string; message: string }>;
  pushed_down_rule_ids: string[];
}

export interface ProjectConnectorSchemaResult {
  connector_id: string | null;
  connector_type: string | null;
  schema: ConnectorFieldMapping[];
  filterable_fields: ConnectorFieldMapping[];
  feature_eligible_fields: ConnectorFieldMapping[];
}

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
  extracted_filters?: Array<{
    field: string;
    op: "eq" | "in" | "range" | "exists";
    values?: Array<string | number | boolean>;
    gte?: number | string;
    lte?: number | string;
  }>;
  extracted_sort?: { field: string; order: "asc" | "desc" } | null;
}

export interface SandboxPreviewResult {
  ruleset: Record<string, unknown>;
  blocklist: RuleBlocklistEnvelope;
  conflicts: { blocking: unknown[]; warnings: unknown[]; conflicts: unknown[] };
  result: SandboxResult;
  before_items?: Array<Record<string, unknown>>;
  serp_diff?: SerpQueryDiff;
  applied_rulesets?: AppliedRulesetInfo[];
  applied_rule_ids?: string[];
  applied_rules?: AppliedRuleInfo[];
  parsed_query?: ParsedQuery | null;
  es_dsl_preview?: Record<string, unknown> | null;
  connector?: { id: string; name: string; type: string };
}

export interface SandboxRuntimeWarning {
  code: string;
  rule_id?: string;
  item_id?: string;
  detail?: Record<string, unknown>;
}

export interface SandboxDiffItem {
  item_id: string;
  title: string;
  before_title?: string;
  after_title?: string;
  category: string;
  brand: string;
  price: number;
  before_rank: number | null;
  after_rank: number | null;
  rank_delta: number | null;
  before_score: number | null;
  after_score: number | null;
  score_delta: number | null;
  movement: "up" | "down" | "new" | "blocked" | "dropped" | "same";
}

export interface SandboxQueryCounts {
  up: number;
  down: number;
  new: number;
  dropped: number;
  blocked: number;
}

export interface SandboxBatchQueryDiff {
  index: number;
  query: string;
  effective_query: string;
  expanded_queries: string[];
  outcome: "improved" | "unchanged" | "regressed";
  has_conflict: boolean;
  conflict_codes: string[];
  counts: SandboxQueryCounts;
  coverage: {
    rewritten: boolean;
    expanded: boolean;
    applied_rules_count: number;
  };
  applied_rules: AppliedRuleInfo[];
  items: SandboxDiffItem[];
  blocked_item_ids: string[];
  warnings: SandboxRuntimeWarning[];
}

export interface SandboxBatchSummary {
  total: number;
  improved: number;
  unchanged: number;
  regressed: number;
  conflict_queries: number;
  coverage: {
    changed_queries: number;
    rewritten_queries: number;
    matched_queries: number;
    expanded_queries: number;
  };
  totals: SandboxQueryCounts;
}

export interface SandboxBatchPreviewResult {
  source: {
    type: "cluster" | "query_set";
    id: string;
    project_id: string;
    title?: string;
    name?: string;
    slug?: string;
    version?: number;
    query_count: number;
    requested_limit: number;
  };
  pipeline: { pipeline_id: string; pipeline_version: string };
  applied_rulesets: AppliedRulesetInfo[];
  conflicts: { blocking: unknown[]; warnings: unknown[]; conflicts: unknown[] };
  summary: SandboxBatchSummary;
  queries: SandboxBatchQueryDiff[];
  generated_at: string;
  connector?: { id: string; name: string; type: string };
}

export interface SandboxReleaseBody {
  project_id?: string;
  ruleset_id: string;
  cluster_id?: string;
  query_set_id?: string;
  queries?: string[];
  target?: "trafficlab" | "production";
  env?: "primary" | "staging";
  top_k?: number;
  gate?: { mode?: "fast_llm" | "hybrid_async"; baseline_round_id?: string };
  pipeline_profile_id?: string;
  pipeline_version?: string;
  pipeline_mode?: "draft" | "active";
  idempotency_key?: string;
}

export interface SandboxReleaseResult {
  release: RuleRelease;
  reused_release: boolean;
  gate_already_requested: boolean;
  source: {
    cluster_id?: string;
    query_set_id?: string;
    query_count: number;
    kind: "explicit" | "cluster" | "query_set" | "rule_patterns";
  };
  event_id?: string;
}

export interface PipelineTunableSpec {
  type: "number" | "boolean" | "string";
  default: number | boolean | string;
  min?: number;
  max?: number;
  enum?: string[];
}

export type PipelineStageKind =
  | "recall"
  | "fusion"
  | "rank"
  | "rerank"
  | "ad_mix"
  | "rule_hook";

export interface PipelineStageDefinition {
  stage_id: string;
  kind: PipelineStageKind;
  provider?: string;
  hook?: string;
  parallel_group?: string;
  max_candidates?: number;
  timeout_ms?: number;
  failure_policy?: "required" | "fail_open";
  tunables?: Record<string, PipelineTunableSpec>;
  config?: Record<string, unknown>;
}

export interface PipelineDefinition {
  schema_version: "1.0";
  pipeline_id: string;
  pipeline_version: string;
  stages: PipelineStageDefinition[];
  budget?: { max_candidates?: number; timeout_ms?: number };
  ruleset_bindings?: string[];
}

export interface PipelineTemplate {
  id: string;
  name: string;
  description: string;
  readonly: true;
  definition: PipelineDefinition;
}

export interface RegisteredRankingEndpointSummary {
  slug: string;
  name: string;
  stage_kind: "rank" | "rerank";
  provider_mode: string;
  status: string;
  last_health_status: string | null;
  last_latency_ms: number | null;
}

export interface PipelineCatalogResponse {
  source: "builtin";
  default_profile: string;
  profiles: PipelineDefinition[];
  templates?: PipelineTemplate[];
  stage_kinds: string[];
  hooks: Array<{ hook: string; rule_types: RuleType[] }>;
  rule_hook_for_type: Record<RuleType, string>;
  provider_slots: Array<{ kind: string; builtin: string[]; external: string[] }>;
  registered_endpoints?: RegisteredRankingEndpointSummary[];
  config_source: "gateway_yaml";
}

export interface PipelineRulesetBinding {
  id: string;
  ruleset_id: string;
  ruleset_slug: string;
  ruleset_name: string;
  active_ruleset_version: string | null;
  rule_count: number;
  priority_order: number;
}

export interface PipelineProfile {
  id: string;
  project_id: string;
  slug: string;
  name: string;
  description: string | null;
  active_version: string | null;
  is_default?: boolean;
  draft_version: string;
  next_seq: number;
  draft: PipelineDefinition;
  ruleset_bindings?: PipelineRulesetBinding[];
  created_at: string;
  updated_at: string;
}

export interface EligiblePipelineOption {
  profile_id: string | null;
  slug: string;
  name: string;
  version: string;
  status: string;
  is_system_preset: boolean;
  is_default?: boolean;
  tunables_by_stage: Record<string, Record<string, unknown>>;
}

export interface EligibleRulesetOption {
  ruleset_id: string;
  ruleset_slug: string;
  ruleset_name: string;
  ruleset_version: string;
  status: string;
  kind?: RulesetKind;
  lifecycle_status?: RulesetLifecycleStatus;
  base_main_version?: string | null;
  is_ephemeral?: boolean;
  expires_at?: string | null;
}

export interface EligibleAiAnswerVersionOption {
  id: string;
  profile_id: string;
  profile_slug: string;
  version: string;
  status: string;
}

export interface EligibleOptionsResponse {
  default_pipeline?: {
    profile_id: string | null;
    slug: string;
    name: string;
    version: string;
    is_system_preset: boolean;
  };
  main_active_version?: string | null;
  pipelines: EligiblePipelineOption[];
  rulesets: EligibleRulesetOption[];
  ai_answer_versions?: EligibleAiAnswerVersionOption[];
}

export interface PipelineOverviewRuleSummary {
  rule_id: string;
  type: string;
  match_mode: string;
  match_pattern: string;
  priority: number;
  group_name: string | null;
  source?: "main" | "overlay";
  source_ruleset_version?: string | null;
}

export interface PipelineOverviewStageRules {
  ruleset_id?: string | null;
  ruleset_name?: string | null;
  ruleset_version: string;
  source?: "main" | "overlay";
  rules: PipelineOverviewRuleSummary[];
}

export interface PipelineOverviewBoundRuleset {
  ruleset_id: string;
  ruleset_slug: string;
  ruleset_name: string;
  active_ruleset_version: string | null;
  priority_order: number;
}

export interface PipelineOverviewStage {
  stage_id: string;
  kind: PipelineStageKind | string;
  provider?: string;
  hook?: string;
  parallel_group?: string;
  failure_policy?: string;
  timeout_ms?: number;
  max_candidates?: number;
  tunables?: Record<string, unknown>;
  rules: PipelineOverviewStageRules[];
}

export interface PipelineOverviewSkippedHook {
  hook: string;
  ruleset_version: string;
  rules: PipelineOverviewRuleSummary[];
}

export interface PipelineOverviewHookBreakdown {
  hook: string;
  main_count: number;
  overlay_count: number;
  total_count: number;
}

export interface PipelineOverviewDefaultPipeline {
  profile_id: string | null;
  slug: string;
  name: string;
  version: string;
  origin: "system_preset" | "control_plane";
  is_system_preset: boolean;
  stages: PipelineOverviewStage[];
  skipped_hooks: PipelineOverviewSkippedHook[];
}

export interface PipelineOverviewMainRuleset {
  ruleset_id: string | null;
  slug: string | null;
  name: string | null;
  active_version: string | null;
  rule_count: number;
}

export interface PipelineOverviewBlocklistSummary {
  total_entries: number;
  org_entries: number;
  project_entries: number;
  updated_at: string | null;
}

export interface PipelineOverviewPipeline {
  profile_id?: string | null;
  slug: string;
  name: string;
  origin: "system_preset" | "control_plane" | "draft_only";
  is_system_preset: boolean;
  is_default?: boolean;
  overrides_system_default: boolean;
  pipeline_version: string;
  active_version: string | null;
  draft_version: string | null;
  bound_rulesets?: PipelineOverviewBoundRuleset[];
  pending_versions_count?: number;
  stages: PipelineOverviewStage[];
  skipped_hooks: PipelineOverviewSkippedHook[];
  referenced_branches: number;
  referenced_share_pct: number;
}

export interface PipelineOverviewBranch {
  branch_id: string;
  layer_id: string;
  layer_name: string;
  source: "experiment" | "default";
  experiment_id: string | null;
  experiment_name: string | null;
  experiment_status: string | null;
  variant_key: string | null;
  variant_name: string | null;
  is_control: boolean | null;
  share_pct: number;
  requested_profile: string | null;
  pipeline_profile_id?: string | null;
  pipeline_profile: string;
  pipeline_version: string;
  pipeline_name: string;
  pipeline_origin: "system_preset" | "control_plane";
  reuses_default_pipeline?: boolean;
  fallback_reason: string | null;
  ruleset_id?: string | null;
  ruleset_version: string | null;
  main_ruleset_version?: string | null;
  overlay_ruleset_version?: string | null;
  overlay_ruleset_name?: string | null;
  ruleset_versions?: string[];
  ruleset_source: "variant" | "active_ruleset" | "bound_rulesets" | "none";
  ruleset_rule_count: number;
  stage_rule_counts?: PipelineOverviewHookBreakdown[];
}

export interface PipelineOverviewLayer {
  layer_id: string;
  layer_name: string;
  branches: PipelineOverviewBranch[];
}

export interface PipelineOverviewResponse {
  project_id: string;
  generated_at: string;
  active_ruleset_version: string | null;
  default_pipeline?: PipelineOverviewDefaultPipeline;
  main_ruleset?: PipelineOverviewMainRuleset;
  blocklist_summary?: PipelineOverviewBlocklistSummary;
  layers: PipelineOverviewLayer[];
  branches: PipelineOverviewBranch[];
  pipelines: PipelineOverviewPipeline[];
}

export interface PipelineVersion {
  id: string;
  profile_id: string;
  project_id: string;
  slug: string;
  profile_name?: string;
  pipeline_version: string;
  seq: number;
  status:
    | "draft"
    | "pending_approval"
    | "published_experiment"
    | "active"
    | "superseded"
    | "rolled_back"
    | string;
  definition: PipelineDefinition;
  ruleset_bindings?: string[];
  approval_requested_by?: string | null;
  approved_by?: string | null;
  approval_comment?: string | null;
  requested_at?: string | null;
  decided_at?: string | null;
  published_at?: string | null;
  rolled_back_at?: string | null;
  linked_experiment_id?: string | null;
  created_by: string | null;
  created_at: string;
  activated_at: string | null;
}

export interface RuleSuggestion {
  suggestion_id: string;
  source_cluster_id: string | null;
  source_case_id: string | null;
  source_query: string | null;
  ruleset_id: string | null;
  provider: string;
  model: string;
  rules: Array<{
    index: number;
    type: RuleType;
    match: { mode: string; pattern: string };
    priority: number;
    payload: Record<string, unknown>;
    confidence: number;
    needs_review: boolean;
    reason: string;
    source_case_id: string | null;
  }>;
  warnings: string[];
  confidence_max: number;
  status: string;
  origin?: "autopilot" | "sandbox_manual" | "legacy_suggestion";
  enqueue_autopilot?: boolean;
  created_by: string;
  created_at: string;
  cluster_context?: {
    cluster_id: string;
    title?: string;
    root_cause_category?: string | null;
    root_cause_summary?: string | null;
    affected_pv?: number;
    case_count?: number;
  } | null;
}

export interface AutopilotClusterContext {
  cluster_id: string;
  title?: string;
  status?: string;
  signal_bucket?: string;
  root_cause_category?: string | null;
  root_cause_summary?: string | null;
  confidence?: number | null;
  recommendation?: string | null;
  affected_pv?: number;
  case_count?: number;
  representative_queries?: Array<{
    query: string;
    case_id?: string | null;
    query_hash?: string | null;
    affected_pv?: number | null;
  }>;
  query_set_id?: string | null;
  linked_ruleset_version?: string | null;
  linked_experiment_id?: string | null;
}

export interface AutopilotTriageBrief {
  brief_id: string;
  run_id: string;
  project_id: string;
  cluster_id: string | null;
  track: "rules" | "model" | "engineering";
  root_cause_category: string | null;
  root_cause_summary: string | null;
  title: string;
  summary: string;
  problem_patterns: string[];
  affected_pv: number;
  case_count: number;
  representative_queries: string[];
  evidence: Array<{ label: string; detail: string }>;
  recommended_actions: string[];
  temporary_mitigation: boolean;
  source: "llm" | "heuristic";
  model?: string;
  generated_at: string;
  generated_by: string;
}

export interface AutopilotTriage {
  track?: "rules" | "model" | "engineering";
  original_track?: "rules" | "model" | "engineering";
  root_cause_category?: string | null;
  temporary?: boolean;
  decision?: string;
  decision_note?: string | null;
  decided_by?: string | null;
  decided_at?: string | null;
  reason?: string;
  brief?: AutopilotTriageBrief | null;
  brief_sync?: {
    status: "pending" | "synced" | "skipped" | "failed";
    event_id?: string;
    synced_at?: string;
  } | null;
  brief_warning?: string;
  approval_submitted_at?: string | null;
  approval_submitted_by?: string | null;
  approval_mode?: string;
  experiment_linked_at?: string | null;
  completion_source?: string | null;
  completion_ref?: string | null;
  completion_note?: string | null;
  completed_by?: string | null;
  completed_at?: string | null;
}

export interface AutopilotDecisionContext {
  release_status: string | null;
  gate_verdict: string | null;
  gate_run_id: string | null;
  approval: {
    status: string | null;
    requested_at: string | null;
    decided_at: string | null;
    approver_id: string | null;
    link: string;
  } | null;
  experiment: {
    eligible: boolean;
    blocked_reason: "approval_required" | "ruleset_missing" | null;
    ruleset_version: string | null;
    cluster_id: string | null;
    query_set_id: string | null;
    pipeline: { profile: string; version: string };
    link: string | null;
  };
  links: {
    releases: string;
    clusters: string | null;
    experiment: string | null;
  };
}

export interface AutopilotRun {
  run_id: string;
  ruleset_id: string | null;
  suggestion_id: string | null;
  status: string;
  current_step: string;
  steps: Array<{
    name: string;
    status: string;
    started_at: string | null;
    finished_at: string | null;
    attempts: number;
    error_code?: string | null;
    error_message?: string | null;
    output_ref?: string | null;
  }>;
  source: Record<string, unknown>;
  preview_snapshot: Record<string, unknown> | null;
  ruleset_version: string | null;
  gate_run_id: string | null;
  experiment_id: string | null;
  error: Record<string, unknown> | null;
  triage?: AutopilotTriage | null;
  cluster_context?: AutopilotClusterContext | null;
  suggestion?: RuleSuggestion | null;
  decision_context?: AutopilotDecisionContext | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface AutopilotSettingsDto {
  project_id: string;
  mode: "suggest" | "semi_auto" | "guarded_auto";
  last_patrol_at: string | null;
  last_patrol_summary: Record<string, unknown> | null;
  llm_available: boolean;
  updated_at: string | null;
}

export interface AutopilotPatrolResult {
  project_id: string;
  mode: string;
  last_patrol_at: string;
  summary: {
    scanned: number;
    created: number;
    skipped_existing: number;
    skipped_needs_attribution: number;
    by_track: { rules: number; model: number; engineering: number };
    run_ids: string[];
  };
  runs: AutopilotRun[];
}

export interface DeliveryRulesetSummary {
  ruleset_id: string;
  ruleset_slug: string;
  ruleset_version: string;
  status: string;
  created_at: string;
}

/* ------------------------------------------------------------------ */
/* Experiments                                                         */
/* ------------------------------------------------------------------ */

export interface ExperimentVariant {
  id: string;
  experiment_id: string;
  variant_key: string;
  name: string;
  sub_start: number;
  sub_end: number;
  is_control: boolean;
  ruleset_version: string | null;
  payload: unknown;
  algorithm_params?: unknown;
  created_at: string;
}

export interface ExperimentAnalysisParams {
  alpha?: number;
  power?: number;
  mde_rel?: number;
  primary_metric_id?: string | null;
  variance_reduction?: "none" | "cuped";
  multiple_testing?: "holm" | "bonferroni" | "bh" | "none";
}

export interface Experiment {
  id: string;
  tenant_id: string;
  project_id?: string;
  layer_id: string;
  name: string;
  description: string | null;
  status: "draft" | "running" | "paused" | "concluded" | "archived";
  range_start: number;
  range_end: number;
  unallocated: "control" | "none";
  assignment_unit: "user" | "session" | "query" | "request";
  targeting: unknown;
  trigger: unknown;
  query_set: unknown;
  config_version: number;
  guardrail_zero_result_max: number | null;
  guardrail_p95_latency_max_ms?: number | null;
  guardrail_ctr_drop_max_rel?: number | null;
  guardrail_error_rate_max?: number | null;
  guardrail_auto_pause?: boolean;
  analysis_params?: ExperimentAnalysisParams | null;
  experiment_profile?: ExperimentProfile;
  primary_metric_id?: string | null;
  secondary_metric_ids?: string[];
  guardrail_configs?: ExperimentGuardrailRule[];
  query_set_id?: string | null;
  linked_cluster_ids?: string[];
  decision: string | null;
  created_by: string | null;
  started_at: string | null;
  concluded_at: string | null;
  created_at: string;
  updated_at: string;
  variants: ExperimentVariant[];
}

export type ExperimentProfile = "pure_search" | "ai_answer" | "hybrid";
export type ExperimentGuardrailOperator =
  | "max"
  | "min"
  | "relative_drop_max"
  | "relative_rise_max"
  | "anti_siphoning";
export type ExperimentGuardrailSeverity = "critical" | "warning";

export interface ExperimentGuardrailRule {
  metric_key: string;
  operator: ExperimentGuardrailOperator;
  threshold: number | null;
  severity: ExperimentGuardrailSeverity;
  min_sample_per_arm: number;
}

export type ExperimentMetricSourceKind = "builtin" | "custom";
export type ExperimentMetricCapabilityScope = "core_search" | "ai_answer" | "custom";
export type ExperimentMetricCategory =
  | "north_star"
  | "quality"
  | "performance"
  | "cost"
  | "business";
export type ExperimentMetricStatType = "proportion" | "mean" | "percentile" | "composite";
export type ExperimentMetricUnitScope = "exposure" | "session" | "unit";
export type ExperimentMetricDirection =
  | "higher_is_better"
  | "lower_is_better"
  | "neutral";
export type ExperimentMetricValueFormat =
  | "percent"
  | "number"
  | "currency_usd"
  | "currency_cny"
  | "ms"
  | "score";

export interface CustomMetricFilter {
  field: string;
  op: "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "in" | "exists";
  value?: string | number | boolean | Array<string | number>;
}

export interface CustomMetricDefinition {
  numerator_event: string;
  numerator_custom_event_name?: string;
  numerator_filters?: CustomMetricFilter[];
  aggregation: "count" | "distinct_unit" | "distinct_session" | "sum" | "avg" | "p95" | "p99";
  value_field?: string;
  denominator_mode: "exposures" | "sessions" | "units" | "event_count";
  denominator_event?: string;
  denominator_filters?: CustomMetricFilter[];
  winsorize_percentile?: number | null;
}

export interface ExperimentMetric {
  id: string;
  tenant_id: string;
  project_id: string;
  metric_key: string;
  name: string;
  description: string | null;
  source_kind: ExperimentMetricSourceKind;
  capability_scope: ExperimentMetricCapabilityScope;
  category: ExperimentMetricCategory;
  stat_type: ExperimentMetricStatType;
  unit_scope: ExperimentMetricUnitScope;
  direction: ExperimentMetricDirection;
  value_format: ExperimentMetricValueFormat;
  definition: Record<string, unknown>;
  is_default_guardrail: boolean;
  default_guardrail_config: ExperimentGuardrailRule | null;
  is_archived: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ExperimentMetricTemplate {
  profile: "pure_search" | "ai_answer";
  name: string;
  description: string;
  primary_metric_id: string;
  secondary_metric_ids: string[];
  guardrail_configs: ExperimentGuardrailRule[];
}

export interface ExperimentMetricVariantResult {
  variant_key: string;
  is_control: boolean;
  exposures: number;
  count: number | null;
  value: number | null;
  control_value: number | null;
  lift: number | null;
  relative_lift: number | null;
  std?: number | null;
  ci_low: number | null;
  ci_high: number | null;
  relative_lift_ci_low: number | null;
  relative_lift_ci_high: number | null;
  z: number | null;
  t: number | null;
  df: number | null;
  p_value: number | null;
  significant: boolean;
  direction: "up" | "down" | "flat" | "control";
  significance: ExperimentSignificance;
}

export interface ExperimentMetricResult {
  metric_key: string;
  name: string;
  source_kind: ExperimentMetricSourceKind;
  capability_scope: ExperimentMetricCapabilityScope;
  category: ExperimentMetricCategory;
  stat_type: ExperimentMetricStatType;
  unit_scope: ExperimentMetricUnitScope;
  direction: ExperimentMetricDirection;
  value_format: ExperimentMetricValueFormat;
  role: "primary" | "secondary" | "guardrail";
  variants: ExperimentMetricVariantResult[];
}

export interface ExperimentGuardrailVariantResult {
  variant_key: string;
  is_control: boolean;
  exposures: number;
  samples: number;
  value: number | null;
  control_value: number | null;
  breached: boolean;
  insufficient_sample: boolean;
  reason: string | null;
}

export interface ExperimentGuardrailResult {
  metric_key: string;
  name: string;
  operator: ExperimentGuardrailOperator;
  threshold: number | null;
  severity: ExperimentGuardrailSeverity;
  min_sample_per_arm: number;
  breached: boolean;
  insufficient_sample: boolean;
  variants: ExperimentGuardrailVariantResult[];
  breaching_variants: string[];
}

export interface DiagnosticSliceRow {
  dimension: "query_bucket" | "ai_answer_state" | "qu_state";
  slice: string;
  variant_key: string;
  is_control: boolean;
  exposures: number;
  clicks: number;
  conversions: number;
  zero_results: number;
  ctr: number;
  cvr: number;
  first_click_mrr: number;
  zero_result_rate: number;
  rewrite_rate: number;
  p95_latency_ms: number | null;
  core_metric_value: number | null;
}

export interface DiagnosticSlicesResult {
  query_bucket: DiagnosticSliceRow[];
  ai_answer_state?: DiagnosticSliceRow[];
  qu_state?: DiagnosticSliceRow[];
}

export interface ExperimentLayer {
  id: string;
  tenant_id: string;
  project_id?: string;
  name: string;
  description: string | null;
  salt: string;
  allocation_version: number;
  created_at: string;
  updated_at: string;
}

export interface ExperimentAlert {
  id: string;
  tenant_id: string;
  project_id?: string;
  experiment_id: string;
  alert_type: string;
  severity: string;
  variant_key: string | null;
  message: string;
  details: Record<string, unknown>;
  suggested_conclusion: string | null;
  status: string;
  acknowledged_by?: string | null;
  acknowledged_at?: string | null;
  resolved_by?: string | null;
  resolved_at?: string | null;
  resolution_note?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ExperimentLifecycleEvent {
  id: string;
  tenant_id: string;
  project_id: string;
  experiment_id: string;
  event_type: "started" | "paused" | "resumed" | "ramped" | "auto_paused" | "concluded";
  actor_type: string;
  actor_id: string | null;
  reason: string;
  from_status: string | null;
  to_status: string | null;
  range_start: number | null;
  range_end: number | null;
  payload: unknown;
  created_at: string;
}

export interface LayerOccupancySegment {
  start: number;
  end: number;
  kind: "occupied" | "free";
  experiment_id?: string;
  experiment_name?: string;
  status?: string;
}

export interface ExperimentLayerOccupancy {
  layer_id: string;
  project_id: string;
  total_buckets: number;
  experiments: Array<{
    id: string;
    name: string;
    status: string;
    range_start: number;
    range_end: number;
  }>;
  segments: LayerOccupancySegment[];
  free_ranges: Array<{ start: number; end: number }>;
  suggested_range: { start: number; end: number } | null;
  generated_at: string;
}

export interface ExperimentLiftPreview {
  metric: string;
  variant_key: string;
  control_variant_key: string;
  relative_lift: number | null;
  absolute_lift: number | null;
  absolute_lift_ci_low?: number | null;
  absolute_lift_ci_high?: number | null;
  relative_lift_ci_low?: number | null;
  relative_lift_ci_high?: number | null;
  p_value: number | null;
  significance: ExperimentSignificance;
  direction: "up" | "down" | "flat" | "control";
  exposures: number;
}

export interface ExperimentSummary {
  experiment_id: string;
  project_id: string;
  layer_id: string;
  status: string;
  started_at: string | null;
  concluded_at: string | null;
  running_days: number | null;
  bound_policy_versions: {
    ruleset_versions: string[];
    pipeline_versions: string[];
  };
  primary_metric: string;
  lift_preview: ExperimentLiftPreview | null;
  guardrail_health: "not_configured" | "healthy" | "warning" | "critical";
  guardrail_breaches: string[];
  open_alert_count: number;
  highest_open_alert_severity: string | null;
  thresholds: {
    zero_result_max: number | null;
    p95_latency_max_ms: number | null;
    ctr_drop_max_rel: number | null;
    error_rate_max: number | null;
    auto_pause: boolean;
  };
}

export interface AssignmentConfigVariant {
  variant_key: string;
  sub_start: number;
  sub_end: number;
  weight: number;
  is_control: boolean;
  ruleset_version: string | null;
  payload: unknown;
  algorithm_params?: unknown;
}

export interface AssignmentConfigExperiment {
  experiment_id: string;
  layer_id: string;
  salt: string;
  name: string;
  status: string;
  experiment_mode: string;
  assignment_unit: string;
  config_version: number;
  range_start: number;
  range_end: number;
  unallocated: string;
  targeting: unknown;
  trigger: unknown;
  query_set: unknown;
  requires_server_resolve: boolean;
  variants: AssignmentConfigVariant[];
}

export interface AssignmentConfigEnvelope {
  config_version: number;
  salt: string;
  layer: { id: string; name: string; salt: string };
  experiments: AssignmentConfigExperiment[];
}

export interface ResolvedAssignment {
  experiment_id: string;
  variant_key: string;
  config_version: number;
  unit_id: string;
  layer_id: string;
  bucket: number;
  ruleset_version: string | null;
  payload: Record<string, unknown> | null;
  algorithm_params?: unknown;
  requires_server_resolve: boolean;
  source: "local" | "server";
}

export interface AssignmentResolveResponse {
  variant_key: string | null;
  assignment: ResolvedAssignment | null;
}

export type ExperimentSignificance =
  | "control"
  | "significant_positive"
  | "significant_negative"
  | "not_significant"
  | "insufficient_sample";

export interface ExperimentMetricVariantStat {
  variant_key: string;
  is_control: boolean;
  exposures: number;
  count: number;
  clicks?: number;
  conversions?: number;
  rate: number;
  control_rate: number | null;
  absolute_lift: number | null;
  relative_lift: number | null;
  absolute_lift_ci_low?: number | null;
  absolute_lift_ci_high?: number | null;
  relative_lift_ci_low?: number | null;
  relative_lift_ci_high?: number | null;
  z: number | null;
  p_value: number | null;
  significant: boolean;
  direction: "up" | "down" | "flat" | "control";
  significance?: ExperimentSignificance;
}

export interface ExperimentSummaryMetrics {
  exposures: number;
  clicks: number;
  conversions: number;
  ctr: number;
  conversion_rate: number;
  first_click_mrr: number;
  rewrite_rate: number;
  p95_latency_ms: number | null;
  error_rate: number;
}

export interface ExperimentSampleSize {
  primary_metric: string;
  alpha: number;
  power: number;
  mde_rel: number;
  source: "planner" | "default";
  baseline_rate: number | null;
  required_per_arm: number | null;
  required_total: number | null;
  current_per_arm: Record<string, number>;
  current_total: number;
  remaining_total: number | null;
  progress: number | null;
  min_sample_per_arm: number;
  stat_type?: ExperimentMetricStatType;
  direction?: ExperimentMetricDirection;
}

export interface ExperimentTrendSeriesPoint {
  bucket_start: string;
  variant_key: string;
  is_control: boolean;
  exposures: number;
  clicks: number;
  conversions: number;
  zero_results: number;
  errors: number;
  ctr: number;
  cvr: number;
  zero_result_rate: number;
  error_rate: number;
}

export interface ExperimentTrendSeries {
  granularity: "day" | "hour";
  points: ExperimentTrendSeriesPoint[];
}

export interface ExperimentP95LatencyGuardrail {
  threshold_ms: number;
  variants: Array<{
    variant_key: string;
    is_control: boolean;
    samples: number;
    p95_latency_ms: number | null;
    breached: boolean;
  }>;
  breaching_variants: string[];
  breached: boolean;
}

export interface ExperimentCtrDropGuardrail {
  threshold_rel: number;
  control_variant_key: string | null;
  control_rate: number | null;
  variants: Array<{
    variant_key: string;
    is_control: boolean;
    exposures: number;
    rate: number;
    relative_drop: number | null;
    breached: boolean;
  }>;
  breaching_variants: string[];
  breached: boolean;
}

export interface ExperimentErrorRateGuardrail {
  threshold: number;
  variants: Array<{
    variant_key: string;
    is_control: boolean;
    exposures: number;
    errors: number;
    rate: number;
    breached: boolean;
  }>;
  breaching_variants: string[];
  breached: boolean;
}

export interface ExperimentGuardrailsReport {
  zero_result: ExperimentZeroResultGuardrail | null;
  p95_latency: ExperimentP95LatencyGuardrail | null;
  ctr_drop: ExperimentCtrDropGuardrail | null;
  error_rate: ExperimentErrorRateGuardrail | null;
  auto_pause_on_critical: boolean;
  breached: boolean;
  breaching_variants: string[];
  breached_types: string[];
}

export interface ExperimentDailyVariantMetrics {
  variant_key: string;
  is_control: boolean;
  exposures: number;
  clicks: number;
  conversions: number;
  zero_results: number;
  ctr: number;
  cvr: number;
  zero_result_rate: number;
}

export interface ExperimentDailySeriesPoint {
  date: string;
  variants: ExperimentDailyVariantMetrics[];
}

export interface ExperimentMetricReport {
  metric: "ctr" | "conversion_rate";
  control_variant_key: string | null;
  variants: ExperimentMetricVariantStat[];
}

export interface ExperimentZeroResultVariant {
  variant_key: string;
  is_control: boolean;
  exposures: number;
  zero_results: number;
  rate: number;
  breached: boolean;
}

export interface ExperimentZeroResultGuardrail {
  threshold: number;
  variants: ExperimentZeroResultVariant[];
  breaching_variants: string[];
  breached: boolean;
}

export type ExperimentConclusionDecision =
  | "rollout"
  | "rollback"
  | "extend"
  | "investigate"
  | "investigate_relevance";

export interface ExperimentSegmentMetrics {
  exposures: number;
  clicks: number;
  conversions: number;
  ctr: number;
  first_click_mrr: number;
  rewrite_rate: number;
  p95_latency_ms: number | null;
}

export interface ExperimentSegmentBreakdownRow extends ExperimentSegmentMetrics {
  variant_key: string;
  query_bucket: "head" | "torso" | "tail";
}

export interface ExperimentSrmReport {
  chi2: number;
  p_value: number;
  breached: boolean;
  df?: number;
  total_exposures?: number;
  expected?: Record<string, number>;
}

export interface ExperimentReport {
  experiment_id: string;
  name: string;
  status: string;
  config_version: number;
  experiment_profile?: ExperimentProfile;
  primary_metric_id?: string | null;
  secondary_metric_ids?: string[];
  guardrail_configs?: ExperimentGuardrailRule[];
  metrics?: ExperimentMetricResult[];
  guardrail_results?: ExperimentGuardrailResult[];
  diagnostic_slices?: DiagnosticSlicesResult;
  personalization_slices?: PersonalizationSlicesWeb;
  variants: Array<{
    variant_key: string;
    is_control: boolean;
    ruleset_version: string | null;
    algorithm_params?: unknown;
    exposures?: number;
    first_click_mrr?: number;
    rewrite_rate?: number;
    p95_latency_ms?: number | null;
    segments?: Record<"head" | "torso" | "tail", ExperimentSegmentMetrics>;
  }>;
  ctr: ExperimentMetricReport;
  conversion_rate: ExperimentMetricReport;
  guardrail_zero_result: ExperimentZeroResultGuardrail | null;
  guardrails?: ExperimentGuardrailsReport;
  summary?: ExperimentSummaryMetrics;
  sample_size?: ExperimentSampleSize;
  segment_breakdown?: ExperimentSegmentBreakdownRow[];
  segments?: ExperimentSegmentBreakdownRow[];
  daily_series?: ExperimentDailySeriesPoint[];
  trend_series?: ExperimentTrendSeries;
  srm?: ExperimentSrmReport;
  alerts: ExperimentAlert[];
  suggested_conclusion: {
    type: ExperimentConclusionDecision;
    variant_key?: string;
    reason: string;
  };
  analysis_params?: ExperimentAnalysisParams | null;
  query_set_id?: string | null;
  linked_cluster_ids?: string[];
  computed_at: string;
}

export interface ExperimentPlanVariant {
  key: string;
  name: string;
  share: number;
  is_control: boolean;
  ruleset_version: string | null;
}

export interface ExperimentPlanAnalysis {
  alpha: number;
  power: number;
  mde_rel: number;
  variance_reduction: "none" | "cuped";
  multiple_testing: "holm" | "bonferroni" | "bh" | "none";
}

export interface ExperimentPlan {
  name: string;
  hypothesis: string;
  assignment_unit: "user" | "session" | "query" | "request";
  traffic_share: number;
  variants: ExperimentPlanVariant[];
  primary_metric_id: string | null;
  secondary_metric_ids?: string[];
  guardrail_metric_ids: string[];
  guardrail_configs?: ExperimentGuardrailRule[];
  guardrail_zero_result_max: number | null;
  analysis: ExperimentPlanAnalysis;
  rationale: string[];
  risks: string[];
}

export interface ExperimentPlanResult {
  source: "llm" | "heuristic";
  degraded: boolean;
  degraded_reason?: string;
  plan: ExperimentPlan;
}

export interface ExperimentInterpretation {
  recommendation: ExperimentConclusionDecision;
  variant_key?: string;
  confidence: "high" | "medium" | "low";
  reasons: string[];
  slice_highlights: string[];
  source: "llm" | "deterministic";
  degraded: boolean;
  degraded_reason?: string;
  overridden: boolean;
}

export interface ExperimentConclusion {
  id: string;
  tenant_id: string;
  experiment_id: string;
  decision: "rollout" | "rollback" | "extend" | "investigate" | "investigate_relevance";
  variant_key: string | null;
  ruleset_version: string | null;
  reason: string;
  human_confirmed: boolean;
  decided_by: string | null;
  evidence: unknown;
  created_at: string;
}

export interface ExperimentConclusionClosure {
  variant_key: string | null;
  ruleset_version: string | null;
  overlay_ruleset_version?: string | null;
  pipeline_version: string | null;
  cluster_ids: string[];
  activate_winner: boolean;
}

export interface ExperimentConclusionResponse {
  conclusion: ExperimentConclusion;
  event_published: boolean;
  closure?: ExperimentConclusionClosure;
}

export interface ExperimentTelemetryIngestResult {
  accepted: number;
  invalid: number;
  duplicates: number;
  invalid_samples: Array<{ index: number; reason: string }>;
  alerts: ExperimentAlert[];
}


/* ------------------------------------------------------------------ */
/* Query Sets & Diagnostic Workbench                                   */
/* ------------------------------------------------------------------ */

export type QuerySetKind =
  | "head"
  | "torso"
  | "tail"
  | "zero_result"
  | "regression"
  | "custom";

export interface QuerySet {
  id: string;
  tenant_id?: string;
  project_id: string;
  name: string;
  slug: string;
  kind: QuerySetKind;
  version: number;
  method?: "manual" | "random" | "stratified" | "pps" | "telemetry" | "low_score";
  spec?: Record<string, unknown> | null;
  description: string | null;
  created_by?: string | null;
  item_count?: number;
  created_at: string;
  updated_at: string;
}

export interface QuerySetItem {
  id: string;
  query_set_id: string;
  query: string;
  query_hash: string;
  category: string | null;
  daily_pv: number | null;
  stratum?: string | null;
  inclusion_prob?: number | null;
  tags: string[];
  created_at: string;
}

export interface QuerySetDetailResponse {
  item: QuerySet;
  items: QuerySetItem[];
}

export interface QuerySetExportResponse extends QuerySetDetailResponse {
  queries: string[];
}

export interface WorkbenchEngineItem {
  item_id: string;
  title: string;
  score: number;
  rank: number;
  category?: string;
  price?: number | null;
}

export interface WorkbenchMatchedRule {
  id: string;
  type: string;
  match_mode: string;
  match_pattern: string;
  priority: number;
}

export interface WorkbenchEngine {
  error?: string;
  message?: string;
  connector: { id: string; name: string; type: string } | null;
  ruleset_version: string | null;
  blocklist_version?: string | null;
  matched_rules: WorkbenchMatchedRule[];
  blocklist_blocked: boolean;
  blocked_item_ids?: string[];
  before_items: WorkbenchEngineItem[];
  after_items: WorkbenchEngineItem[];
  effective_query: string;
  expanded_queries: string[];
  warnings?: Array<Record<string, unknown>>;
}

export interface WorkbenchExperimentVariant {
  id?: string;
  variant_key: string;
  name?: string;
  sub_start?: number;
  sub_end?: number;
  is_control?: boolean;
  ruleset_version?: string | null;
  payload?: unknown;
}

export interface WorkbenchExperiment {
  id: string;
  project_id?: string;
  layer_id?: string;
  name: string;
  description?: string | null;
  status: string;
  range_start?: number;
  range_end?: number;
  assignment_unit?: string;
  targeting?: unknown;
  trigger?: unknown;
  query_set?: unknown;
  config_version?: number;
  variants?: WorkbenchExperimentVariant[];
}

export interface WorkbenchCase {
  id: string;
  project_id?: string;
  query: string;
  query_hash?: string;
  title?: string | null;
  description?: string | null;
  source?: string;
  status?: string;
  severity?: string;
  signal_type?: string;
  affected_pv?: number;
  symptom_tags?: string[];
  reasons?: string[];
  cluster_id?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface WorkbenchEvalJudgment {
  id: string;
  round_id: string;
  query_id: string;
  query_text?: string;
  item_row_id: string;
  source: string;
  grade: number;
  reason?: string | null;
  confidence?: number | null;
  symptom_tags?: string[];
  created_at?: string;
}

export interface WorkbenchDiagnosis {
  project_id: string;
  query: string;
  query_hash: string;
  env: "primary" | "staging";
  engine: WorkbenchEngine;
  cases: {
    enabled: boolean;
    items: WorkbenchCase[];
    clusters: CaseCluster[];
  };
  experiments: {
    enabled: boolean;
    items: WorkbenchExperiment[];
  };
  eval: {
    enabled: boolean;
    queries: Array<Record<string, unknown>>;
    judgments: WorkbenchEvalJudgment[];
  };
}


/* ------------------------------------------------------------------ */
/* Members & Gateway Control Plane                                     */
/* ------------------------------------------------------------------ */

export interface TenantMember {
  id: string;
  user_id: string;
  email: string;
  name: string;
  role: UserRole;
  created_at: string;
}

export interface ProjectMember {
  id: string;
  project_id: string;
  user_id: string;
  email: string;
  name: string;
  role: ProjectRole;
  created_at: string;
  updated_at: string;
}

export interface GatewayNode {
  id: string;
  tenant_id?: string;
  node_id: string;
  host: string;
  admin_url: string | null;
  project_slugs: string[];
  active_versions: Record<string, unknown>;
  blocklist_version: string | null;
  fail_open_count: number;
  total_requests: number;
  fail_open_rate: number;
  last_heartbeat_at: string;
  created_at: string;
  status: "online" | "stale";
}


/* ------------------------------------------------------------------ */
/* Eval Gold Labels, Calibration, Blind Review & QC                    */
/* ------------------------------------------------------------------ */

export type EvalGoldLabelScope = "standard" | "reuse" | "all";

export interface EvalGoldLabel {
  id: string;
  project_id: string;
  query_id: string;
  query: string | null;
  item_id: string;
  grade: number;
  fingerprint: string | null;
  symptom_tags: string[];
  source: string;
  is_standard: boolean;
  title: string | null;
  category: string | null;
  image_url: string | null;
  price: string | null;
  attrs: Record<string, unknown> | null;
  rationale: string | null;
  use_count: number;
  version: number;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface EvalCalibrationItemResult {
  label_id: string;
  query: string;
  item_id: string;
  title: string;
  expected: number;
  actual: number;
  correct: boolean;
  confidence: number | null;
  reason: string;
}

export interface EvalCalibrationRun {
  id: string;
  tenant_id?: string;
  project_id: string;
  model: string;
  llm_config_id: string | null;
  status: string;
  kappa: number | null;
  ece: number | null;
  accuracy: number | null;
  confusion_matrix: number[][];
  items?: EvalCalibrationItemResult[];
  passed: boolean;
  kappa_threshold: number;
  sample_count: number;
  metadata: Record<string, unknown>;
  prompt_version?: string | null;
  prompt_sha256?: string | null;
  prompt_matches_current?: boolean;
  created_at: string;
  completed_at: string | null;
}

export interface EvalProductSnapshot {
  item_id: string;
  title: string;
  category: string | null;
  image_url: string | null;
  price: string | null;
  attrs: Record<string, unknown> | null;
}

export interface EvalRaterQualification {
  id: string;
  project_id: string;
  user_id: string;
  status: "qualified" | "suspended";
  exam_score: number | null;
  exam_total: number | null;
  exam_correct: number | null;
  qualified_at: string | null;
  suspended_at: string | null;
  suspend_reason: string | null;
  updated_at: string;
}

export interface EvalExamStatus {
  require_exam: boolean;
  standard_pool_size: number;
  exam_size: number;
  exam_pass_score: number;
  qualification: EvalRaterQualification | null;
}

export interface EvalExamQuestion {
  assignment_id: string;
  seq: number;
  query: { text: string };
  product: EvalProductSnapshot;
  grading: { levels: number };
}

export interface EvalExamBatchResult {
  batch_id: string;
  total: number;
  correct: number;
  score: number;
  passed: boolean;
  pass_threshold: number;
  status: "qualified" | "failed";
}

export interface EvalExamNextResponse {
  question: EvalExamQuestion | null;
  progress: { total: number; answered: number } | null;
  result: EvalExamBatchResult | null;
}

export interface EvalRatingTask {
  assignment_id: string;
  round_id: string | null;
  round_name: string | null;
  query: { text: string };
  product: EvalProductSnapshot;
  grading: { levels: number };
  persona_id?: string;
  persona?: EvalPersonaDto | null;
}

export interface EvalRatingTaskResponse {
  task: EvalRatingTask | null;
  qualification: "qualified" | "required" | "suspended" | "exempt";
  suspend_reason?: string | null;
  pending_count: number;
}

export interface EvalArbitrationCase {
  item_row_id: string;
  round_id: string;
  round_name: string;
  query_id: string;
  query: { text: string };
  product: EvalProductSnapshot;
  grading: { levels: number };
  disagreement_type: "human_human" | "human_llm" | "llm_llm" | "resample_overturn";
  judgments: Array<{
    label: "A" | "B";
    grade: number;
    reason: string | null;
    symptom_tags: string[];
  }>;
}

export interface EvalArbitrationCaseResponse {
  case: EvalArbitrationCase | null;
  pending_count: number;
}

export interface EvalGoldenRaterStat {
  user_id: string;
  total: number;
  correct: number;
  accuracy: number;
  status: "qualified" | "suspended" | "unqualified";
  suspend_reason?: string | null;
}

export interface BlindPairItem {
  item_id: string;
  title: string;
  category: string | null;
  image_url: string | null;
  price: string | null;
  rank: number;
}

export interface BlindPair {
  pair_id: string;
  query_id: string;
  query: string;
  side_a: { items: BlindPairItem[] };
  side_b: { items: BlindPairItem[] };
}

export interface BlindPairsResponse {
  round_id: string;
  baseline_round_id: string;
  pairs: BlindPair[];
  items: BlindPair[];
  votes: Array<{
    id: string;
    pair_id: string;
    query_id: string;
    vote: "A" | "B" | "tie";
    voter_id?: string | null;
    created_at: string;
  }>;
}

export interface QcDisagreement {
  item_row_id: string;
  query_id: string;
  query_text?: string | null;
  item_title?: string | null;
  disagreement_type?: "human_human" | "human_llm" | "llm_llm" | "resample_overturn";
  human_grade: number;
  qc_grade: number;
  human_reason: string | null;
  qc_reason: string | null;
  human_symptom_tags?: string[];
  qc_symptom_tags?: string[];
  human_annotator_id: string | null;
  qc_annotator_id: string | null;
}

export interface QcSummary {
  round_id: string;
  total_qc_items: number;
  agreed_count: number;
  agreement_rate: number;
  disagreements: QcDisagreement[];
  all_disagreements?: Array<{
    item_row_id: string;
    query_id: string;
    query_text?: string | null;
    item_title?: string | null;
    disagreement_type: "human_human" | "human_llm" | "llm_llm" | "resample_overturn";
    ballots: Array<{
      grade: number;
      reason: string | null;
      symptom_tags: string[];
      annotator_id: string | null;
    }>;
  }>;
  golden_stats?: {
    total: number;
    correct: number;
    accuracy: number | null;
    by_rater?: EvalGoldenRaterStat[];
  };
  suspended_raters?: EvalRaterQualification[];
}


export interface RuleDiagnosticItem {
  id: string;
  rule_id: string;
  type: string;
  match_mode: string;
  match_pattern: string;
  priority: number;
  group_name: string | null;
  expires_at?: string | null;
  reason?: string;
  shadowed_by?: string;
}

export interface RuleDiagnostics {
  ruleset_id: string;
  expired_rules: RuleDiagnosticItem[];
  shadowed_rules: RuleDiagnosticItem[];
  disabled_rules: RuleDiagnosticItem[];
  summary: {
    total_rules: number;
    expired_count: number;
    shadowed_count: number;
    disabled_count: number;
    healthy: boolean;
  };
}

export interface BlocklistImpactResult {
  project_id: string | null;
  dimension: string;
  value: string;
  match_mode: "exact" | "contains";
  matched_queries: number;
  estimated_daily_pv: number;
  sample_queries: string[];
}

/* ------------------------------------------------------------------ */
/* Telemetry                                                           */
/* ------------------------------------------------------------------ */

export interface IngestKeyDto {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  key_prefix: string;
  created_by: string | null;
  created_at: string;
  revoked_at: string | null;
}

export interface CreatedIngestKeyResult {
  key: string;
  item: IngestKeyDto;
}

export type TelemetrySourceStatus = "draft" | "active" | "disabled";

export interface TelemetrySourceDto {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  kind: string;
  config: Record<string, unknown>;
  has_secret: boolean;
  status: TelemetrySourceStatus;
  watermark: string | null;
  last_sync_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface TelemetrySyncRunDto {
  id: string;
  tenant_id: string;
  project_id: string;
  source_id: string;
  change_request_id: string | null;
  status: string;
  window_from: string;
  window_to: string;
  granularity: MetricGranularity;
  rows_upserted: number;
  watermark: string | null;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}

export interface TelemetryChangeRequestResult {
  change_request: ChangeRequest;
}

export type MetricGranularity = "hour" | "day";

export interface QueryMetricsBucket {
  bucket_start: string;
  pv: number;
  zero_result_count: number;
  clicks: number;
  conversions: number;
  ctr: number;
  cvr: number;
  zero_result_rate: number;
  source: string;
  updated_at: string;
}

export interface QueryMetricsProvenance {
  sources: string[];
  updated_at: string | null;
}

export interface QueryMetricsItem {
  query_hash: string;
  query: string | null;
  granularity: MetricGranularity;
  known: boolean;
  buckets: QueryMetricsBucket[];
  provenance: QueryMetricsProvenance;
}

export interface QueryMetricsResult {
  items: QueryMetricsItem[];
}

export interface ProjectMetricsSnapshot {
  known: boolean;
  pv: number | null;
  clicks: number | null;
  conversions: number | null;
  zero_results: number | null;
  ctr: number | null;
  cvr: number | null;
  zero_result_rate: number | null;
  p95_latency_ms: number | null;
  latency_known: boolean;
  latency_samples: number;
  sources: string[];
  updated_at: string | null;
}

export interface ProjectMetricDelta {
  absolute: number | null;
  percent: number | null;
}

export interface ProjectMetricsSummaryResult {
  window: { from: string; to: string; days: number; granularity: "day" };
  previous_window: { from: string; to: string; days: number; granularity: "day" };
  known: boolean;
  metrics_known: boolean;
  latency_known: boolean;
  current: ProjectMetricsSnapshot;
  previous: ProjectMetricsSnapshot | null;
  deltas: {
    pv: ProjectMetricDelta;
    ctr: ProjectMetricDelta;
    cvr: ProjectMetricDelta;
    zero_result_rate: ProjectMetricDelta;
    p95_latency_ms: ProjectMetricDelta;
  };
  sources: string[];
  updated_at: string | null;
  reason?: "no_data" | "metrics_unavailable";
}

export interface OverviewFunnelStage {
  key:
    | "pending_governance"
    | "attributed_pending"
    | "gate_or_approval"
    | "experiments_running"
    | "closed_recent";
  count: number;
  route: string;
  recovered_pv?: number;
  breakdown?: Record<string, number>;
}

export interface OverviewActiveExperiment {
  experiment_id: string;
  name: string;
  status: string;
  traffic_pct: number;
  range_start: number;
  range_end: number;
  core_lift: {
    metric: "ctr" | "cvr";
    relative_lift: number | null;
    significant: boolean;
    direction: string;
  } | null;
  guardrail_status: "ok" | "warning" | "critical";
  guardrail_open_alerts: number;
}

export interface OverviewInboxItem {
  key:
    | "pending_approvals"
    | "autopilot"
    | "alerts"
    | "attributions"
    | "eval_arbitration"
    | "eval_manual_review";
  count: number;
  route: string;
  tone: "danger" | "warning" | "accent" | "neutral";
  breakdown?: Record<string, number>;
  links?: Array<{ key: string; to: string; count: number }>;
  context?: Record<string, unknown>;
}

export interface OverviewResponse {
  project_id: string | null;
  scope: "project" | "all";
  generated_at: string;
  window: { from: string; to: string; days: number; granularity: "day" };
  modules: { eval: boolean; cases: boolean; rules: boolean; experiments: boolean };
  health: {
    telemetry: ProjectMetricsSummaryResult;
    offline_eval: {
      enabled: boolean;
      known: boolean;
      latest_ndcg: number | null;
      baseline_ndcg: number | null;
      ndcg_delta: number | null;
      gate_run_id: string | null;
      gate_status: string | null;
      verdict: string | null;
      created_at: string | null;
      tone: "success" | "danger" | "warning" | "neutral";
    };
  };
  funnel: { stages: OverviewFunnelStage[] };
  active_experiments: OverviewActiveExperiment[];
  inbox: { items: OverviewInboxItem[]; total: number };
  degraded_sections: string[];
  llm_available: boolean;
}

export type PersonalizationMode =
  | "off"
  | "builtin_lightweight"
  | "external_model"
  | "hybrid";

export type ProfileMergeMode = "merge" | "override";

export type UserProfileSource =
  | "external_http"
  | "telemetry_builtin"
  | "request_inline"
  | "none";

export interface UserPreferenceWeight {
  key: string;
  weight: number;
}

export interface UserPriceBand {
  min?: number;
  max?: number;
  median?: number;
  p25?: number;
  p75?: number;
}

export interface UserProfileV1 {
  source: UserProfileSource;
  preferred_categories: UserPreferenceWeight[];
  preferred_brands: UserPreferenceWeight[];
  price_band?: UserPriceBand;
  tags: string[];
  custom_features?: Record<string, unknown>;
  interaction_count?: number;
  cohort?: string;
  updated_at?: string;
}

export interface UserRealtimeEventV1 {
  event: string;
  item_id?: string;
  category?: string;
  brand?: string;
  price?: number;
  ts?: string;
  dwell_ms?: number;
}

export interface ItemPersonalizationTrace {
  item_id: string;
  base_rank: number;
  final_rank: number;
  rank_delta: number;
  base_score: number;
  personalization_score: number;
  personalization_delta: number;
  personalization_reasons: string[];
  floor_blocked?: boolean;
}

export interface PersonalizationConfigV1 {
  mode: PersonalizationMode;
  blend_weight: number;
  min_base_score_ratio: number;
  max_rank_boost: number;
  exact_intent_guard: boolean;
  exact_intent_factor: number;
  category_weight: number;
  brand_weight: number;
  price_band_weight: number;
  session_intent_weight: number;
  purchased_demote_weight: number;
  profile_merge_mode: ProfileMergeMode;
  builtin_fallback: boolean;
}

export type PersonalizationPresetName = "conservative" | "balanced" | "exploratory";

export type PersonalizationPresetMap = Record<
  PersonalizationPresetName,
  Partial<PersonalizationConfigV1> & { blend_weight: number }
>;

export interface PersonalizationSettingsDto {
  tenant_id: string;
  project_id: string;
  mode: PersonalizationMode;
  profile_merge_mode: ProfileMergeMode;
  active_provider_id: string | null;
  builtin_enabled: boolean;
  ttl_days: number;
  config: PersonalizationConfigV1;
  updated_at: string | null;
}

export type PersonalizationProfileMode =
  | "telemetry_builtin"
  | "external_http"
  | "request_inline";

export interface ProfileProviderDto {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  mode: PersonalizationProfileMode;
  endpoint_url: string | null;
  has_auth_secret: boolean;
  timeout_ms: number;
  cache_ttl_sec: number;
  failure_policy: "fail_open";
  status: "active" | "inactive";
  last_health_status: string | null;
  last_latency_ms: number | null;
  last_checked_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProfileProviderBody {
  name?: string;
  mode?: PersonalizationProfileMode;
  endpoint_url?: string | null;
  auth_header?: string | null;
  timeout_ms?: number;
  cache_ttl_sec?: number;
  status?: "active" | "inactive";
}

export interface UserProfileStatsDto {
  source: string;
  known: boolean;
  updated_at: string | null;
  total_profiles: number;
  cold_start_count: number;
  warm_count: number;
  active_count: number;
  cold_start_ratio: number | null;
  warm_ratio: number | null;
  active_ratio: number | null;
  profile_coverage: number | null;
  ttl_days: number;
  builtin_enabled: boolean;
}

export interface PersonalizationCompareItem {
  item_id: string;
  title?: string;
  brand?: string | null;
  category?: string | null;
  price?: number | null;
  score: number;
  rank: number;
}

export interface PersonalizationCompareColumn {
  key: string;
  label: string;
  items: PersonalizationCompareItem[];
  total: number;
  pipeline_id: string;
  pipeline_version: string;
  stage_traces: SandboxStageTrace[];
  personalization_items: ItemPersonalizationTrace[];
  profile_status?: string;
  skipped_reason?: string;
}

export interface PersonalizationCompareResult {
  mode: "strategy" | "personas" | "models";
  query: string;
  baseline_key: string;
  columns: PersonalizationCompareColumn[];
}

export interface EvalPersonaDto {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  description: string | null;
  cohort: string;
  profile: UserProfileV1;
  realtime_events: UserRealtimeEventV1[];
  source: "ai_generated" | "telemetry_sampled" | "manual";
  user_id_hash: string | null;
  created_at: string;
  updated_at: string;
}

export interface PersonalizationMetricsDto {
  source: string;
  known: boolean;
  updated_at: string | null;
  pair_count: number;
  ndcg_personalized_at_10: number | null;
  relevance_floor_violation_rate: number | null;
  inter_persona_diversity: number | null;
  cold_start_parity: number | null;
}

export interface WebSliceSignificance {
  p_value: number;
  ci95_low: number | null;
  ci95_high: number | null;
  significant: boolean;
  diff: number;
  relative_lift: number | null;
}

export interface PersonalizationSliceWebRow {
  dimension: "user_maturity" | "profile_coverage" | "query_intent";
  segment: string;
  variant_key: string;
  is_control: boolean;
  exposures: number;
  clicks: number;
  conversions: number;
  gmv: number;
  zero_results: number;
  ctr: number | null;
  cvr: number | null;
  gmv_per_exposure: number | null;
  zero_result_rate: number | null;
  vs_control: {
    ctr: WebSliceSignificance | null;
    cvr: WebSliceSignificance | null;
    gmv: WebSliceSignificance | null;
  };
}

export interface PersonalizationSlicesWeb {
  user_maturity: PersonalizationSliceWebRow[];
  profile_coverage: PersonalizationSliceWebRow[];
  query_intent: PersonalizationSliceWebRow[];
}
