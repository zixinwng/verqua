# Design

## Context

See `proposal.md`. The current UI lives in `apps/web` (Vue 3 + Element Plus + ui-kit) and talks to `apps/api` through hand-written clients in `src/api/client.ts`. Connector configs must stay compatible with the platform adapter resolver (`packages/platform/src/adapter-resolver.ts`): `demo` uses `baseUrl`; `elasticsearch`/`opensearch` use `baseUrl`, `index`, `timeoutMs` and optional secrets (`api_key` or `username`/`password`); `rest_json` uses `request.url`, `request.method`, `response.items_path`/`fields` and optional top-level/request headers, with `token`/`api_key` secrets mapped to Bearer auth. Production change-request approval is single-human-review and tenant/project admin gated; rule/pipeline release approval requires a different approver from the requester (`409 dual_approval_required`).

## Goals / Non-Goals

**Goals:**
- Make connector creation/editing structured for the four supported types while keeping arbitrary custom JSON editable and persisted.
- Make approval detail readable at a glance and keep raw JSON available in a collapsed debug section.
- Surface pending rule releases and (for admins) pending production change requests in one overview inbox row.
- Provide a root README and a reliable one-command full-stack dev launcher with clean shutdown.

**Non-Goals:**
- No backend API, DB schema or adapter contract changes.
- No changes to approval authorization rules or module gating.
- No automated browser E2E harness addition; verification uses component tests and HTTP smoke checks.

## Decisions

### Connector form state and sync
- Add reactive `structured` fields (`baseUrl`, `index`, `path`, `method`, `timeoutMs`, `authMode`, `apiKey`, `token`, `username`, `password`, `headerName`, `headerValue`) plus an `advancedMode` boolean flag.
- Maintain a non-reactive `baseConfig` (the parsed config the form started from) and merge structured fields over a clone of it so unknown keys survive edits. Canonicalize known alias keys (`base_url`, `url`, `endpoint`) to avoid stale aliases overriding edited values in the resolver.
- Track whether raw JSON was directly edited (`rawConfigEdited`). A valid raw edit is honored on save even when the advanced switch is off; structured edits clear that flag and rebuild `configText`. The raw config/secrets textareas remain mounted with `v-show` so legacy selectors and workflows still work.
- Provide per-type default templates; switching type during create resets fields/config/secrets to the new type's template. Editing hydrates structured fields from the saved config and leaves credential inputs blank (preserving existing secrets unless new ones are entered).
- Structured auth generates secrets only for fields supported by the resolver: ES/OpenSearch `api_key` or `username`/`password`; REST JSON `token` (bearer) or `api_key`; custom header auth writes top-level `headers` (which the resolver merges). Non-empty raw secrets JSON still takes precedence for legacy/custom flows, with generated structured secrets merged on top.

### Approval readable summary
- Derive a readable model from `ChangeRequest`: kind label, target resource (extracted from `payload`/`diff` keys like `source_id`, `source_name`, `name`, `id`, project id), field comparison rows (supports `{ before, after }` diff values and flat key/value pairs from `payload` when no diff exists), execution summary from `apply_result` (e.g. `run_id`, `rows_upserted`, status) and decision/apply metadata.
- Put raw `diff`, `payload`, `apply_result` inside a `<details data-test="approval-debug-json">` (closed by default) with `prettyJson`, keeping all existing actions and selectors intact.

### Overview pending aggregate
- Extend `OverviewData` with `pendingPipelineReleases`, `pendingRulesetReleases`, `pendingChangeRequests` and include their sum in `pendingTotal`.
- When the `rules` module is enabled, fetch `rulesApi.listPipelineReleases` and `rulesApi.listReleases` with `status: "pending_approval"` and active `project_id` scope, filtering client-side to `pending_approval`. When `canAccessAdmin(auth.role)` is true, also fetch `platformApi.listChangeRequests({ status: "pending", limit: 100 })`; non-admins never call that endpoint.
- Catch failures on the new aggregate fetches to `0` so one unavailable aggregate endpoint does not blank the overview.
- Render one inbox row `data-test="inbox-pending-approvals"` with total, split counts and explicit links to `/rules/releases` (when rules enabled) and `/admin/approvals` (admin only).

### Onboarding docs and launcher
- Add `README.md` at repository root with positioning, loop stages, quick start, demo accounts and dual-approval explanation, connector/API examples, `@verqua/sdk` telemetry snippet (verified against current exports), env vars and Docker usage.
- Add `scripts/dev-fullstack.mjs` modeled after `scripts/demo.mjs`: build if `packages/demo-search/dist/cli.js` or `apps/api/dist/node.js` is missing; spawn demo-search, API (`node apps/api/dist/node.js` with `DEMO_SEARCH_URL` and port override) and Vite directly via `apps/web/node_modules/vite/bin/vite.js` with `VERQUA_API_URL`; wait for health endpoints and web root; print URL/account summary; handle `SIGINT`/`SIGTERM` by terminating children and exiting.

## Risks / Trade-offs

- [Raw JSON edits vs structured state drift] → Explicit `rawConfigEdited` flag and hydration on raw input; save honors valid raw JSON when raw was last edited.
- [Stale config aliases overriding structured edits] → Delete known alternative keys when rebuilding canonical config while preserving unknown custom keys.
- [Overview calls failing on older mocks/modules] → New fetches are module/admin gated and failures map to zero counts; non-admin never calls change-requests.
- [Orphaned Vite process on shutdown] → Spawn Vite CLI directly via Node and terminate all tracked children on signals/exit, awaiting exit best-effort.
