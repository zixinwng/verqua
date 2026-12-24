# telemetry-metrics Specification

## Purpose

Persist telemetry in a lightweight dual-dialect store, roll it up into query-level traffic metrics with provenance, and expose pluggable embedded and external pull providers for consumers that need PV, CTR and conversion data.

## Requirements

### Requirement: Dual-Dialect Lightweight Telemetry Storage
`@verqua/telemetry` SHALL persist raw events and hourly/daily query metric rollups in both SQLite/D1 and PostgreSQL using equivalent baseline schemas, inline migration SQL and `pnpm build:pg` validation. Raw event retention MUST be bounded while rollups remain available after raw events are pruned.

#### Scenario: Schema gate accepts both dialects
- **WHEN** `pnpm build:pg` runs after adding the telemetry tables
- **THEN** SQLite/PostgreSQL parity, baseline SQL consistency and cross-package table-name uniqueness checks pass

#### Scenario: Pruning raw events keeps rollups
- **WHEN** raw events older than the configured retention window are pruned
- **THEN** expired raw events are removed and previously computed hourly/daily query rollups are still readable

### Requirement: Query Metrics Rollup
Ingested events SHALL be aggregated per `(tenant_id, project_id, env, query_hash)` into hourly and daily buckets with counters for search/page-view count, zero-result count, clicks and conversions, plus derived `ctr`, `cvr` and `zero_result_rate`. Rollup writes MUST be idempotent under retried ingestion and retain the metric `source` and `updated_at`.

#### Scenario: Events produce expected query metrics
- **WHEN** a query receives ten search events (two with zero results), three click events and one conversion
- **THEN** its daily rollup reports `pv: 10`, `zero_result_count: 2`, `clicks: 3`, `conversions: 1`, `ctr: 0.3`, `cvr: 0.1` and `zero_result_rate: 0.2`

#### Scenario: Retried ingestion is not double counted
- **WHEN** the same batch of events is retried with duplicate `event_id` values
- **THEN** the query rollup counters remain unchanged

### Requirement: Provenance-Aware Metrics Read Contract
The platform SHALL expose a shared `MetricsReader` contract and authenticated `GET /v1/telemetry/metrics/queries` API accepting a project, `query_hash` or raw `query`, time range and granularity (`hour | day`). Results MUST include `source`, `window` and `updated_at` provenance; when no metric row exists the response MUST return `known: false` and MUST NOT fabricate zero values. Cross-project reads MUST return 403/404.

#### Scenario: Known query metrics include provenance
- **WHEN** a project has embedded telemetry rollups for a query and a caller reads its daily metrics
- **THEN** the response returns the counters and rates with `known: true`, `source: "embedded"`, the bucket window and `updated_at`

#### Scenario: Unknown query is explicitly unknown
- **WHEN** a caller requests metrics for a query with no telemetry rows
- **THEN** the response marks that query `known: false` with no zero-filled counters

#### Scenario: Cross-project metric access is blocked
- **WHEN** a session for project B requests metrics for project A
- **THEN** the request is rejected with 403/404 and no project A metrics are returned

### Requirement: Pluggable Provider and Pull Source Interfaces
The telemetry package SHALL define provider interfaces for metrics storage/read and external pull sources so heavy distributed backends can be added without changing consumers. Version one MUST ship the embedded dual-dialect provider as the default and MUST reject unknown or unimplemented driver kinds with a clear 4xx configuration error.

#### Scenario: Embedded provider works without extra configuration
- **WHEN** a project ingests events with no external source configured
- **THEN** metrics are stored and read through the embedded provider

#### Scenario: Unsupported driver is rejected clearly
- **WHEN** an operator attempts to configure an unknown or unimplemented telemetry driver kind
- **THEN** the API returns a 4xx validation error naming the unsupported driver and leaves existing sources unchanged

### Requirement: Read-Only HTTP Pull Source
Project telemetry sources SHALL support a read-only `http_pull` kind with project-scoped endpoint, request mapping and encrypted secrets. A sync MUST query the endpoint for a requested window, map rows into query metric rollups with `pull:<source_id>` provenance, and record a sync run with status and watermark. Sync errors MUST NOT corrupt existing rollups, and each sync MUST be idempotent by source and bucket.

#### Scenario: Pull sync upserts external metrics
- **WHEN** an approved `http_pull` source sync runs for a day and the endpoint returns two query rows
- **THEN** rollups for that source and day contain the pulled counters/rates, and a sync run records success and watermark

#### Scenario: Repeated pull sync is idempotent
- **WHEN** the same source and window are synced twice with identical rows
- **THEN** rollup counters are replaced/upserted to the same values rather than added together

#### Scenario: Upstream pull failure is recorded safely
- **WHEN** the configured endpoint times out or returns an invalid payload during sync
- **THEN** the sync run is marked failed with an error and previously stored rollups remain unchanged
