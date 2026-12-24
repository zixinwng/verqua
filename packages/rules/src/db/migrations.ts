import type { Dialect, PlatformDatabase } from "@verqua/platform";

export const RULES_MIGRATION_ID = "0001_init";

export const RULES_SQLITE_SQL = `CREATE TABLE IF NOT EXISTS "rule_sets" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "active_ruleset_version" text,
  "next_seq" integer NOT NULL DEFAULT 1,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rule_sets_tenant_project_slug_unique" ON "rule_sets" ("tenant_id", "project_id", "slug");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rule_items" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "ruleset_id" text NOT NULL,
  "type" text NOT NULL,
  "match_mode" text NOT NULL,
  "match_pattern" text NOT NULL DEFAULT '',
  "priority" integer NOT NULL DEFAULT 0,
  "payload_json" text NOT NULL DEFAULT '{}',
  "group_name" text,
  "conditions_json" text NOT NULL DEFAULT '{}',
  "starts_at" text,
  "expires_at" text,
  "enabled" integer NOT NULL DEFAULT 1,
  "source_cluster_id" text,
  "source_case_id" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rule_items_tenant_ruleset_idx" ON "rule_items" ("tenant_id", "ruleset_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rule_releases" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "ruleset_id" text NOT NULL,
  "ruleset_slug" text NOT NULL,
  "ruleset_version" text NOT NULL,
  "seq" integer NOT NULL,
  "target" text NOT NULL DEFAULT 'trafficlab',
  "status" text NOT NULL,
  "compiled_payload_json" text NOT NULL,
  "conflict_summary_json" text NOT NULL DEFAULT '{}',
  "preview_snapshot_json" text,
  "gate_run_id" text,
  "gate_mode" text,
  "gate_verdict" text,
  "gate_result_json" text,
  "linked_experiment_id" text,
  "approval_requested_by" text,
  "approved_by" text,
  "published_by" text,
  "created_at" text NOT NULL,
  "published_at" text,
  "rolled_back_at" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rule_releases_tenant_version_unique" ON "rule_releases" ("tenant_id", "ruleset_version");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rule_releases_tenant_ruleset_seq_unique" ON "rule_releases" ("tenant_id", "ruleset_id", "seq");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rule_releases_tenant_project_idx" ON "rule_releases" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rule_blocklist_entries" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text,
  "blocklist_version" text NOT NULL,
  "seq" integer NOT NULL,
  "dimension" text NOT NULL,
  "value" text NOT NULL,
  "match_mode" text NOT NULL,
  "reason" text NOT NULL,
  "created_by" text NOT NULL,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rule_blocklist_entries_tenant_version_idx" ON "rule_blocklist_entries" ("tenant_id", "blocklist_version");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rule_blocklist_entries_tenant_project_version_idx" ON "rule_blocklist_entries" ("tenant_id", "project_id", "blocklist_version");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rule_approvals" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "ruleset_id" text NOT NULL,
  "ruleset_version" text NOT NULL,
  "status" text NOT NULL DEFAULT 'pending',
  "requested_by" text NOT NULL,
  "requested_at" text NOT NULL,
  "approver_id" text,
  "decided_at" text,
  "comment" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rule_approvals_tenant_version_unique" ON "rule_approvals" ("tenant_id", "ruleset_version");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rule_autopilot_runs" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "kind" text NOT NULL DEFAULT 'run',
  "ruleset_id" text,
  "suggestion_id" text,
  "source_cluster_id" text,
  "source_case_id" text,
  "source_query" text,
  "provider" text NOT NULL DEFAULT 'none',
  "model" text NOT NULL DEFAULT 'none',
  "confidence_max" real NOT NULL DEFAULT 0,
  "status" text NOT NULL,
  "rules_json" text NOT NULL DEFAULT '[]',
  "warnings_json" text NOT NULL DEFAULT '[]',
  "accepted_rules_json" text,
  "accepted_at" text,
  "current_step" text NOT NULL DEFAULT 'queued',
  "steps_json" text NOT NULL DEFAULT '[]',
  "source_ref_json" text NOT NULL DEFAULT '{}',
  "preview_snapshot_json" text,
  "ruleset_version" text,
  "gate_run_id" text,
  "experiment_id" text,
  "error_json" text,
  "triage_json" text,
  "idempotency_key" text,
  "created_by" text NOT NULL,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rule_autopilot_runs_tenant_idempotency_unique" ON "rule_autopilot_runs" ("tenant_id", "idempotency_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rule_autopilot_runs_tenant_kind_idx" ON "rule_autopilot_runs" ("tenant_id", "kind");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rule_autopilot_runs_tenant_project_idx" ON "rule_autopilot_runs" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rule_pipeline_profiles" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "description" text,
  "draft_definition_json" text NOT NULL,
  "active_version" text,
  "next_seq" integer NOT NULL DEFAULT 1,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rule_pipeline_profiles_tenant_project_slug_unique" ON "rule_pipeline_profiles" ("tenant_id", "project_id", "slug");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rule_pipeline_versions" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "profile_id" text NOT NULL,
  "slug" text NOT NULL,
  "pipeline_version" text NOT NULL,
  "seq" integer NOT NULL,
  "definition_json" text NOT NULL,
  "status" text NOT NULL,
  "approval_requested_by" text,
  "approved_by" text,
  "approval_comment" text,
  "requested_at" text,
  "decided_at" text,
  "published_at" text,
  "rolled_back_at" text,
  "linked_experiment_id" text,
  "created_by" text,
  "created_at" text NOT NULL,
  "activated_at" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rule_pipeline_versions_tenant_version_unique" ON "rule_pipeline_versions" ("tenant_id", "pipeline_version");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rule_pipeline_versions_tenant_profile_seq_unique" ON "rule_pipeline_versions" ("tenant_id", "profile_id", "seq");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rule_pipeline_versions_tenant_project_idx" ON "rule_pipeline_versions" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rule_pipeline_ruleset_bindings" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "profile_id" text NOT NULL,
  "ruleset_id" text NOT NULL,
  "priority_order" integer NOT NULL DEFAULT 0,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rule_pipeline_ruleset_bindings_tenant_profile_ruleset_unique" ON "rule_pipeline_ruleset_bindings" ("tenant_id", "profile_id", "ruleset_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rule_pipeline_ruleset_bindings_tenant_profile_order_idx" ON "rule_pipeline_ruleset_bindings" ("tenant_id", "profile_id", "priority_order");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rule_pipeline_ruleset_bindings_tenant_ruleset_idx" ON "rule_pipeline_ruleset_bindings" ("tenant_id", "ruleset_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rule_autopilot_settings" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "mode" text NOT NULL DEFAULT 'suggest',
  "last_patrol_at" text,
  "last_patrol_summary_json" text,
  "updated_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rule_autopilot_settings_tenant_project_unique" ON "rule_autopilot_settings" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rule_autopilot_settings_tenant_project_idx" ON "rule_autopilot_settings" ("tenant_id", "project_id");
`;

export const RULES_PG_SQL = `CREATE TABLE IF NOT EXISTS "rule_sets" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "active_ruleset_version" text,
  "next_seq" integer NOT NULL DEFAULT 1,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rule_sets_tenant_project_slug_unique" ON "rule_sets" ("tenant_id", "project_id", "slug");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rule_items" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "ruleset_id" text NOT NULL,
  "type" text NOT NULL,
  "match_mode" text NOT NULL,
  "match_pattern" text NOT NULL DEFAULT '',
  "priority" integer NOT NULL DEFAULT 0,
  "payload_json" text NOT NULL DEFAULT '{}',
  "group_name" text,
  "conditions_json" text NOT NULL DEFAULT '{}',
  "starts_at" text,
  "expires_at" text,
  "enabled" boolean NOT NULL DEFAULT true,
  "source_cluster_id" text,
  "source_case_id" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rule_items_tenant_ruleset_idx" ON "rule_items" ("tenant_id", "ruleset_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rule_releases" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "ruleset_id" text NOT NULL,
  "ruleset_slug" text NOT NULL,
  "ruleset_version" text NOT NULL,
  "seq" integer NOT NULL,
  "target" text NOT NULL DEFAULT 'trafficlab',
  "status" text NOT NULL,
  "compiled_payload_json" text NOT NULL,
  "conflict_summary_json" text NOT NULL DEFAULT '{}',
  "preview_snapshot_json" text,
  "gate_run_id" text,
  "gate_mode" text,
  "gate_verdict" text,
  "gate_result_json" text,
  "linked_experiment_id" text,
  "approval_requested_by" text,
  "approved_by" text,
  "published_by" text,
  "created_at" text NOT NULL,
  "published_at" text,
  "rolled_back_at" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rule_releases_tenant_version_unique" ON "rule_releases" ("tenant_id", "ruleset_version");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rule_releases_tenant_ruleset_seq_unique" ON "rule_releases" ("tenant_id", "ruleset_id", "seq");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rule_releases_tenant_project_idx" ON "rule_releases" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rule_blocklist_entries" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text,
  "blocklist_version" text NOT NULL,
  "seq" integer NOT NULL,
  "dimension" text NOT NULL,
  "value" text NOT NULL,
  "match_mode" text NOT NULL,
  "reason" text NOT NULL,
  "created_by" text NOT NULL,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rule_blocklist_entries_tenant_version_idx" ON "rule_blocklist_entries" ("tenant_id", "blocklist_version");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rule_blocklist_entries_tenant_project_version_idx" ON "rule_blocklist_entries" ("tenant_id", "project_id", "blocklist_version");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rule_approvals" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "ruleset_id" text NOT NULL,
  "ruleset_version" text NOT NULL,
  "status" text NOT NULL DEFAULT 'pending',
  "requested_by" text NOT NULL,
  "requested_at" text NOT NULL,
  "approver_id" text,
  "decided_at" text,
  "comment" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rule_approvals_tenant_version_unique" ON "rule_approvals" ("tenant_id", "ruleset_version");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rule_autopilot_runs" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "kind" text NOT NULL DEFAULT 'run',
  "ruleset_id" text,
  "suggestion_id" text,
  "source_cluster_id" text,
  "source_case_id" text,
  "source_query" text,
  "provider" text NOT NULL DEFAULT 'none',
  "model" text NOT NULL DEFAULT 'none',
  "confidence_max" real NOT NULL DEFAULT 0,
  "status" text NOT NULL,
  "rules_json" text NOT NULL DEFAULT '[]',
  "warnings_json" text NOT NULL DEFAULT '[]',
  "accepted_rules_json" text,
  "accepted_at" text,
  "current_step" text NOT NULL DEFAULT 'queued',
  "steps_json" text NOT NULL DEFAULT '[]',
  "source_ref_json" text NOT NULL DEFAULT '{}',
  "preview_snapshot_json" text,
  "ruleset_version" text,
  "gate_run_id" text,
  "experiment_id" text,
  "error_json" text,
  "triage_json" text,
  "idempotency_key" text,
  "created_by" text NOT NULL,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rule_autopilot_runs_tenant_idempotency_unique" ON "rule_autopilot_runs" ("tenant_id", "idempotency_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rule_autopilot_runs_tenant_kind_idx" ON "rule_autopilot_runs" ("tenant_id", "kind");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rule_autopilot_runs_tenant_project_idx" ON "rule_autopilot_runs" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rule_pipeline_profiles" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "slug" text NOT NULL,
  "name" text NOT NULL,
  "description" text,
  "draft_definition_json" text NOT NULL,
  "active_version" text,
  "next_seq" integer NOT NULL DEFAULT 1,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rule_pipeline_profiles_tenant_project_slug_unique" ON "rule_pipeline_profiles" ("tenant_id", "project_id", "slug");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rule_pipeline_versions" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "profile_id" text NOT NULL,
  "slug" text NOT NULL,
  "pipeline_version" text NOT NULL,
  "seq" integer NOT NULL,
  "definition_json" text NOT NULL,
  "status" text NOT NULL,
  "approval_requested_by" text,
  "approved_by" text,
  "approval_comment" text,
  "requested_at" text,
  "decided_at" text,
  "published_at" text,
  "rolled_back_at" text,
  "linked_experiment_id" text,
  "created_by" text,
  "created_at" text NOT NULL,
  "activated_at" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rule_pipeline_versions_tenant_version_unique" ON "rule_pipeline_versions" ("tenant_id", "pipeline_version");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rule_pipeline_versions_tenant_profile_seq_unique" ON "rule_pipeline_versions" ("tenant_id", "profile_id", "seq");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rule_pipeline_versions_tenant_project_idx" ON "rule_pipeline_versions" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rule_pipeline_ruleset_bindings" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "profile_id" text NOT NULL,
  "ruleset_id" text NOT NULL,
  "priority_order" integer NOT NULL DEFAULT 0,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rule_pipeline_ruleset_bindings_tenant_profile_ruleset_unique" ON "rule_pipeline_ruleset_bindings" ("tenant_id", "profile_id", "ruleset_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rule_pipeline_ruleset_bindings_tenant_profile_order_idx" ON "rule_pipeline_ruleset_bindings" ("tenant_id", "profile_id", "priority_order");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rule_pipeline_ruleset_bindings_tenant_ruleset_idx" ON "rule_pipeline_ruleset_bindings" ("tenant_id", "ruleset_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "rule_autopilot_settings" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "mode" text NOT NULL DEFAULT 'suggest',
  "last_patrol_at" text,
  "last_patrol_summary_json" text,
  "updated_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "rule_autopilot_settings_tenant_project_unique" ON "rule_autopilot_settings" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rule_autopilot_settings_tenant_project_idx" ON "rule_autopilot_settings" ("tenant_id", "project_id");
`;

export const RULES_MIGRATION_SQL: Record<Dialect, string> = {
  sqlite: RULES_SQLITE_SQL,
  pg: RULES_PG_SQL,
};

export function splitRulesStatements(sql: string): string[] {
  return sql
    .split("--> statement-breakpoint")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
}

export async function applyRulesMigrations(db: PlatformDatabase): Promise<void> {
  for (const statement of splitRulesStatements(RULES_MIGRATION_SQL[db.dialect])) {
    await db.exec(statement);
  }
}
