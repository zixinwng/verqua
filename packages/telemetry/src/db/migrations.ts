import {
  applyPackageMigrations,
  splitMigrationStatements,
  type Dialect,
  type MigrationStep,
  type PlatformDatabase,
} from "@verqua/platform";

export const TEL_MIGRATION_ID = "0001_init";

/** SQLite/D1 baseline migration; kept byte-identical (trimmed) with drizzle/0001_init.sql. */
export const TEL_SQLITE_SQL = `CREATE TABLE IF NOT EXISTS "tel_ingest_keys" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "name" text NOT NULL,
  "key_prefix" text NOT NULL,
  "key_hash" text NOT NULL,
  "created_by" text,
  "created_at" text NOT NULL,
  "revoked_at" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tel_ingest_keys_key_hash_unique" ON "tel_ingest_keys" ("key_hash");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_ingest_keys_tenant_project_idx" ON "tel_ingest_keys" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tel_events" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "event_id" text NOT NULL,
  "event_name" text NOT NULL,
  "occurred_at" text NOT NULL,
  "received_at" text NOT NULL,
  "unit_id" text NOT NULL,
  "session_id" text,
  "query" text,
  "query_hash" text,
  "trace_id" text,
  "result_count" integer,
  "rank" integer,
  "item_id" text,
  "dwell_ms" integer,
  "latency_ms" real,
  "value" real,
  "experiment_id" text,
  "variant_key" text,
  "ruleset_version" text,
  "props_json" text,
  "context_json" text,
  "sample_weight" real NOT NULL DEFAULT 1,
  "source" text NOT NULL DEFAULT 'sdk'
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tel_events_tenant_project_event_unique" ON "tel_events" ("tenant_id", "project_id", "event_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_events_tenant_project_query_idx" ON "tel_events" ("tenant_id", "project_id", "query_hash", "occurred_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_events_tenant_occurred_idx" ON "tel_events" ("tenant_id", "occurred_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_events_tenant_project_session_idx" ON "tel_events" ("tenant_id", "project_id", "session_id", "occurred_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tel_query_metrics_hourly" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "env" text NOT NULL DEFAULT 'production',
  "query_hash" text NOT NULL,
  "query" text,
  "bucket_start" text NOT NULL,
  "source" text NOT NULL,
  "pv" integer NOT NULL DEFAULT 0,
  "zero_result_count" integer NOT NULL DEFAULT 0,
  "clicks" integer NOT NULL DEFAULT 0,
  "conversions" integer NOT NULL DEFAULT 0,
  "rewrite_count" integer NOT NULL DEFAULT 0,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tel_query_metrics_hourly_identity_unique" ON "tel_query_metrics_hourly" ("tenant_id", "project_id", "env", "query_hash", "bucket_start", "source");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_query_metrics_hourly_bucket_idx" ON "tel_query_metrics_hourly" ("tenant_id", "project_id", "bucket_start");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tel_query_metrics_daily" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "env" text NOT NULL DEFAULT 'production',
  "query_hash" text NOT NULL,
  "query" text,
  "bucket_start" text NOT NULL,
  "source" text NOT NULL,
  "pv" integer NOT NULL DEFAULT 0,
  "zero_result_count" integer NOT NULL DEFAULT 0,
  "clicks" integer NOT NULL DEFAULT 0,
  "conversions" integer NOT NULL DEFAULT 0,
  "rewrite_count" integer NOT NULL DEFAULT 0,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tel_query_metrics_daily_identity_unique" ON "tel_query_metrics_daily" ("tenant_id", "project_id", "env", "query_hash", "bucket_start", "source");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_query_metrics_daily_bucket_idx" ON "tel_query_metrics_daily" ("tenant_id", "project_id", "bucket_start");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tel_metrics_sources" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "name" text NOT NULL,
  "kind" text NOT NULL,
  "config_json" text NOT NULL DEFAULT '{}',
  "encrypted_secrets" text,
  "status" text NOT NULL DEFAULT 'draft',
  "watermark" text,
  "last_sync_at" text,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tel_metrics_sources_tenant_project_name_unique" ON "tel_metrics_sources" ("tenant_id", "project_id", "name");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_metrics_sources_tenant_project_status_idx" ON "tel_metrics_sources" ("tenant_id", "project_id", "status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tel_metrics_sync_runs" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "source_id" text NOT NULL,
  "change_request_id" text,
  "status" text NOT NULL,
  "window_from" text NOT NULL,
  "window_to" text NOT NULL,
  "granularity" text NOT NULL,
  "rows_upserted" integer NOT NULL DEFAULT 0,
  "watermark" text,
  "error" text,
  "started_at" text NOT NULL,
  "finished_at" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_metrics_sync_runs_source_idx" ON "tel_metrics_sync_runs" ("tenant_id", "project_id", "source_id", "started_at");
`;

/** PostgreSQL baseline migration; kept byte-identical (trimmed) with drizzle-pg/0001_init.sql. */
export const TEL_PG_SQL = `CREATE TABLE IF NOT EXISTS "tel_ingest_keys" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "name" text NOT NULL,
  "key_prefix" text NOT NULL,
  "key_hash" text NOT NULL,
  "created_by" text,
  "created_at" text NOT NULL,
  "revoked_at" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tel_ingest_keys_key_hash_unique" ON "tel_ingest_keys" ("key_hash");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_ingest_keys_tenant_project_idx" ON "tel_ingest_keys" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tel_events" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "event_id" text NOT NULL,
  "event_name" text NOT NULL,
  "occurred_at" text NOT NULL,
  "received_at" text NOT NULL,
  "unit_id" text NOT NULL,
  "session_id" text,
  "query" text,
  "query_hash" text,
  "trace_id" text,
  "result_count" integer,
  "rank" integer,
  "item_id" text,
  "dwell_ms" integer,
  "latency_ms" real,
  "value" real,
  "experiment_id" text,
  "variant_key" text,
  "ruleset_version" text,
  "props_json" text,
  "context_json" text,
  "sample_weight" real NOT NULL DEFAULT 1,
  "source" text NOT NULL DEFAULT 'sdk'
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tel_events_tenant_project_event_unique" ON "tel_events" ("tenant_id", "project_id", "event_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_events_tenant_project_query_idx" ON "tel_events" ("tenant_id", "project_id", "query_hash", "occurred_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_events_tenant_occurred_idx" ON "tel_events" ("tenant_id", "occurred_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_events_tenant_project_session_idx" ON "tel_events" ("tenant_id", "project_id", "session_id", "occurred_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tel_query_metrics_hourly" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "env" text NOT NULL DEFAULT 'production',
  "query_hash" text NOT NULL,
  "query" text,
  "bucket_start" text NOT NULL,
  "source" text NOT NULL,
  "pv" integer NOT NULL DEFAULT 0,
  "zero_result_count" integer NOT NULL DEFAULT 0,
  "clicks" integer NOT NULL DEFAULT 0,
  "conversions" integer NOT NULL DEFAULT 0,
  "rewrite_count" integer NOT NULL DEFAULT 0,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tel_query_metrics_hourly_identity_unique" ON "tel_query_metrics_hourly" ("tenant_id", "project_id", "env", "query_hash", "bucket_start", "source");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_query_metrics_hourly_bucket_idx" ON "tel_query_metrics_hourly" ("tenant_id", "project_id", "bucket_start");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tel_query_metrics_daily" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "env" text NOT NULL DEFAULT 'production',
  "query_hash" text NOT NULL,
  "query" text,
  "bucket_start" text NOT NULL,
  "source" text NOT NULL,
  "pv" integer NOT NULL DEFAULT 0,
  "zero_result_count" integer NOT NULL DEFAULT 0,
  "clicks" integer NOT NULL DEFAULT 0,
  "conversions" integer NOT NULL DEFAULT 0,
  "rewrite_count" integer NOT NULL DEFAULT 0,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tel_query_metrics_daily_identity_unique" ON "tel_query_metrics_daily" ("tenant_id", "project_id", "env", "query_hash", "bucket_start", "source");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_query_metrics_daily_bucket_idx" ON "tel_query_metrics_daily" ("tenant_id", "project_id", "bucket_start");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tel_metrics_sources" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "name" text NOT NULL,
  "kind" text NOT NULL,
  "config_json" text NOT NULL DEFAULT '{}',
  "encrypted_secrets" text,
  "status" text NOT NULL DEFAULT 'draft',
  "watermark" text,
  "last_sync_at" text,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tel_metrics_sources_tenant_project_name_unique" ON "tel_metrics_sources" ("tenant_id", "project_id", "name");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_metrics_sources_tenant_project_status_idx" ON "tel_metrics_sources" ("tenant_id", "project_id", "status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tel_metrics_sync_runs" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "source_id" text NOT NULL,
  "change_request_id" text,
  "status" text NOT NULL,
  "window_from" text NOT NULL,
  "window_to" text NOT NULL,
  "granularity" text NOT NULL,
  "rows_upserted" integer NOT NULL DEFAULT 0,
  "watermark" text,
  "error" text,
  "started_at" text NOT NULL,
  "finished_at" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_metrics_sync_runs_source_idx" ON "tel_metrics_sync_runs" ("tenant_id", "project_id", "source_id", "started_at");
`;

export const TEL_MIGRATION_SQL: Record<Dialect, string> = {
  sqlite: TEL_SQLITE_SQL,
  pg: TEL_PG_SQL,
};

export const TEL_EVENTS_INDEX_MIGRATION_ID = "0002_tel_events_perf_indexes";

export const TEL_SQLITE_0002_TEL_EVENTS_INDEX_SQL = `CREATE INDEX IF NOT EXISTS "tel_events_tenant_experiment_occurred_idx" ON "tel_events" ("tenant_id", "experiment_id", "occurred_at", "id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_events_tenant_project_occurred_latency_idx" ON "tel_events" ("tenant_id", "project_id", "occurred_at", "latency_ms", "received_at") WHERE "latency_ms" IS NOT NULL;`;

export const TEL_PG_0002_TEL_EVENTS_INDEX_SQL = `CREATE INDEX IF NOT EXISTS "tel_events_tenant_experiment_occurred_idx" ON "tel_events" ("tenant_id", "experiment_id", "occurred_at", "id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_events_tenant_project_occurred_latency_idx" ON "tel_events" ("tenant_id", "project_id", "occurred_at", "latency_ms", "received_at") WHERE "latency_ms" IS NOT NULL;`;

export const TEL_ITEM_STATS_MIGRATION_ID = "0003_tel_item_daily_stats";

export const TEL_SQLITE_0003_ITEM_STATS_SQL = `CREATE TABLE IF NOT EXISTS "tel_item_daily_stats" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "env" text NOT NULL DEFAULT 'production',
  "item_id" text NOT NULL,
  "query_hash" text NOT NULL DEFAULT '',
  "bucket_start" text NOT NULL,
  "source" text NOT NULL,
  "viewable_impressions" integer NOT NULL DEFAULT 0,
  "clicks" integer NOT NULL DEFAULT 0,
  "conversions" integer NOT NULL DEFAULT 0,
  "rank_sum" real NOT NULL DEFAULT 0,
  "rank_count" integer NOT NULL DEFAULT 0,
  "impression_weight" real NOT NULL DEFAULT 0,
  "click_weight" real NOT NULL DEFAULT 0,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tel_item_daily_stats_identity_unique" ON "tel_item_daily_stats" ("tenant_id", "project_id", "env", "item_id", "query_hash", "bucket_start", "source");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_item_daily_stats_bucket_idx" ON "tel_item_daily_stats" ("tenant_id", "project_id", "bucket_start");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_item_daily_stats_item_idx" ON "tel_item_daily_stats" ("tenant_id", "project_id", "query_hash", "item_id", "bucket_start");`;

export const TEL_PG_0003_ITEM_STATS_SQL = TEL_SQLITE_0003_ITEM_STATS_SQL;

export const TEL_USER_PROFILES_MIGRATION_ID = "0004_tel_user_profiles";

export const TEL_SQLITE_0004_USER_PROFILES_SQL = `CREATE TABLE IF NOT EXISTS "tel_user_profiles" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "user_id_hash" text NOT NULL,
  "cohort" text NOT NULL DEFAULT 'cold_start',
  "interaction_count" integer NOT NULL DEFAULT 0,
  "category_weights_json" text NOT NULL DEFAULT '{}',
  "brand_weights_json" text NOT NULL DEFAULT '{}',
  "price_samples_json" text NOT NULL DEFAULT '[]',
  "recent_interactions_json" text NOT NULL DEFAULT '[]',
  "purchased_item_ids_json" text NOT NULL DEFAULT '[]',
  "last_decay_at" text NOT NULL,
  "last_event_at" text NOT NULL,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tel_user_profiles_identity_unique" ON "tel_user_profiles" ("tenant_id", "project_id", "user_id_hash");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_user_profiles_tenant_project_last_event_idx" ON "tel_user_profiles" ("tenant_id", "project_id", "last_event_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_user_profiles_tenant_project_cohort_idx" ON "tel_user_profiles" ("tenant_id", "project_id", "cohort");
`;

export const TEL_PG_0004_USER_PROFILES_SQL = `CREATE TABLE IF NOT EXISTS "tel_user_profiles" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "user_id_hash" text NOT NULL,
  "cohort" text NOT NULL DEFAULT 'cold_start',
  "interaction_count" integer NOT NULL DEFAULT 0,
  "category_weights_json" text NOT NULL DEFAULT '{}',
  "brand_weights_json" text NOT NULL DEFAULT '{}',
  "price_samples_json" text NOT NULL DEFAULT '[]',
  "recent_interactions_json" text NOT NULL DEFAULT '[]',
  "purchased_item_ids_json" text NOT NULL DEFAULT '[]',
  "last_decay_at" text NOT NULL,
  "last_event_at" text NOT NULL,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tel_user_profiles_identity_unique" ON "tel_user_profiles" ("tenant_id", "project_id", "user_id_hash");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_user_profiles_tenant_project_last_event_idx" ON "tel_user_profiles" ("tenant_id", "project_id", "last_event_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_user_profiles_tenant_project_cohort_idx" ON "tel_user_profiles" ("tenant_id", "project_id", "cohort");
`;

export const TELEMETRY_MIGRATIONS: readonly MigrationStep[] = [
  {
    id: TEL_MIGRATION_ID,
    sql: TEL_MIGRATION_SQL,
    baselineTable: "tel_metrics_sync_runs",
  },
  {
    id: TEL_EVENTS_INDEX_MIGRATION_ID,
    sql: {
      sqlite: TEL_SQLITE_0002_TEL_EVENTS_INDEX_SQL,
      pg: TEL_PG_0002_TEL_EVENTS_INDEX_SQL,
    },
  },
  {
    id: TEL_ITEM_STATS_MIGRATION_ID,
    sql: {
      sqlite: TEL_SQLITE_0003_ITEM_STATS_SQL,
      pg: TEL_PG_0003_ITEM_STATS_SQL,
    },
  },
  {
    id: TEL_USER_PROFILES_MIGRATION_ID,
    sql: {
      sqlite: TEL_SQLITE_0004_USER_PROFILES_SQL,
      pg: TEL_PG_0004_USER_PROFILES_SQL,
    },
  },
];

export const splitTelemetryStatements = splitMigrationStatements;

export async function applyTelemetryMigrations(db: PlatformDatabase): Promise<void> {
  await applyPackageMigrations(db, "telemetry", TELEMETRY_MIGRATIONS);
}
