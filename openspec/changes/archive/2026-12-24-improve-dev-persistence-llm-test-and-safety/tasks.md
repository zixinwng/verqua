# Tasks

## 1. Local full-stack persistent SQLite and reset

- [x] 1.1 Update `scripts/dev-fullstack.mjs` to default `VERQUA_SQLITE_PATH` to `<repo>/.local/verqua-dev.sqlite` only when no DB env is explicit, create the parent directory, support `--reset`/`VERQUA_RESET_DB=1` cleanup of SQLite files and sidecars, and print the database path plus reset hints; add `.local/` to `.gitignore`. Verify with `node --check scripts/dev-fullstack.mjs` and a dry inspection of printed startup info.
- [x] 1.2 Update `README.md` quick-start/env table (persistent default DB, reset commands, LLM provider test, fallback guidance, member confirmations). Verify documented paths/commands match the script and grep for `.local/verqua-dev.sqlite` / `VERQUA_RESET_DB`.

## 2. Platform LLM provider connectivity test API

- [x] 2.1 Add failing `packages/platform/test/routes.test.ts` cases for `POST /llm-providers/:id/test`: successful minimal probe with stored key and returned `latency_ms`/`model`/`status`, non-admin/unauth rejection with no upstream call, upstream 401/404 mapping, timeout/network error mapping and missing provider/config handling. Run `pnpm --filter @verqua/platform test` and confirm new tests fail before implementation.
- [x] 2.2 Implement `POST /llm-providers/:id/test` in `packages/platform/src/routes.ts` with admin RBAC, tenant-scoped lookup, minimal `max_tokens: 1` probe, bounded timeout (`llmTestTimeoutMs` dependency), structured `{ ok, latency_ms, model, error?, status? }` mapping. Run `pnpm --filter @verqua/platform test` and verify all platform tests pass.

## 3. Web LLM provider test UI and fallback guidance

- [x] 3.1 Extend `apps/web/src/api/types.ts` and `apps/web/src/api/client.ts` with `LlmProviderTestResult` and `platformApi.testLlmProvider(id)`; add a failing client test in `apps/web/src/api/client.test.ts` first, implement, and verify `pnpm --filter @verqua/web exec vitest run src/api/client.test.ts`.
- [x] 3.2 Add 「测试连接」 action/loading/feedback to `AdminLlmPage.vue` with locale keys for success latency and mapped failure reasons (401 invalid key, 404 missing model, timeout, config/upstream errors); add web tests covering success and failure feedback (write failing tests first), then verify focused tests pass.
- [x] 3.3 Add `utils/llm.ts` `hasUsableDefaultLlm` helper with unit tests, reusable `LlmFallbackBanner.vue`, and mount it on `OverviewPage.vue`, `AutopilotPage.vue` and the smart-add dialog in `CasesItemsPage.vue` with admin-only `/admin/llm` link; add tests for missing default (admin link, non-admin no link) and configured default (banner hidden), writing failing tests first and verifying focused tests pass.
- [x] 3.4 Run `pnpm --filter @verqua/web typecheck` and verify it passes.

## 4. Member removal confirmation safety

- [x] 4.1 Add `ElMessageBox.confirm` dialogs to `removeMember` and `removeProjectMember` in `AdminMembersPage.vue` naming member name/email and impact scope, with cancel not calling APIs and confirm deleting + reloading; add locale keys. Write failing web tests for cancel (no delete call) and confirm (delete called) for both tenant and project members, implement, and verify focused tests pass.

## 5. Integration docs and gates

- [x] 5.1 Update `AGENTS.md` and `openspec/specs/verqua-architecture.md` for persistent dev SQLite/reset, LLM test endpoint/UI, fallback banner and member confirmation; verify `openspec validate improve-dev-persistence-llm-test-and-safety --strict` passes.
- [x] 5.2 Run `pnpm --filter @verqua/web test` and `pnpm --filter @verqua/web build` and verify both pass.
- [x] 5.3 Manually verify `pnpm dev:fullstack` with isolated ports (`DEMO_SEARCH_PORT=7831 VERQUA_PORT=8830 WEB_PORT=5193`): create data via API, stop with SIGINT, restart, confirm data persists; restart with `--reset`/`VERQUA_RESET_DB=1`, confirm clean demo state returns; ensure all child processes are terminated and remove temporary data after verification.
- [x] 5.4 Commit all changes on `feat/improve-dev-persistence-llm-test` without main-worktree files and verify `git status` is clean.

## Workflow follow-up

- Leave the change unarchived in `openspec/changes/` for later review and archive.
