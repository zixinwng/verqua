# Tasks

## 1. Shared Contracts and Telemetry Package Scaffolding

- [x] 1.1 Add `TelemetryEventV1` (event names, payload fields, bounded props/context), `QueryMetrics` DTOs/provenance, and the `MetricsReader` interface to `@verqua/shared`; verify `pnpm --filter @verqua/shared test` and `pnpm --filter @verqua/shared typecheck` pass with contract tests for valid/invalid shapes.
- [x] 1.2 Scaffold `packages/telemetry` (`package.json`, `tsconfig.json`, `tsconfig.pg.json`, `vitest.config.ts`, `drizzle/`, `drizzle-pg/`, `src/index.ts`) and register it in root `tsconfig.json`, workspace deps, root `package.json`/`scripts/build-pg.mjs`; verify `pnpm install` and `pnpm --filter @verqua/telemetry typecheck` succeed.

## 2. Platform Change-Request Approval Gate

- [x] 2.1 Add `change_requests` to `@verqua/platform` schema in all five places (`schema.sqlite.ts`, `schema.pg.ts`, `drizzle/0001_init.sql`, `drizzle-pg/0001_init.sql`, `migrations.ts` inline SQL) and extend migration tests; verify `pnpm build:pg` and `pnpm --filter @verqua/platform test test/migrations.test.ts`.
- [x] 2.2 Implement `ChangeRequestService` in `@verqua/platform` (create with kind validation/handler validation/idempotency/expiry, list/get, approve/reject with single human approver authorization, guarded idempotent apply with conditional status updates, audit logs); verify unit tests cover pending→approved→applied, rejected/expired apply 409, duplicate apply no re-execution, handler failure `failed`, token approval 403, and audit entries.
- [x] 2.3 Expose authenticated `/v1/platform/change-requests` routes (create/list/get/approve/reject/apply) in `packages/platform/src/routes.ts`, support `change_requests:propose` token scope mapped to `automation` proposer, reject token/system approval and enforce owner/admin or project-admin roles; verify route tests in platform suite cover auth, role/proposer rules, status filters, idempotent creation and error codes.

## 3. Telemetry Storage, Metrics and Pull Sources

- [x] 3.1 Add `tel_ingest_keys`, `tel_events`, `tel_query_metrics_hourly`, `tel_query_metrics_daily`, `tel_metrics_sources`, `tel_metrics_sync_runs` schemas in `packages/telemetry` across all five dialect files and inline migration constants; add migration tests; verify `pnpm build:pg` (including new telemetry entry) and `pnpm --filter @verqua/telemetry test test/migrations.test.ts`.
- [x] 3.2 Implement ingest-key hashing/creation/revocation, event validation (`query`, `query_hash` derivation, bounds), transactional raw-event dedupe (`event_id` unique), hourly/daily rollup UPSERT and raw retention prune in `packages/telemetry`; verify tests cover idempotent retry no-double-count, rollup counters/rates, unknown query no zero-fill, and pruning keeps rollups.
- [x] 3.3 Implement the embedded telemetry provider and `MetricsReader` query (filter by project/hash-or-query/window/granularity, per-source provenance, derived `ctr`/`cvr`/`zero_result_rate`, `known:false` when missing); verify unit tests cover known/unknown queries, multi-source rows and cross-project isolation.
- [x] 3.4 Implement telemetry source draft CRUD, provider registry (reject unknown/unsupported driver kinds), encrypted secret storage and the read-only `http_pull` provider + idempotent sync (`tel_metrics_sync_runs`, replace-per-source-window, timeout/invalid payload failure leaves existing rollups intact); verify tests for pull mapping, repeated sync idempotency and upstream failure safety.
- [x] 3.5 Add telemetry routes: `POST /events` with ingest-key auth and `{accepted,invalid,duplicates,invalid_samples}` partial acceptance, `GET /metrics/queries` with project-role guard, ingest-key management (admin human session only), source draft CRUD, and activation/update/disable/sync endpoints that create pending `change_requests` instead of mutating active state; verify route tests cover 401/403/409/413 paths and project scoping.

## 4. Telemetry SDK Client

- [x] 4.1 Implement `createTelemetryClient` in `@verqua/sdk` (event creation with `event_id`/`occurred_at`, raw query forwarding, sampling weight, batching limits, bounded retry queue with backoff, injectable storage, `sendBeacon`/keepalive flush, fail-open errors, `captureSearch` helper) exported from the package; verify SDK tests cover batching, retry without duplicate event ids, sampling, oversized props trimming and collector-unavailable fail-open behavior.

## 5. API Host Wiring and Integration

- [x] 5.1 Add telemetry migrations to `MIGRATION_ORDER`/bootstrap (`platform -> telemetry -> eval -> cases -> rules -> experiments`), construct `ChangeRequestService` with telemetry apply handlers (`telemetry.source.activate|update|disable|sync`) in `apps/api`, inject into platform and telemetry routes, mount telemetry at `/v1/telemetry` and `/api/telemetry` (no `requireModule`), and update Node/Worker wiring; verify bootstrap/migration tests and `pnpm --filter @verqua/api typecheck`.
- [x] 5.2 Add API integration tests covering admin ingest-key creation, SDK-style event ingest, metrics read with provenance, direct source activation/sync 409 without approval, and approved+applied activation/sync end-to-end including audit logs and project isolation; verify `pnpm --filter @verqua/api test`.

## 6. Web Admin Approval Queue

- [x] 6.1 Add web API client methods/types for change requests (list/get/create/approve/reject/apply) and update API client tests/mocks; verify `pnpm --filter @verqua/web typecheck` and client tests.
- [x] 6.2 Add `/admin/approvals` page (`AdminApprovalsPage.vue`) with admin route `meta.admin`, nav entry, pending/resolved filters, kind/risk/proposer/summary/diff/expiry/status display, approve/reject with note and apply action for approved requests; add zh-CN/en-US locale keys with readable labels; verify web tests cover approval flow and non-admin guard.
- [x] 6.3 Run `pnpm --filter @verqua/web test`, `pnpm --filter @verqua/web typecheck` and `pnpm --filter @verqua/web build`; fix any selector/locale/type regressions.

## 7. Docs and Full Verification Gates

- [x] 7.1 Update `openspec/specs/verqua-architecture.md` and `AGENTS.md` for the telemetry data-plane package, `tel_*`/`change_requests` tables, migration order, SDK telemetry contract, approval gate roles/flow and common commands; verify `openspec validate add-telemetry-sdk --strict`.
- [x] 7.2 Run full gates: `pnpm build:pg`, `pnpm test`, `pnpm typecheck`, `pnpm build`, `pnpm --filter @verqua/web build`, `pnpm test:e2e:fullstack`; fix any regressions and record resulting evidence.

## Workflow follow-up

- After review, archive `add-telemetry-sdk` and sync specs.
