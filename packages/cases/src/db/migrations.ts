import {
  applyPackageMigrations,
  splitMigrationStatements,
  type Dialect,
  type MigrationStep,
  type PlatformDatabase,
} from "@verqua/platform";

export const CASES_MIGRATION_ID = "0001_init";

export const CASES_SQLITE_SQL = `CREATE TABLE IF NOT EXISTS "case_items" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "query" text NOT NULL,
  "query_hash" text NOT NULL,
  "title" text,
  "description" text,
  "source" text NOT NULL,
  "status" text NOT NULL DEFAULT 'new',
  "severity" text NOT NULL DEFAULT 'medium',
  "signal_type" text NOT NULL DEFAULT 'low_relevance',
  "affected_pv" integer NOT NULL DEFAULT 0,
  "occurrence_count" integer NOT NULL DEFAULT 1,
  "recurrence_count" integer NOT NULL DEFAULT 0,
  "symptom_tags_json" text,
  "reasons_json" text,
  "snapshot_items_json" text,
  "metadata_json" text,
  "batch_id" text,
  "cluster_id" text,
  "source_round_id" text,
  "experiment_id" text,
  "variant_key" text,
  "linked_ruleset_version" text,
  "linked_experiment_id" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_items_tenant_status_idx" ON "case_items" ("tenant_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_items_tenant_project_status_idx" ON "case_items" ("tenant_id", "project_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_items_tenant_query_hash_idx" ON "case_items" ("tenant_id", "query_hash", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_items_tenant_cluster_idx" ON "case_items" ("tenant_id", "cluster_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_items_tenant_affected_pv_idx" ON "case_items" ("tenant_id", "affected_pv");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "case_clusters" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "cluster_key" text NOT NULL,
  "title" text NOT NULL,
  "status" text NOT NULL DEFAULT 'open',
  "signal_bucket" text NOT NULL,
  "root_cause_category" text,
  "root_cause_summary" text,
  "confidence" integer,
  "recommendation" text,
  "affected_pv" integer NOT NULL DEFAULT 0,
  "case_count" integer NOT NULL DEFAULT 0,
  "centroid_embedding_json" text,
  "assignee_id" text,
  "linked_ruleset_version" text,
  "linked_experiment_id" text,
  "severity" text NOT NULL DEFAULT 'medium',
  "severity_source" text NOT NULL DEFAULT 'derived',
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "case_clusters_tenant_project_key_unique" ON "case_clusters" ("tenant_id", "project_id", "cluster_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_clusters_tenant_status_pv_idx" ON "case_clusters" ("tenant_id", "status", "affected_pv");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "case_attributions" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "case_id" text,
  "cluster_id" text,
  "category" text NOT NULL,
  "hypothesis" text NOT NULL,
  "confidence" integer,
  "evidence_json" text,
  "status" text NOT NULL DEFAULT 'proposed',
  "proposed_by" text NOT NULL,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_attributions_tenant_cluster_idx" ON "case_attributions" ("tenant_id", "cluster_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_attributions_case_idx" ON "case_attributions" ("case_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "case_history_events" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "case_id" text,
  "cluster_id" text,
  "actor_type" text NOT NULL,
  "actor_id" text,
  "kind" text NOT NULL,
  "from_status" text,
  "to_status" text,
  "payload_json" text,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_history_events_tenant_case_idx" ON "case_history_events" ("tenant_id", "case_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_history_events_tenant_cluster_idx" ON "case_history_events" ("tenant_id", "cluster_id", "created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "case_action_tickets" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "cluster_id" text NOT NULL,
  "kind" text NOT NULL,
  "title" text NOT NULL,
  "status" text NOT NULL DEFAULT 'open',
  "assignee_id" text,
  "external_ref" text,
  "brief_json" text NOT NULL,
  "query_set_id" text,
  "outbound_event_id" text,
  "webhook_scheduled" integer NOT NULL DEFAULT 0,
  "created_by" text,
  "created_by_type" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_action_tickets_tenant_project_cluster_idx" ON "case_action_tickets" ("tenant_id", "project_id", "cluster_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_action_tickets_tenant_cluster_created_idx" ON "case_action_tickets" ("tenant_id", "cluster_id", "created_at");`;

export const CASES_PG_SQL = `CREATE TABLE IF NOT EXISTS "case_items" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "query" text NOT NULL,
  "query_hash" text NOT NULL,
  "title" text,
  "description" text,
  "source" text NOT NULL,
  "status" text NOT NULL DEFAULT 'new',
  "severity" text NOT NULL DEFAULT 'medium',
  "signal_type" text NOT NULL DEFAULT 'low_relevance',
  "affected_pv" integer NOT NULL DEFAULT 0,
  "occurrence_count" integer NOT NULL DEFAULT 1,
  "recurrence_count" integer NOT NULL DEFAULT 0,
  "symptom_tags_json" text,
  "reasons_json" text,
  "snapshot_items_json" text,
  "metadata_json" text,
  "batch_id" text,
  "cluster_id" text,
  "source_round_id" text,
  "experiment_id" text,
  "variant_key" text,
  "linked_ruleset_version" text,
  "linked_experiment_id" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_items_tenant_status_idx" ON "case_items" ("tenant_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_items_tenant_project_status_idx" ON "case_items" ("tenant_id", "project_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_items_tenant_query_hash_idx" ON "case_items" ("tenant_id", "query_hash", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_items_tenant_cluster_idx" ON "case_items" ("tenant_id", "cluster_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_items_tenant_affected_pv_idx" ON "case_items" ("tenant_id", "affected_pv");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "case_clusters" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "cluster_key" text NOT NULL,
  "title" text NOT NULL,
  "status" text NOT NULL DEFAULT 'open',
  "signal_bucket" text NOT NULL,
  "root_cause_category" text,
  "root_cause_summary" text,
  "confidence" integer,
  "recommendation" text,
  "affected_pv" integer NOT NULL DEFAULT 0,
  "case_count" integer NOT NULL DEFAULT 0,
  "centroid_embedding_json" text,
  "assignee_id" text,
  "linked_ruleset_version" text,
  "linked_experiment_id" text,
  "severity" text NOT NULL DEFAULT 'medium',
  "severity_source" text NOT NULL DEFAULT 'derived',
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "case_clusters_tenant_project_key_unique" ON "case_clusters" ("tenant_id", "project_id", "cluster_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_clusters_tenant_status_pv_idx" ON "case_clusters" ("tenant_id", "status", "affected_pv");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "case_attributions" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "case_id" text,
  "cluster_id" text,
  "category" text NOT NULL,
  "hypothesis" text NOT NULL,
  "confidence" integer,
  "evidence_json" text,
  "status" text NOT NULL DEFAULT 'proposed',
  "proposed_by" text NOT NULL,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_attributions_tenant_cluster_idx" ON "case_attributions" ("tenant_id", "cluster_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_attributions_case_idx" ON "case_attributions" ("case_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "case_history_events" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "case_id" text,
  "cluster_id" text,
  "actor_type" text NOT NULL,
  "actor_id" text,
  "kind" text NOT NULL,
  "from_status" text,
  "to_status" text,
  "payload_json" text,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_history_events_tenant_case_idx" ON "case_history_events" ("tenant_id", "case_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_history_events_tenant_cluster_idx" ON "case_history_events" ("tenant_id", "cluster_id", "created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "case_action_tickets" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "cluster_id" text NOT NULL,
  "kind" text NOT NULL,
  "title" text NOT NULL,
  "status" text NOT NULL DEFAULT 'open',
  "assignee_id" text,
  "external_ref" text,
  "brief_json" text NOT NULL,
  "query_set_id" text,
  "outbound_event_id" text,
  "webhook_scheduled" integer NOT NULL DEFAULT 0,
  "created_by" text,
  "created_by_type" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_action_tickets_tenant_project_cluster_idx" ON "case_action_tickets" ("tenant_id", "project_id", "cluster_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "case_action_tickets_tenant_cluster_created_idx" ON "case_action_tickets" ("tenant_id", "cluster_id", "created_at");`;

export const CASES_MIGRATION_SQL: Record<Dialect, string> = {
  sqlite: CASES_SQLITE_SQL,
  pg: CASES_PG_SQL,
};

export const CASES_PERSONALIZATION_MIGRATION_ID = "0002_personalization_badcase";

export const CASES_SQLITE_0002_PERSONALIZATION_SQL = `ALTER TABLE "case_items" ADD COLUMN "user_context_snapshot_json" text;
--> statement-breakpoint
ALTER TABLE "case_items" ADD COLUMN "personalization_trace_json" text;
`;

export const CASES_PG_0002_PERSONALIZATION_SQL = `ALTER TABLE "case_items" ADD COLUMN IF NOT EXISTS "user_context_snapshot_json" text;
--> statement-breakpoint
ALTER TABLE "case_items" ADD COLUMN IF NOT EXISTS "personalization_trace_json" text;
`;

export const CASES_MIGRATIONS: readonly MigrationStep[] = [
  {
    id: CASES_MIGRATION_ID,
    sql: CASES_MIGRATION_SQL,
    baselineTable: "case_action_tickets",
  },
  {
    id: CASES_PERSONALIZATION_MIGRATION_ID,
    sql: {
      sqlite: CASES_SQLITE_0002_PERSONALIZATION_SQL,
      pg: CASES_PG_0002_PERSONALIZATION_SQL,
    },
  },
];

export const splitCasesStatements = splitMigrationStatements;

export async function applyCasesMigrations(db: PlatformDatabase): Promise<void> {
  await applyPackageMigrations(db, "cases", CASES_MIGRATIONS);
}
