ALTER TABLE "ranking_endpoints" ADD COLUMN IF NOT EXISTS "supports_personalization" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE "ranking_endpoints" ADD COLUMN IF NOT EXISTS "profile_fields_json" text NOT NULL DEFAULT '[]';
