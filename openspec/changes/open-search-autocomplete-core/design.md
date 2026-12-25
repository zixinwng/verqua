# Design

## Context

See [proposal.md](./proposal.md) for motivation and scope boundaries. Current codebase conventions shaping this design:

- **Control-plane extensions**: `ranking_endpoints`, `ranking_models`, `ranking_model_versions`, and `ranking_training_jobs` live in `packages/platform` (5-file dual-dialect sync + idempotent `applyMigrations`), with control-plane services/routes under `apps/api/src/ranking/` and mounted on both `/api` and `/v1`.
- **Gateway hot-sync**: `packages/runtime/src/clients/rulepilot.ts` already syncs active rulesets, blocklists, pipeline versions, and active ranking endpoints via `delivery:read` endpoints under `packages/rules/src/routes.ts` (`/delivery/*/active`) using `ETag` / `If-None-Match` (304) and TTL cache retention on errors.
- **Pure-TS runtime constraint**: `packages/runtime` must remain pure TypeScript with zero Node-only dependencies so both Node 22 and Cloudflare Workers can execute `@verqua/gateway`.
- **Multi-project gateway routing**: `apps/gateway/src/app.ts` exposes `/v1/search` and `/v1/projects/:projectSlug/search` backed by per-project `{ adapter, runtime }` instances.
- **Telemetry source**: `packages/telemetry` stores daily query aggregates in `tel_query_metrics_daily` (`tenant_id`, `project_id`, `env`, `query_hash`, `query`, `bucket_start`, `source`, `pv`, `zero_result_count`, `clicks`, `conversions`, `rewrite_count`).
- **Web console conventions**: Navigation is 4 top-level areas (`overview`, `evaluation`, `governance`, `admin`); `rules-models` lives in `SIDEBAR_NAV.governance.groups[gov-rules]` (`策略干预`). Forms use centered `ElDialog`, zero new `ElDrawer`, zero nested `.sl-card`, and strictly mirrored `zh-CN.ts`/`en-US.ts` locales.

## Goals / Non-Goals

**Goals:**
- Deliver an isolated, low-latency `POST /v1/suggest` data plane that never enters or blocks `/v1/search`.
- Provide an open dual-track design: zero-ops built-in lightweight index (`builtin`), external HTTP takeover (`external`), and combined external-first with built-in fill/fallback (`hybrid`).
- Reuse existing encryption (`encryptSecret`/`decryptSecret`), SSRF guarding (`assertSafeEndpointUrl` pattern), two-level `CompiledBlocklist`, `RulePilotClient` ETag hot-sync, and `apps/api` route/RBAC conventions.
- Keep default behavior 100% Opt-in (`enabled: false`).

**Non-Goals:**
- Operational prefix interventions (`suggest_interventions`: `pin` / `block` / `synonym_hint`) — deferred to Change 2.
- Suggest telemetry event ingestion (`suggest_impression`, `suggest_click`) and rollup analytics / push-to-cases — deferred to Change 2.
- MCP tools (`get_suggest_metrics`, `preview_suggest`) — deferred to Change 2.
- Vector/embedding autocomplete training or per-user personalization.

## Decisions

### 1. Place database tables in `packages/platform` (5-file dual-dialect sync)
- **Choice**: Add `suggest_configs` and `suggest_dictionary_entries` in `packages/platform` following the exact pattern of `ranking_endpoints`.
  - `suggest_configs`:
    - `id` (`text PK`), `tenant_id` (`text NOT NULL`), `project_id` (`text NOT NULL REFERENCES projects(id) ON DELETE CASCADE`, unique index)
    - `enabled` (`integer NOT NULL DEFAULT 0` on SQLite / `boolean NOT NULL DEFAULT false` on PG — or consistent `integer` 0/1 matching existing platform conventions; verify against `schema.pg.ts` during apply)
    - `mode` (`text NOT NULL DEFAULT 'builtin'` — `'builtin' | 'external' | 'hybrid'`)
    - `external_endpoint_url` (`text`), `provider_preset` (`text NOT NULL DEFAULT 'verqua_v1'`), `encrypted_auth_header` (`text`), `transform_config_json` (`text NOT NULL DEFAULT '{}'`)
    - `timeout_ms` (`integer NOT NULL DEFAULT 40`), `failure_policy` (`text NOT NULL DEFAULT 'fail_open'`)
    - `weights_json` (`text NOT NULL DEFAULT '{"pv":0.55,"ctr":0.25,"manual":0.20}'`)
    - `zero_result_guard_threshold` (`real NOT NULL DEFAULT 0.5`), `lookback_days` (`integer NOT NULL DEFAULT 30`)
    - `snapshot_json` (`text NOT NULL DEFAULT '[]'`), `snapshot_version` (`text`), `snapshot_updated_at` (`text`)
    - `last_health_status` (`text`), `last_latency_ms` (`real`), `last_checked_at` (`text`)
    - `created_by` (`text`), `created_at` (`text NOT NULL`), `updated_at` (`text NOT NULL`)
  - `suggest_dictionary_entries`:
    - `id` (`text PK`), `tenant_id` (`text NOT NULL`), `project_id` (`text NOT NULL REFERENCES projects(id) ON DELETE CASCADE`)
    - `term` (`text NOT NULL`), `pinyin_override` (`text`), `manual_boost` (`real NOT NULL DEFAULT 1`), `category` (`text`), `enabled` (`integer NOT NULL DEFAULT 1` / PG-equivalent)
    - `created_by` (`text`), `created_at` (`text NOT NULL`), `updated_at` (`text NOT NULL`)
    - Unique index on `(project_id, term)`, index on `(tenant_id, project_id)`.
- **Rationale**: Keeps the workspace package count stable, avoids cross-package Drizzle imports, and lets `pnpm build:pg` validate both SQLite/D1 and PostgreSQL equivalence automatically.
- **Alternative considered**: Creating a new `packages/suggest` package — rejected for Change 1 to keep scope minimal and avoid extra build/workspace wiring.

### 2. Pure-TS suggest engine and external adapter in `packages/runtime/src/suggest/`
- **Structure**:
  - `types.ts`: `Verqua Suggest Protocol v1` types (`SuggestRequest`, `SuggestItem`, `SuggestResponse`, `SuggestProviderMode`, `SuggestPreset`, `SuggestSnapshotEntry`, `DeliveredSuggestConfig`).
  - `pinyin.ts`: Zero-dependency lightweight helper mapping common Chinese characters to pinyin syllables / initials (plus honoring `pinyin_override`). No large external dictionary package so Cloudflare Workers bundle size stays small.
  - `engine.ts`: Pure matching/ranking function over `SuggestSnapshotEntry[]`:
    1. Normalize prefix (trim, lowercase, collapse whitespace). Empty → return `[]`.
    2. Match tier: exact prefix (`tier 3`) > substring (`tier 2`) > pinyin/initials (`tier 1`).
    3. Score formula: `tierBase + w_pv * normLogPv + w_ctr * ctr + w_manual * normBoost`.
    4. Filter against active `CompiledBlocklist` (both `global` and `project` scopes, matching `exact` and `contains`/`prefix` semantics already used in runtime blocklist matching).
    5. Deduplicate case-insensitively and truncate to `limit`.
  - `external.ts`: HTTP caller supporting presets:
    - `verqua_v1`: `POST <url>/v1/suggest` (or exact URL if already ends with `/suggest`) with `{ prefix, limit, locale, user_context }`, expecting `{ items: [{ text, score?, source?, tag?, metadata? }] }`.
    - `es_completion`: ES/OpenSearch `_search` completion suggester payload/response adapter (`suggest.verqua_suggest[0].options[]`).
    - `custom_json_mapping`: configurable request body template / response dot-path extraction (`items_path`, `text_field`, `score_field`, `tag_field`).
    - Strict `AbortController` timeout at `timeout_ms`; any error returns `{ items: [], failed: true, error }`.
  - `index.ts`: Orchestrator `executeSuggest(config, request, blocklist, options)` implementing `disabled`, `builtin`, `external`, `hybrid` (external-first, deduplicate, built-in fill/fallback, unconditional blocklist post-filter, accurate `took_ms` & `fail_open`).
- **Rationale**: Shared identically between `apps/api` live preview and `apps/gateway` production serving — zero behavior drift.

### 3. Control-plane API & snapshot builder in `apps/api/src/suggest/`
- **Files**: `apps/api/src/suggest/service.ts` and `apps/api/src/suggest/routes.ts`, mounted in `apps/api/src/app.ts` under both `/api` and `/v1`:
  - `GET /suggest/projects/:projectId/config` (member access; returns serialized config with `has_auth_secret`, `snapshot_count`, `snapshot_version`, `snapshot_updated_at`, excluding raw `snapshot_json` and ciphertext)
  - `PUT /suggest/projects/:projectId/config` (`project_admin`/`editor`; validates mode, timeout `10..500`, preset, weights, zero-result threshold `0..1`, lookback `1..90`, SSRF URL guard when external URL set; encrypts `auth_header` if provided, preserves existing secret if omitted, clears if `clear_auth_header: true`)
  - `POST /suggest/projects/:projectId/snapshot/rebuild` (`project_admin`/`editor`; queries `tel_query_metrics_daily` over `lookback_days`, filters `query IS NOT NULL`, aggregates `pv`/`clicks`/`zero_result_count` per normalized query, drops telemetry terms with `pv >= 5` and `zero_result_count / pv >= zero_result_guard_threshold`, merges enabled `suggest_dictionary_entries` with `pinyin_override` and `manual_boost`, caps snapshot at Top 5,000 entries by base score, persists `snapshot_json`, `snapshot_version` (SHA-256 prefix), and `snapshot_updated_at`)
  - `POST /suggest/projects/:projectId/test-connection` (`project_admin`/`editor`; SSRF-guarded probe against `GET <url>/healthz` or fallback `POST` probe with configured/unsaved URL & secret, updates `last_health_status`/`last_latency_ms`/`last_checked_at` when testing saved config)
  - `GET /suggest/projects/:projectId/dictionary` (member access; paginated/searchable list)
  - `POST /suggest/projects/:projectId/dictionary` (`project_admin`/`editor`)
  - `PATCH /suggest/projects/:projectId/dictionary/:entryId` (`project_admin`/`editor`)
  - `DELETE /suggest/projects/:projectId/dictionary/:entryId` (`project_admin`/`editor`)
  - `POST /suggest/projects/:projectId/preview` (member access; runs shared `executeSuggest` with active project config + blocklist, optionally accepting draft overrides for testing before save, returns standard `SuggestResponse`)
- **Delivery endpoint**: Extend `packages/rules/src/routes.ts` with `GET /delivery/suggest/active` (yielding `/v1/rules/delivery/suggest/active`, matching `/delivery/ranking/endpoints/active`), wired via optional `deliverySuggestConfig` callback in `apps/api/src/app.ts`. Returns decrypted `auth_header` strictly to `delivery:read` tokens with `ETag`, `Cache-Control: private, max-age=30`, and `Vary: Authorization`.
- **Note on SSRF helper**: Reuse/extract `assertSafeEndpointUrl` from `apps/api/src/ranking/service.ts` so both ranking and suggest enforce identical URL safety policy.

### 4. Gateway hot-sync and isolated routes
- Extend `packages/runtime/src/clients/rulepilot.ts` with `getActiveSuggestConfig(forceRefresh?)` and `getCachedSuggestConfig()`, mirroring the ranking endpoints ETag/TTL/in-flight-dedup/fail-open cache logic.
- Add `runtime.suggest(request)` on `SearchLabRuntime` that reads cached (or lazily fetched) suggest config + cached blocklist and calls `executeSuggest`. It does NOT touch `trafficlab`, `caseloop`, or the search stage pipeline.
- Mount in `apps/gateway/src/app.ts`:
  - `POST /v1/suggest`
  - `POST /v1/projects/:projectSlug/suggest`
  Validate request payload strictly (`prefix` string, optional `limit` integer `1..20`, optional `locale`, optional `user_context`), return `404 PROJECT_NOT_FOUND` for unknown slugs, `400 INVALID_REQUEST` for bad payloads, and HTTP 200 `{ items, meta }` for all valid calls including disabled and fail-open cases.

### 5. Web console placement & UX
- Add `apps/web/src/api/suggest.ts` (typed wrapper over `/api/suggest/projects/:projectId/*`).
- Add `apps/web/src/pages/rules/RulesSuggestPage.vue` with header (`eyebrow`: `质量治理`, `title`: `搜索补全`, enable switch + mode badge + health badge) and 2 clean tabs/sections:
  1. **接入与词库配置**: Mode selector (`builtin` / `external` / `hybrid`), built-in parameters + rebuild snapshot button, external endpoint configuration + `has_auth_secret` + test connection button, manual dictionary table with centered `ElDialog` create/edit modal and `ElMessageBox.confirm` delete.
  2. **实时试跑**: Prefix input + limit + run button displaying returned suggestion rows (`text`, `source`, `score`, `tag`) and metadata bar (`provider_mode`, `took_ms`, `fail_open`).
- Register route `rules/suggest` (`name: "rules-suggest"`, `meta: { module: "rules" }`) in `apps/web/src/router.ts` and add sidebar item `rules-suggest` right below `rules-models` in `apps/web/src/navigation.ts`.
- Mirror all locale keys under `suggest.*` and `nav.sidebar.rules.suggest` in `apps/web/src/locales/zh-CN.ts` and `apps/web/src/locales/en-US.ts`.

## Risks / Trade-offs

- **[Lightweight pinyin coverage gap]** → Embedded pure-TS table covers common Chinese characters; rare characters can fall back to explicit `pinyin_override` on dictionary entries or external suggest providers.
- **[Snapshot payload size & Workers memory]** → Cap built-in snapshots at Top 5,000 compact entries and use `ETag`/`304` on delivery polling so memory and bandwidth remain bounded.
- **[External suggest endpoint latency/outage]** → Enforced `timeout_ms` (default 40ms) with `AbortController` and strict `fail_open` guarantees autocomplete never stalls or errors out with 500.
- **[Cross-environment boolean column parity]** → Match the exact `integer` vs `boolean` pattern used by existing `packages/platform` tables and validate via `pnpm build:pg`.
- **[Unencrypted secret leakage]** → Control-plane GET responses only expose `has_auth_secret: boolean`; decrypted headers are only sent over the `delivery:read` gateway channel and never logged.

## Migration Plan

1. Add `suggest_configs` and `suggest_dictionary_entries` to the 5 dual-dialect files in `packages/platform` plus idempotent table creation in `applyMigrations` (existing DBs pick up both tables automatically on startup with zero impact on existing rows).
2. Roll back cleanly by disabling the project toggle (`enabled: false`) or reverting the change; no existing table columns are altered or removed.
