# Tasks

## 1. Cases cluster organization and eval import

- [x] 1.1 Add `packages/cases/src/organize.ts` with LLM group validation/apply, fallback and history/discovery; add tests in `packages/cases/test/organize.test.ts` covering AI grouping new/reused clusters, malformed fallback and deterministic result.
- [x] 1.2 Add `importFromEval` service logic and `POST /import/eval` + `POST /organize` routes; map eval candidates/snapshot/PV and auto-organize; call organizer from `eval.round.completed` handler; add tests in `packages/cases/test/import-eval.test.ts`.
- [x] 1.3 Export organizer helpers/DTOs and verify `pnpm --filter @verqua/cases test`.

## 2. Auto badcase diagnosis and API wiring

- [x] 2.1 Add `CaseAutoDiagnoser` interface + `POST /auto-diagnose` in cases with LLM analysis/fallback, snapshot/metrics metadata and ingestion; add tests with mock diagnoser + fake LLM/fallback in `packages/cases/test/auto-diagnose.test.ts`.
- [x] 2.2 Implement `apps/api/src/auto-diagnosis.ts` using adapterResolver, rulesService preview and telemetry `getQueryMetrics`; inject into `createCasesRoutes`; add apps/api integration test covering live demo snapshot + telemetry PV/CTR + unknown metrics; verify `pnpm --filter @verqua/api test` and typecheck.

## 3. Web UI

- [x] 3.1 Extend web API client/types with eval import, organize and auto-diagnose calls; update `apps/web/src/api/client.test.ts` and verify client tests.
- [x] 3.2 Update `CasesItemsPage.vue`: readable snapshot rows/metrics/diagnosis/empty-state + collapsible raw JSON; smart-add dialog using auto-diagnose; add locale keys; add web tests covering smart add and structured detail.
- [x] 3.3 Update `CasesImportPage.vue`: offline eval panel (rounds/candidates/selection/import result + AI cluster result) with locale keys and tests; verify `pnpm --filter @verqua/web test`, typecheck and build.
- [x] 3.4 Reorder cases navigation/pages to 发现问题 → 归纳问题 → 治理问题: sidebar order 发现问题/多源导入/归纳问题/治理问题, top-nav enters `/cases/items`, shared `CasesStageNav` guide on discovery/induction/governance, `/cases/governance` reuses cluster list in governance mode (default `pending_attribution`, merge actions hidden); add nav/page tests and verify web suite/typecheck/build.

## 4. Docs & Gates

- [x] 4.1 Update `openspec/specs/verqua-architecture.md` and `AGENTS.md` for cases workflow/endpoints/UI; run `openspec validate improve-cases-workflow --strict`.
- [x] 4.2 Run `pnpm build:pg`, `pnpm test`, `pnpm typecheck`, `pnpm build`, `pnpm --filter @verqua/web build`, `pnpm test:e2e:fullstack`.

## Workflow follow-up

- Archive completed changes after review.
