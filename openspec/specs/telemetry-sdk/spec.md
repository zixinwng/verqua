# telemetry-sdk Specification

## Purpose

Collect first-party search user-behavior telemetry through a browser- and server-safe SDK and accept it through an authenticated, validated and idempotent ingestion boundary.

## Requirements

### Requirement: General Telemetry Event Contract
`@verqua/sdk` SHALL expose a `TelemetryEventV1` contract with `event_id`, `event_name` (`search | impression | click | conversion | zero_result | feedback`), `occurred_at`, `unit_id`, optional raw `query` text, `query_hash`, `trace_id`, `result_count`, `rank`, `item_id`, `dwell_ms`, conversion value, experiment context and bounded `props`/`context`. Servers MUST derive `query_hash` from raw query when needed.

#### Scenario: Raw query telemetry event is accepted
- **WHEN** a client submits a valid `search` event containing raw `query` text and `event_id`
- **THEN** the ingest response counts it as accepted and stored metrics can be queried by the server-derived `query_hash`

#### Scenario: Invalid event is reported without rejecting the whole batch
- **WHEN** a batch contains two valid events and one event with an unknown `event_name`
- **THEN** the response reports `accepted: 2`, `invalid: 1` with an invalid sample and the valid events are stored

### Requirement: Browser and Server SDK Collection
The SDK SHALL provide a general telemetry client usable in browsers, Node and Workers: batched event submission, configurable sampling weight, bounded local retry queue with exponential backoff, `sendBeacon`/keepalive flush on page hide, and fail-open behavior so collection failures never throw into the host application or block search requests.

#### Scenario: Transient collector failure is retried
- **WHEN** the first submission attempt fails with a network error and the next attempt succeeds
- **THEN** the queued batch is retried and delivered without duplicating events

#### Scenario: Collector outage does not break the page or search flow
- **WHEN** the telemetry endpoint is unreachable while the user searches
- **THEN** the search promise resolves normally and the SDK retains events only within its bounded queue

### Requirement: Project Ingest Key Authentication
Telemetry ingestion MUST authenticate with write-only project ingest keys stored hashed at rest and scoped to one `(tenant, project)`. Creating or revoking keys MUST require an authenticated tenant `owner`/`admin` session and be audited. Ingest keys MUST NOT authorize read APIs, management APIs or any other module route, and the server MUST resolve project identity from the key rather than trusting a client-supplied project id.

#### Scenario: Valid ingest key binds events to its project
- **WHEN** a request uses a valid ingest key for project A and includes a spoofed `project_id` for project B
- **THEN** the events are stored under project A

#### Scenario: Revoked key and non-admin key management are rejected
- **WHEN** a revoked ingest key submits events or a non-admin user tries to create an ingest key
- **THEN** the request is rejected with 401/403 and no event or key is persisted

### Requirement: Ingestion Validation, Partial Acceptance and Idempotency
`POST /v1/telemetry/events` (and its `/api/telemetry/events` alias) SHALL accept JSON batches within configured max event count and byte size, validate each event, reject oversized or malformed payloads with 4xx, and return `{ accepted, invalid, duplicates, invalid_samples }`. Repeated submission of the same `event_id` within a project MUST be ignored and counted as `duplicates` so retries never double count.

#### Scenario: Retried batch does not double count
- **WHEN** the same valid event batch is submitted twice with identical `event_id` values
- **THEN** the first response reports `accepted` and the second reports the same events as `duplicates`, leaving stored counters unchanged

#### Scenario: Oversized batch is rejected
- **WHEN** a batch exceeds the configured event count or byte limit
- **THEN** the endpoint returns a 4xx error and persists none of its events
