ALTER TABLE "ranking_endpoints" ADD COLUMN "supports_personalization" integer NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE "ranking_endpoints" ADD COLUMN "profile_fields_json" text NOT NULL DEFAULT '[]';
