CREATE INDEX IF NOT EXISTS "exp_events_tenant_experiment_occurred_idx" ON "exp_events" ("tenant_id", "experiment_id", "occurred_at", "id");
