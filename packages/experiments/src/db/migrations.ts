import {
  applyPackageMigrations,
  type Dialect,
  type MigrationStep,
  type PlatformDatabase,
} from "@verqua/platform";

export const EXPERIMENT_MIGRATION_ID = "0001_init";

/** SQLite/D1 baseline migration. Mirrors packages/experiments/drizzle/0001_init.sql. */
export const EXP_SQLITE_INIT_SQL = `CREATE TABLE IF NOT EXISTS "exp_layers" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "name" text NOT NULL,
  "description" text,
  "salt" text NOT NULL,
  "allocation_version" integer NOT NULL DEFAULT 0,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "exp_layers_tenant_project_name_unique" ON "exp_layers" ("tenant_id", "project_id", "name");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "exp_experiments" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "layer_id" text NOT NULL REFERENCES "exp_layers"("id"),
  "name" text NOT NULL,
  "description" text,
  "status" text NOT NULL DEFAULT 'draft',
  "range_start" integer NOT NULL DEFAULT 0,
  "range_end" integer NOT NULL DEFAULT 10000,
  "unallocated" text NOT NULL DEFAULT 'control',
  "assignment_unit" text NOT NULL DEFAULT 'user',
  "targeting" text NOT NULL DEFAULT '{}',
  "trigger" text NOT NULL DEFAULT '{"type":"always"}',
  "query_set" text,
  "config_version" integer NOT NULL DEFAULT 1,
  "guardrail_zero_result_max" real,
  "guardrail_p95_latency_max_ms" real,
  "guardrail_ctr_drop_max_rel" real,
  "guardrail_error_rate_max" real,
  "guardrail_auto_pause" integer NOT NULL DEFAULT 0,
  "analysis_params_json" text,
  "experiment_profile" text NOT NULL DEFAULT 'pure_search',
  "primary_metric_id" text,
  "secondary_metric_ids_json" text NOT NULL DEFAULT '[]',
  "guardrail_configs_json" text NOT NULL DEFAULT '[]',
  "query_set_id" text,
  "linked_cluster_ids_json" text NOT NULL DEFAULT '[]',
  "decision" text,
  "created_by" text,
  "started_at" text,
  "concluded_at" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "exp_experiments_tenant_layer_status_idx" ON "exp_experiments" ("tenant_id", "layer_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "exp_experiments_tenant_project_status_idx" ON "exp_experiments" ("tenant_id", "project_id", "status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "exp_variants" (
  "id" text PRIMARY KEY NOT NULL,
  "experiment_id" text NOT NULL REFERENCES "exp_experiments"("id"),
  "variant_key" text NOT NULL,
  "name" text NOT NULL,
  "sub_start" integer NOT NULL,
  "sub_end" integer NOT NULL,
  "is_control" integer NOT NULL DEFAULT 0,
  "ruleset_version" text,
  "payload" text NOT NULL DEFAULT '{}',
  "algorithm_params_json" text NOT NULL DEFAULT '{}',
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "exp_variants_experiment_variant_key_unique" ON "exp_variants" ("experiment_id", "variant_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "exp_variants_experiment_id_idx" ON "exp_variants" ("experiment_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "exp_events" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "experiment_id" text NOT NULL REFERENCES "exp_experiments"("id"),
  "variant_key" text,
  "event_name" text NOT NULL,
  "unit_id" text NOT NULL,
  "event_id" text,
  "config_version" integer,
  "ruleset_version" text,
  "query_hash" text,
  "trace_id" text,
  "rank" integer,
  "item_id" text,
  "result_count" integer,
  "took_ms" integer,
  "first_click_rank" integer,
  "latency_ms" real,
  "rewritten" integer,
  "query_bucket" text,
  "props" text NOT NULL DEFAULT '{}',
  "context" text NOT NULL DEFAULT '{}',
  "occurred_at" text NOT NULL,
  "received_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "exp_events_tenant_event_id_unique" ON "exp_events" ("tenant_id", "event_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "exp_events_experiment_event_variant_idx" ON "exp_events" ("experiment_id", "event_name", "variant_key");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "exp_alerts" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "experiment_id" text NOT NULL REFERENCES "exp_experiments"("id"),
  "alert_type" text NOT NULL,
  "severity" text NOT NULL DEFAULT 'warning',
  "variant_key" text,
  "message" text NOT NULL,
  "details" text NOT NULL DEFAULT '{}',
  "suggested_conclusion" text,
  "status" text NOT NULL DEFAULT 'open',
  "acknowledged_by" text,
  "acknowledged_at" text,
  "resolved_by" text,
  "resolved_at" text,
  "resolution_note" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "exp_alerts_experiment_status_idx" ON "exp_alerts" ("experiment_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "exp_alerts_tenant_project_status_idx" ON "exp_alerts" ("tenant_id", "project_id", "status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "exp_lifecycle_events" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "experiment_id" text NOT NULL REFERENCES "exp_experiments"("id"),
  "event_type" text NOT NULL,
  "actor_type" text NOT NULL,
  "actor_id" text,
  "reason" text NOT NULL DEFAULT '',
  "from_status" text,
  "to_status" text,
  "range_start" integer,
  "range_end" integer,
  "payload_json" text NOT NULL DEFAULT '{}',
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "exp_lifecycle_events_experiment_created_idx" ON "exp_lifecycle_events" ("experiment_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "exp_lifecycle_events_tenant_project_idx" ON "exp_lifecycle_events" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "exp_conclusions" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "experiment_id" text NOT NULL REFERENCES "exp_experiments"("id"),
  "decision" text NOT NULL,
  "variant_key" text,
  "ruleset_version" text,
  "reason" text NOT NULL,
  "human_confirmed" integer NOT NULL DEFAULT 0,
  "decided_by" text,
  "evidence" text NOT NULL DEFAULT '{}',
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "exp_conclusions_experiment_created_idx" ON "exp_conclusions" ("experiment_id", "created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "exp_metrics" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "metric_key" text NOT NULL,
  "name" text NOT NULL,
  "description" text,
  "source_kind" text NOT NULL,
  "capability_scope" text NOT NULL,
  "category" text NOT NULL,
  "stat_type" text NOT NULL,
  "unit_scope" text NOT NULL,
  "direction" text NOT NULL,
  "value_format" text NOT NULL,
  "definition_json" text NOT NULL DEFAULT '{}',
  "is_default_guardrail" integer NOT NULL DEFAULT 0,
  "default_guardrail_config_json" text,
  "is_archived" integer NOT NULL DEFAULT 0,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "exp_metrics_tenant_project_key_unique" ON "exp_metrics" ("tenant_id", "project_id", "metric_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "exp_metrics_tenant_project_scope_idx" ON "exp_metrics" ("tenant_id", "project_id", "capability_scope", "is_archived");`;

/** PostgreSQL baseline migration. Mirrors packages/experiments/drizzle-pg/0001_init.sql. */
export const EXP_PG_INIT_SQL = `CREATE TABLE IF NOT EXISTS "exp_layers" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "name" text NOT NULL,
  "description" text,
  "salt" text NOT NULL,
  "allocation_version" integer NOT NULL DEFAULT 0,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "exp_layers_tenant_project_name_unique" ON "exp_layers" ("tenant_id", "project_id", "name");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "exp_experiments" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "layer_id" text NOT NULL REFERENCES "exp_layers"("id"),
  "name" text NOT NULL,
  "description" text,
  "status" text NOT NULL DEFAULT 'draft',
  "range_start" integer NOT NULL DEFAULT 0,
  "range_end" integer NOT NULL DEFAULT 10000,
  "unallocated" text NOT NULL DEFAULT 'control',
  "assignment_unit" text NOT NULL DEFAULT 'user',
  "targeting" text NOT NULL DEFAULT '{}',
  "trigger" text NOT NULL DEFAULT '{"type":"always"}',
  "query_set" text,
  "config_version" integer NOT NULL DEFAULT 1,
  "guardrail_zero_result_max" real,
  "guardrail_p95_latency_max_ms" real,
  "guardrail_ctr_drop_max_rel" real,
  "guardrail_error_rate_max" real,
  "guardrail_auto_pause" boolean NOT NULL DEFAULT false,
  "analysis_params_json" text,
  "experiment_profile" text NOT NULL DEFAULT 'pure_search',
  "primary_metric_id" text,
  "secondary_metric_ids_json" text NOT NULL DEFAULT '[]',
  "guardrail_configs_json" text NOT NULL DEFAULT '[]',
  "query_set_id" text,
  "linked_cluster_ids_json" text NOT NULL DEFAULT '[]',
  "decision" text,
  "created_by" text,
  "started_at" text,
  "concluded_at" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "exp_experiments_tenant_layer_status_idx" ON "exp_experiments" ("tenant_id", "layer_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "exp_experiments_tenant_project_status_idx" ON "exp_experiments" ("tenant_id", "project_id", "status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "exp_variants" (
  "id" text PRIMARY KEY NOT NULL,
  "experiment_id" text NOT NULL REFERENCES "exp_experiments"("id"),
  "variant_key" text NOT NULL,
  "name" text NOT NULL,
  "sub_start" integer NOT NULL,
  "sub_end" integer NOT NULL,
  "is_control" boolean NOT NULL DEFAULT false,
  "ruleset_version" text,
  "payload" text NOT NULL DEFAULT '{}',
  "algorithm_params_json" text NOT NULL DEFAULT '{}',
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "exp_variants_experiment_variant_key_unique" ON "exp_variants" ("experiment_id", "variant_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "exp_variants_experiment_id_idx" ON "exp_variants" ("experiment_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "exp_events" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "experiment_id" text NOT NULL REFERENCES "exp_experiments"("id"),
  "variant_key" text,
  "event_name" text NOT NULL,
  "unit_id" text NOT NULL,
  "event_id" text,
  "config_version" integer,
  "ruleset_version" text,
  "query_hash" text,
  "trace_id" text,
  "rank" integer,
  "item_id" text,
  "result_count" integer,
  "took_ms" integer,
  "first_click_rank" integer,
  "latency_ms" real,
  "rewritten" integer,
  "query_bucket" text,
  "props" text NOT NULL DEFAULT '{}',
  "context" text NOT NULL DEFAULT '{}',
  "occurred_at" text NOT NULL,
  "received_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "exp_events_tenant_event_id_unique" ON "exp_events" ("tenant_id", "event_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "exp_events_experiment_event_variant_idx" ON "exp_events" ("experiment_id", "event_name", "variant_key");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "exp_alerts" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "experiment_id" text NOT NULL REFERENCES "exp_experiments"("id"),
  "alert_type" text NOT NULL,
  "severity" text NOT NULL DEFAULT 'warning',
  "variant_key" text,
  "message" text NOT NULL,
  "details" text NOT NULL DEFAULT '{}',
  "suggested_conclusion" text,
  "status" text NOT NULL DEFAULT 'open',
  "acknowledged_by" text,
  "acknowledged_at" text,
  "resolved_by" text,
  "resolved_at" text,
  "resolution_note" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "exp_alerts_experiment_status_idx" ON "exp_alerts" ("experiment_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "exp_alerts_tenant_project_status_idx" ON "exp_alerts" ("tenant_id", "project_id", "status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "exp_lifecycle_events" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "experiment_id" text NOT NULL REFERENCES "exp_experiments"("id"),
  "event_type" text NOT NULL,
  "actor_type" text NOT NULL,
  "actor_id" text,
  "reason" text NOT NULL DEFAULT '',
  "from_status" text,
  "to_status" text,
  "range_start" integer,
  "range_end" integer,
  "payload_json" text NOT NULL DEFAULT '{}',
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "exp_lifecycle_events_experiment_created_idx" ON "exp_lifecycle_events" ("experiment_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "exp_lifecycle_events_tenant_project_idx" ON "exp_lifecycle_events" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "exp_conclusions" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "experiment_id" text NOT NULL REFERENCES "exp_experiments"("id"),
  "decision" text NOT NULL,
  "variant_key" text,
  "ruleset_version" text,
  "reason" text NOT NULL,
  "human_confirmed" boolean NOT NULL DEFAULT false,
  "decided_by" text,
  "evidence" text NOT NULL DEFAULT '{}',
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "exp_conclusions_experiment_created_idx" ON "exp_conclusions" ("experiment_id", "created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "exp_metrics" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "metric_key" text NOT NULL,
  "name" text NOT NULL,
  "description" text,
  "source_kind" text NOT NULL,
  "capability_scope" text NOT NULL,
  "category" text NOT NULL,
  "stat_type" text NOT NULL,
  "unit_scope" text NOT NULL,
  "direction" text NOT NULL,
  "value_format" text NOT NULL,
  "definition_json" text NOT NULL DEFAULT '{}',
  "is_default_guardrail" boolean NOT NULL DEFAULT false,
  "default_guardrail_config_json" text,
  "is_archived" boolean NOT NULL DEFAULT false,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "exp_metrics_tenant_project_key_unique" ON "exp_metrics" ("tenant_id", "project_id", "metric_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "exp_metrics_tenant_project_scope_idx" ON "exp_metrics" ("tenant_id", "project_id", "capability_scope", "is_archived");`;

export const EXP_INIT_SQL: Record<Dialect, string> = {
  sqlite: EXP_SQLITE_INIT_SQL,
  pg: EXP_PG_INIT_SQL,
};

export const EXP_EVENTS_INDEX_MIGRATION_ID = "0002_exp_events_experiment_occurred_idx";

export const EXP_SQLITE_0002_EXP_EVENTS_INDEX_SQL = `CREATE INDEX IF NOT EXISTS "exp_events_tenant_experiment_occurred_idx" ON "exp_events" ("tenant_id", "experiment_id", "occurred_at", "id");`;

export const EXP_PG_0002_EXP_EVENTS_INDEX_SQL = `CREATE INDEX IF NOT EXISTS "exp_events_tenant_experiment_occurred_idx" ON "exp_events" ("tenant_id", "experiment_id", "occurred_at", "id");`;

export const EXPERIMENT_MIGRATIONS: readonly MigrationStep[] = [
  {
    id: EXPERIMENT_MIGRATION_ID,
    sql: EXP_INIT_SQL,
    baselineTable: "exp_metrics",
  },
  {
    id: EXP_EVENTS_INDEX_MIGRATION_ID,
    sql: {
      sqlite: EXP_SQLITE_0002_EXP_EVENTS_INDEX_SQL,
      pg: EXP_PG_0002_EXP_EVENTS_INDEX_SQL,
    },
  },
];

export async function applyExperimentMigrations(db: PlatformDatabase): Promise<void> {
  await applyPackageMigrations(db, "experiments", EXPERIMENT_MIGRATIONS);
}
