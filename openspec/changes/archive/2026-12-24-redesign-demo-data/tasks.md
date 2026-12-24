# Tasks

## 1. WP1 — Upgrade `@verqua/demo-search` to `demo-v2`

- [x] 1.1 Expand `packages/demo-search/src/catalog.ts` to `demo-v2` with 396 items across 13 categories, structured shop attributes (`shop_name`, `shop_type`, flagship aliases), and exported `DEMO_SKUS`/lookup helpers; preserve `防晒冰袖男` zero-result and other existing badcase invariants.
- [x] 1.2 Add/update `packages/demo-search` tests (`catalog.test.ts`, `badcases.test.ts`, `search.test.ts`, `http.test.ts`) covering catalog size/categories/immutability, shop metadata/queries, and all 7 badcase families with rule-intervention checks; run `pnpm --filter @verqua/demo-search test` and typecheck.
- [x] 1.3 Update `packages/demo-search/README.md` and adapter catalog-version test expectation to `demo-v2`.

## 2. WP2 — Seed infrastructure, platform governance and telemetry

- [x] 2.1 Add `apps/api/src/seed/{constants,prng}.ts` and add `@verqua/demo-search` dependency/tsconfig reference to `apps/api`; implement Mulberry32 + UTC date helpers with unit tests.
- [x] 2.2 Implement `seed/platform.ts`: 4 demo accounts/password, project memberships, both projects/connectors, gateway nodes, API tokens, disabled webhook + 3 deliveries, 3 change requests (pending/apply/rejected), 18 audit logs; verify login of all 4 accounts.
- [x] 2.3 Implement `seed/telemetry.ts`: 14-day daily metrics for 28 queries with T-6 improvement inflection and weekend boosts, 48h hourly metrics for 10 queries, 1,900+ funnel events with real catalog item ids, 3 ingest keys, 2 HTTP pull sources, 5 sync runs; verify query metrics known/provenance/unknown behavior.

## 3. WP3 — Business module seed data

- [x] 3.1 Implement `seed/eval.ts`: 24+6 queries, 3 query sets, 4 rounds (40/40/16/12 items with linked judgments and active-round pending/agreed/disagreement mix), 40 normal + 10 standard gold labels, 2 calibrations, exam/QC results, 2 pending/2 submitted resample tasks, 3 gate runs; update eval test expectations.
- [x] 3.2 Implement `seed/cases.ts`: 9 clusters across 5 statuses (add `policy_risk` bucket/`gateway_zero_result` source support), 22 cases with real catalog snapshots, attributions (proposed+confirmed), multi-day history, pending merge suggestion, verification/closure events and handoff queue event.
- [x] 3.3 Implement `seed/rules.ts`: 10 main rules covering all 7 types with groups/conditions/timed pins, 3 shop rules, 4 releases (v1 active/v2 pending approval/v3 draft/shop active) + approvals + conflict warning, aligned blocklists, two pipelines with versions, Autopilot ready suggestions and 3 runs + settings.
- [x] 3.4 Implement `seed/experiments.ts`: layers + 4 main experiments + shop draft with multi-day deterministic events (query buckets, ranks, latency, rewritten, real items), guardrail alert, conclusion/lifecycle events, statistically valid reports; verify p-values/daily series/guardrails.

## 4. WP4 — Entry compatibility, tests, docs and gates

- [x] 4.1 Convert `apps/api/src/seed.ts` to thin entry re-exporting existing and new public constants/types/functions; ensure `seedDemoData` is strictly idempotent, deterministic, and <1s.
- [x] 4.2 Rewrite/extend `apps/api/test/seed-demo-data.test.ts` and `seed.test.ts` (all new tables, 14-day span, significance assertions, catalog SKU cross-check, idempotent snapshots, 4 accounts); adapt eval-offline/other integration tests.
- [x] 4.3 Update `README.md`, `openspec/specs/verqua-architecture.md`, `AGENTS.md`, and any e2e script expectations affected by catalog/version/account changes.
- [x] 4.4 Run full gates: `pnpm build:pg`, `pnpm --filter @verqua/demo-search test`, `pnpm --filter @verqua/api test`, `pnpm test`, `pnpm typecheck`, `pnpm --filter @verqua/web typecheck`, `pnpm --filter @verqua/web build`, `pnpm test:e2e:fullstack`, `openspec validate redesign-demo-data --strict`.

## Workflow follow-up

- Archive completed change after review and sync specs.
