# Tasks

## 1. Database & Platform Schema

- [x] 1.1 Add `suggest_configs` and `suggest_dictionary_entries` tables (with unique/lookup indexes and `ON DELETE CASCADE` on `project_id`) across all 5 dual-dialect files in `packages/platform` (`src/db/schema.sqlite.ts`, `src/db/schema.pg.ts`, `drizzle/0001_init.sql`, `drizzle-pg/0001_init.sql`, `src/db/migrations.ts`) plus idempotent creation in `applyMigrations`, and export row types from `packages/platform/src/index.ts`. Verify with `pnpm build:pg` exiting 0 with zero schema/SQL drift errors.
- [x] 1.2 Add platform migration test assertions confirming existing SQLite databases pick up `suggest_configs` and `suggest_dictionary_entries` idempotently on repeated `applyMigrations` calls. Verify the `packages/platform` test suite passes.

## 2. Runtime Pure-TS Suggest Core & External Adapter

- [x] 2.1 Create `packages/runtime/src/suggest/types.ts` defining `Verqua Suggest Protocol v1` contracts (`SuggestRequest`, `SuggestItem`, `SuggestResponse`, `SuggestProviderMode`, `SuggestPreset`, `SuggestSnapshotEntry`, `DeliveredSuggestConfig`) and export them from `packages/runtime/src/index.ts`. Verify `pnpm --filter @verqua/runtime build` succeeds with zero Node-only imports.
- [x] 2.2 Implement `packages/runtime/src/suggest/pinyin.ts` (zero-dependency lightweight Chinese pinyin/initials helper honoring `pinyin_override`) and `packages/runtime/src/suggest/engine.ts` (prefix > substring > pinyin matching, weighted PV/CTR/manual-boost ranking, case-insensitive deduplication, `limit` cap, and two-level `CompiledBlocklist` filtering). Verify with unit tests in `packages/runtime/test/suggest.test.ts` covering prefix/substring/pinyin priority, empty prefix, and global/project blocklist removal.
- [x] 2.3 Implement `packages/runtime/src/suggest/external.ts` (presets `verqua_v1`, `es_completion`, `custom_json_mapping`, `AbortController` timeout enforcement, strict fail-open returning `{ items: [], failed: true }`) and `packages/runtime/src/suggest/index.ts` (`executeSuggest` orchestrating `disabled`, `builtin`, `external`, and `hybrid` fill/fallback + unconditional blocklist post-filter). Verify with unit tests covering external timeout, HTTP 503 fallback in `hybrid` mode, deduplicated fill, and blocked external items.

## 3. Control-Plane API & ETag Delivery

- [x] 3.1 Create `apps/api/src/suggest/service.ts` implementing config serialization (`has_auth_secret` without leaking ciphertext/plaintext), `encryptSecret`/`decryptSecret` handling, SSRF validation reusing `assertSafeEndpointUrl`, telemetry-backed snapshot rebuild (`tel_query_metrics_daily` + `suggest_dictionary_entries`, zero-result-rate suppression with `pv >= 5`, Top 5,000 cap, SHA-256 `snapshot_version`), dictionary CRUD helpers, external connectivity probe, and live preview using `executeSuggest` with active blocklist. Verify with unit/service checks in `apps/api/test/suggest.test.ts`.
- [x] 3.2 Create `apps/api/src/suggest/routes.ts` exposing authenticated project-scoped endpoints (`GET/PUT /suggest/projects/:projectId/config`, `POST /suggest/projects/:projectId/snapshot/rebuild`, `POST /suggest/projects/:projectId/test-connection`, `GET/POST/PATCH/DELETE /suggest/projects/:projectId/dictionary`, `POST /suggest/projects/:projectId/preview`) mounted on both `/api` and `/v1` in `apps/api/src/app.ts` with RBAC enforcement (`viewer` blocked with 403 on mutations). Verify with `apps/api/test/suggest.test.ts` covering secret redaction, SSRF 422 rejection, RBAC 403, snapshot zero-result suppression, dictionary CRUD, and live preview.
- [x] 3.3 Extend `packages/rules/src/routes.ts` with `GET /delivery/suggest/active` (optional `project_id`, `ETag`, `Cache-Control: private, max-age=30`, `Vary: Authorization`, `304 Not Modified`) and wire `deliverySuggestConfig` in `apps/api/src/app.ts`. Verify with API integration tests confirming `delivery:read` access, decrypted runtime config delivery, and `304` on matching `If-None-Match`.

## 4. Gateway Hot-Sync & Isolated `/v1/suggest` Endpoints

- [x] 4.1 Extend `packages/runtime/src/clients/rulepilot.ts` with `getActiveSuggestConfig(forceRefresh?)` and `getCachedSuggestConfig()` (TTL + ETag + in-flight dedup + fail-open cache retention) and add `runtime.suggest(request)` on `SearchLabRuntime` without touching `pipeline`, `trafficlab`, or `caseloop`. Verify runtime build and client sync unit tests pass.
- [x] 4.2 Register `POST /v1/suggest` and `POST /v1/projects/:projectSlug/suggest` in `apps/gateway/src/app.ts` with strict request validation (`prefix` string, optional `limit` integer `1..20`, optional `locale`, optional `user_context`), HTTP 400 `INVALID_REQUEST` handling, HTTP 404 `PROJECT_NOT_FOUND` for unknown slugs, and HTTP 200 `{ items, meta }` for disabled/active/fail-open responses. Verify with `apps/gateway/test/suggest.test.ts` covering multi-project isolation, timeout fail-open, disabled project zero-intrusion, and blocklist enforcement.

## 5. Web Console UI & Guards

- [x] 5.1 Add typed API client `apps/web/src/api/suggest.ts` covering config, snapshot rebuild, connection test, dictionary CRUD, and live preview endpoints. Verify TypeScript compilation (`pnpm --filter @verqua/web typecheck` or build) passes.
- [x] 5.2 Add `apps/web/src/pages/rules/RulesSuggestPage.vue` (eyebrow `质量治理`, title `搜索补全`, enable toggle, mode/health badges, Tab 1: 接入与词库配置 with centered `ElDialog` dictionary modal and `ElMessageBox.confirm` delete, Tab 2: 实时试跑 preview panel; role-gated controls for read-only users; zero `ElDrawer` and zero nested `.sl-card`). Wire route `rules/suggest` in `apps/web/src/router.ts`, sidebar entry `rules-suggest` under `质量治理 → 策略干预` in `apps/web/src/navigation.ts`, and mirrored locale keys in `apps/web/src/locales/{zh-CN,en-US}.ts`. Verify with component/navigation tests and `apps/web/src/suggest.test.ts`.
- [x] 5.3 Run web console guard tests (`i18n.test.ts`, `terminology.test.ts`, `global-ux-standards.test.ts`, `navigation.test.ts`, `page-header-consistency.test.ts`) and verify zero hardcoded Chinese, zero forbidden terms (`驾驶舱`/`工作台`/`中心`/`Cockpit`/`Workbench`/`Center`), and full key/placeholder parity.

## 6. Integration Verification & Regression Check

- [x] 6.1 Run `pnpm build:pg` and targeted test suites across `packages/platform`, `packages/runtime`, `packages/rules`, `apps/api`, `apps/gateway`, and `apps/web`, verifying all pass cleanly.
- [x] 6.2 Verify existing `/v1/search` gateway tests and API smoke tests pass with zero regression and that disabled projects return empty suggestions without affecting `/v1/search` behavior.

## Workflow follow-up

- After implementation and verification pass, run `openspec verify open-search-autocomplete-core` (if desired) and archive the change via `openspec archive open-search-autocomplete-core`.
- Proceed to Change 2 (`search-autocomplete-interventions-and-telemetry`) in a separate OpenSpec change once Change 1 impact on the product is validated.
