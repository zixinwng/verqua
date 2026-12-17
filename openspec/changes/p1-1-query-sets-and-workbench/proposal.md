# Proposal: Query Sets & Single-Query Diagnostic Workbench (`p1-1-query-sets-and-workbench`)

## Why
Currently, diagnosing a single search query across Verqua requires jumping across four separate module pages (Eval rounds, Cases clusters, Rules sandbox, and Experiments). Furthermore, reusable benchmark query sets (head/torso/tail/zero-result/regression) do not exist as a first-class entity, forcing teams to copy-paste queries into Eval rounds and Experiments repeatedly.

## What Changes
1. **Benchmark Query Sets (`@verqua/platform` + `@verqua/web`)**:
   - Add `query_sets` and `query_set_items` tables in `@verqua/platform` (dual SQLite/PG dialect, `0001_init` baseline update + `pnpm build:pg`), scoped by `tenant_id` + `project_id`.
   - Expose `/v1/platform/query-sets` CRUD + item batch import/export routes, supporting `kind` (`head` | `torso` | `tail` | `zero_result` | `regression` | `custom`) and versioned snapshots.
   - Add `/eval/query-sets` UI page and integrate Query Set selection into `RoundCreateWizard.vue` and `ExperimentsNewPage.vue`.
2. **Single-Query Diagnostic Workbench (`apps/api` + `@verqua/web`)**:
   - Add `GET /v1/platform/workbench/query?project_id=...&query=...&env=primary|staging` in `apps/api` aggregating:
     - Live engine raw SERP vs active ruleset + two-tier blocklist intervened SERP (via `ProjectAdapterResolver` + `RulesService.preview`).
     - Active experiments & matching assignment rules for the project.
     - Historical Badcase items/clusters matching the query in the project.
     - Latest Eval judgments/scores for the query in the project.
   - Add `/overview/workbench` ("Query 诊断工作台") in `@verqua/web` with `DiffPanel`, matched rules/experiments/cases/eval panels, and one-click "归档为 Badcase" / "前往规则沙箱" actions.

## Impact
- Touches `packages/platform` (Schema + routes), `apps/api` (workbench aggregation route), `apps/web` (API client, navigation/router, `zh-CN.ts`, `WorkbenchPage.vue`, `QuerySetsPage.vue`, `RoundCreateWizard.vue`, `ExperimentsNewPage.vue`).
- Respects `enabled_modules` (only queries enabled modules during workbench aggregation).
