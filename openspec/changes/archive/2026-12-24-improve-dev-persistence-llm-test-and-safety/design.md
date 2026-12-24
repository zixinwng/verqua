# Design

## Context

- `scripts/dev-fullstack.mjs` spawns demo-search, `apps/api/dist/node.js` and Vite, has no `--reset` handling and inherits an unset database environment, so `loadNodeApiConfig` falls back to `:memory:`. The API already supports `VERQUA_SQLITE_PATH` and idempotent demo seed on startup; the launcher ensures the parent directory exists before spawning.
- `packages/platform/src/routes.ts` owns tenant-scoped LLM provider CRUD with encrypted API keys and injected `fetchImpl`; connector tests already establish the `POST /:id/test` pattern returning structured results.
- Web admin pages use Element Plus with `ElMessageBox.confirm` for destructive actions; LLM providers are fetched via `platformApi.listLlmProviders()`. There is no dedicated "default LLM availability" endpoint; usable detection can be derived from the list (`is_default`, `kind`, `base_url`, `has_api_key`).

## Goals / Non-Goals

**Goals:**

- Persistent local SQLite by default with explicit reset and printed path/command.
- Minimal, bounded, admin-only LLM provider probe with precise failure classification and UI feedback.
- Reusable non-blocking fallback guidance banner on overview/autopilot/smart-add.
- Confirmation dialogs naming member and impact for both tenant and project member removal.

**Non-Goals:**

- No database schema/migration changes.
- No new dependencies or changes to gateway/runtime behavior.
- No automatic retries, background LLM health checks, or storing connectivity test history.
- No change to production Worker AI binding resolution; HTTP probe targets OpenAI-compatible providers.

## Decisions

1. **Launcher database resolution (`scripts/dev-fullstack.mjs`)**
   - Treat `VERQUA_SQLITE_PATH`, `VERQUA_DATABASE_URL`, `VERQUA_PG_URL` (and `DATABASE_URL` for parity with API parsing) with non-empty trimmed values as explicit DB configuration. When none are set, default `VERQUA_SQLITE_PATH` to `resolve(root, ".local/verqua-dev.sqlite")`, calling `mkdirSync(..., { recursive: true })` on the parent directory before spawning the API. Add `.local/` to `.gitignore`.
   - Reset is active when `process.argv.slice(2)` includes `--reset` or `VERQUA_RESET_DB === "1"`. Determine the effective SQLite path (`VERQUA_SQLITE_PATH` if explicitly set, otherwise default; handle `VERQUA_DATABASE_URL`/`DATABASE_URL` when it is a SQLite path/file URL rather than `postgres://`/`postgresql://`). Remove the database file plus `-wal`, `-shm`, `-journal` sidecars before starting API. If the effective database is PostgreSQL, print a notice and do not delete anything.
   - Print `database` path and both reset hints (`pnpm dev:fullstack --reset` / `VERQUA_RESET_DB=1 pnpm dev:fullstack`) in the startup summary. The API remains responsible for migrations + demo seed on startup.
   - `--reset` parsing uses `process.argv.slice(2)`; since pnpm may require `--` forwarding, document `VERQUA_RESET_DB=1` and `pnpm dev:fullstack -- --reset` as supported forms after verifying actual CLI behavior.

2. **LLM connectivity probe endpoint (`packages/platform/src/routes.ts`)**
   - Add optional `llmTestTimeoutMs` to `PlatformRoutesDeps` (default 8000 ms) and reuse `deps.fetchImpl`.
   - Route `POST /llm-providers/:id/test` with `auth, requireRole("admin")`. Fetch provider by id + tenant; 404 `not_found` when absent.
   - For `openai_compatible`: require `base_url` and decrypted API key; if missing return 200 `{ ok: false, latency_ms: 0, model, error: "invalid_config" }`. Probe `POST ${baseUrlWithoutTrailingSlash}/chat/completions` with `authorization: Bearer <key>`, JSON body `{ model, messages: [{ role: "user", content: "ping" }], max_tokens: 1 }` and an AbortController timeout. Measure `latency_ms` from start to completion/error.
   - Result mapping: `response.ok` → `{ ok: true, latency_ms, model, status }`; 401/403 → `error: "invalid_api_key"`, 404 → `error: "model_not_found"`, 429 → `error: "rate_limited"`, other non-2xx → `error: "upstream_error"`, always include `status`; AbortError → `error: "timeout"`; other network errors → `error: "connection_failed"`. Decrypt failure treated as `invalid_config`.
   - For `workers_ai`: no HTTP endpoint/base URL is configured in the admin record and the platform routes have no Workers AI binding; return 200 `{ ok: false, latency_ms: 0, model, error: "binding_not_configured" }` (documented limitation). Optional future binding injection can extend deps without changing DTO.
   - Keep HTTP status 200 for probe outcomes (matching connector test), reserving 401/403 for platform auth and 404 for unknown provider.

3. **Web LLM test UI**
   - Add `LlmProviderTestResult` to `types.ts` and `platformApi.testLlmProvider(id)` in `client.ts` (`POST /api/platform/llm-providers/:id/test`).
   - `AdminLlmPage.vue` tracks `testingId`, renders small button `data-test="llm-test-${row.id}"` with «测试中…» loading label; on result shows success message with `latency_ms` or maps error code + status to localized reason strings (401 → 密钥无效, 404 → 模型不存在, timeout → 请求超时, invalid_config/binding_not_configured/rate_limited/connection_failed/upstream_error). Catch network failures with generic latency error.
   - Locale keys added under `admin.llm`.

4. **Fallback guidance detection and placement**
   - Add `utils/llm.ts` helper `hasUsableDefaultLlm(providers)`: true when any provider has `is_default` and is usable — `workers_ai` counts as configured, `openai_compatible` requires non-empty `base_url` and `has_api_key`. Add `utils/llm.test.ts` unit tests.
   - Add reusable `LlmFallbackBanner.vue` that fetches `listLlmProviders()` on mount, hides on loading/error/usable default, and renders `.sl-banner.sl-banner--warning` (`data-test="llm-fallback-banner"`) stating heuristic fallback is active. If `canAccessAdmin(auth.role)`, render router-link button `data-test="llm-config-link"` to `/admin/llm`; otherwise show non-admin hint text without admin link.
   - Mount banner in `OverviewPage.vue` (below header), `AutopilotPage.vue` (below header), and inside the smart-add dialog in `CasesItemsPage.vue` (LLM-dependent diagnosis entry).

5. **Member removal confirmation (`AdminMembersPage.vue`)**
   - Import `ElMessageBox`; `removeMember` awaits `ElMessageBox.confirm` with localized message including `{name}` and `{email}` and tenant-wide impact scope; catch cancel and return before calling `deleteMember`. `removeProjectMember` similarly confirms with member name/email and active project name/slug plus project-scope impact, then calls `removeProjectMember` and reloads; success message added. Use `type: "warning"`, common confirm/cancel labels consistent with connectors/LLM pages.
   - New locale keys under `adminMembers` (confirm titles/messages, project remove success).

## Risks / Trade-offs

- Accidental data loss on reset → reset only runs with explicit `--reset`/`VERQUA_RESET_DB=1`; PostgreSQL targets are never file-deleted and print a skip notice.
- Probe consumes model tokens → `max_tokens: 1` single short message minimizes cost; timeout bounded at 8s by default.
- Workers AI cannot be probed over HTTP → returns explicit `binding_not_configured` error rather than false success; documented in README/AGENTS.
- Frontend infers default LLM usability from provider list → helper encodes the same rules (API key + base URL for OpenAI-compatible); workers_ai assumed usable if default, which may be optimistic on Node hosts without binding.
- Existing overview tests use empty provider lists and will now show the fallback banner → banner is additive and non-blocking; tests assert specific regions rather than full text, verify suite passes.
- pnpm argument forwarding for `--reset` → support env flag and verify actual command form during manual validation; print both hints.

## Migration Plan

No schema migration. Existing explicit DB env configurations keep precedence unchanged. Deploy/merge: update script, route, web pages, locales, tests and docs; verify with platform tests, web tests/typecheck/build, manual dev:fullstack persistence and reset checks with isolated ports. Rollback is a normal revert of source files; default local file lives in git-ignored `.local/`.

## Open Questions

None.
