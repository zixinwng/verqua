CREATE TABLE IF NOT EXISTS "personalization_profile_providers" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "name" text NOT NULL,
  "mode" text NOT NULL,
  "endpoint_url" text,
  "encrypted_auth_header" text,
  "timeout_ms" integer NOT NULL DEFAULT 40,
  "cache_ttl_sec" integer NOT NULL DEFAULT 60,
  "failure_policy" text NOT NULL DEFAULT 'fail_open',
  "status" text NOT NULL DEFAULT 'active',
  "last_health_status" text,
  "last_latency_ms" integer,
  "last_checked_at" text,
  "created_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "personalization_profile_providers_tenant_project_idx" ON "personalization_profile_providers" ("tenant_id", "project_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "personalization_profile_providers_project_status_idx" ON "personalization_profile_providers" ("project_id", "status");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "personalization_settings" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "mode" text NOT NULL DEFAULT 'off',
  "profile_merge_mode" text NOT NULL DEFAULT 'merge',
  "active_provider_id" text,
  "config_json" text NOT NULL DEFAULT '{}',
  "ttl_days" integer NOT NULL DEFAULT 30,
  "updated_by" text,
  "created_at" text NOT NULL,
  "updated_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "personalization_settings_project_unique" ON "personalization_settings" ("tenant_id", "project_id");
