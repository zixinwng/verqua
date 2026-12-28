import type { Dialect, PlatformDatabase } from "./database.js";
import {
  applyPackageMigrations,
  splitMigrationStatements,
  type MigrationStep,
} from "./migration-runner.js";

export { splitMigrationStatements };
export const BASELINE_MIGRATION_ID = "0001_init";
export const SEARCH_API_KEYS_MIGRATION_ID = "0002_search_api_keys";

/**
 * SQLite/D1 baseline migration. Kept byte-identical (trimmed) with
 * `packages/platform/drizzle/0001_init.sql`; `pnpm build:pg` and the test
 * suite enforce the mirror so Workers bundles never need filesystem access.
 */
export const SQLITE_BASELINE_SQL = `CREATE TABLE IF NOT EXISTS "tenants" (
  "id" text PRIMARY KEY NOT NULL,
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "enabled_modules" text NOT NULL DEFAULT '["eval","cases","rules","experiments"]',
  "settings" text NOT NULL DEFAULT '{}',
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "users" (
  "id" text PRIMARY KEY NOT NULL,
  "email" text NOT NULL,
  "name" text NOT NULL,
  "password_hash" text NOT NULL,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "users_email_unique" ON "users" ("email");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "memberships" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "role" text NOT NULL,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "memberships_tenant_user_unique" ON "memberships" ("tenant_id", "user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "memberships_user_id_idx" ON "memberships" ("user_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "api_tokens" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "name" text NOT NULL,
  "token_hash" text NOT NULL,
  "token_prefix" text NOT NULL,
  "scopes" text NOT NULL DEFAULT '[]',
  "expires_at" text,
  "revoked_at" text,
  "created_by" text,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "api_tokens_token_hash_unique" ON "api_tokens" ("token_hash");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "api_tokens_tenant_id_idx" ON "api_tokens" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "audit_logs" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "actor_id" text,
  "actor_type" text NOT NULL,
  "action" text NOT NULL,
  "resource_type" text NOT NULL,
  "resource_id" text,
  "detail" text,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_logs_tenant_created_idx" ON "audit_logs" ("tenant_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_logs_tenant_action_idx" ON "audit_logs" ("tenant_id", "action");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "connectors" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "name" text NOT NULL,
  "type" text NOT NULL,
  "config_json" text NOT NULL DEFAULT '{}',
  "encrypted_secrets" text,
  "is_default" integer NOT NULL DEFAULT 0,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "connectors_tenant_id_idx" ON "connectors" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "projects" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "description" text,
  "primary_connector_id" text REFERENCES "connectors"("id"),
  "staging_connector_id" text REFERENCES "connectors"("id"),
  "field_mapping_json" text NOT NULL DEFAULT '{}',
  "approval_policy_json" text NOT NULL DEFAULT '{}',
  "ai_capabilities_json" text NOT NULL DEFAULT '{}',
  "status" text NOT NULL DEFAULT 'active',
  "is_default" integer NOT NULL DEFAULT 0,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "projects_tenant_slug_unique" ON "projects" ("tenant_id", "slug");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "projects_tenant_status_idx" ON "projects" ("tenant_id", "status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "llm_providers" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "name" text NOT NULL,
  "kind" text NOT NULL,
  "base_url" text,
  "model" text NOT NULL,
  "encrypted_api_key" text,
  "is_default" integer NOT NULL DEFAULT 0,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "llm_providers_tenant_id_idx" ON "llm_providers" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "outbound_webhooks" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "name" text NOT NULL,
  "url" text NOT NULL,
  "events" text NOT NULL DEFAULT '[]',
  "encrypted_secret" text NOT NULL,
  "enabled" integer NOT NULL DEFAULT 1,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outbound_webhooks_tenant_id_idx" ON "outbound_webhooks" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "webhook_deliveries" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "delivery_id" text NOT NULL,
  "source" text NOT NULL,
  "event" text NOT NULL,
  "status" text NOT NULL,
  "created_at" text NOT NULL,
  "expires_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "webhook_deliveries_tenant_source_delivery_unique" ON "webhook_deliveries" ("tenant_id", "source", "delivery_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "query_sets" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "name" text NOT NULL,
  "slug" text NOT NULL,
  "kind" text NOT NULL,
  "version" integer NOT NULL DEFAULT 1,
  "method" text NOT NULL DEFAULT 'manual',
  "spec_json" text,
  "description" text,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "query_sets_tenant_project_slug_unique" ON "query_sets" ("tenant_id", "project_id", "slug");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "query_sets_project_id_idx" ON "query_sets" ("project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "query_set_items" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "query_set_id" text NOT NULL REFERENCES "query_sets"("id") ON DELETE CASCADE,
  "query" text NOT NULL,
  "query_hash" text NOT NULL,
  "category" text,
  "daily_pv" integer,
  "stratum" text,
  "inclusion_prob" real,
  "tags_json" text NOT NULL DEFAULT '[]',
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "query_set_items_query_set_hash_unique" ON "query_set_items" ("query_set_id", "query_hash");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "query_set_items_query_set_id_idx" ON "query_set_items" ("query_set_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "project_memberships" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "user_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "role" text NOT NULL,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "project_memberships_project_user_unique" ON "project_memberships" ("project_id", "user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "project_memberships_user_id_idx" ON "project_memberships" ("user_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "gateway_nodes" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "node_id" text NOT NULL,
  "host" text NOT NULL,
  "admin_url" text,
  "project_slugs_json" text NOT NULL DEFAULT '[]',
  "active_versions_json" text NOT NULL DEFAULT '{}',
  "blocklist_version" text,
  "fail_open_count" integer NOT NULL DEFAULT 0,
  "total_requests" integer NOT NULL DEFAULT 0,
  "last_heartbeat_at" text NOT NULL,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "gateway_nodes_tenant_node_unique" ON "gateway_nodes" ("tenant_id", "node_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gateway_nodes_tenant_id_idx" ON "gateway_nodes" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "change_requests" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text,
  "kind" text NOT NULL,
  "risk_level" text NOT NULL DEFAULT 'medium',
  "title" text NOT NULL,
  "summary" text,
  "diff_json" text,
  "payload_json" text NOT NULL DEFAULT '{}',
  "proposer_type" text NOT NULL,
  "proposer_id" text,
  "status" text NOT NULL DEFAULT 'pending',
  "expires_at" text,
  "decided_by" text,
  "decided_at" text,
  "decision_note" text,
  "applied_by" text,
  "applied_at" text,
  "apply_result_json" text,
  "apply_error" text,
  "idempotency_key" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "change_requests_tenant_status_idx" ON "change_requests" ("tenant_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "change_requests_tenant_project_status_idx" ON "change_requests" ("tenant_id", "project_id", "status");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "change_requests_tenant_idempotency_unique" ON "change_requests" ("tenant_id", "idempotency_key");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_conversations" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text REFERENCES "projects"("id"),
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "title" text NOT NULL,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_conversations_tenant_user_updated_idx" ON "agent_conversations" ("tenant_id", "user_id", "updated_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_messages" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "conversation_id" text NOT NULL REFERENCES "agent_conversations"("id") ON DELETE CASCADE,
  "role" text NOT NULL,
  "parts_json" text NOT NULL DEFAULT '[]',
  "usage_json" text,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_messages_conversation_created_idx" ON "agent_messages" ("conversation_id", "created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ranking_endpoints" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "slug" text NOT NULL,
  "stage_kind" text NOT NULL,
  "provider_mode" text NOT NULL DEFAULT 'verqua_ranker',
  "endpoint_url" text NOT NULL,
  "encrypted_auth_header" text,
  "timeout_ms" integer NOT NULL DEFAULT 150,
  "failure_policy" text NOT NULL DEFAULT 'fail_open',
  "feature_fields_json" text NOT NULL DEFAULT '[]',
  "transform_config_json" text NOT NULL DEFAULT '{}',
  "bound_model_id" text,
  "bound_version_id" text,
  "status" text NOT NULL DEFAULT 'active',
  "last_health_status" text,
  "last_latency_ms" integer,
  "last_checked_at" text,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ranking_endpoints_project_slug_unique" ON "ranking_endpoints" ("project_id", "slug");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ranking_endpoints_tenant_project_idx" ON "ranking_endpoints" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ranking_models" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "slug" text NOT NULL,
  "description" text,
  "source_type" text NOT NULL,
  "framework" text NOT NULL,
  "objective_preset" text NOT NULL DEFAULT 'ctr',
  "active_version_id" text,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ranking_models_project_slug_unique" ON "ranking_models" ("project_id", "slug");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ranking_models_tenant_project_idx" ON "ranking_models" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ranking_model_versions" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "model_id" text NOT NULL REFERENCES "ranking_models"("id") ON DELETE CASCADE,
  "version" text NOT NULL,
  "artifact_format" text NOT NULL,
  "artifact_uri" text,
  "artifact_sha256" text,
  "artifact_blob_base64" text,
  "feature_schema_json" text NOT NULL DEFAULT '[]',
  "metrics_json" text NOT NULL DEFAULT '{}',
  "training_job_id" text,
  "status" text NOT NULL DEFAULT 'ready',
  "created_by" text,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ranking_model_versions_model_version_unique" ON "ranking_model_versions" ("model_id", "version");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ranking_model_versions_tenant_model_idx" ON "ranking_model_versions" ("tenant_id", "model_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ranking_training_jobs" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "model_id" text NOT NULL REFERENCES "ranking_models"("id") ON DELETE CASCADE,
  "config_json" text NOT NULL DEFAULT '{}',
  "dataset_stats_json" text NOT NULL DEFAULT '{}',
  "status" text NOT NULL DEFAULT 'queued',
  "progress_pct" integer NOT NULL DEFAULT 0,
  "logs_tail" text,
  "result_version_id" text,
  "error_message" text,
  "created_by" text,
  "created_at" text NOT NULL,
  "finished_at" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ranking_training_jobs_tenant_project_idx" ON "ranking_training_jobs" ("tenant_id", "project_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ranking_training_jobs_model_idx" ON "ranking_training_jobs" ("model_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "suggest_configs" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "enabled" integer NOT NULL DEFAULT 0,
  "mode" text NOT NULL DEFAULT 'builtin',
  "external_endpoint_url" text,
  "provider_preset" text NOT NULL DEFAULT 'verqua_v1',
  "encrypted_auth_header" text,
  "transform_config_json" text NOT NULL DEFAULT '{}',
  "timeout_ms" integer NOT NULL DEFAULT 40,
  "failure_policy" text NOT NULL DEFAULT 'fail_open',
  "weights_json" text NOT NULL DEFAULT '{"pv":0.55,"ctr":0.25,"manual":0.2}',
  "zero_result_guard_threshold" real NOT NULL DEFAULT 0.5,
  "lookback_days" integer NOT NULL DEFAULT 30,
  "snapshot_json" text NOT NULL DEFAULT '[]',
  "snapshot_version" text,
  "snapshot_updated_at" text,
  "last_health_status" text,
  "last_latency_ms" real,
  "last_checked_at" text,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "suggest_configs_project_unique" ON "suggest_configs" ("project_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "suggest_configs_tenant_project_idx" ON "suggest_configs" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "suggest_dictionary_entries" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "term" text NOT NULL,
  "pinyin_override" text,
  "manual_boost" real NOT NULL DEFAULT 1,
  "category" text,
  "enabled" integer NOT NULL DEFAULT 1,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "suggest_dictionary_entries_project_term_unique" ON "suggest_dictionary_entries" ("project_id", "term");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "suggest_dictionary_entries_tenant_project_idx" ON "suggest_dictionary_entries" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "qu_configs" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "enabled" integer NOT NULL DEFAULT 0,
  "mode" text NOT NULL DEFAULT 'builtin',
  "external_endpoint_url" text,
  "encrypted_auth_header" text,
  "timeout_ms" integer NOT NULL DEFAULT 150,
  "min_recall_fallback" integer NOT NULL DEFAULT 1,
  "last_health_status" text,
  "last_latency_ms" real,
  "last_checked_at" text,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "qu_configs_project_unique" ON "qu_configs" ("project_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "qu_configs_tenant_project_idx" ON "qu_configs" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "qu_dictionary_entries" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "term" text NOT NULL,
  "entity_type" text NOT NULL,
  "required" integer NOT NULL DEFAULT 1,
  "weight" real NOT NULL DEFAULT 2,
  "target_fields_json" text NOT NULL DEFAULT '[]',
  "sort_field" text,
  "sort_order" text,
  "enabled" integer NOT NULL DEFAULT 1,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "qu_dictionary_entries_project_term_unique" ON "qu_dictionary_entries" ("project_id", "term");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "qu_dictionary_entries_tenant_project_idx" ON "qu_dictionary_entries" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_answer_knowledge_sources" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "source_type" text NOT NULL,
  "provider_preset" text NOT NULL DEFAULT 'verqua_kb_v1',
  "endpoint_url" text,
  "encrypted_auth_header" text,
  "config_json" text NOT NULL DEFAULT '{}',
  "enabled" integer NOT NULL DEFAULT 1,
  "last_health_status" text,
  "last_latency_ms" real,
  "last_checked_at" text,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_answer_knowledge_sources_project_slug_unique" ON "ai_answer_knowledge_sources" ("project_id", "slug");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_answer_knowledge_sources_tenant_project_idx" ON "ai_answer_knowledge_sources" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_answer_profiles" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "description" text,
  "mode" text NOT NULL DEFAULT 'builtin_rag',
  "external_endpoint_url" text,
  "external_protocol" text NOT NULL DEFAULT 'verqua_ai_answer_v1_sse',
  "encrypted_external_auth" text,
  "active_version_id" text,
  "active_version" text,
  "trigger_policy_json" text NOT NULL DEFAULT '{}',
  "guardrails_json" text NOT NULL DEFAULT '{}',
  "enabled" integer NOT NULL DEFAULT 1,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_answer_profiles_project_slug_unique" ON "ai_answer_profiles" ("project_id", "slug");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_answer_profiles_tenant_project_idx" ON "ai_answer_profiles" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_answer_versions" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "profile_id" text NOT NULL REFERENCES "ai_answer_profiles"("id") ON DELETE CASCADE,
  "version" text NOT NULL,
  "seq" integer NOT NULL,
  "status" text NOT NULL DEFAULT 'draft',
  "system_prompt" text NOT NULL DEFAULT '',
  "user_template" text NOT NULL DEFAULT '',
  "context_strategy_json" text NOT NULL DEFAULT '{}',
  "model_config_json" text NOT NULL DEFAULT '{}',
  "trigger_policy_snapshot_json" text NOT NULL DEFAULT '{}',
  "guardrails_snapshot_json" text NOT NULL DEFAULT '{}',
  "gate_run_id" text,
  "gate_status" text,
  "submitted_by" text,
  "submitted_at" text,
  "approved_by" text,
  "approved_at" text,
  "rejected_by" text,
  "rejected_at" text,
  "review_note" text,
  "published_at" text,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_answer_versions_project_version_unique" ON "ai_answer_versions" ("project_id", "version");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_answer_versions_profile_seq_unique" ON "ai_answer_versions" ("profile_id", "seq");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_answer_versions_tenant_project_status_idx" ON "ai_answer_versions" ("tenant_id", "project_id", "status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_answer_usage_daily" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "profile_id" text NOT NULL,
  "day_utc" text NOT NULL,
  "requests" integer NOT NULL DEFAULT 0,
  "triggered" integer NOT NULL DEFAULT 0,
  "abstained" integer NOT NULL DEFAULT 0,
  "tokens_used" integer NOT NULL DEFAULT 0,
  "cost_usd" real NOT NULL DEFAULT 0,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_answer_usage_daily_identity_unique" ON "ai_answer_usage_daily" ("project_id", "profile_id", "day_utc");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_answer_usage_daily_tenant_project_day_idx" ON "ai_answer_usage_daily" ("tenant_id", "project_id", "day_utc");
`;

/** PostgreSQL baseline migration. Mirrors `packages/platform/drizzle-pg/0001_init.sql`. */
export const PG_BASELINE_SQL = `CREATE TABLE IF NOT EXISTS "tenants" (
  "id" text PRIMARY KEY NOT NULL,
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "enabled_modules" text NOT NULL DEFAULT '["eval","cases","rules","experiments"]',
  "settings" text NOT NULL DEFAULT '{}',
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "users" (
  "id" text PRIMARY KEY NOT NULL,
  "email" text NOT NULL,
  "name" text NOT NULL,
  "password_hash" text NOT NULL,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "users_email_unique" ON "users" ("email");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "memberships" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "role" text NOT NULL,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "memberships_tenant_user_unique" ON "memberships" ("tenant_id", "user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "memberships_user_id_idx" ON "memberships" ("user_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "api_tokens" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "name" text NOT NULL,
  "token_hash" text NOT NULL,
  "token_prefix" text NOT NULL,
  "scopes" text NOT NULL DEFAULT '[]',
  "expires_at" text,
  "revoked_at" text,
  "created_by" text,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "api_tokens_token_hash_unique" ON "api_tokens" ("token_hash");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "api_tokens_tenant_id_idx" ON "api_tokens" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "audit_logs" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "actor_id" text,
  "actor_type" text NOT NULL,
  "action" text NOT NULL,
  "resource_type" text NOT NULL,
  "resource_id" text,
  "detail" text,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_logs_tenant_created_idx" ON "audit_logs" ("tenant_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "audit_logs_tenant_action_idx" ON "audit_logs" ("tenant_id", "action");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "connectors" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "name" text NOT NULL,
  "type" text NOT NULL,
  "config_json" text NOT NULL DEFAULT '{}',
  "encrypted_secrets" text,
  "is_default" boolean NOT NULL DEFAULT false,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "connectors_tenant_id_idx" ON "connectors" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "projects" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "description" text,
  "primary_connector_id" text REFERENCES "connectors"("id"),
  "staging_connector_id" text REFERENCES "connectors"("id"),
  "field_mapping_json" text NOT NULL DEFAULT '{}',
  "approval_policy_json" text NOT NULL DEFAULT '{}',
  "ai_capabilities_json" text NOT NULL DEFAULT '{}',
  "status" text NOT NULL DEFAULT 'active',
  "is_default" boolean NOT NULL DEFAULT false,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "projects_tenant_slug_unique" ON "projects" ("tenant_id", "slug");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "projects_tenant_status_idx" ON "projects" ("tenant_id", "status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "llm_providers" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "name" text NOT NULL,
  "kind" text NOT NULL,
  "base_url" text,
  "model" text NOT NULL,
  "encrypted_api_key" text,
  "is_default" boolean NOT NULL DEFAULT false,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "llm_providers_tenant_id_idx" ON "llm_providers" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "outbound_webhooks" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "name" text NOT NULL,
  "url" text NOT NULL,
  "events" text NOT NULL DEFAULT '[]',
  "encrypted_secret" text NOT NULL,
  "enabled" boolean NOT NULL DEFAULT true,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "outbound_webhooks_tenant_id_idx" ON "outbound_webhooks" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "webhook_deliveries" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "delivery_id" text NOT NULL,
  "source" text NOT NULL,
  "event" text NOT NULL,
  "status" text NOT NULL,
  "created_at" text NOT NULL,
  "expires_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "webhook_deliveries_tenant_source_delivery_unique" ON "webhook_deliveries" ("tenant_id", "source", "delivery_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "query_sets" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "name" text NOT NULL,
  "slug" text NOT NULL,
  "kind" text NOT NULL,
  "version" integer NOT NULL DEFAULT 1,
  "method" text NOT NULL DEFAULT 'manual',
  "spec_json" text,
  "description" text,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "query_sets_tenant_project_slug_unique" ON "query_sets" ("tenant_id", "project_id", "slug");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "query_sets_project_id_idx" ON "query_sets" ("project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "query_set_items" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "query_set_id" text NOT NULL REFERENCES "query_sets"("id") ON DELETE CASCADE,
  "query" text NOT NULL,
  "query_hash" text NOT NULL,
  "category" text,
  "daily_pv" integer,
  "stratum" text,
  "inclusion_prob" real,
  "tags_json" text NOT NULL DEFAULT '[]',
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "query_set_items_query_set_hash_unique" ON "query_set_items" ("query_set_id", "query_hash");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "query_set_items_query_set_id_idx" ON "query_set_items" ("query_set_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "project_memberships" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "user_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "role" text NOT NULL,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "project_memberships_project_user_unique" ON "project_memberships" ("project_id", "user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "project_memberships_user_id_idx" ON "project_memberships" ("user_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "gateway_nodes" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "node_id" text NOT NULL,
  "host" text NOT NULL,
  "admin_url" text,
  "project_slugs_json" text NOT NULL DEFAULT '[]',
  "active_versions_json" text NOT NULL DEFAULT '{}',
  "blocklist_version" text,
  "fail_open_count" integer NOT NULL DEFAULT 0,
  "total_requests" integer NOT NULL DEFAULT 0,
  "last_heartbeat_at" text NOT NULL,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "gateway_nodes_tenant_node_unique" ON "gateway_nodes" ("tenant_id", "node_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "gateway_nodes_tenant_id_idx" ON "gateway_nodes" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "change_requests" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text,
  "kind" text NOT NULL,
  "risk_level" text NOT NULL DEFAULT 'medium',
  "title" text NOT NULL,
  "summary" text,
  "diff_json" text,
  "payload_json" text NOT NULL DEFAULT '{}',
  "proposer_type" text NOT NULL,
  "proposer_id" text,
  "status" text NOT NULL DEFAULT 'pending',
  "expires_at" text,
  "decided_by" text,
  "decided_at" text,
  "decision_note" text,
  "applied_by" text,
  "applied_at" text,
  "apply_result_json" text,
  "apply_error" text,
  "idempotency_key" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "change_requests_tenant_status_idx" ON "change_requests" ("tenant_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "change_requests_tenant_project_status_idx" ON "change_requests" ("tenant_id", "project_id", "status");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "change_requests_tenant_idempotency_unique" ON "change_requests" ("tenant_id", "idempotency_key");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_conversations" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text REFERENCES "projects"("id"),
  "user_id" text NOT NULL REFERENCES "users"("id"),
  "title" text NOT NULL,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_conversations_tenant_user_updated_idx" ON "agent_conversations" ("tenant_id", "user_id", "updated_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "agent_messages" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "conversation_id" text NOT NULL REFERENCES "agent_conversations"("id") ON DELETE CASCADE,
  "role" text NOT NULL,
  "parts_json" text NOT NULL DEFAULT '[]',
  "usage_json" text,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "agent_messages_conversation_created_idx" ON "agent_messages" ("conversation_id", "created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ranking_endpoints" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "slug" text NOT NULL,
  "stage_kind" text NOT NULL,
  "provider_mode" text NOT NULL DEFAULT 'verqua_ranker',
  "endpoint_url" text NOT NULL,
  "encrypted_auth_header" text,
  "timeout_ms" integer NOT NULL DEFAULT 150,
  "failure_policy" text NOT NULL DEFAULT 'fail_open',
  "feature_fields_json" text NOT NULL DEFAULT '[]',
  "transform_config_json" text NOT NULL DEFAULT '{}',
  "bound_model_id" text,
  "bound_version_id" text,
  "status" text NOT NULL DEFAULT 'active',
  "last_health_status" text,
  "last_latency_ms" integer,
  "last_checked_at" text,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ranking_endpoints_project_slug_unique" ON "ranking_endpoints" ("project_id", "slug");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ranking_endpoints_tenant_project_idx" ON "ranking_endpoints" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ranking_models" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "slug" text NOT NULL,
  "description" text,
  "source_type" text NOT NULL,
  "framework" text NOT NULL,
  "objective_preset" text NOT NULL DEFAULT 'ctr',
  "active_version_id" text,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ranking_models_project_slug_unique" ON "ranking_models" ("project_id", "slug");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ranking_models_tenant_project_idx" ON "ranking_models" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ranking_model_versions" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "model_id" text NOT NULL REFERENCES "ranking_models"("id") ON DELETE CASCADE,
  "version" text NOT NULL,
  "artifact_format" text NOT NULL,
  "artifact_uri" text,
  "artifact_sha256" text,
  "artifact_blob_base64" text,
  "feature_schema_json" text NOT NULL DEFAULT '[]',
  "metrics_json" text NOT NULL DEFAULT '{}',
  "training_job_id" text,
  "status" text NOT NULL DEFAULT 'ready',
  "created_by" text,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ranking_model_versions_model_version_unique" ON "ranking_model_versions" ("model_id", "version");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ranking_model_versions_tenant_model_idx" ON "ranking_model_versions" ("tenant_id", "model_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ranking_training_jobs" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "model_id" text NOT NULL REFERENCES "ranking_models"("id") ON DELETE CASCADE,
  "config_json" text NOT NULL DEFAULT '{}',
  "dataset_stats_json" text NOT NULL DEFAULT '{}',
  "status" text NOT NULL DEFAULT 'queued',
  "progress_pct" integer NOT NULL DEFAULT 0,
  "logs_tail" text,
  "result_version_id" text,
  "error_message" text,
  "created_by" text,
  "created_at" text NOT NULL,
  "finished_at" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ranking_training_jobs_tenant_project_idx" ON "ranking_training_jobs" ("tenant_id", "project_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ranking_training_jobs_model_idx" ON "ranking_training_jobs" ("model_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "suggest_configs" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "enabled" boolean NOT NULL DEFAULT false,
  "mode" text NOT NULL DEFAULT 'builtin',
  "external_endpoint_url" text,
  "provider_preset" text NOT NULL DEFAULT 'verqua_v1',
  "encrypted_auth_header" text,
  "transform_config_json" text NOT NULL DEFAULT '{}',
  "timeout_ms" integer NOT NULL DEFAULT 40,
  "failure_policy" text NOT NULL DEFAULT 'fail_open',
  "weights_json" text NOT NULL DEFAULT '{"pv":0.55,"ctr":0.25,"manual":0.2}',
  "zero_result_guard_threshold" real NOT NULL DEFAULT 0.5,
  "lookback_days" integer NOT NULL DEFAULT 30,
  "snapshot_json" text NOT NULL DEFAULT '[]',
  "snapshot_version" text,
  "snapshot_updated_at" text,
  "last_health_status" text,
  "last_latency_ms" real,
  "last_checked_at" text,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "suggest_configs_project_unique" ON "suggest_configs" ("project_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "suggest_configs_tenant_project_idx" ON "suggest_configs" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "suggest_dictionary_entries" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "term" text NOT NULL,
  "pinyin_override" text,
  "manual_boost" real NOT NULL DEFAULT 1,
  "category" text,
  "enabled" boolean NOT NULL DEFAULT true,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "suggest_dictionary_entries_project_term_unique" ON "suggest_dictionary_entries" ("project_id", "term");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "suggest_dictionary_entries_tenant_project_idx" ON "suggest_dictionary_entries" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "qu_configs" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "enabled" boolean NOT NULL DEFAULT false,
  "mode" text NOT NULL DEFAULT 'builtin',
  "external_endpoint_url" text,
  "encrypted_auth_header" text,
  "timeout_ms" integer NOT NULL DEFAULT 150,
  "min_recall_fallback" integer NOT NULL DEFAULT 1,
  "last_health_status" text,
  "last_latency_ms" real,
  "last_checked_at" text,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "qu_configs_project_unique" ON "qu_configs" ("project_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "qu_configs_tenant_project_idx" ON "qu_configs" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "qu_dictionary_entries" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "term" text NOT NULL,
  "entity_type" text NOT NULL,
  "required" boolean NOT NULL DEFAULT true,
  "weight" real NOT NULL DEFAULT 2,
  "target_fields_json" text NOT NULL DEFAULT '[]',
  "sort_field" text,
  "sort_order" text,
  "enabled" boolean NOT NULL DEFAULT true,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "qu_dictionary_entries_project_term_unique" ON "qu_dictionary_entries" ("project_id", "term");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "qu_dictionary_entries_tenant_project_idx" ON "qu_dictionary_entries" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_answer_knowledge_sources" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "source_type" text NOT NULL,
  "provider_preset" text NOT NULL DEFAULT 'verqua_kb_v1',
  "endpoint_url" text,
  "encrypted_auth_header" text,
  "config_json" text NOT NULL DEFAULT '{}',
  "enabled" boolean NOT NULL DEFAULT true,
  "last_health_status" text,
  "last_latency_ms" real,
  "last_checked_at" text,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_answer_knowledge_sources_project_slug_unique" ON "ai_answer_knowledge_sources" ("project_id", "slug");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_answer_knowledge_sources_tenant_project_idx" ON "ai_answer_knowledge_sources" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_answer_profiles" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "description" text,
  "mode" text NOT NULL DEFAULT 'builtin_rag',
  "external_endpoint_url" text,
  "external_protocol" text NOT NULL DEFAULT 'verqua_ai_answer_v1_sse',
  "encrypted_external_auth" text,
  "active_version_id" text,
  "active_version" text,
  "trigger_policy_json" text NOT NULL DEFAULT '{}',
  "guardrails_json" text NOT NULL DEFAULT '{}',
  "enabled" boolean NOT NULL DEFAULT true,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_answer_profiles_project_slug_unique" ON "ai_answer_profiles" ("project_id", "slug");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_answer_profiles_tenant_project_idx" ON "ai_answer_profiles" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_answer_versions" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL REFERENCES "projects"("id") ON DELETE CASCADE,
  "profile_id" text NOT NULL REFERENCES "ai_answer_profiles"("id") ON DELETE CASCADE,
  "version" text NOT NULL,
  "seq" integer NOT NULL,
  "status" text NOT NULL DEFAULT 'draft',
  "system_prompt" text NOT NULL DEFAULT '',
  "user_template" text NOT NULL DEFAULT '',
  "context_strategy_json" text NOT NULL DEFAULT '{}',
  "model_config_json" text NOT NULL DEFAULT '{}',
  "trigger_policy_snapshot_json" text NOT NULL DEFAULT '{}',
  "guardrails_snapshot_json" text NOT NULL DEFAULT '{}',
  "gate_run_id" text,
  "gate_status" text,
  "submitted_by" text,
  "submitted_at" text,
  "approved_by" text,
  "approved_at" text,
  "rejected_by" text,
  "rejected_at" text,
  "review_note" text,
  "published_at" text,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_answer_versions_project_version_unique" ON "ai_answer_versions" ("project_id", "version");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_answer_versions_profile_seq_unique" ON "ai_answer_versions" ("profile_id", "seq");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_answer_versions_tenant_project_status_idx" ON "ai_answer_versions" ("tenant_id", "project_id", "status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ai_answer_usage_daily" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "profile_id" text NOT NULL,
  "day_utc" text NOT NULL,
  "requests" integer NOT NULL DEFAULT 0,
  "triggered" integer NOT NULL DEFAULT 0,
  "abstained" integer NOT NULL DEFAULT 0,
  "tokens_used" integer NOT NULL DEFAULT 0,
  "cost_usd" real NOT NULL DEFAULT 0,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ai_answer_usage_daily_identity_unique" ON "ai_answer_usage_daily" ("project_id", "profile_id", "day_utc");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ai_answer_usage_daily_tenant_project_day_idx" ON "ai_answer_usage_daily" ("tenant_id", "project_id", "day_utc");
`;

export const SQLITE_0002_SEARCH_API_KEYS_SQL = `ALTER TABLE "projects" ADD COLUMN "gateway_public_url" text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "search_api_keys" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "name" text NOT NULL,
  "key_prefix" text NOT NULL,
  "key_hash" text NOT NULL,
  "scopes" text NOT NULL DEFAULT '["search","suggest","ai_answer","events"]',
  "expires_at" text,
  "revoked_at" text,
  "last_used_at" text,
  "created_by" text,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "search_api_keys_key_hash_unique" ON "search_api_keys" ("key_hash");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "search_api_keys_tenant_project_idx" ON "search_api_keys" ("tenant_id", "project_id");
`;

export const PG_0002_SEARCH_API_KEYS_SQL = `ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "gateway_public_url" text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "search_api_keys" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "name" text NOT NULL,
  "key_prefix" text NOT NULL,
  "key_hash" text NOT NULL,
  "scopes" text NOT NULL DEFAULT '["search","suggest","ai_answer","events"]',
  "expires_at" text,
  "revoked_at" text,
  "last_used_at" text,
  "created_by" text,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "search_api_keys_key_hash_unique" ON "search_api_keys" ("key_hash");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "search_api_keys_tenant_project_idx" ON "search_api_keys" ("tenant_id", "project_id");
`;

export const BASELINE_SQL: Record<Dialect, string> = {
  sqlite: SQLITE_BASELINE_SQL,
  pg: PG_BASELINE_SQL,
};

export const PERSONALIZATION_MIGRATION_ID = "0003_personalization";

export const SQLITE_0003_PERSONALIZATION_SQL = `CREATE TABLE IF NOT EXISTS "personalization_profile_providers" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "name" text NOT NULL,
  "mode" text NOT NULL,
  "endpoint_url" text,
  "encrypted_auth_header" text,
  "timeout_ms" integer NOT NULL DEFAULT 40,
  "cache_ttl_sec" integer NOT NULL DEFAULT 60,
  "failure_policy" text NOT NULL DEFAULT 'fail_open',
  "status" text NOT NULL DEFAULT 'active',
  "last_health_status" text,
  "last_latency_ms" integer,
  "last_checked_at" text,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "personalization_profile_providers_tenant_project_idx" ON "personalization_profile_providers" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "personalization_profile_providers_project_status_idx" ON "personalization_profile_providers" ("project_id", "status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "personalization_settings" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "mode" text NOT NULL DEFAULT 'off',
  "profile_merge_mode" text NOT NULL DEFAULT 'merge',
  "active_provider_id" text,
  "config_json" text NOT NULL DEFAULT '{}',
  "ttl_days" integer NOT NULL DEFAULT 30,
  "updated_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "personalization_settings_project_unique" ON "personalization_settings" ("tenant_id", "project_id");
`;

export const PG_0003_PERSONALIZATION_SQL = `CREATE TABLE IF NOT EXISTS "personalization_profile_providers" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "name" text NOT NULL,
  "mode" text NOT NULL,
  "endpoint_url" text,
  "encrypted_auth_header" text,
  "timeout_ms" integer NOT NULL DEFAULT 40,
  "cache_ttl_sec" integer NOT NULL DEFAULT 60,
  "failure_policy" text NOT NULL DEFAULT 'fail_open',
  "status" text NOT NULL DEFAULT 'active',
  "last_health_status" text,
  "last_latency_ms" integer,
  "last_checked_at" text,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "personalization_profile_providers_tenant_project_idx" ON "personalization_profile_providers" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "personalization_profile_providers_project_status_idx" ON "personalization_profile_providers" ("project_id", "status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "personalization_settings" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "mode" text NOT NULL DEFAULT 'off',
  "profile_merge_mode" text NOT NULL DEFAULT 'merge',
  "active_provider_id" text,
  "config_json" text NOT NULL DEFAULT '{}',
  "ttl_days" integer NOT NULL DEFAULT 30,
  "updated_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "personalization_settings_project_unique" ON "personalization_settings" ("tenant_id", "project_id");
`;

export const RANKING_PERSONALIZATION_MIGRATION_ID = "0004_ranking_personalization";

export const SQLITE_0004_RANKING_PERSONALIZATION_SQL = `ALTER TABLE "ranking_endpoints" ADD COLUMN "supports_personalization" integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE "ranking_endpoints" ADD COLUMN "profile_fields_json" text NOT NULL DEFAULT '[]';
`;

export const PG_0004_RANKING_PERSONALIZATION_SQL = `ALTER TABLE "ranking_endpoints" ADD COLUMN IF NOT EXISTS "supports_personalization" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE "ranking_endpoints" ADD COLUMN IF NOT EXISTS "profile_fields_json" text NOT NULL DEFAULT '[]';
`;

export const PLATFORM_MIGRATIONS: readonly MigrationStep[] = [
  {
    id: BASELINE_MIGRATION_ID,
    sql: BASELINE_SQL,
    baselineTable: "ai_answer_usage_daily",
  },
  {
    id: SEARCH_API_KEYS_MIGRATION_ID,
    sql: {
      sqlite: SQLITE_0002_SEARCH_API_KEYS_SQL,
      pg: PG_0002_SEARCH_API_KEYS_SQL,
    },
  },
  {
    id: PERSONALIZATION_MIGRATION_ID,
    sql: {
      sqlite: SQLITE_0003_PERSONALIZATION_SQL,
      pg: PG_0003_PERSONALIZATION_SQL,
    },
  },
  {
    id: RANKING_PERSONALIZATION_MIGRATION_ID,
    sql: {
      sqlite: SQLITE_0004_RANKING_PERSONALIZATION_SQL,
      pg: PG_0004_RANKING_PERSONALIZATION_SQL,
    },
  },
];

/**
 * Applies ordered platform migrations tracked by `_verqua_migrations`.
 * Pre-ledger databases that already have `ai_answer_usage_daily` adopt
 * `0001_init` without replaying baseline DDL and only run `0002+`.
 */
export async function applyMigrations(db: PlatformDatabase): Promise<void> {
  await applyPackageMigrations(db, "platform", PLATFORM_MIGRATIONS);
  // Legacy compatibility for partial pre-`ai_capabilities_json` test fixtures.
  if (db.dialect === "sqlite") {
    const columns = await db.all<{ name: string }>('PRAGMA table_info("projects")');
    if (columns.length > 0 && !columns.some((col) => col.name === "ai_capabilities_json")) {
      await db.run(
        `ALTER TABLE "projects" ADD COLUMN "ai_capabilities_json" text NOT NULL DEFAULT '{}'`,
      );
    }
  } else {
    await db.run(
      `ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "ai_capabilities_json" text NOT NULL DEFAULT '{}'`,
    );
  }
}
