# `@verqua/eval` — Evaluation module (from QueryJudge)

Offline relevance evaluation: project config, rounds, human/blind-arbitration
judging, QC sampling, LLM pre-annotation/calibration, low-score query export
and dual-mode regression gates.

## Layout

- `src/db/schema.sqlite.ts` / `schema.pg.ts` — Drizzle schemas for the 8
  `eval_*` tables (SQLite/D1 + PostgreSQL).
- `drizzle/0001_init.sql` / `drizzle-pg/0001_init.sql` — canonical baseline
  migrations (mirrored inline in `src/db/migrations.ts` for Workers bundles).
- `src/projects.ts` + `src/symptom-tags.ts` — project config (grading levels,
  fingerprint fields, QC ratio, configurable `symptom_tags` templates).
- `src/rounds.ts` — round creation, human judging, blind arbitration, QC
  sampling, gold-label materialization and `eval.round.completed` publishing.
- `src/llm.ts` — LLM pre-annotation, cascade escalation, calibration runs
  (weighted kappa + ECE) using `@verqua/platform` `LlmClient`.
- `src/low-score.ts` — cursor-paginated low-score query export with
  `symptom_tags`, `top_k_items`, `error_tags` and reasons.
- `src/gates/` — `fast_llm` (gold labels + calibrated LLM) and `hybrid_async`
  (review rounds) regression gates with `pass | fail | inconclusive`.
- `src/events.ts` — subscribes `rules.gate.requested` and publishes
  `eval.gate.completed`; `src/routes.ts` — Hono routes gated by `requireAuth` +
  `requireModule('eval')`.

## Commands

- `pnpm --filter @verqua/eval typecheck`
- `pnpm --filter @verqua/eval test`
