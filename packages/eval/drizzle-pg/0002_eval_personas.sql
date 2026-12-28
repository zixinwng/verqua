CREATE TABLE IF NOT EXISTS "eval_personas" (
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
