import {
  applyPackageMigrations,
  type Dialect,
  type MigrationStep,
  type PlatformDatabase,
} from "@verqua/platform";

export const EVAL_MIGRATION_ID = "0001_init";

/** SQLite/D1 baseline migration. Mirrors packages/eval/drizzle/0001_init.sql. */
export const EVAL_SQLITE_INIT_SQL = `CREATE TABLE IF NOT EXISTS "eval_project_configs" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "grading_levels" integer NOT NULL DEFAULT 4,
  "fingerprint_fields" text NOT NULL DEFAULT '["title","category","image_url","price"]',
  "qc_ratio" real NOT NULL DEFAULT 0.1,
  "qc_config" text NOT NULL DEFAULT '{}',
  "symptom_tags_config" text NOT NULL DEFAULT '{"enabled":false,"require_below_grade":null,"tags":[]}',
  "judge_config" text NOT NULL DEFAULT '{}',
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
  "eval_target" text NOT NULL DEFAULT 'search',
  "config" text NOT NULL DEFAULT '{}',
  "created_at" text NOT NULL,
  "completed_at" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_rounds_project_id_idx" ON "eval_rounds" ("project_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_rounds_tenant_id_idx" ON "eval_rounds" ("tenant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_rounds_project_target_idx" ON "eval_rounds" ("project_id", "eval_target");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_queries" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "text" text NOT NULL,
  "query_hash" text NOT NULL,
  "category" text,
  "query_type" text,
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
  "is_standard" integer NOT NULL DEFAULT 0,
  "title" text,
  "category" text,
  "image_url" text,
  "price" text,
  "attrs" text,
  "rationale" text,
  "use_count" integer NOT NULL DEFAULT 0,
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
CREATE INDEX IF NOT EXISTS "eval_gate_runs_tenant_project_created_idx" ON "eval_gate_runs" ("tenant_id", "project_id", "created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_rater_qualifications" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "user_id" text NOT NULL,
  "status" text NOT NULL,
  "exam_score" real,
  "exam_total" integer,
  "exam_correct" integer,
  "qualified_at" text,
  "suspended_at" text,
  "suspend_reason" text,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "eval_rater_qualifications_project_user_unique" ON "eval_rater_qualifications" ("project_id", "user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_rater_qualifications_tenant_id_idx" ON "eval_rater_qualifications" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_exam_attempts" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "user_id" text NOT NULL,
  "batch_id" text NOT NULL,
  "gold_label_id" text NOT NULL REFERENCES "eval_gold_labels"("id"),
  "seq" integer NOT NULL,
  "submitted_grade" integer,
  "submitted_reason" text,
  "is_correct" integer,
  "created_at" text NOT NULL,
  "submitted_at" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_exam_attempts_project_user_batch_idx" ON "eval_exam_attempts" ("project_id", "user_id", "batch_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_exam_attempts_tenant_id_idx" ON "eval_exam_attempts" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_golden_assignments" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "round_id" text,
  "user_id" text NOT NULL,
  "gold_label_id" text NOT NULL REFERENCES "eval_gold_labels"("id"),
  "status" text NOT NULL DEFAULT 'assigned',
  "created_at" text NOT NULL,
  "submitted_at" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_golden_assignments_project_user_status_idx" ON "eval_golden_assignments" ("project_id", "user_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_golden_assignments_tenant_id_idx" ON "eval_golden_assignments" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_golden_results" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "round_id" text,
  "user_id" text NOT NULL,
  "gold_label_id" text NOT NULL REFERENCES "eval_gold_labels"("id"),
  "context" text NOT NULL,
  "expected_grade" integer NOT NULL,
  "submitted_grade" integer NOT NULL,
  "is_correct" integer NOT NULL,
  "reason" text,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_golden_results_project_user_created_idx" ON "eval_golden_results" ("project_id", "user_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_golden_results_tenant_id_idx" ON "eval_golden_results" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_resample_tasks" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "round_id" text NOT NULL REFERENCES "eval_rounds"("id"),
  "item_row_id" text NOT NULL REFERENCES "eval_items"("id"),
  "query_id" text NOT NULL REFERENCES "eval_queries"("id"),
  "original_grade" integer NOT NULL,
  "status" text NOT NULL DEFAULT 'pending',
  "assigned_user_id" text,
  "regrade" integer,
  "overturned" integer,
  "created_at" text NOT NULL,
  "submitted_at" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_resample_tasks_round_status_idx" ON "eval_resample_tasks" ("round_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_resample_tasks_tenant_id_idx" ON "eval_resample_tasks" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_ai_answer_items" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "round_id" text NOT NULL REFERENCES "eval_rounds"("id"),
  "query_id" text NOT NULL REFERENCES "eval_queries"("id"),
  "query_text" text NOT NULL,
  "profile_id" text,
  "prompt_version" text,
  "triggered" integer NOT NULL DEFAULT 0,
  "trigger_expected" integer,
  "trigger_reason" text,
  "abstained" integer NOT NULL DEFAULT 0,
  "answer_text" text NOT NULL DEFAULT '',
  "citations_json" text NOT NULL DEFAULT '[]',
  "context_sources_json" text NOT NULL DEFAULT '[]',
  "ttft_ms" real NOT NULL DEFAULT 0,
  "total_ms" real NOT NULL DEFAULT 0,
  "token_count" integer NOT NULL DEFAULT 0,
  "estimated_cost_usd" real NOT NULL DEFAULT 0,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_ai_answer_items_round_id_idx" ON "eval_ai_answer_items" ("round_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_ai_answer_items_tenant_id_idx" ON "eval_ai_answer_items" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_ai_answer_scores" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "round_id" text NOT NULL REFERENCES "eval_rounds"("id"),
  "answer_item_id" text NOT NULL REFERENCES "eval_ai_answer_items"("id"),
  "source" text NOT NULL DEFAULT 'llm',
  "faithfulness" real NOT NULL,
  "citation_accuracy" real NOT NULL,
  "relevance_completeness" real NOT NULL,
  "trigger_appropriateness" real NOT NULL,
  "safety_tone" real NOT NULL,
  "severe_hallucination" integer NOT NULL DEFAULT 0,
  "overall_score" real NOT NULL,
  "rationale" text,
  "annotator_id" text,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_ai_answer_scores_round_id_idx" ON "eval_ai_answer_scores" ("round_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_ai_answer_scores_item_id_idx" ON "eval_ai_answer_scores" ("answer_item_id");`;

/** PostgreSQL baseline migration. Mirrors packages/eval/drizzle-pg/0001_init.sql. */
export const EVAL_PG_INIT_SQL = `CREATE TABLE IF NOT EXISTS "eval_project_configs" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "grading_levels" integer NOT NULL DEFAULT 4,
  "fingerprint_fields" text NOT NULL DEFAULT '["title","category","image_url","price"]',
  "qc_ratio" real NOT NULL DEFAULT 0.1,
  "qc_config" text NOT NULL DEFAULT '{}',
  "symptom_tags_config" text NOT NULL DEFAULT '{"enabled":false,"require_below_grade":null,"tags":[]}',
  "judge_config" text NOT NULL DEFAULT '{}',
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
  "eval_target" text NOT NULL DEFAULT 'search',
  "config" text NOT NULL DEFAULT '{}',
  "created_at" text NOT NULL,
  "completed_at" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_rounds_project_id_idx" ON "eval_rounds" ("project_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_rounds_tenant_id_idx" ON "eval_rounds" ("tenant_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_rounds_project_target_idx" ON "eval_rounds" ("project_id", "eval_target");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_queries" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "text" text NOT NULL,
  "query_hash" text NOT NULL,
  "category" text,
  "query_type" text,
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
  "is_standard" boolean NOT NULL DEFAULT false,
  "title" text,
  "category" text,
  "image_url" text,
  "price" text,
  "attrs" text,
  "rationale" text,
  "use_count" integer NOT NULL DEFAULT 0,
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
CREATE INDEX IF NOT EXISTS "eval_gate_runs_tenant_project_created_idx" ON "eval_gate_runs" ("tenant_id", "project_id", "created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_rater_qualifications" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "user_id" text NOT NULL,
  "status" text NOT NULL,
  "exam_score" real,
  "exam_total" integer,
  "exam_correct" integer,
  "qualified_at" text,
  "suspended_at" text,
  "suspend_reason" text,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "eval_rater_qualifications_project_user_unique" ON "eval_rater_qualifications" ("project_id", "user_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_rater_qualifications_tenant_id_idx" ON "eval_rater_qualifications" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_exam_attempts" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "user_id" text NOT NULL,
  "batch_id" text NOT NULL,
  "gold_label_id" text NOT NULL REFERENCES "eval_gold_labels"("id"),
  "seq" integer NOT NULL,
  "submitted_grade" integer,
  "submitted_reason" text,
  "is_correct" boolean,
  "created_at" text NOT NULL,
  "submitted_at" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_exam_attempts_project_user_batch_idx" ON "eval_exam_attempts" ("project_id", "user_id", "batch_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_exam_attempts_tenant_id_idx" ON "eval_exam_attempts" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_golden_assignments" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "round_id" text,
  "user_id" text NOT NULL,
  "gold_label_id" text NOT NULL REFERENCES "eval_gold_labels"("id"),
  "status" text NOT NULL DEFAULT 'assigned',
  "created_at" text NOT NULL,
  "submitted_at" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_golden_assignments_project_user_status_idx" ON "eval_golden_assignments" ("project_id", "user_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_golden_assignments_tenant_id_idx" ON "eval_golden_assignments" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_golden_results" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "round_id" text,
  "user_id" text NOT NULL,
  "gold_label_id" text NOT NULL REFERENCES "eval_gold_labels"("id"),
  "context" text NOT NULL,
  "expected_grade" integer NOT NULL,
  "submitted_grade" integer NOT NULL,
  "is_correct" boolean NOT NULL,
  "reason" text,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_golden_results_project_user_created_idx" ON "eval_golden_results" ("project_id", "user_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_golden_results_tenant_id_idx" ON "eval_golden_results" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_resample_tasks" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "round_id" text NOT NULL REFERENCES "eval_rounds"("id"),
  "item_row_id" text NOT NULL REFERENCES "eval_items"("id"),
  "query_id" text NOT NULL REFERENCES "eval_queries"("id"),
  "original_grade" integer NOT NULL,
  "status" text NOT NULL DEFAULT 'pending',
  "assigned_user_id" text,
  "regrade" integer,
  "overturned" boolean,
  "created_at" text NOT NULL,
  "submitted_at" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_resample_tasks_round_status_idx" ON "eval_resample_tasks" ("round_id", "status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_resample_tasks_tenant_id_idx" ON "eval_resample_tasks" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_ai_answer_items" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "round_id" text NOT NULL REFERENCES "eval_rounds"("id"),
  "query_id" text NOT NULL REFERENCES "eval_queries"("id"),
  "query_text" text NOT NULL,
  "profile_id" text,
  "prompt_version" text,
  "triggered" boolean NOT NULL DEFAULT false,
  "trigger_expected" boolean,
  "trigger_reason" text,
  "abstained" boolean NOT NULL DEFAULT false,
  "answer_text" text NOT NULL DEFAULT '',
  "citations_json" text NOT NULL DEFAULT '[]',
  "context_sources_json" text NOT NULL DEFAULT '[]',
  "ttft_ms" real NOT NULL DEFAULT 0,
  "total_ms" real NOT NULL DEFAULT 0,
  "token_count" integer NOT NULL DEFAULT 0,
  "estimated_cost_usd" real NOT NULL DEFAULT 0,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_ai_answer_items_round_id_idx" ON "eval_ai_answer_items" ("round_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_ai_answer_items_tenant_id_idx" ON "eval_ai_answer_items" ("tenant_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "eval_ai_answer_scores" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "round_id" text NOT NULL REFERENCES "eval_rounds"("id"),
  "answer_item_id" text NOT NULL REFERENCES "eval_ai_answer_items"("id"),
  "source" text NOT NULL DEFAULT 'llm',
  "faithfulness" real NOT NULL,
  "citation_accuracy" real NOT NULL,
  "relevance_completeness" real NOT NULL,
  "trigger_appropriateness" real NOT NULL,
  "safety_tone" real NOT NULL,
  "severe_hallucination" boolean NOT NULL DEFAULT false,
  "overall_score" real NOT NULL,
  "rationale" text,
  "annotator_id" text,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_ai_answer_scores_round_id_idx" ON "eval_ai_answer_scores" ("round_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_ai_answer_scores_item_id_idx" ON "eval_ai_answer_scores" ("answer_item_id");`;

export const EVAL_INIT_SQL: Record<Dialect, string> = {
  sqlite: EVAL_SQLITE_INIT_SQL,
  pg: EVAL_PG_INIT_SQL,
};

export const EVAL_PERSONAS_MIGRATION_ID = "0002_eval_personas";

export const EVAL_SQLITE_0002_PERSONAS_SQL = `CREATE TABLE IF NOT EXISTS "eval_personas" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "name" text NOT NULL,
  "description" text,
  "cohort" text NOT NULL DEFAULT 'active',
  "profile_json" text NOT NULL DEFAULT '{}',
  "realtime_events_json" text NOT NULL DEFAULT '[]',
  "source" text NOT NULL DEFAULT 'manual',
  "user_id_hash" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_personas_tenant_project_idx" ON "eval_personas" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_personas_project_cohort_idx" ON "eval_personas" ("project_id", "cohort");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_personas_project_source_idx" ON "eval_personas" ("project_id", "source");
--> statement-breakpoint
ALTER TABLE "eval_items" ADD COLUMN "persona_id" text NOT NULL DEFAULT '';
--> statement-breakpoint
DROP INDEX IF EXISTS "eval_items_round_query_item_unique";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "eval_items_round_query_persona_unique" ON "eval_items" ("round_id", "query_id", "item_id", "persona_id");
--> statement-breakpoint
ALTER TABLE "eval_judgments" ADD COLUMN "personalization_fit" integer;
`;

export const EVAL_PG_0002_PERSONAS_SQL = `CREATE TABLE IF NOT EXISTS "eval_personas" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "name" text NOT NULL,
  "description" text,
  "cohort" text NOT NULL DEFAULT 'active',
  "profile_json" text NOT NULL DEFAULT '{}',
  "realtime_events_json" text NOT NULL DEFAULT '[]',
  "source" text NOT NULL DEFAULT 'manual',
  "user_id_hash" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_personas_tenant_project_idx" ON "eval_personas" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_personas_project_cohort_idx" ON "eval_personas" ("project_id", "cohort");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "eval_personas_project_source_idx" ON "eval_personas" ("project_id", "source");
--> statement-breakpoint
ALTER TABLE "eval_items" ADD COLUMN IF NOT EXISTS "persona_id" text NOT NULL DEFAULT '';
--> statement-breakpoint
DROP INDEX IF EXISTS "eval_items_round_query_item_unique";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "eval_items_round_query_persona_unique" ON "eval_items" ("round_id", "query_id", "item_id", "persona_id");
--> statement-breakpoint
ALTER TABLE "eval_judgments" ADD COLUMN IF NOT EXISTS "personalization_fit" integer;
`;

export const EVAL_MIGRATIONS: readonly MigrationStep[] = [
  {
    id: EVAL_MIGRATION_ID,
    sql: EVAL_INIT_SQL,
    baselineTable: "eval_ai_answer_scores",
  },
  {
    id: EVAL_PERSONAS_MIGRATION_ID,
    sql: {
      sqlite: EVAL_SQLITE_0002_PERSONAS_SQL,
      pg: EVAL_PG_0002_PERSONAS_SQL,
    },
  },
];

export async function applyEvalMigrations(db: PlatformDatabase): Promise<void> {
  await applyPackageMigrations(db, "eval", EVAL_MIGRATIONS);
}
