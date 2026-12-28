ALTER TABLE "case_items" ADD COLUMN IF NOT EXISTS "user_context_snapshot_json" text;
--> statement-breakpoint
ALTER TABLE "case_items" ADD COLUMN IF NOT EXISTS "personalization_trace_json" text;
