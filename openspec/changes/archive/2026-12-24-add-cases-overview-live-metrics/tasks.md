# Tasks

## 1. Overview aggregation and live metrics API

- [x] 1.1 Implement `packages/cases/src/overview.ts` with project-scoped KPIs, type distribution, status progress, top clusters, severity and live `MetricsReader` batching/fallback; add unit tests in `packages/cases/test/overview.test.ts`.
- [x] 1.2 Add `GET /overview` route + service method, `metricsReader` route dep, and apps/api wiring of telemetry reader; add route/API integration tests including live vs stored fallback and project isolation; verify cases/api tests and typecheck.

## 2. Overview dashboard and navigation

- [x] 2.1 Add web API types/client `getCasesOverview` and tests; verify client tests.
- [x] 2.2 Add `CasesOverviewPage.vue` KPI cards, PV-sized/severity-colored bubbles, type PV share bars, lifecycle progress, top clusters table, window selector/refresh/empty state; add `/cases/overview` route, nav/top-nav default, overview links and locale keys; add web tests for visuals/legend/links/empty state.
- [x] 2.3 Simplify workflow: move multi-source import into `CasesImportDialog.vue` opened from `CasesItemsPage` (plus `?import=1`), redirect `/cases/import`; merge governance into `/cases/clusters`, remove mode split, redirect `/cases/governance`; update `CasesStageNav` to 2 steps, sidebar order 问题概览/发现问题/问题簇 and related tests/locales.

## 3. Docs and gates

- [x] 3.1 Update `openspec/specs/verqua-architecture.md`, `AGENTS.md`, validate change strict.
- [x] 3.2 Run `pnpm build:pg`, `pnpm test`, `pnpm typecheck`, `pnpm build`, `pnpm --filter @verqua/web build`, `pnpm test:e2e:fullstack`; fix regressions.

## Workflow follow-up

- Archive completed changes after review.
