# Design

## Context

See `proposal.md` for motivation and scope. Verqua is a 5-in-1 TypeScript monorepo (`@verqua/platform`, `@verqua/eval`, `@verqua/cases`, `@verqua/rules`, `@verqua/experiments`, plus `@verqua/api`, `@verqua/gateway`, `@verqua/web`). All five database packages maintain structurally equivalent SQLite/D1 (`drizzle/0001_init.sql` + `schema.sqlite.ts`) and PostgreSQL (`drizzle-pg/0001_init.sql` + `schema.pg.ts`) schemas, plus inline SQL constants for Cloudflare Workers, enforced by `scripts/build-pg.mjs` (`pnpm build:pg`).

Currently, only `@verqua/eval` defines `eval_projects`, while the remaining three domain modules and `apps/api/src/seed.ts` operate directly on `tenant_id`.

## Goals / Non-Goals

**Goals:**
- Elevate `projects` to a first-class table in `@verqua/platform` with full CRUD, single-default invariant, and tenant connector bindings (`primary_connector_id`, `staging_connector_id`).
- Reset `0001_init` across all five database packages (SQLite, PostgreSQL, and Workers inline SQL) so every domain table is explicitly scoped by `project_id` (or nullable `project_id` for two-tier blocklists).
- Enforce project ownership and cross-project isolation in all backend services, HTTP routes, and `DomainEventBus` producers/consumers.
- Provide a clean default-project fallback on legacy caller paths where `project_id` is omitted, avoiding unnecessary breakage prior to `p0-2-connector-and-gateway` and `p0-3-web-project-switcher`.
- Reset `apps/api/src/seed.ts` to seed two isolated projects (`main-search`, `shop-search`), two connectors, and two-tier blocklist entries.

**Non-Goals:**
- Wiring `connectors` into live `rules` sandbox previews, `eval` automatic SERP fetching, or multi-project `@verqua/gateway` routing (deferred to `p0-2-connector-and-gateway`).
- Frontend `useProjectStore`, top-bar Project Switcher, or `/admin/projects` UI pages (deferred to `p0-3-web-project-switcher`).
- Data migration from pre-existing databases (baseline reset was explicitly approved).

## Decisions

### 1. Baseline `0001_init` reset instead of `0002` incremental migration
- **Choice**: Reset `schema.sqlite.ts`, `schema.pg.ts`, `drizzle/0001_init.sql`, `drizzle-pg/0001_init.sql`, and Workers inline SQL constants in all 5 DB packages.
- **Rationale**: Verqua has no production data to migrate (`verqua-architecture.md` establishes a fresh baseline policy). Resetting `0001_init` keeps both dialects clean, avoids SQLite `ALTER TABLE` limitations for `NOT NULL` columns and composite unique indexes, and keeps `pnpm build:pg` validation straightforward.
- **Alternative considered**: Adding `0002_projects.sql` with table rebuilds in SQLite — rejected for unnecessary complexity at this stage.

### 2. `eval_projects` → `eval_project_configs` with lazy initialization
- **Choice**: Replace `eval_projects` with `eval_project_configs` keyed by `UNIQUE(tenant_id, project_id)` holding only Eval-specific configuration (`grading_levels`, `fingerprint_fields`, `qc_ratio`, `symptom_tags_config`). Reading or writing Eval settings for a valid platform `project_id` lazily inserts default config if missing.
- **Rationale**: Decouples creating a Search Project from offline evaluation parameters while preserving backward compatibility for Eval config endpoints (e.g., `/v1/eval/projects/:projectId/config` and compatibility read/update on `/v1/eval/projects`).
- **Alternative considered**: Embedding Eval columns directly into platform `projects` — rejected because it leaks Eval domain concerns into `@verqua/platform` and breaks module boundaries.

### 3. Release version format `rp-<project_slug>-<ruleset_slug>-v<n>`
- **Choice**: Include `project_slug` in generated `ruleset_version` strings (`rp-<project_slug>-<ruleset_slug>-v<n>`) while storing `project_id` on `rule_releases` and keeping `UNIQUE(tenant_id, ruleset_version)`.
- **Rationale**: Allows two projects (`main-search` and `shop-search`) to both have a `default` ruleset without version collisions, and keeps `ruleset_version` self-describing in Gateway logs, telemetry (`exp_events`), and release delivery routes.
- **Alternative considered**: Keeping `rp-<ruleset_slug>-v<n>` with `UNIQUE(tenant_id, project_id, ruleset_version)` — rejected because delivery and telemetry endpoints keyed by `ruleset_version` alone would become ambiguous across projects.

### 4. Two-tier blocklist (`project_id IS NULL` + `project_id = <id>`)
- **Choice**: Keep a single `rule_blocklist_entries` table with nullable `project_id`. Entries with `project_id IS NULL` are organization-wide compliance entries (mutated only by `owner`/`admin`); entries with non-null `project_id` are project-scoped business entries. Compiling a project's blocklist queries `tenant_id = ? AND (project_id IS NULL OR project_id = ?)` and merges deterministically by `(dimension, value, match_mode)` with org entries first.
- **Rationale**: Meets real search compliance needs (legal/safety takedowns apply everywhere) without blocking per-scenario operational blocklists, and avoids splitting delivery into two separate envelopes.
- **Alternative considered**: Strict per-project blocklists only — rejected because compliance takedowns would have to be manually duplicated across every search project.

### 5. Shared project resolution helper & default-project fallback
- **Choice**: Export a lightweight `resolveTenantProject(db, tenantId, projectIdOrSlug?)` helper in `@verqua/platform`:
  - When `project_id` (or `project_slug`) is supplied: verifies the project exists under `tenantId`, else returns `project_not_found` (`404`).
  - When omitted on backward-compatible endpoints (such as legacy ingest/delivery or existing web calls before `p0-3`): resolves the tenant's `is_default = true` project (or the earliest active project if none is flagged).
- **Rationale**: Enables `p0-1` to land and pass all existing API, Gateway, and Web smoke/e2e tests cleanly before `p0-2` and `p0-3` explicitly pass `project_id` everywhere.

### 6. EventBus `projectId` enforcement
- **Choice**: In `DomainEventBus.publish()`, if `targetModuleOf(event.type)` is a business module (`eval`, `cases`, `rules`, `experiments`), validate `typeof event.projectId === "string" && event.projectId.trim().length > 0` and throw a validation error if missing. Platform events (`platform.*`) continue to allow optional `projectId`.
- **Rationale**: Prevents accidental unscoped cross-project broadcasts at the root instead of relying on every consumer to remember defensive checks.

## Risks / Trade-offs

- **[Risk] Existing unit and integration tests across 15 packages omit `project_id` in fixtures** → Mitigation: Provide `ensureDefaultProject` / `resolveTenantProject` default-project fallback for legacy callers, and update package test helpers to seed a default platform project cleanly while adding dedicated multi-project isolation tests in every domain package.
- **[Risk] SQLite vs PostgreSQL schema drift across 34 tables** → Mitigation: Run `pnpm build:pg` after every schema edit to verify table/column/index parity and inline Workers SQL alignment.
- **[Risk] Cross-module foreign key coupling** → Mitigation: Follow existing Verqua convention—store `project_id` as an indexed `TEXT` column in domain tables and enforce ownership at the service/route boundary rather than cross-package Drizzle table imports, preserving package independence.

## Migration Plan

1. Reset `0001_init` schemas, SQL migrations, and Workers inline SQL constants in `@verqua/platform`, `@verqua/eval`, `@verqua/cases`, `@verqua/rules`, and `@verqua/experiments`, verifying `pnpm build:pg` immediately.
2. Implement platform `projects` CRUD + connector delete guard + `resolveTenantProject` helper and `DomainEventBus` `projectId` validation.
3. Update `eval`, `cases`, `rules`, and `experiments` services, routes, event consumers, and unit tests to enforce `project_id` isolation and two-tier blocklists.
4. Rewrite `apps/api/src/seed.ts` for two projects (`main-search`, `shop-search`) and verify `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm build:pg`, and `pnpm test:e2e:fullstack`.
5. Update `openspec/specs/verqua-architecture.md` and `AGENTS.md` to reflect the new platform `projects` table and `project_id` isolation contracts.
