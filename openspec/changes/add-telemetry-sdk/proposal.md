# Proposal: Telemetry SDK, Query Metrics and Production Change Approval (`add-telemetry-sdk`)

## Why

Verqua has no general behavior telemetry data plane: `@verqua/sdk` only tracks experiment telemetry (`experiment_id` required), gateway only forwards click/conversion to external TrafficLab, and query-level PV/CTR/conversion data has to be faked or hand-filled in cases, eval and workbench views. We need a first-party, pluggable telemetry SDK and metrics read path so Verqua can collect search user behavior itself (including raw query text, approved by the user) and pull externally stored aggregates when customers cannot push raw events. Because telemetry sources and automated suggestions can affect production traffic/data interpretation, all production-impacting changes must require explicit human approval (single approver for now).

## What Changes

- Add a general telemetry client to `@verqua/sdk` (browser- and server-safe): `TelemetryEventV1` contract with `search | impression | click | conversion | zero_result | feedback` events, batch transport, sampling weight, bounded retry queue, `sendBeacon`/keepalive flush and fail-open behavior; raw `query` text is allowed and `query_hash` is derived server-side.
- Add write-only project ingest keys and `POST /v1/telemetry/events` (plus `/api` alias) ingestion: dedicated ingest-key authentication, schema validation, partial acceptance counts, `event_id` idempotency (`duplicates` reported, no double counting) and bounded batch limits.
- Add new data-plane package `@verqua/telemetry` with dual-dialect baseline schema (`tel_events`, `tel_query_metrics_hourly`, `tel_query_metrics_daily`, `tel_metrics_sources`, `tel_metrics_sync_runs`, `tel_ingest_keys`) for the lightweight tier (SQLite/D1 + PostgreSQL), including inline migrations, `build:pg` registration and migration order update.
- Compute idempotent query-level rollups from ingested events: per `(tenant, project, query_hash, bucket)` counters for PV/search count, zero results, clicks, conversions and derived CTR/CVR/zero-result rate; raw events are retention-bounded while rollups remain.
- Add a `MetricsReader` shared contract and authenticated metrics read API (`GET /v1/telemetry/metrics/queries`) returning per-query metrics with provenance (`source`, `window`, `updated_at`) and an explicit `known: false` result when no data exists — consumers never coerce unknown metrics to `0`.
- Define pluggable `TelemetryMetricsProvider` and `TelemetryPullSource` interfaces: v1 ships the embedded SQLite/D1/PG provider and a generic read-only `http_pull` source with encrypted config/secrets, manual sync (`POST /v1/telemetry/sources/:id/sync`), watermark and sync-run ledger; distributed backends (ClickHouse/BigQuery/Kafka) remain driver interfaces without implementations in this change.
- Add a platform production-change approval gate: `change_requests` lifecycle (`pending -> approved/rejected/expired -> applied/failed`), diff/summary/risk payloads, expiry, idempotent apply handlers, audit logs, and API endpoints. A single human approver (`owner`/`admin`/project admin) is sufficient; API tokens, system actors, AI and automation cannot approve; no second reviewer is required.
- Gate production-facing telemetry source changes (activation/configuration changes and external pull syncs) behind approved change requests; automation/AI suggestions must be filed as pending change requests and can only be applied after human approval.
- Add an Admin approval queue page (`/admin/approvals`) to list pending/resolved requests, inspect risk, summary and diff, and approve/reject with a note.
- Keep existing experiment telemetry (`exp_events`, `/experiments/events`), gateway event forwarding and all module contracts backward-compatible.

## Capabilities

### New Capabilities

- `telemetry-sdk`: General-purpose telemetry event contract, browser/server SDK collection with batching/retry/fail-open, project ingest-key authentication, ingestion endpoint validation and idempotent acceptance.
- `telemetry-metrics`: Lightweight dual-dialect telemetry event storage and hourly/daily query metrics rollups, provenance-aware metrics read contract/API, and pluggable embedded/pull provider interfaces with a read-only HTTP pull source.
- `production-change-approval`: Platform-level change request queue and approval lifecycle for production-impacting changes, with single-approver human authorization, expiry, idempotent apply handlers and audit trail.

### Modified Capabilities

None. Existing eval/cases/rules/experiments behaviors are unchanged; consumers can adopt `MetricsReader` in follow-up changes.

## Impact

- **Database**: new `tel_*` tables in `@verqua/telemetry` (SQLite/D1 + PostgreSQL baseline `0001_init`, inline migration SQL) and platform `change_requests` table in `@verqua/platform`; update `MIGRATION_ORDER`, `scripts/build-pg.mjs` and `pnpm build:pg`.
- **New package**: `packages/telemetry` (pure TS core with Node entry isolated), workspace/tsconfig references and package scripts.
- **Shared**: telemetry event/metrics contracts and `MetricsReader` types in `@verqua/shared`.
- **SDK**: new telemetry client/module in `packages/sdk` with browser-safe transport, local queue, tests.
- **Platform**: change request schema/service/routes/guards, audit integration, approval role enforcement and tests.
- **API host**: mount telemetry routes under `/v1/telemetry` and `/api/telemetry`, inject credentials/encryption/pull fetch, include telemetry migrations and route tests, update bootstrap/worker wiring.
- **Web**: `/admin/approvals` page, API client/types, admin navigation/route meta, locale keys and tests.
- **Docs**: `openspec/specs/verqua-architecture.md` and `AGENTS.md` updated for the new package, table namespace/prefix, migration order, SDK telemetry and approval gate.
- **Out of scope**: heavy distributed collector/storage drivers (Kafka/ClickHouse/BigQuery implementations), gateway edge buffering, and cases/eval UI integration consuming `MetricsReader` (follow-up changes).
