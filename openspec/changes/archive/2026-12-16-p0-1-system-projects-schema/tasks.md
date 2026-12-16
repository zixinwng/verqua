# Tasks

## 1. Platform Search Projects & EventBus Foundation (`@verqua/platform`)

- [x] 1.1 Add `projects` table (`id`, `tenant_id`, `slug`, `name`, `description`, `primary_connector_id`, `staging_connector_id`, `field_mapping_json`, `status`, `is_default`, `created_at`, `updated_at`, unique `(tenant_id, slug)`) to `packages/platform/src/db/schema.sqlite.ts`, `schema.pg.ts`, `drizzle/0001_init.sql`, `drizzle-pg/0001_init.sql`, and Workers inline SQL constants; verify `pnpm --filter @verqua/platform typecheck` passes
- [x] 1.2 Implement `resolveTenantProject(db, tenantId, projectIdOrSlug?)` helper and `/v1/platform/projects` CRUD routes (role-guarded writes, single `is_default` atomic switch, `default_project_protected` guard, tenant connector ownership validation, and `409 connector_in_use` guard on `DELETE /connectors/:id`); verify unit tests in `packages/platform/test/` cover all `system-projects` scenarios
- [x] 1.3 Enforce non-empty `projectId` on business-module events (`eval.*`, `cases.*`, `rules.*`, `experiments.*`) in `DomainEventBus.publish()` while keeping `projectId` optional on `platform.*` events; verify `pnpm --filter @verqua/platform test` passes

## 2. Eval Module Project Refactor (`@verqua/eval`)

- [x] 2.1 Replace `eval_projects` with `eval_project_configs` (`UNIQUE(tenant_id, project_id)`) and add `source_mode` / `connector_id` columns on `eval_rounds` in `packages/eval` SQLite/PG schemas, `0001_init.sql`, and inline SQL constants; verify `pnpm --filter @verqua/eval typecheck` passes
- [x] 2.2 Update Eval services, routes, and `rules.gate.requested` consumer to validate `project_id` against platform `projects`, lazily initialize default `eval_project_configs`, and propagate `projectId` on emitted events; verify `pnpm --filter @verqua/eval test` passes including cross-tenant/unknown-project `404 project_not_found` tests

## 3. Cases Module Project Isolation (`@verqua/cases`)

- [x] 3.1 Add `project_id TEXT NOT NULL` and project-scoped indexes (`(tenant_id, project_id, cluster_key)` unique on `case_clusters`) to `case_items`, `case_clusters`, `case_attributions`, and `case_history_events` in `packages/cases` SQLite/PG schemas, `0001_init.sql`, and inline SQL constants; verify `pnpm --filter @verqua/cases typecheck` passes
- [x] 3.2 Update Cases ingest, clustering, attribution, handoff, merge, and event consumers (`eval.round.completed`, `rules.ruleset.published`, `rules.ruleset.rolled_back`, `experiments.concluded`) to scope strictly by `project_id`, fall back to default project when omitted on legacy ingest, and reject cross-project cluster merges with `400 cross_project_operation_forbidden`; verify `pnpm --filter @verqua/cases test` passes including multi-project isolation tests

## 4. Rules Module Project Isolation & Two-Tier Blocklist (`@verqua/rules`)

- [x] 4.1 Add `project_id TEXT NOT NULL` to `rule_sets` (unique `(tenant_id, project_id, slug)`), `rule_releases`, `rule_approvals`, and `rule_autopilot_runs`, and nullable `project_id` to `rule_blocklist_entries` in `packages/rules` SQLite/PG schemas, `0001_init.sql`, and inline SQL constants; verify `pnpm --filter @verqua/rules typecheck` passes
- [x] 4.2 Update Rules services, routes, and Autopilot to validate `project_id`, generate release versions as `rp-<project_slug>-<ruleset_slug>-v<n>`, reject cross-project ruleset references with `400 cross_project_operation_forbidden`, enforce `owner`/`admin` role on org-level (`project_id IS NULL`) blocklist writes, and deterministically merge org + project blocklist entries per project on delivery/compilation; verify `pnpm --filter @verqua/rules test` passes including two-tier blocklist and slug-collision tests

## 5. Experiments Module Project Isolation (`@verqua/experiments`)

- [x] 5.1 Add `project_id TEXT NOT NULL` and project-scoped indexes (unique `(tenant_id, project_id, name)` on `exp_layers`) to `exp_layers`, `exp_experiments`, `exp_events`, `exp_alerts`, and `exp_conclusions` in `packages/experiments` SQLite/PG schemas, `0001_init.sql`, and inline SQL constants; verify `pnpm --filter @verqua/experiments typecheck` passes
- [x] 5.2 Update Experiments services and routes to scope layers, experiments, `/assignment/config`, telemetry, reports, alerts, and `experiments.concluded` events by `project_id` and reject cross-project `layer_id` or `variants[].ruleset_version` references with `400 cross_project_operation_forbidden`; verify `pnpm --filter @verqua/experiments test` passes including multi-project isolation tests

## 6. Multi-Project Seed, Documentation & Full-Stack Verification

- [x] 6.1 Rewrite `apps/api/src/seed.ts` to idempotently seed two connectors (`demo-main-search`, `demo-staging-search`), two Search Projects (`main-search` as default and `shop-search`), isolated module fixtures per project, and both org-level and project-level blocklist entries; verify `pnpm --filter @verqua/api test` passes including idempotency assertions
- [x] 6.2 Update `openspec/specs/verqua-architecture.md` and `AGENTS.md` to document the platform `projects` table, `eval_project_configs`, two-tier blocklist contract, and mandatory business-event `projectId`; verify documentation matches the actual table list
- [x] 6.3 Run full-repo verification gates: `pnpm build:pg`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm --filter @verqua/web build`, and `pnpm test:e2e:fullstack` and confirm all checks pass without regressions

## Workflow follow-up

- Archive `p0-1-system-projects-schema` via `/opsx:archive` after implementation and review pass, then proceed to `p0-2-connector-and-gateway`.
