# Spec Delta

## Purpose

Provides an open, low-latency, Opt-in search autocomplete capability supporting both a built-in lightweight query/dictionary engine and external autocomplete services with fail-open isolation and mandatory two-level blocklist filtering.

## ADDED Requirements

### Requirement: Verqua Suggest Protocol v1 Contract
The gateway and preview endpoints SHALL implement `Verqua Suggest Protocol v1` accepting a JSON body with `prefix` (string), optional `limit` (integer `1..20`, default `8`), optional `locale` (string), and optional `user_context` (object), and returning HTTP 200 with `{ items, meta }`. Each item SHALL include `text` (string), `score` (number), and `source` (string), plus optional `tag` and `metadata`. `meta` SHALL include `provider_mode` (`"disabled" | "builtin" | "external" | "hybrid"`), `took_ms` (non-negative number), and `fail_open` (boolean).

#### Scenario: Valid autocomplete request returns normalized response
- **WHEN** a client sends `POST /v1/suggest` with `{ "prefix": "无线降", "limit": 5 }` for an enabled project
- **THEN** the gateway responds with HTTP 200, at most 5 items containing `text`, `score`, and `source`, and `meta` containing `provider_mode`, `took_ms`, and `fail_open: false`

#### Scenario: Empty or whitespace-only prefix returns empty suggestions safely
- **WHEN** a client sends `POST /v1/suggest` with `{ "prefix": "   " }`
- **THEN** the gateway responds with HTTP 200 and `{ items: [], meta: { ..., fail_open: false } }` without calling any external suggest provider

#### Scenario: Invalid request payload returns HTTP 400
- **WHEN** a client sends `POST /v1/suggest` with invalid JSON, missing non-string `prefix`, or `limit` outside `1..20`
- **THEN** the gateway responds with HTTP 400 and error code `INVALID_REQUEST`

### Requirement: Opt-in Zero-Intrusion Project Behavior
Search autocomplete SHALL be disabled by default (`enabled: false`) for every project and MUST NOT alter `/v1/search` behavior or latency. When disabled, autocomplete requests SHALL return empty results immediately without invoking external services.

#### Scenario: Disabled project returns empty list without fail-open flag
- **WHEN** a client sends `POST /v1/suggest` or `POST /v1/projects/:projectSlug/suggest` for a project whose suggest configuration is absent or has `enabled: false`
- **THEN** the gateway responds with HTTP 200, `items: []`, `meta.provider_mode: "disabled"`, and `meta.fail_open: false`

### Requirement: Built-in Lightweight Suggest Engine
In `builtin` (and fallback/fill paths of `hybrid`) mode, the system SHALL serve suggestions from a compact project snapshot built from daily telemetry query metrics (`tel_query_metrics_daily`) combined with enabled manual dictionary entries. Matching SHALL prioritize exact prefix matches over substring matches and lightweight Chinese pinyin/initials matches (honoring `pinyin_override` when set). Ranking SHALL combine weighted normalized PV, CTR, and manual boost. Terms meeting the minimum sample threshold whose zero-result rate is at or above the configured `zero_result_guard_threshold` SHALL be excluded from the built-in snapshot.

#### Scenario: Prefix match ranks above substring and pinyin match
- **WHEN** a snapshot contains `"无线降噪耳机"` (prefix match), `"Sony 无线降噪耳机"` (substring match), and `"降噪豆"` (pinyin-only or non-prefix match) for prefix `"无线降"`
- **THEN** `"无线降噪耳机"` appears before substring matches in the returned `items`

#### Scenario: Pinyin initials match finds Chinese term
- **WHEN** a snapshot contains `"蓝牙耳机"` and a client queries prefix `"lyej"`
- **THEN** `"蓝牙耳机"` is returned in `items`

#### Scenario: High zero-result telemetry term is suppressed on snapshot rebuild
- **WHEN** a project rebuilds its built-in snapshot with `zero_result_guard_threshold: 0.5` and a telemetry query has `pv >= 5` and zero-result rate `0.8`
- **THEN** that query is excluded from the built-in snapshot (unless explicitly overridden by a manual dictionary entry)

### Requirement: External Autocomplete Provider Takeover and Fail-Open Protection
In `external` and `hybrid` modes, the system SHALL call the configured external HTTP autocomplete endpoint using the selected protocol preset (`verqua_v1`, `es_completion`, or `custom_json_mapping`) with an enforced `timeout_ms` (default `40`, range `10..500`). Any timeout, network failure, non-2xx response, or malformed response from the external service MUST fail open without returning HTTP 500: `external` mode returns `items: []` with `meta.fail_open: true`, and `hybrid` mode fills remaining slots from the built-in engine with `meta.fail_open: true`.

#### Scenario: External provider timeout fails open in external mode
- **WHEN** a project is configured in `external` mode with `timeout_ms: 40` and the upstream service stalls beyond 40ms
- **THEN** the gateway responds with HTTP 200, `items: []`, `meta.provider_mode: "external"`, and `meta.fail_open: true`

#### Scenario: Hybrid mode falls back to built-in suggestions on external failure
- **WHEN** a project is configured in `hybrid` mode and the external service returns HTTP 503
- **THEN** the gateway responds with HTTP 200, serves matching built-in snapshot items, and sets `meta.fail_open: true`

#### Scenario: Hybrid mode deduplicates and fills from built-in when external returns fewer items than limit
- **WHEN** a project is configured in `hybrid` mode with `limit: 5`, external returns 2 valid items, and built-in has additional matching candidates including 1 duplicate
- **THEN** the gateway returns the 2 external items followed by 3 unique built-in items with `meta.fail_open: false`

### Requirement: Mandatory Two-Level Blocklist Filtering
Both `global` (organization compliance) and `project` (project business) blocklist entries SHALL be enforced unconditionally on autocomplete outputs across `builtin`, `external`, and `hybrid` modes. Any suggestion matching an active blocklist entry MUST be removed before returning to the caller.

#### Scenario: Blocked term returned by external provider is stripped
- **WHEN** an external autocomplete service returns a blocked term alongside a safe term
- **THEN** the blocked term is removed from `items` and only the safe term is returned

#### Scenario: Blocked term in manual dictionary is stripped at serve time
- **WHEN** a manual dictionary entry matches a newly activated global blocklist term even before the next snapshot rebuild
- **THEN** the gateway filters it out of `/v1/suggest` responses immediately upon blocklist sync

### Requirement: Control-Plane Management, Security, Preview, and ETag Delivery
The control plane SHALL expose authenticated project-scoped APIs to read/update suggest configuration, manage manual dictionary entries (`list`, `create`, `update`, `delete`), rebuild built-in snapshots, test external endpoint connectivity, and preview live suggest results. Reading requires project member access; mutating configuration, dictionary entries, or rebuilding snapshots requires `project_admin` or `editor` role. External endpoint URLs MUST be restricted to `http`/`https` with cloud metadata/link-local hosts blocked (and optional private-host restriction policy). External auth headers SHALL be encrypted at rest and never returned in plaintext (only `has_auth_secret: boolean`). The gateway delivery route `GET /v1/rules/delivery/suggest/active` (with `delivery:read` scope) SHALL support `project_id`, `ETag`, and `If-None-Match` (`304 Not Modified`).

#### Scenario: Updating config with auth header encrypts secret and hides plaintext
- **WHEN** an editor saves an external suggest config with `auth_header: "Bearer secret-token"`
- **THEN** subsequent `GET` responses return `has_auth_secret: true` and omit `auth_header` and encrypted ciphertext

#### Scenario: Viewer cannot modify suggest configuration or dictionary
- **WHEN** a user with `viewer` role sends a config update or dictionary creation request
- **THEN** the API responds with HTTP 403

#### Scenario: Unsafe external endpoint URL is rejected
- **WHEN** an editor configures or tests an endpoint using `file://` or `http://169.254.169.254/latest/meta-data`
- **THEN** the API rejects the request with HTTP 422

#### Scenario: Delivery endpoint returns 304 when ETag matches
- **WHEN** the gateway requests `GET /v1/rules/delivery/suggest/active?project_id=<id>` with a matching `If-None-Match` header
- **THEN** the API responds with HTTP 304 and no body

#### Scenario: Multi-project gateway isolates suggest configs by project slug
- **WHEN** a multi-project gateway receives `POST /v1/projects/alpha/suggest` and `POST /v1/projects/beta/suggest`
- **THEN** each route evaluates only its own project's cached suggest config, snapshot, and blocklist; an unknown project slug returns HTTP 404
