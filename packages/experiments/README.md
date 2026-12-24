# `@verqua/experiments` — Experiment module (from TrafficLab)

Online experiment layers/experiments/variants, local assignment config
compilation, telemetry ingestion, statistical analysis, multi-guardrail
alerts/auto-pause, lifecycle controls/audit, AI planning/interpretation and
conclusion closure delivery.

## Layout

- `src/db/schema.sqlite.ts` / `schema.pg.ts` — Drizzle schemas for the 7
  `exp_*` tables (SQLite/D1 + PostgreSQL): `exp_layers`, `exp_experiments`,
  `exp_variants`, `exp_events`, `exp_alerts`, `exp_lifecycle_events`,
  `exp_conclusions`.
- `drizzle/0001_init.sql` / `drizzle-pg/0001_init.sql` — canonical baseline
  migrations (mirrored inline in `src/db/migrations.ts`).
- `src/assignment.ts` + `src/targeting.ts` — layer/experiment CRUD,
  `local_resolve` assignment config compilation, deterministic local
  resolution (`bucketFor`, `resolveUnitId`, `matchQuery`, `queryHash`),
  layer bucket occupancy (`getLayerOccupancy`), bucket collision checks
  (`assertNoBucketConflict`) and creation context fields (guardrails,
  `analysis_params`, `query_set_id`, `linked_cluster_ids`).
- `src/lifecycle.ts` — `start`/`pause`/`resume`/`ramp` transitions with
  mandatory reasons, `config_version`/`allocation_version` increments,
  proportional variant sub-range recomputation, `exp_lifecycle_events`
  persistence, platform audit logs and `experiments.experiment.*` events.
- `src/telemetry.ts` — `exposure`, `zero_result`, `click`, `conversion` and
  `error` ingestion, dedup, multi-guardrail evaluation (zero-result rate,
  P95 latency, CTR relative drop, error rate), alert upsert and optional
  auto-pause on critical breach (`auto_paused_experiments`).
- `src/alerts.ts` — alert status transitions (`open -> acknowledged|resolved`,
  `acknowledged -> resolved`, idempotent same-status), handler metadata,
  audit/events and one-click pause linked experiment.
- `src/stats.ts` + `src/report.ts` — two-proportion significance tests,
  relative/absolute lift with 95% Wald CIs, significance labels, pooled
  `summary`, planner-based `sample_size`, UTC `day`/`hour` `trend_series`
  (plus legacy `daily_series`), segment breakdown, SRM and multi-guardrail
  report (`guardrails`).
- `src/summary.ts` — lightweight experiment summaries for the list page
  (running days, bound policy versions, lift preview, guardrail health).
- `src/ai.ts` — `planExperiment` / `interpretConclusion` with deterministic
  fallback and guardrail-safe overrides.
- `src/conclusions.ts` — conclusion confirmation with linked cluster merging,
  `activate_winner`, `closure` summary, lifecycle/audit records and
  `experiments.concluded` publication only when `human_confirmed === true`
  and decision is `rollout | rollback`.
- `src/routes.ts` — Hono routes gated by `requireAuth` +
  `requireModule('experiments')`; mutating routes require editor+ or an API
  token with `experiments:write`; `/assignment/config` and `/events` accept
  Scoped API Tokens (`experiments:read` / `experiments:write`).

## HTTP surface (mounted under `/v1/experiments` and `/api/experiments`)

- `GET/POST /layers`, `GET /layers/:id/occupancy?project_id=&width=`
- `GET/POST /experiments`, `GET /experiments/:id`, `GET /summaries`
- `POST /experiments/:id/{start,pause,resume,ramp}`,
  `GET /experiments/:id/lifecycle-events`
- `GET /assignment/config`, `POST /assignment/resolve`, `POST /events`
- `GET /experiments/:id/report?granularity=day|hour`
- `GET /alerts?project_id=&experiment_id=&status=&severity=&alert_type=`,
  `PATCH /alerts/:id`, `POST /alerts/:id/pause-experiment`,
  `GET /experiments/:id/alerts`
- `POST /experiments/:id/conclusions`, `POST /ai/plan`, `POST /ai/interpret`

## Red line

The deprecated `sbEnabled` / `experiment.sb.configure` contract is forbidden
and covered by a regression test.

## Commands

- `pnpm --filter @verqua/experiments typecheck`
- `pnpm --filter @verqua/experiments test`
