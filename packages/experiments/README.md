# `@verqua/experiments` — Experiment module (from TrafficLab)

Online experiment layers/experiments/variants, local assignment config
compilation, telemetry ingestion, statistical analysis, zero-result
guardrails, AI planning/interpretation and conclusion delivery.

## Layout

- `src/db/schema.sqlite.ts` / `schema.pg.ts` — Drizzle schemas for the 6
  `exp_*` tables (SQLite/D1 + PostgreSQL).
- `drizzle/0001_init.sql` / `drizzle-pg/0001_init.sql` — canonical baseline
  migrations (mirrored inline in `src/db/migrations.ts`).
- `src/assignment.ts` + `src/targeting.ts` — layer/experiment CRUD,
  `local_resolve` assignment config compilation and deterministic local
  resolution reusing `@verqua/runtime` (`bucketFor`, `resolveUnitId`,
  `matchQuery`) and `@verqua/shared` (`queryHash`).
- `src/telemetry.ts` — standard `exposure`, `zero_result`, `click`,
  `conversion` ingestion, dedup and zero-result guardrail alerts
  (`exp_alerts` + `suggested_conclusion = 'rollback'`).
- `src/stats.ts` + `src/report.ts` — two-proportion significance tests for
  CTR/conversion rate, guardrail report and `suggested_conclusion`.
- `src/ai.ts` — `planExperiment` / `interpretConclusion` with deterministic
  fallback and guardrail-safe overrides.
- `src/conclusions.ts` — conclusion confirmation; publishes
  `experiments.concluded` only when `human_confirmed === true` and decision is
  `rollout | rollback`.
- `src/routes.ts` — Hono routes gated by `requireAuth` +
  `requireModule('experiments')`; `/assignment/config` and `/events` accept
  Scoped API Tokens (`experiments:read` / `experiments:write`).

## Red line

The deprecated `sbEnabled` / `experiment.sb.configure` contract is forbidden
and covered by a regression test.

## Commands

- `pnpm --filter @verqua/experiments typecheck`
- `pnpm --filter @verqua/experiments test`
