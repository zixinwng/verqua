# Proposal: Connector Integration & Multi-Project Gateway (`p0-2-connector-and-gateway`)

## Problem
After `p0-1-system-projects-schema` established system-level `projects` and module-level `project_id` isolation, tenant `connectors` are still isolated from business workflows:
1. `@verqua/rules` sandbox (`previewRuleset`) hardcodes `createDemoAdapter()` and empty blocklist instead of using the project's bound search connector (`primary` / `staging`) and merged two-tier blocklist.
2. `@verqua/eval` rounds (`POST /projects/:id/rounds`) only accept manually pasted queries/items (`manual` mode) and cannot fetch live SERP snapshots from the project's configured search engine (`connector` mode).
3. `@verqua/gateway` only supports a single top-level adapter/control-plane config and `/v1/search`, without multi-project YAML configuration or `/v1/projects/:projectSlug/*` routing.

## Solution
1. Implement `ProjectAdapterResolver` in `@verqua/platform` (using `@verqua/adapters` & `@verqua/runtime` types) to decrypt connector secrets, resolve `primary` / `staging` / explicit `connectorId` per project, and return `{ adapter, connector }`, failing explicitly with `project_connector_not_configured` (422) when a project has no connector bound.
2. Inject `adapterResolver` into `@verqua/rules` (`RulesService` & `previewRuleset`) and `@verqua/eval` (`createEvalRoutes` & `rounds` / `gates`), wiring them in `apps/api/src/app.ts`.
   - Rules `POST /sandbox/preview` accepts `project_id` (or defaults to tenant default project), `env` (`primary` | `staging`), and `connector_id`, resolves the real engine adapter, loads the project's merged two-tier blocklist, and returns `connector: { id, name, type }`.
   - Eval `POST /projects/:id/rounds` supports `source_mode: "connector" | "manual"` (default `"manual"`), fetching Top-K SERPs concurrently (concurrency 5) from the resolved connector, computing item fingerprints, and recording `failed_queries` if any query fails.
3. Upgrade `@verqua/gateway` (`config.ts`, `bootstrap.ts`, `app.ts`) to support `projects: Record<string, GatewayProjectConfig>` alongside legacy single-project config, routing `/v1/projects/:projectSlug/search`, `/v1/projects/:projectSlug/events`, and `/internal/projects/:projectSlug/blocklist/invalidate` while keeping `/v1/search` mapped to the default project.
4. Expand `scripts/e2e-fullstack.mjs` to verify dual-project isolation, real connector-backed sandbox & eval SERP fetch, two-tier blocklist compilation, and Gateway `/v1/projects/:projectSlug/search`.
