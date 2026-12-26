ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "gateway_public_url" text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "search_api_keys" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
  "project_id" text NOT NULL REFERENCES "projects"("id"),
  "name" text NOT NULL,
  "key_prefix" text NOT NULL,
  "key_hash" text NOT NULL,
  "scopes" text NOT NULL DEFAULT '["search","suggest","ai_answer","events"]',
  "expires_at" text,
  "revoked_at" text,
  "last_used_at" text,
  "created_by" text,
  "created_at" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "search_api_keys_key_hash_unique" ON "search_api_keys" ("key_hash");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "search_api_keys_tenant_project_idx" ON "search_api_keys" ("tenant_id", "project_id");
