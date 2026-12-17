# Design: Connector Integration & Multi-Project Gateway

## 1. `ProjectAdapterResolver` (`@verqua/platform`)
- Export `createProjectAdapterResolver({ db, encryptionKey, fetchImpl })` returning:
  ```ts
  export interface ResolvedProjectAdapter {
    adapter: SearchAdapter;
    connector: { id: string; name: string; type: ConnectorType };
  }
  export interface ProjectAdapterResolver {
    resolve(input: {
      tenantId: string;
      projectId: string;
      env?: "primary" | "staging";
      connectorId?: string;
    }): Promise<ResolvedProjectAdapter>;
  }
  ```
- Resolution rules:
  1. Resolve project via `resolveTenantProject(db, tenantId, projectId)`. If missing, throw `ProjectAdapterError(404, "project_not_found")`.
  2. Pick connector id: `input.connectorId` > `(env === "staging" ? project.staging_connector_id : project.primary_connector_id)`. If empty, throw `ProjectAdapterError(422, "project_connector_not_configured")`.
  3. Query `connectors WHERE id = ? AND tenant_id = ?`. If missing, throw `ProjectAdapterError(404, "connector_not_found")`.
  4. Decrypt `encrypted_secrets` (when present) and build the `SearchAdapter` (`demo` | `rest_json` | `elasticsearch` | `opensearch`) via `@verqua/adapters`.
- Note: Check `packages/platform/package.json` dependencies (`@verqua/adapters` and `@verqua/runtime` workspace deps) — both are pure TS/fetch data-plane packages with zero circular dependency on `@verqua/platform`.

## 2. Rules Sandbox Real Engine (`@verqua/rules`)
- Add optional `adapterResolver?: ProjectAdapterResolver` to `RulesServiceOptions` and `RulesRuntime`.
- `POST /v1/rules/sandbox/preview` accepts `project_id?: string`, `env?: "primary" | "staging"`, `connector_id?: string`.
- When `input.adapter` is not explicitly passed and `runtime.adapterResolver` is present:
  - Resolve project (`resolveRulesProject(db, tenantId, projectId)`).
  - Resolve `{ adapter, connector }` via `adapterResolver.resolve(...)`.
  - Load merged two-tier blocklist (`getCompiledBlocklist(runtime, tenantId, project.id)`) when `input.blocklist` is not explicitly passed.
  - Include `connector` in `SandboxPreviewResult`.
- When `runtime.adapterResolver` is absent (isolated unit tests without resolver), preserve `createDemoAdapter()` fallback so existing unit tests remain unaffected.

## 3. Eval Connector SERP Fetch (`@verqua/eval`)
- Add optional `adapterResolver?: ProjectAdapterResolver` to `EvalRoutesDeps`.
- `POST /v1/eval/projects/:id/rounds`:
  - `source_mode`: `"connector" | "manual"` (default `"manual"`).
  - In `"connector"` mode: accepts `queries: string[]` (or `{ query: string }[]`), `env?: "primary" | "staging"`, `connector_id?: string`, `top_k?: number` (1..50, default 10).
  - Resolves `{ adapter, connector }` upfront; throws 422 `project_connector_not_configured` if unconfigured.
  - Fetches SERPs with bounded concurrency (5), maps `SearchAdapterItem` -> `EvalItemInput`, writes `eval_rounds` (`source_mode: "connector"`, `connector_id: connector.id`), `eval_queries`, and `eval_items`, and returns `{ round, queries, failed_queries, connector }`.
- In `apps/api/src/app.ts`, construct `adapterResolver = createProjectAdapterResolver({ db: deps.db, encryptionKey: deps.encryptionKey, fetchImpl: deps.fetchImpl })` and pass it to `RulesService` and `createEvalRoutes`.

## 4. Multi-Project Gateway (`@verqua/gateway`)
- Extend `GatewayConfig`:
  - `defaultProject?: string`
  - `projects?: Record<string, GatewayProjectConfig>` where each entry has `{ projectId?: string; adapter: GatewayAdapterConfig; trafficlab?: TrafficLabConfig; rulepilot?: RulePilotConfig; caseloop?: CaseLoopConfig }`.
  - Top-level `adapter` / `trafficlab` / `rulepilot` / `caseloop` remains supported as the `"default"` project when `projects` is omitted (100% backward compatible).
- In `createGateway(config, options)`:
  - Build a `Map<string, GatewayProjectRuntime>` (`{ slug, adapter, runtime }`) for each project in `config.projects` (or `"default"` for legacy config).
  - Keep `gateway.adapter` and `gateway.runtime` pointing to the default project for existing callers/tests.
- In `createApp(deps)`:
  - Add `/v1/projects/:projectSlug/search`, `/v1/projects/:projectSlug/events`, `/internal/projects/:projectSlug/blocklist/invalidate` resolving the project runtime by `:projectSlug` (returning `404 project_not_found` for unknown slugs).
  - Keep `/v1/search`, `/v1/events`, `/internal/blocklist/invalidate` delegating to the default project runtime.
  - Keep `/healthz` and `/readyz` checking all configured project adapters (or default adapter).
