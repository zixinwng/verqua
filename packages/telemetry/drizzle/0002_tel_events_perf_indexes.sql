CREATE INDEX IF NOT EXISTS "tel_events_tenant_experiment_occurred_idx" ON "tel_events" ("tenant_id", "experiment_id", "occurred_at", "id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tel_events_tenant_project_occurred_latency_idx" ON "tel_events" ("tenant_id", "project_id", "occurred_at", "latency_ms", "received_at") WHERE "latency_ms" IS NOT NULL;
