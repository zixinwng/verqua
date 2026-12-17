# Tasks

## 1. Extended Experiment Metrics & SRM (`@verqua/experiments`)

- [ ] 1.1 Add `algorithm_params_json` to `exp_variants` and `first_click_rank`, `latency_ms`, `rewritten`, `query_bucket` to `exp_events` in `packages/experiments/src/db/{schema.sqlite.ts,schema.pg.ts,migrations.ts}` and `0001_init.sql`; verify `pnpm build:pg` passes
- [ ] 1.2 Update `telemetry.ts`, `assignment.ts`, `report.ts`, and `routes.ts` to ingest extended event fields, compute `first_click_mrr`, `rewrite_rate`, `p95_latency_ms`, `segments`, and chi-square `srm`, and expose `algorithm_params`; add unit tests in `packages/experiments/test/extended-metrics.test.ts`

## 2. Rule Lifecycle Governance & Blocklist Impact (`@verqua/runtime` & `@verqua/rules`)

- [ ] 2.1 Add `group_name` and `conditions_json` to `rule_items` in `packages/rules` SQLite/PG schemas (`0001_init`) and support conditional rule evaluation in `packages/runtime`; verify `pnpm build:pg` and `pnpm --filter @verqua/runtime test` pass
- [ ] 2.2 Implement `GET /rulesets/:id/diagnostics` and `POST /blocklist/impact` in `packages/rules`; add unit tests in `packages/rules/test/governance-impact.test.ts`

## 3. Web Console (`@verqua/web`)

- [ ] 3.1 Update `apps/web/src/api/{types,client}.ts` and `zh-CN.ts` for extended experiment metrics, SRM, `algorithm_params`, rule diagnostics, and blocklist impact
- [ ] 3.2 Update `ExperimentsDetailPage.vue`, `ExperimentsNewPage.vue`, `RulesRulesetsPage.vue`, and `RulesBlocklistPage.vue`; add unit tests in `apps/web/src/p2-governance.test.ts` and verify `pnpm --filter @verqua/web test`, `typecheck`, `build`, and `pnpm test`
