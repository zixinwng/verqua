CREATE TABLE IF NOT EXISTS "tel_item_daily_stats" (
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
CREATE INDEX IF NOT EXISTS "tel_item_daily_stats_item_idx" ON "tel_item_daily_stats" ("tenant_id", "project_id", "query_hash", "item_id", "bucket_start");
