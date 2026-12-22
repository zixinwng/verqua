# Tasks

## 1. Query Sets Schema & Platform API (`@verqua/platform`)

- [x] 1.1 Add `query_sets` and `query_set_items` tables to `packages/platform/src/db/{schema.sqlite.ts,schema.pg.ts,migrations.ts}` and `drizzle/0001_init.sql` / `drizzle-pg/0001_init.sql`; verify `pnpm build:pg` passes
- [x] 1.2 Implement `/v1/platform/query-sets` CRUD & item management routes in `packages/platform/src/routes.ts` (project-scoped, version bump on item edits) and add unit tests in `packages/platform/test/query-sets.test.ts`

## 2. Single-Query Diagnostic Workbench API (`@verqua/api`)

- [x] 2.1 Implement `GET /v1/platform/workbench/query` in `apps/api/src/app.ts` aggregating `adapterResolver` + `RulesService.preview`, `cases`, `experiments`, and `eval` for `(tenantId, projectId, query)` while respecting `enabled_modules` and degrading gracefully when no connector is configured
- [x] 2.2 Add integration tests in `apps/api/test/workbench.test.ts` verifying multi-module aggregation, project isolation, and disabled-module filtering

## 3. Web Console: Workbench & Query Sets UI (`@verqua/web`)

- [x] 3.1 Add `QuerySet` / `WorkbenchDiagnosis` types & API methods to `apps/web/src/api/{types,client}.ts`, add `zh-CN.ts` copy, and register `/overview/workbench` and `/eval/query-sets` in `navigation.ts` and `router.ts`
- [x] 3.2 Implement `OverviewWorkbenchPage.vue` (with `DiffPanel`, matched rules/experiments/cases/eval cards, and one-click "归档为 Badcase" / "去沙箱调优") and `EvalQuerySetsPage.vue`, and wire Query Set import into `RoundCreateWizard.vue` and `ExperimentsNewPage.vue`
- [x] 3.3 Add unit tests in `apps/web/src/workbench.test.ts` covering workbench rendering/actions and query set import, and run `pnpm --filter @verqua/web test`, `typecheck`, `build`, and `pnpm test`
