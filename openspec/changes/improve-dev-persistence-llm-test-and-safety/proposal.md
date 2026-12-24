# Proposal: Dev Persistence, LLM Provider Connectivity Test and Member Safety (`improve-dev-persistence-llm-test-and-safety`)

## Why

Local `pnpm dev:fullstack` currently defaults to an in-memory SQLite database, so every restart wipes projects, connectors, rules, evals and experiments. The LLM provider admin page has no way to verify a model key/base URL, operators get no guidance when AI features silently fall back to heuristics, and tenant/project member removal executes without confirmation. These are high-frequency setup and safety gaps that undermine the local demo experience and administrative trust.

## What Changes

- **Local full-stack persistence**: `scripts/dev-fullstack.mjs` defaults `VERQUA_SQLITE_PATH` to `<repo>/.local/verqua-dev.sqlite` when no database env (`VERQUA_SQLITE_PATH`, `VERQUA_DATABASE_URL`, `VERQUA_PG_URL`) is explicitly set, creates the parent directory, ignores `.local/` in git, supports `--reset` / `VERQUA_RESET_DB=1` to clean the local SQLite file before migrations + demo seed, and prints the active database path and reset hint.
- **LLM provider connectivity test API**: add admin-only `POST /llm-providers/:id/test` that probes the configured provider with a minimal model request under a bounded timeout and returns `{ ok, latency_ms, model, error?, status? }`.
- **LLM provider test UI**: add a 「测试连接」 action to `/admin/llm` (matching connectors interaction) showing success latency or a clear failure reason (e.g. 401 invalid key, 404 missing model, timeout); extend the typed web API client.
- **LLM fallback guidance**: show a non-blocking banner on overview/LLM-dependent entries (overview, autopilot, smart-add dialog) when the tenant has no usable default LLM, explaining heuristic fallback and linking admins to `/admin/llm`.
- **Member removal confirmations**: require confirmation dialogs for tenant member removal and project member removal that name the member and explain the impact scope, cancel without calling the API, and only delete after confirmation.
- **Docs and tests**: update `README.md`, `AGENTS.md`, `openspec/specs/verqua-architecture.md`; add platform route tests and web tests; verify persistence and `--reset` manually.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `web-console/admin-forms-and-onboarding`: extend the local full-stack launcher with persistent SQLite default/reset behavior; add LLM provider connectivity testing, LLM fallback guidance, and member removal confirmation requirements.

## Impact

- `scripts/dev-fullstack.mjs`, `.gitignore`
- `packages/platform/src/routes.ts`, `packages/platform/test/routes.test.ts`
- `apps/web/src/api/types.ts`, `apps/web/src/api/client.ts`, `apps/web/src/api/client.test.ts`
- `apps/web/src/pages/admin/AdminLlmPage.vue`, `apps/web/src/pages/admin/AdminMembersPage.vue`, `apps/web/src/pages/OverviewPage.vue`, `apps/web/src/pages/AutopilotPage.vue`, `apps/web/src/pages/cases/CasesItemsPage.vue`
- New web UI helper/util (`utils/llm.ts`, `ui-kit`/component `LlmFallbackBanner.vue`), `apps/web/src/locales/zh-CN.ts`, web tests
- Docs: `README.md`, `AGENTS.md`, `openspec/specs/verqua-architecture.md`
- No database schema changes; no new dependencies.
