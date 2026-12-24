# Design

## Context

See `proposal.md` for motivation. Relevant current state:

- `@verqua/sdk` only contains experiment telemetry (`trackExposure`/`trackClick`/`trackConversion`/`trackEvents`) requiring `experiment_id`, posting to `/v1/experiments/events`; `@verqua/experiments` stores `exp_events` with `query_hash`/`trace_id`. Gateway only forwards click/conversion to external TrafficLab.
- There is no general telemetry store or query-level metrics read path; cases/eval currently use manually entered or imported `daily_pv` and experiment-only CTR.
- Platform already owns dual-dialect DB/migrations, RBAC (`requireRole`, `requireProjectRole`/`resolveProjectRole`), AES-GCM secret storage (`encryptSecret`/`decryptSecret`), `audit_logs` and API tokens. Modules are mounted on both `/v1` and `/api` in `apps/api/src/app.ts`; migrations run in fixed order (`platform -> eval -> cases -> rules -> experiments`) via `apps/api/src/bootstrap.ts`.
- Kernel/packages must remain pure TS with browser/Workers/Node compatibility; Node-only code lives in separate entry files.
- Agreed decisions: lightweight tier first (SQLite/D1 + PostgreSQL rollup tables), heavy distributed drivers as interfaces only; raw `query` text is allowed in telemetry payloads; approval needs one human approver (no two-person rule); all production-affecting changes go through human confirmation.

## Goals / Non-Goals

**Goals:**
- Browser/server-safe telemetry SDK and idempotent ingest into Verqua.
- Lightweight dual-dialect storage (`tel_*`) with hourly/daily query rollups and provenance-aware `MetricsReader` API.
- Pluggable provider interfaces plus a generic read-only `http_pull` source that Verqua can trigger to pull query metrics.
- Platform-level change request queue with single-human approval, guarded idempotent apply handlers and admin console.

**Non-Goals:**
- Implementing Kafka/ClickHouse/BigQuery storage drivers (only interfaces/configuration rejection).
- Gateway-side buffering/edge collection (SDK posts to API host in v1; gateway can proxy later).
- Changing `exp_events` or `/experiments/events`; unifying experiment and general telemetry is a follow-up.
- Wiring `MetricsReader` into cases/eval UI in this change (contracts are ready for follow-up).
- Rate limiting/bot protection beyond batch size limits and key revocation (documented as operational follow-up).

## Decisions

### D1. New data-plane package `@verqua/telemetry` (not a tenant business module)

- Add `packages/telemetry` owning `tel_*` tables, ingest/rollup/metrics/source services and routes. It is platform data-plane infrastructure like gateway/runtime, not gated by `enabled_modules`, because ingestion must not stop when business modules are disabled.
- Tables use namespace `tel_*`. Migration order becomes `platform -> telemetry -> eval -> cases -> rules -> experiments` (update `MIGRATION_ORDER`, bootstrap, docs, `scripts/build-pg.mjs` package list and workspace/tsconfig references).
- Alternative rejected: folding tables into `platform` (bloats platform and mixes platform core with analytics) or adding a business module switch (SDK ingestion would fail with `module_disabled` for tenants that only use eval/gateway).

### D2. Event contract and SDK

- Put `TelemetryEventV1` wire types, `MetricsReader` contract and metric DTOs in `@verqua/shared` so modules consume contracts without importing telemetry internals.
- Extend `@verqua/sdk` with `createTelemetryClient(options)`:
  - Options: `endpoint` (defaults to `${baseUrl}/v1/telemetry/events`), `ingestKey`, `projectKey?`, `batchSize` (default 20, max 100), `flushIntervalMs`, `maxQueueSize`, `sampleRate`, `fetchImpl`, `sendBeacon` fallback, injectable queue storage (`storage?: {get,set}` — browser uses `localStorage`, Node/Workers use memory).
  - Methods: `track(event)` / `trackBatch(events)` / `flush()` / `captureSearch({query, traceId, resultCount, ...})` helper that auto-emits `search` and `zero_result` markers consistently (see D4). Events get generated `event_id` (UUID/random), `occurred_at` when omitted; `sample_weight = 1 / sampleRate` when sampled.
  - Batch retry with exponential backoff and bounded queue; `sendBeacon` flush on page hide uses `Blob({type: "application/json"})` (or `text/plain` fallback); all failures fail-open and never throw from app/search calls.
  - Raw `query` text is sent as-is (confirmed allowed) and `query_hash` is derived server-side via `@verqua/shared`'s `queryHash` when absent; clients may omit `query_hash`.
  - `props`/`context` JSON must be bounded (server enforces max serialized size and top-level depth/size; client truncates/drops oversized fields).
- Keep existing experiment telemetry methods untouched.

### D3. Ingest authentication: dedicated write-only project keys

- New table `tel_ingest_keys`: `id`, `tenant_id`, `project_id`, `name`, `key_prefix`, `key_hash` (UNIQUE), `created_by`, `created_at`, `revoked_at`. Key format `vtk_<prefix>_<secret>`, only hash + prefix stored; plaintext returned once on creation.
- Header: `x-verqua-ingest-key: <key>`. The server hashes and looks up the key, resolving `(tenant_id, project_id)`; any client-supplied `project_id` in the body is ignored/rejected.
- Key management routes (`GET/POST/DELETE /v1/telemetry/ingest-keys`) require an authenticated human session with tenant `admin`/`owner` (`requireRole("admin")`, reject API token actors via explicit check) and audit log `telemetry.ingest_key.created|revoked`. AI/automation/token actors cannot mint keys.
- Alternative rejected: reusing tenant API tokens — they are tenant-scoped, long-lived management credentials and unsafe to embed in browsers.

### D4. Ingest endpoint, idempotency and rollup semantics

- `POST /v1/telemetry/events` (+ `/api` alias): accepts `{ events: TelemetryEventV1[] }` with limits (<=100 events and <=256 KB body, configurable constants); returns `200` with `{ accepted, invalid, duplicates, invalid_samples }`, `401/403` for bad/revoked keys, `413/400` for oversized/malformed envelope. Partial acceptance is allowed per event.
- Validation: known `event_name`, non-empty `event_id`, valid ISO `occurred_at` (fallback receive time only if omitted? require it or default server time; design: default server time when absent), bounded string/structured fields, valid `query` or `query_hash`; derive `query_hash` via `queryHash(query)`; store `query` text.
- Dedupe: `tel_events` unique index `(tenant_id, project_id, event_id)`; insert via dialect-appropriate `ON CONFLICT DO NOTHING` (or catch unique conflict) inside the same transaction as rollup updates. Duplicate events return in `duplicates` and do not touch rollups.
- Rollup rules (written transactionally per accepted event, UTC buckets):
  - `search`: `pv += 1`; if `result_count === 0` then `zero_result_count += 1`.
  - `zero_result`: accepted for clients that do not emit `search`; increments `zero_result_count += 1` only (SDK's search helper does not emit a separate `zero_result` event when `search` already carried `result_count: 0`, avoiding double count).
  - `click`: `clicks += 1`; `conversion`: `conversions += 1`; `impression`/`feedback` stored in raw events only (no rollup counter in v1).
  - Increment hourly bucket (`YYYY-MM-DDTHH:00:00.000Z`) and daily bucket (`YYYY-MM-DD` as `YYYY-MM-DDT00:00:00.000Z`) via UPSERT `counter = counter + excluded.counter`. Rates `ctr = clicks / pv`, `cvr = conversions / pv`, `zero_result_rate = zero_result_count / pv` are derived at read time (0 when denominator is 0, but only for known buckets).
  - Events without `query_hash`/`query` (e.g. pure click without context) are stored raw but do not contribute to query rollups.
- Raw retention: `pruneTelemetryEvents({before})` deletes old `tel_events` only; rollups remain. Default retention config (e.g. 30 days) lives in service options; admin route `POST /v1/telemetry/retention/prune` optional in v1 (exported service method used by tasks/tests).

### D5. Lightweight schema

SQLite/D1 + PG baseline (`0001_init`), inline migration constants `TEL_SQLITE_SQL` / `TEL_PG_SQL`:

- `tel_events`: `id`, `tenant_id`, `project_id`, `event_id`, `event_name`, `occurred_at`, `received_at`, `unit_id`, `session_id`, `query`, `query_hash`, `trace_id`, `result_count`, `rank`, `item_id`, `dwell_ms`, `value`, `experiment_id`, `variant_key`, `ruleset_version`, `props_json`, `context_json`, `sample_weight`, `source` (`sdk`), unique `(tenant_id, project_id, event_id)`, indexes on `(tenant_id, project_id, query_hash, occurred_at)` and `(tenant_id, occurred_at)`.
- `tel_query_metrics_hourly` / `tel_query_metrics_daily`: `id`, `tenant_id`, `project_id`, `env` (default `production`), `query_hash`, `query` (latest seen text), `bucket_start`, `source` (`embedded` | `http_pull` + source id? use `source` string like `embedded` or `pull:<source_id>`), `pv`, `zero_result_count`, `clicks`, `conversions`, `updated_at`; unique `(tenant_id, project_id, env, query_hash, bucket_start, source)`, index `(tenant_id, project_id, bucket_start)`.
- `tel_metrics_sources`: `id`, `tenant_id`, `project_id`, `name`, `kind` (`http_pull`), `config_json`, `encrypted_secrets`, `status` (`draft | active | disabled`), `watermark`, `last_sync_at`, `created_by`, `created_at`, `updated_at`, unique `(tenant_id, project_id, name)`.
- `tel_metrics_sync_runs`: `id`, `tenant_id`, `project_id`, `source_id`, `change_request_id`, `status` (`running | success | failed`), `window_from`, `window_to`, `granularity`, `rows_upserted`, `watermark`, `error`, `started_at`, `finished_at`.
- `tel_ingest_keys` as in D3.

Drizzle schemas for both dialects, migrations tests, and `pnpm build:pg` parity gate.

### D6. Metrics read contract and API

- Shared contract (`@verqua/shared`): 
  - `MetricsReader.getQueryMetrics(input: { tenantId, projectId, queryHashes?: string[], query?: string, from: string, to: string, granularity: "hour"|"day", source?: string }): Promise<QueryMetricsResult>`.
  - Result items: `{ query_hash, query, granularity, known, buckets: Array<{ bucket_start, pv, zero_result_count, clicks, conversions, ctr, cvr, zero_result_rate, source, updated_at }>, provenance: { sources: string[], updated_at: string | null } }`.
- Route `GET /v1/telemetry/metrics/queries?project_id=&query_hash=|query=&from=&to=&granularity=hour|day`, protected by `requireAuth` + `requireProjectRole(db, "viewer")` (human user or token with tenant membership; cross-project returns 403/404). Returns `{ items: [...] }`; missing data returns `known: false`, `buckets: []`, never zero-filled metrics. Multiple sources present: return per-source buckets so consumers see provenance.
- Telemetry service exposes `createEmbeddedMetricsReader()` returning a `MetricsReader`; apps/api injects this reader where needed later.

### D7. Pull source (`http_pull`) and sync

- Source lifecycle: created as `draft` via authenticated admin API (`POST /v1/telemetry/sources`, config validation only, no side effects); `PATCH` allowed only on draft/disabled; activation (`POST /v1/telemetry/sources/:id/activate`), post-activation config changes, and disabling from active go through `change_requests` (D8) with kinds `telemetry.source.activate`, `telemetry.source.update`, `telemetry.source.disable`. Editing an active source directly returns `409 change_request_required`.
- `POST /v1/telemetry/sources/:id/sync` with `{ from, to, granularity? }` creates a pending `telemetry.source.sync` change request; no external request is made until approved + applied.
- `http_pull` config schema: `{ url, method: "GET"|"POST", headers?: Record<string,string>, query?: Record<string,string>, body?: Record<string,unknown>, request?: { query_params?: Record<string,string> }, response: { items_path?: string, mapping: { query_hash?: string, query?: string, bucket_start?: string, pv?: string, clicks?: string, conversions?: string, zero_result_count?: string } }, timeout_ms?: number }`. Placeholders `{{from}}`, `{{to}}`, `{{granularity}}` are substituted in url/headers/body. Secrets (e.g. `Authorization` value or `secret_headers`) stored encrypted with platform `encryptSecret`; API never returns plaintext secrets and exposes `has_secret`.
- Pull implementation uses injected `fetchImpl`, timeout via `AbortSignal`, validates response size/shape and each row (`query_hash` or derivable from `query`, numeric counters >= 0, bucket within requested window). Sync runs in a DB transaction: for the source identifier (`pull:<source_id>`), delete existing rows for that source within `[from, to)` and insert/upsert mapped rows (absolute snapshot semantics → idempotent); update source watermark/last_sync_at; insert `tel_metrics_sync_runs` success/failure row. Failures record `failed` + error, leave existing rollups intact.
- Provider interfaces: `TelemetryMetricsProvider` (embedded implementation: ingest/rollup/reader) and `TelemetryPullProvider` (`kind`, `validateConfig`, `pull`). Registry resolves provider by kind; unknown/unimplemented kinds return `422 unsupported_telemetry_driver`. Future ClickHouse/BigQuery/Kafka drivers implement these interfaces without changing API/consumers.

### D8. Platform change-request approval gate

- New platform table `change_requests`: `id` (`chr_*`), `tenant_id`, `project_id` (nullable), `kind`, `risk_level` (`low|medium|high`), `title`, `summary`, `diff_json`, `payload_json`, `proposer_type` (`user|ai|automation`), `proposer_id`, `status` (`pending|approved|rejected|expired|applied|failed`), `expires_at`, `decided_by`, `decided_at`, `decision_note`, `applied_by`, `applied_at`, `apply_result_json`, `apply_error`, `idempotency_key`, `created_at`, `updated_at`; indexes `(tenant_id, status)` and `(tenant_id, project_id, status)`.
- `ChangeRequestService` in `@verqua/platform`:
  - `create({tenantId, projectId?, kind, riskLevel?, title, summary, diff, payload, proposer, expiresAt?, idempotencyKey?})`: validates kind is registered (or caller registers), validates payload via handler's `validate?`, default expiry 72h; idempotency_key dedupes repeated creation returning existing request.
  - `approve/reject`: only `pending` and not expired; expired transitions to `expired`. `apply`: only `approved`; invokes registered handler with `{request, approver}` once; success → `applied` + result; throw → `failed` + error; repeated apply on `applied` returns stored `apply_result` without invoking handler; apply on non-approved returns 409. Unknown handler kind can't be created.
  - Handler registry `register(kind, {validate?, apply})`; implemented in apps/api composition (e.g. telemetry handlers) so platform has no dependency on telemetry.
  - Every create/approve/reject/apply writes `audit_logs` actions `change_request.created|approved|rejected|applied|failed`.
- Authorization: routes under `/v1/platform/change-requests` (+ `/api` alias) use existing auth middleware. Creation: human session → `proposer_type: "user"`; API token with scope `change_requests:propose` → `proposer_type: "automation"` (internal automation matters; token cannot set proposer_type). Approve/reject/apply: require human user session (`actor.type === "user"`), tenant role `owner|admin`; for project-scoped requests also project admin role (`resolveProjectRole` returning `project_admin` or tenant admin/owner). API tokens/system/AI rejected with 403. Single approval is enough; no second reviewer.
- Change kinds requiring approval in v1: telemetry source activate/update/disable/sync (D7). Existing ruleset release approvals (`rule_approvals`) remain unchanged; future production-affecting modules can register handlers with the same service.
- Events: optionally publish `platform.change_request.approved` on event bus after approval? Not required for v1; audit + API is enough (avoid cross-module coupling). Keep design minimal.

### D9. API host wiring

- Add `@verqua/telemetry` dependency to `apps/api`; `bootstrap.ts` applies telemetry migrations in order and `ApiRuntimeServices` may expose `telemetry` service; `createTelemetryRoutes({db, sessionSecret, encryptionKey, now, fetchImpl, changeRequests})` mounted at `/telemetry` via `MOUNTED_MODULES` (add `"telemetry"`) so both `/v1/telemetry/*` and `/api/telemetry/*` exist. Unlike business modules, telemetry routes must not call `requireModule("...")`; each sub-route applies auth (ingest key vs session/token).
- Platform routes need `ChangeRequestService` injected from app composition; apps/api creates it with registered telemetry handlers (applying source activation/update/disable/sync) and passes it to `createPlatformRoutes` and `createTelemetryRoutes`.
- Worker entry (`apps/api/src/worker.ts`) receives same wiring; Node entry unchanged except bootstrap signature supports telemetry service injection if needed.

### D10. Web admin approval queue

- Add `AdminApprovalsPage.vue` at route `/admin/approvals` with `meta: { admin: true }`, admin nav item (matching existing admin pages), listing requests (pending default filter + resolved) with kind/risk labels, proposer type, summary, diff `<pre>` (readable formatted JSON), expiry, status; buttons Approve/Reject with note dialog, plus Apply for approved requests.
- Extend `apps/web/src/api/client.ts` platformApi with `listChangeRequests`, `getChangeRequest`, `createChangeRequest`, `approveChangeRequest`, `rejectChangeRequest`, `applyChangeRequest`; types in `packages/...`? Web has `api/client.ts` types inline or `src/api/types.ts`? Check existing structure during apply; keep types aligned.
- Locale keys zh-CN (and en-US if present) for status/risk/kind labels; reuse StatusBadge and ui-kit; no raw enum leakage. Add web test covering admin list + approve flow and non-admin guard (existing router guard tests patterns).

## Risks / Trade-offs

- **Public ingest key abuse** (browser keys are visible) → key is write-only, single-project, revocable; bounded batch/body limits; operational rate limiting/rotation noted as follow-up. Never log key secrets.
- **Raw query privacy** → raw query allowed by decision; restrict metrics reads to project members, keep `tel_*` out of cross-project endpoints, default retention pruning, and avoid storing user PII in props.
- **Event/rollup inconsistency** → raw insert + dedupe + rollup update in one transaction; unique index on event_id; retries return duplicates without double counting.
- **SQLite/D1 vs PG upsert differences** → use Drizzle/portable `ON CONFLICT` SQL verified by dual-dialect tests; `pnpm build:pg` parity gate catches drift.
- **Rollup read semantics** → counters stored per source; rates derived at read; no zero-fill for unknown (explicit `known: false`) prevents misreporting metrics.
- **Approval gate bypass / race** → only approved requests can apply; repeat apply idempotent; state transitions guarded with conditional updates (compare-and-set on status) so two concurrent applies invoke handler once (second sees applied or conflict); telemetry routes never mutate active config directly.
- **Pull source idempotency** → absolute replace per `(source, window)` within transaction instead of additive upserts; sync failure leaves previous rollups untouched; response size/timeout bounded.
- **Migration order regression** → update docs/tests for new order `platform -> telemetry -> eval -> cases -> rules -> experiments`; add telemetry to `build:pg` PACKAGES and workspace references.
- **Duplicate telemetry paths** → `exp_events` untouched; new general events only go to `tel_*`; unification deferred to a separate change to avoid breaking experiment reports.

## Migration Plan

1. Add `@verqua/telemetry` package, shared contracts, dual-dialect schema/migrations, and `build:pg` registration; existing tables unchanged except additive `change_requests` in platform baseline.
2. Deploy API/telemetry routes and approval gate; no existing module behavior changes; telemetry starts empty.
3. Create ingest key via admin session, install SDK in client, ingest events; rollups become queryable; unknown queries report `known: false` until data exists.
4. Configure a `draft` `http_pull` source; activate and sync through change requests with human approval; rollups get `pull:<source>` provenance.
5. Rollback: disable/revoke ingest keys and disable sources; telemetry/approval tables are additive and can remain unused. No destructive migration against existing tables.

## Open Questions

- Exact default raw-event retention window (design assumes 30 days, configurable in service options) and operational rate-limit thresholds can be tuned after first production rollout without changing contracts.
