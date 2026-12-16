import type { Dialect, PlatformDatabase } from "@verqua/platform";

export const EVAL_MIGRATION_ID = "0001_init";

/** SQLite/D1 baseline migration. Mirrors packages/eval/drizzle/0001_init.sql. */
export const EVAL_SQLITE_INIT_SQL = `CREATE TABLE IF NOT EXISTS "eval_project_configs" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "grading_levels" integer NOT NULL DEFAULT 4,
  "fingerprint_fields" text NOT NULL DEFAULT '["title","category","image_url","price"]',
  "qc_ratio" real NOT NULL DEFAULT 0.1,
  "symptom_tags_config" text NOT NULL DEFAULT '{"enabled":false,"require_below_grade":null,"tags":[]}',
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "eval_project_configs_tenant_project_unique" ON "eval_project_configs" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_project_configs_tenant_id_idx" ON "eval_project_configs" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_rounds" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "name" text NOT NULL,
  "status" text NOT NULL DEFAULT 'draft',
  "mode" text NOT NULL DEFAULT 'human',
  "source_mode" text NOT NULL DEFAULT 'manual',
  "connector_id" text,
  "config" text NOT NULL DEFAULT '{}',
  "created_at" text NOT NULL,
  "completed_at" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_rounds_project_id_idx" ON "eval_rounds" ("project_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_rounds_tenant_id_idx" ON "eval_rounds" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_queries" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "text" text NOT NULL,
  "query_hash" text NOT NULL,
  "category" text,
  "daily_pv" integer,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "eval_queries_project_id_query_hash_unique" ON "eval_queries" ("project_id", "query_hash");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_queries_tenant_id_idx" ON "eval_queries" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_items" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "round_id" text NOT NULL REFERENCES "eval_rounds"("id"),
  "query_id" text NOT NULL REFERENCES "eval_queries"("id"),
  "item_id" text NOT NULL,
  "title" text NOT NULL,
  "category" text,
  "image_url" text,
  "price" text,
  "attrs" text,
  "rank" integer NOT NULL,
  "fingerprint" text NOT NULL,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "eval_items_round_query_item_unique" ON "eval_items" ("round_id", "query_id", "item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_items_round_id_idx" ON "eval_items" ("round_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_judgments" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "round_id" text NOT NULL REFERENCES "eval_rounds"("id"),
  "query_id" text NOT NULL REFERENCES "eval_queries"("id"),
  "item_row_id" text NOT NULL REFERENCES "eval_items"("id"),
  "source" text NOT NULL DEFAULT 'human',
  "grade" integer NOT NULL,
  "reason" text,
  "confidence" real,
  "symptom_tags" text NOT NULL DEFAULT '[]',
  "annotator_id" text,
  "llm_config_id" text,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_judgments_round_id_idx" ON "eval_judgments" ("round_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_judgments_item_row_id_idx" ON "eval_judgments" ("item_row_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_gold_labels" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "query_id" text NOT NULL REFERENCES "eval_queries"("id"),
  "item_id" text NOT NULL,
  "grade" integer NOT NULL,
  "fingerprint" text,
  "symptom_tags" text NOT NULL DEFAULT '[]',
  "source" text NOT NULL,
  "version" integer NOT NULL DEFAULT 1,
  "active" integer NOT NULL DEFAULT 1,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "eval_gold_labels_project_query_item_version_unique" ON "eval_gold_labels" ("project_id", "query_id", "item_id", "version");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_gold_labels_project_id_idx" ON "eval_gold_labels" ("project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_calibration_runs" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "model" text NOT NULL,
  "llm_config_id" text,
  "status" text NOT NULL DEFAULT 'running',
  "kappa" real,
  "ece" real,
  "sample_count" integer NOT NULL DEFAULT 0,
  "metadata" text NOT NULL DEFAULT '{}',
  "created_at" text NOT NULL,
  "completed_at" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_calibration_runs_project_id_idx" ON "eval_calibration_runs" ("project_id", "status", "created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_gate_runs" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "idempotency_key" text NOT NULL,
  "request_fingerprint" text NOT NULL,
  "mode" text NOT NULL,
  "status" text NOT NULL DEFAULT 'queued',
  "verdict" text,
  "source_ref" text NOT NULL DEFAULT '{}',
  "baseline_round_id" text,
  "candidate_round_id" text,
  "thresholds" text NOT NULL DEFAULT '{}',
  "metrics" text,
  "failed_checks" text NOT NULL DEFAULT '[]',
  "regressed_queries" text NOT NULL DEFAULT '[]',
  "callback_url" text,
  "error_code" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL,
  "completed_at" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "eval_gate_runs_project_idempotency_unique" ON "eval_gate_runs" ("project_id", "idempotency_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_gate_runs_tenant_project_created_idx" ON "eval_gate_runs" ("tenant_id", "project_id", "created_at");`;

/** PostgreSQL baseline migration. Mirrors packages/eval/drizzle-pg/0001_init.sql. */
export const EVAL_PG_INIT_SQL = `CREATE TABLE IF NOT EXISTS "eval_project_configs" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "grading_levels" integer NOT NULL DEFAULT 4,
  "fingerprint_fields" text NOT NULL DEFAULT '["title","category","image_url","price"]',
  "qc_ratio" real NOT NULL DEFAULT 0.1,
  "symptom_tags_config" text NOT NULL DEFAULT '{"enabled":false,"require_below_grade":null,"tags":[]}',
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "eval_project_configs_tenant_project_unique" ON "eval_project_configs" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_project_configs_tenant_id_idx" ON "eval_project_configs" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_rounds" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "name" text NOT NULL,
  "status" text NOT NULL DEFAULT 'draft',
  "mode" text NOT NULL DEFAULT 'human',
  "source_mode" text NOT NULL DEFAULT 'manual',
  "connector_id" text,
  "config" text NOT NULL DEFAULT '{}',
  "created_at" text NOT NULL,
  "completed_at" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_rounds_project_id_idx" ON "eval_rounds" ("project_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_rounds_tenant_id_idx" ON "eval_rounds" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_queries" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "text" text NOT NULL,
  "query_hash" text NOT NULL,
  "category" text,
  "daily_pv" integer,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "eval_queries_project_id_query_hash_unique" ON "eval_queries" ("project_id", "query_hash");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_queries_tenant_id_idx" ON "eval_queries" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_items" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "round_id" text NOT NULL REFERENCES "eval_rounds"("id"),
  "query_id" text NOT NULL REFERENCES "eval_queries"("id"),
  "item_id" text NOT NULL,
  "title" text NOT NULL,
  "category" text,
  "image_url" text,
  "price" text,
  "attrs" text,
  "rank" integer NOT NULL,
  "fingerprint" text NOT NULL,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "eval_items_round_query_item_unique" ON "eval_items" ("round_id", "query_id", "item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_items_round_id_idx" ON "eval_items" ("round_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_judgments" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "round_id" text NOT NULL REFERENCES "eval_rounds"("id"),
  "query_id" text NOT NULL REFERENCES "eval_queries"("id"),
  "item_row_id" text NOT NULL REFERENCES "eval_items"("id"),
  "source" text NOT NULL DEFAULT 'human',
  "grade" integer NOT NULL,
  "reason" text,
  "confidence" real,
  "symptom_tags" text NOT NULL DEFAULT '[]',
  "annotator_id" text,
  "llm_config_id" text,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_judgments_round_id_idx" ON "eval_judgments" ("round_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_judgments_item_row_id_idx" ON "eval_judgments" ("item_row_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_gold_labels" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "query_id" text NOT NULL REFERENCES "eval_queries"("id"),
  "item_id" text NOT NULL,
  "grade" integer NOT NULL,
  "fingerprint" text,
  "symptom_tags" text NOT NULL DEFAULT '[]',
  "source" text NOT NULL,
  "version" integer NOT NULL DEFAULT 1,
  "active" boolean NOT NULL DEFAULT true,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "eval_gold_labels_project_query_item_version_unique" ON "eval_gold_labels" ("project_id", "query_id", "item_id", "version");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_gold_labels_project_id_idx" ON "eval_gold_labels" ("project_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_calibration_runs" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "model" text NOT NULL,
  "llm_config_id" text,
  "status" text NOT NULL DEFAULT 'running',
  "kappa" real,
  "ece" real,
  "sample_count" integer NOT NULL DEFAULT 0,
  "metadata" text NOT NULL DEFAULT '{}',
  "created_at" text NOT NULL,
  "completed_at" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_calibration_runs_project_id_idx" ON "eval_calibration_runs" ("project_id", "status", "created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_gate_runs" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "idempotency_key" text NOT NULL,
  "request_fingerprint" text NOT NULL,
  "mode" text NOT NULL,
  "status" text NOT NULL DEFAULT 'queued',
  "verdict" text,
  "source_ref" text NOT NULL DEFAULT '{}',
  "baseline_round_id" text,
  "candidate_round_id" text,
  "thresholds" text NOT NULL DEFAULT '{}',
  "metrics" text,
  "failed_checks" text NOT NULL DEFAULT '[]',
  "regressed_queries" text NOT NULL DEFAULT '[]',
  "callback_url" text,
  "error_code" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL,
  "completed_at" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "eval_gate_runs_project_idempotency_unique" ON "eval_gate_runs" ("project_id", "idempotency_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_gate_runs_tenant_project_created_idx" ON "eval_gate_runs" ("tenant_id", "project_id", "created_at");`;

export const EVAL_INIT_SQL: Record<Dialect, string> = {
  sqlite: EVAL_SQLITE_INIT_SQL,
  pg: EVAL_PG_INIT_SQL,
};

export function applyEvalMigrations(db: PlatformDatabase): Promise<void> {
  return db.exec(EVAL_INIT_SQL[db.dialect]);
}
