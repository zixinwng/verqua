# Tasks

## 1. Unified ProjectAdapterResolver (`@verqua/platform`)

- [x] 1.1 Add `@verqua/adapters` and `@verqua/runtime` workspace dependencies to `packages/platform/package.json` (if needed) and implement `createProjectAdapterResolver` in `packages/platform/src/adapter-resolver.ts` supporting `demo`, `rest_json`, `elasticsearch`, and `opensearch` connectors, credential decryption, and `422 project_connector_not_configured`
- [x] 1.2 Add unit tests in `packages/platform/test/adapter-resolver.test.ts` covering `primary`/`staging`/`connectorId` precedence, secret decryption, cross-tenant `404`, and `422 project_connector_not_configured`; verify `pnpm --filter @verqua/platform test` passes

## 2. Rules Sandbox Real Engine (`@verqua/rules`)

- [x] 2.1 Wire optional `adapterResolver` into `RulesService` and `previewRuleset` (`packages/rules/src/sandbox.ts`, `service.ts`, `routes.ts`), resolving project adapter + merged two-tier blocklist on `POST /sandbox/preview` and returning `connector` metadata
- [x] 2.2 Add tests in `packages/rules/test/sandbox-connector.test.ts` verifying real adapter resolution, `env: "staging"`, two-tier blocklist enforcement, and `422 project_connector_not_configured`; verify `pnpm --filter @verqua/rules test` passes

## 3. Eval Connector SERP Fetch (`@verqua/eval` & `@verqua/api`)

- [x] 3.1 Support `source_mode: "connector"` in `@verqua/eval` (`POST /projects/:id/rounds`), fetching Top-K SERPs with concurrency 5 via `adapterResolver`, storing `source_mode` & `connector_id`, and returning `failed_queries`; wire `adapterResolver` in `apps/api/src/app.ts`
- [x] 3.2 Add tests in `packages/eval/test/connector-rounds.test.ts` verifying connector SERP fetch, partial query failures, and `422 project_connector_not_configured`; verify `pnpm --filter @verqua/eval test` passes

## 4. Multi-Project Gateway (`@verqua/gateway`)

- [x] 4.1 Extend `apps/gateway/src/config.ts`, `bootstrap.ts`, and `app.ts` to support `projects` multi-project YAML config and `/v1/projects/:projectSlug/search`, `/v1/projects/:projectSlug/events`, and `/internal/projects/:projectSlug/blocklist/invalidate` while preserving legacy `/v1/search` default-project behavior
- [x] 4.2 Add tests in `apps/gateway/test/multi-project.test.ts` covering multi-project config parsing, per-project search routing, unknown project `404`, and default `/v1/search` compatibility; verify `pnpm --filter @verqua/gateway test` passes

## 5. Full-Stack E2E & Verification

- [x] 5.1 Upgrade `scripts/e2e-fullstack.mjs` to verify connector-backed `rules/sandbox/preview`, connector-mode `eval` round creation, two-tier blocklist merge, and Gateway multi-project `/v1/projects/:projectSlug/search`
- [x] 5.2 Run `pnpm build:pg`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm test:e2e`, and `pnpm test:e2e:fullstack` and confirm all pass
