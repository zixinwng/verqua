# Tasks

## 1. Backend Eval, Rules, Experiments & Platform

- [x] 1.1 Remove legacy `/eval/projects` CRUD routes and `name` config field in `packages/eval/src/{projects,routes}.ts`; add top-level `GET /rounds` and `GET /gates` with optional `project_id` resolution, normalize slug to canonical `project.id` in `createGateRun`, reject cross-project blind pairs in `buildBlindPairs`, and verify `pnpm --filter @verqua/eval test` passes (9/9 files, 30/30 tests).
- [x] 1.2 Enforce project isolation in `packages/rules/src/{releases.ts,ai/suggest.ts,autopilot/pipeline.ts}` (`requestGate` project match, `acceptSuggestion` explicit ownership & scoped `slug = 'main'` fallback, `startAutopilot` inference from `ruleset_id` & cross-project suggestion rejection) and verify `pnpm --filter @verqua/rules test` passes (7/7 files, 32/32 tests).
- [x] 1.3 Add top-level `GET /alerts` with optional `project_id` in `packages/experiments/src/routes.ts` and support slug-or-ID lookup in `packages/platform/src/routes.ts`; verify `pnpm --filter @verqua/experiments test` (6/6 files, 23/23 tests) and `pnpm --filter @verqua/platform test` (9/9 files, 51/51 tests) pass.
- [x] 1.4 Remove hardcoded expired session timestamps in `packages/{eval,experiments}/test/helpers.ts` and verify all backend package test suites pass (`@verqua/api`, `@verqua/cases`, `@verqua/sdk`, `@verqua/adapters`, `@verqua/gateway`, `@verqua/cli`, `@verqua/mcp`, `@verqua/demo-search`, `@verqua/runtime`, `@verqua/shared`).

## 2. Frontend Core & Eval Settings

- [x] 2.1 Filter `useProjectStore.load()` to `status: "active"`, add detail-route auto-redirect watcher on `activeProjectId` changes in `AppLayout.vue`, update `TOP_NAV` / `SIDEBAR_NAV` / `router.ts` / `zh-CN.ts` to replace `/eval/projects` with `/eval/settings` (last in Eval sidebar) and default Eval to `/eval/rounds`, and update `apps/web/src/api/{client,types}.ts` (including `RuleRelease.project_id?: string`); verify `pnpm --filter @verqua/web typecheck` passes.
- [x] 2.2 Delete `EvalProjectsPage.vue`, add single-project `EvalSettingsPage.vue`, remove per-page project selectors/filters from `EvalRoundsPage.vue`, `RoundCreateWizard.vue`, `EvalGatesPage.vue`, and `EvalCalibrationPage.vue`, and update `EvalRoundDetailPage.vue` line 319 to call `evalApi.getProjectConfig`; verify `navigation.test.ts`, `pages.test.ts`, `eval-flow.test.ts`, `project-switcher.test.ts`, and `terminology.test.ts` pass.

## 3. Frontend Cross-Module Scoping

- [x] 3.1 Wire `useProjectStore()` and pass/watch `activeProjectId` across `OverviewPage.vue`, `AutopilotPage.vue`, `CasesItemsPage.vue`, `CasesImportPage.vue`, `RulesRulesetsPage.vue`, `RulesSandboxPage.vue`, `RulesReleasesPage.vue` (removing `release-gate-project` selector), `ExperimentsListPage.vue`, `ExperimentsNewPage.vue` (with defensive `(layerId.value ?? "").trim()` guard), and `ExperimentsGuardrailsPage.vue` (using `GET /api/experiments/alerts`).
- [x] 3.2 Update frontend tests (`cases-rules-flow.test.ts`, `experiments-flow.test.ts`, `p2-governance.test.ts`, `terminology.test.ts`) for project-scoped query params and updated navigation copy; verify `pnpm --filter @verqua/web test` passes 16/17 files (86/87 tests, 0 unhandled errors; sole failure is pre-existing uncommitted `EvalRoundDetailPage.vue` removing `#tab-blind` / `#tab-qc`).

## 4. Docs & Full Integration Verification

- [x] 4.1 Update `openspec/specs/verqua-architecture.md` with the new Eval closed-loop UI description and verify `pnpm typecheck` passes (15/15 workspace projects).
- [x] 4.2 Run backend package builds (14/14 passed), `@verqua/web` Vite build (passed), and fullstack E2E `node scripts/e2e-fullstack.mjs` (37/37 checks passed).

## Workflow follow-up

- Sync the 4 delta specs into `openspec/specs/` and validate with `openspec validate --specs`.
- Archive `cleanup-eval-project-scoping` under `openspec/changes/archive/2026-12-22-cleanup-eval-project-scoping/`.
- Verify final OpenSpec state (`openspec list --json`, `openspec validate --specs`) and `pnpm typecheck`.
