CREATE TABLE IF NOT EXISTS "tel_user_profiles" (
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
