# Proposal

## Why

Verqua currently treats `eval_projects` as an Eval-only concept while `cases`, `rules`, `rule_blocklist_entries`, and `experiments` are flatly scoped by `tenant_id`. In real search organizations, a single search lead owns multiple distinct search scenarios (e.g., main search, item search, shop search), so without a platform-level Search Project entity, badcases, rulesets, blocklists, and experiments collide across scenarios and cannot bind cleanly to per-project search connectors.

## What Changes

- **BREAKING**: Reset the `0001_init` baseline migrations (both SQLite/D1 and PostgreSQL) and inline Workers SQL constants across all five database packages (`@verqua/platform`, `@verqua/eval`, `@verqua/cases`, `@verqua/rules`, `@verqua/experiments`).
- Introduce a platform-level `projects` table and `/v1/platform/projects` CRUD API in `@verqua/platform`, supporting tenant-scoped `slug`, `primary_connector_id`, `staging_connector_id`, `field_mapping_json`, `status`, and `is_default`, plus connector delete protection (`409 connector_in_use`) when referenced by a project.
- Refactor `@verqua/eval` so `eval_projects` becomes `eval_project_configs` (1:1 attached to platform `projects.id` with lazy default creation), while all Eval records (`eval_rounds`, `eval_queries`, `eval_gold_labels`, `eval_calibration_runs`, `eval_gate_runs`) reference platform `projects.id`.
- Add `project_id` isolation across `@verqua/cases` (`case_items`, `case_clusters`, `case_attributions`, `case_history_events`), `@verqua/rules` (`rule_sets`, `rule_releases`, `rule_approvals`, `rule_autopilot_runs`), and `@verqua/experiments` (`exp_layers`, `exp_experiments`, `exp_events`, `exp_alerts`, `exp_conclusions`), enforcing cross-project boundary checks on all service and HTTP boundaries.
- Upgrade `rule_blocklist_entries` to a two-tier model where `project_id IS NULL` represents organization-wide compliance entries (admin-managed) and non-null `project_id` represents project-scoped business entries, compiled and merged deterministically per project.
- Enforce non-empty `projectId` on business-module events in `DomainEventBus` and scope all cross-module event consumers (`eval`, `cases`, `rules`, `experiments`) strictly within the event's `projectId`.
- Reset `apps/api/src/seed.ts` to seed two distinct demo projects (`main-search` as default and `shop-search`) with two connectors (`demo-main-search`, `demo-staging-search`) and both org-level and project-level blocklist entries.

## Capabilities

### New Capabilities
- `system-projects`: Platform-level Search Project lifecycle management, default project resolution, tenant connector binding (`primary` / `staging`), and connector-in-use deletion guards.
- `project-scoped-isolation`: Cross-module `project_id` data/API isolation across Eval, Cases, Rules, and Experiments, two-tier (org + project) blocklist compilation, and project-scoped `DomainEventBus` event routing.

### Modified Capabilities
<!-- No existing capability specs under openspec/specs/ yet; verqua-architecture.md will be updated during apply. -->

## Impact

- **Database & Migrations**: `packages/platform`, `packages/eval`, `packages/cases`, `packages/rules`, `packages/experiments` (`schema.sqlite.ts`, `schema.pg.ts`, `drizzle/0001_init.sql`, `drizzle-pg/0001_init.sql`, inline migration constants); validated by `pnpm build:pg`.
- **Backend API & Services**: Platform project routes + connector delete guard; Eval config & round routes; Cases ingest/cluster/merge/attribution/handoff; Rules rulesets/releases/blocklist/autopilot; Experiments layers/experiments/telemetry/conclusions; `apps/api/src/seed.ts`.
- **Event Bus**: `DomainEventBus` and all cross-module consumers in `packages/{eval,cases,rules,experiments}`.
- **Downstream Compatibility**: Existing callers that omit `project_id` on legacy ingest/delivery routes fall back to the tenant's default project where documented, preparing cleanly for `p0-2-connector-and-gateway` and `p0-3-web-project-switcher`.
