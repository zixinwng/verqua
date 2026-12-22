# Design: Query Sets & Single-Query Diagnostic Workbench

## 1. Dual-Dialect Schema (`@verqua/platform`)
Update `packages/platform/src/db/{schema.sqlite.ts,schema.pg.ts,migrations.ts}` and `drizzle/0001_init.sql` / `drizzle-pg/0001_init.sql`:
- `query_sets`:
  - `id TEXT PK` (`qset_*`), `tenant_id TEXT NOT NULL`, `project_id TEXT NOT NULL REFERENCES projects(id)`, `name TEXT NOT NULL`, `slug TEXT NOT NULL`, `kind TEXT NOT NULL` (`head | torso | tail | zero_result | regression | custom`), `version INTEGER NOT NULL DEFAULT 1`, `description TEXT`, `created_by TEXT`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`.
  - Unique index `(tenant_id, project_id, slug)`.
- `query_set_items`:
  - `id TEXT PK` (`qsi_*`), `tenant_id TEXT NOT NULL`, `query_set_id TEXT NOT NULL REFERENCES query_sets(id) ON DELETE CASCADE`, `query TEXT NOT NULL`, `query_hash TEXT NOT NULL`, `category TEXT`, `daily_pv INTEGER`, `tags_json TEXT NOT NULL DEFAULT '[]'`, `created_at TEXT NOT NULL`.
  - Unique index `(query_set_id, query_hash)`.
- Validate with `pnpm build:pg`.

## 2. Query Sets API (`/v1/platform/query-sets`)
- `GET /v1/platform/query-sets?project_id=...&kind=...`
- `POST /v1/platform/query-sets` (`name`, `slug`, `project_id`, `kind`, `description?`, `queries?`)
- `GET /v1/platform/query-sets/:id` (returns `{ item, items }`)
- `POST /v1/platform/query-sets/:id/items` (bulk upsert queries, bumps `version`)
- `DELETE /v1/platform/query-sets/:id/items/:itemId`
- `DELETE /v1/platform/query-sets/:id`

## 3. Diagnostic Workbench Aggregation (`apps/api`)
- Register `GET /v1/platform/workbench/query` in `apps/api/src/app.ts` (authenticated, `project_id` resolved via `resolveTenantProject`, `query` required non-empty):
  - **Live Engine & Rules**: Uses `adapterResolver` + `rulesService` to preview active ruleset (or empty ruleset if none active) + merged two-tier blocklist (`env`: `primary | staging`). Returns `{ connector, ruleset_version, matched_rules, blocklist_blocked, before_items, after_items, effective_query, expanded_queries }` (or `{ error: "project_connector_not_configured" }` gracefully in `engine` sub-object without failing the rest of the workbench).
  - **Cases**: Queries `case_items` & `case_clusters` for `(tenant_id, project_id, query_hash)` when `cases` module is enabled.
  - **Experiments**: Queries `exp_experiments` (`status = 'running'`) for `(tenant_id, project_id)` when `experiments` module is enabled.
  - **Eval**: Queries latest `eval_queries` + `eval_judgments` for `(tenant_id, project_id, query_hash)` when `eval` module is enabled.

## 4. Web Console (`@verqua/web`)
- `OverviewWorkbenchPage.vue` (`/overview/workbench`, sidebar under Overview):
  - Query input + `env` selector + run diagnosis button.
  - Displays raw vs intervened SERP via `DiffPanel`, connector badge, matched rules/blocklist status, active experiments, linked badcases, and latest eval judgments, plus quick actions ("归档为 Badcase" calling `casesApi.ingestBadcases`, "去沙箱调优" linking to `/rules/sandbox?query=...`).
- `EvalQuerySetsPage.vue` (`/eval/query-sets`, sidebar under Eval):
  - CRUD table + item batch import modal; `RoundCreateWizard.vue` and `ExperimentsNewPage.vue` add "从基准词集导入" selector.
