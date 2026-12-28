import type { EnabledModule } from "@verqua/shared";

export type Role = "owner" | "admin" | "editor" | "annotator" | "viewer";

export type MembershipRole = Role;
export type ConnectorType = "demo" | "rest_json" | "elasticsearch" | "opensearch";
export type ProjectStatus = "active" | "archived";

export const ROLES: readonly Role[] = ["owner", "admin", "editor", "annotator", "viewer"] as const;

export const ROLE_LEVEL: Record<Role, number> = {
  owner: 4,
  admin: 3,
  editor: 2,
  annotator: 1,
  viewer: 1,
};

export type ProjectRole = "project_admin" | "editor" | "annotator" | "viewer";

export interface AuthActor {
  type: "user" | "token";
  id: string;
  tenantId: string;
  userId?: string;
  role?: Role;
  scopes?: string[];
}

export interface Tenant {
  id: string;
  slug: string;
  name: string;
  enabled_modules: EnabledModule[];
  settings: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface SerializedUser {
  id: string;
  email: string;
  name: string;
  created_at: string;
}

export interface TenantRow {
  id: string;
  slug: string;
  name: string;
  enabled_modules: string;
  settings: string;
  created_at: string;
  updated_at: string;
}

export interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  created_at: string;
}

export interface MembershipRow {
  id: string;
  tenant_id: string;
  user_id: string;
  role: Role;
  created_at: string;
}

export interface ApiTokenRow {
  id: string;
  tenant_id: string;
  name: string;
  token_hash: string;
  token_prefix: string;
  scopes: string;
  expires_at: string | null;
  revoked_at: string | null;
  created_by: string | null;
  created_at: string;
}

export interface AuditLogRow {
  id: string;
  tenant_id: string;
  actor_id: string | null;
  actor_type: string;
  action: string;
  resource_type: string;
  resource_id: string | null;
  detail: string | null;
  created_at: string;
}

export interface ConnectorRow {
  id: string;
  tenant_id: string;
  name: string;
  type: "demo" | "rest_json" | "elasticsearch" | "opensearch";
  config_json: string;
  encrypted_secrets: string | null;
  is_default: number | boolean;
  created_at: string;
  updated_at: string;
}

export const APPROVAL_POLICY_MODES = [
  "dual_review",
  "self_review",
  "gate_auto_admit",
] as const;
export type ApprovalPolicyMode = (typeof APPROVAL_POLICY_MODES)[number];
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

export interface ProjectRow {
  id: string;
  tenant_id: string;
  slug: string;
  name: string;
  description: string | null;
  primary_connector_id: string | null;
  staging_connector_id: string | null;
  field_mapping_json: string;
  approval_policy_json: string;
  ai_capabilities_json?: string | null;
  gateway_public_url?: string | null;
  status: ProjectStatus;
  is_default: number | boolean;
  created_at: string;
  updated_at: string;
}

export interface Project {
  id: string;
  tenant_id: string;
  slug: string;
  name: string;
  description: string | null;
  primary_connector_id: string | null;
  staging_connector_id: string | null;
  field_mapping: Record<string, unknown>;
  approval_policy: ProjectApprovalPolicy;
  ai_capabilities: ProjectAiCapabilities;
  gateway_public_url: string | null;
  status: ProjectStatus;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export const SEARCH_API_KEY_SCOPES = [
  "search",
  "suggest",
  "ai_answer",
  "events",
] as const;
export type SearchApiKeyScope = (typeof SEARCH_API_KEY_SCOPES)[number];

export interface SearchApiKeyRow {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  key_prefix: string;
  key_hash: string;
  scopes: string;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
  created_by: string | null;
  created_at: string;
}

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

export interface DeliveredSearchKey {
  key_hash: string;
  project_slug: string;
  scopes: SearchApiKeyScope[];
  expires_at: string | null;
}

export interface LlmProviderRow {
  id: string;
  tenant_id: string;
  name: string;
  kind: "openai_compatible" | "workers_ai";
  base_url: string | null;
  model: string;
  encrypted_api_key: string | null;
  is_default: number | boolean;
  created_at: string;
}

export interface OutboundWebhookRow {
  id: string;
  tenant_id: string;
  name: string;
  url: string;
  events: string;
  encrypted_secret: string;
  enabled: number | boolean;
  created_at: string;
}

export interface QuerySetRow {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  slug: string;
  kind: string;
  version: number;
  method: string;
  spec_json: string | null;
  description: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface QuerySetItemRow {
  id: string;
  tenant_id: string;
  query_set_id: string;
  query: string;
  query_hash: string;
  category: string | null;
  daily_pv: number | null;
  stratum: string | null;
  inclusion_prob: number | null;
  tags_json: string;
  created_at: string;
}

export interface ProjectMembershipRow {
  id: string;
  tenant_id: string;
  project_id: string;
  user_id: string;
  role: ProjectRole;
  created_at: string;
  updated_at: string;
}

export interface GatewayNodeRow {
  id: string;
  tenant_id: string;
  node_id: string;
  host: string;
  admin_url: string | null;
  project_slugs_json: string;
  active_versions_json: string;
  blocklist_version: string | null;
  fail_open_count: number;
  total_requests: number;
  last_heartbeat_at: string;
  created_at: string;
}

export interface WebhookDeliveryRow {
  id: string;
  tenant_id: string;
  delivery_id: string;
  source: string;
  event: string;
  status: string;
  created_at: string;
  expires_at: string;
}

export interface ChangeRequestRow {
  id: string;
  tenant_id: string;
  project_id: string | null;
  kind: string;
  risk_level: string;
  title: string;
  summary: string | null;
  diff_json: string | null;
  payload_json: string;
  proposer_type: string;
  proposer_id: string | null;
  status: string;
  expires_at: string | null;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  applied_by: string | null;
  applied_at: string | null;
  apply_result_json: string | null;
  apply_error: string | null;
  idempotency_key: string | null;
  created_at: string;
  updated_at: string;
}

export interface AgentConversationRow {
  id: string;
  tenant_id: string;
  project_id: string | null;
  user_id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface RankingEndpointRow {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  slug: string;
  stage_kind: string;
  provider_mode: string;
  endpoint_url: string;
  encrypted_auth_header: string | null;
  timeout_ms: number;
  failure_policy: string;
  feature_fields_json: string;
  supports_personalization?: number | boolean;
  profile_fields_json?: string;
  transform_config_json: string;
  bound_model_id: string | null;
  bound_version_id: string | null;
  status: string;
  last_health_status: string | null;
  last_latency_ms: number | null;
  last_checked_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface RankingModelRow {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  slug: string;
  description: string | null;
  source_type: string;
  framework: string;
  objective_preset: string;
  active_version_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface RankingModelVersionRow {
  id: string;
  tenant_id: string;
  model_id: string;
  version: string;
  artifact_format: string;
  artifact_uri: string | null;
  artifact_sha256: string | null;
  artifact_blob_base64: string | null;
  feature_schema_json: string;
  metrics_json: string;
  training_job_id: string | null;
  status: string;
  created_by: string | null;
  created_at: string;
}

export interface RankingTrainingJobRow {
  id: string;
  tenant_id: string;
  project_id: string;
  model_id: string;
  config_json: string;
  dataset_stats_json: string;
  status: string;
  progress_pct: number;
  logs_tail: string | null;
  result_version_id: string | null;
  error_message: string | null;
  created_by: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface SuggestConfigRow {
  id: string;
  tenant_id: string;
  project_id: string;
  enabled: number | boolean;
  mode: string;
  external_endpoint_url: string | null;
  provider_preset: string;
  encrypted_auth_header: string | null;
  transform_config_json: string;
  timeout_ms: number;
  failure_policy: string;
  weights_json: string;
  zero_result_guard_threshold: number;
  lookback_days: number;
  snapshot_json: string;
  snapshot_version: string | null;
  snapshot_updated_at: string | null;
  last_health_status: string | null;
  last_latency_ms: number | null;
  last_checked_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface SuggestDictionaryEntryRow {
  id: string;
  tenant_id: string;
  project_id: string;
  term: string;
  pinyin_override: string | null;
  manual_boost: number;
  category: string | null;
  enabled: number | boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface QuConfigRow {
  id: string;
  tenant_id: string;
  project_id: string;
  enabled: number | boolean;
  mode: string;
  external_endpoint_url: string | null;
  encrypted_auth_header: string | null;
  timeout_ms: number;
  min_recall_fallback: number;
  last_health_status: string | null;
  last_latency_ms: number | null;
  last_checked_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface QuDictionaryEntryRow {
  id: string;
  tenant_id: string;
  project_id: string;
  term: string;
  entity_type: string;
  required: number | boolean;
  weight: number;
  target_fields_json: string;
  sort_field: string | null;
  sort_order: string | null;
  enabled: number | boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface AiAnswerKnowledgeSourceRow {
  id: string;
  tenant_id: string;
  project_id: string;
  slug: string;
  name: string;
  source_type: string;
  provider_preset: string;
  endpoint_url: string | null;
  encrypted_auth_header: string | null;
  config_json: string;
  enabled: number | boolean;
  last_health_status: string | null;
  last_latency_ms: number | null;
  last_checked_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface AiAnswerProfileRow {
  id: string;
  tenant_id: string;
  project_id: string;
  slug: string;
  name: string;
  description: string | null;
  mode: string;
  external_endpoint_url: string | null;
  external_protocol: string;
  encrypted_external_auth: string | null;
  active_version_id: string | null;
  active_version: string | null;
  trigger_policy_json: string;
  guardrails_json: string;
  enabled: number | boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface AiAnswerVersionRow {
  id: string;
  tenant_id: string;
  project_id: string;
  profile_id: string;
  version: string;
  seq: number;
  status: string;
  system_prompt: string;
  user_template: string;
  context_strategy_json: string;
  model_config_json: string;
  trigger_policy_snapshot_json: string;
  guardrails_snapshot_json: string;
  gate_run_id: string | null;
  gate_status: string | null;
  submitted_by: string | null;
  submitted_at: string | null;
  approved_by: string | null;
  approved_at: string | null;
  rejected_by: string | null;
  rejected_at: string | null;
  review_note: string | null;
  published_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface AiAnswerUsageDailyRow {
  id: string;
  tenant_id: string;
  project_id: string;
  profile_id: string;
  day_utc: string;
  requests: number;
  triggered: number;
  abstained: number;
  tokens_used: number;
  cost_usd: number;
  updated_at: string;
}
export interface AgentMessageRow {
  id: string;
  tenant_id: string;
  conversation_id: string;
  role: string;
  parts_json: string;
  usage_json: string | null;
  created_at: string;
}

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function parseEnabledModules(raw: string | null | undefined): EnabledModule[] {
  const parsed = safeJsonParse<unknown>(raw, []);
  if (!Array.isArray(parsed)) return [];
  const valid = new Set<string>(["eval", "cases", "rules", "experiments"]);
  return parsed.filter(
    (value): value is EnabledModule => typeof value === "string" && valid.has(value),
  );
}

export function serializeTenant(row: TenantRow): Tenant {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    enabled_modules: parseEnabledModules(row.enabled_modules),
    settings: safeJsonParse<Record<string, unknown>>(row.settings, {}),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
