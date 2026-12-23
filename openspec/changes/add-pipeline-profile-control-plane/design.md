# Design: Pipeline Profile Control Plane

## Context

See `proposal.md` for motivation. Existing facts:

- `add-pluggable-stage-pipeline` added runtime `PipelineDefinition`, `DEFAULT_PIPELINE`, `validatePipelineDefinition`, `resolvePipelineForAssignment`, `RulePilotClient`, gateway `pipeline` YAML config and the read-only `/rules/pipeline/catalog` endpoint/page.
- Gateway/runtime currently read profiles only from static options (`RuntimeOptions.pipeline.profiles`) plus YAML config; `RulePilotClient` already pulls ruleset/blocklist delivery with `deliveryToken`, ETag caching and fail-open.
- `packages/rules` owns `rule_*` tables and delivery routes; schema baselines are `schema.sqlite.ts`, `schema.pg.ts`, `drizzle/0001_init.sql`, `drizzle-pg/0001_init.sql`, `db/migrations.ts`.

## Goals / Non-Goals

**Goals:**

- Persist project-scoped pipeline profiles/drafts/versions in the rules module with dual-dialect schema and `pnpm build:pg` parity.
- Edit/publish/activate/rollback profiles through authenticated rules APIs and the console.
- Deliver active profiles to gateway/runtime with ETag caching and fail-open merge over static profiles.
- Make ruleset ↔ pipeline execution relationship explicit in the console.

**Non-Goals:**

- Moving provider endpoints/tokens out of gateway YAML (providers stay deployment config; control plane stores provider names).
- Implementing approval workflows/gates for pipeline publish in this change (publish is immediate; simple active/superseded statuses).
- Matching the full rule release approval state machine or adding pipeline approval tables.
- Editing remote provider credentials from the browser.

## Decisions

### D1. Tables and ownership in `packages/rules`

Add `rule_pipeline_profiles`:

- `id` PK (`rpp_*`), `tenant_id`, `project_id`, `slug`, `name`, `description`, `draft_definition_json` (stores schema/stages/budget; version is recomputed on read), `active_version`, `next_seq` (default 1), `created_by`, `created_at`, `updated_at`; unique `(tenant_id, project_id, slug)`.

Add `rule_pipeline_versions`:

- `id` PK (`rpv_*`), `tenant_id`, `project_id`, `profile_id`, `slug`, `pipeline_version`, `seq`, `definition_json` (complete validated `PipelineDefinition`), `status` (`active` | `superseded`), `created_by`, `created_at`, `activated_at`; unique `(tenant_id, pipeline_version)`, unique `(tenant_id, profile_id, seq)`, index `(tenant_id, project_id)`.

Update all five schema locations per rules constraint and run `pnpm build:pg`. No incremental `0002`; baseline `0001_init` is authoritative.

### D2. Profile service and routes (`packages/rules`)

New `packages/rules/src/pipelines.ts` service functions taking `RulesRuntime` + `tenantId` and resolving project with `resolveRulesProject`:

- `listPipelineProfiles(runtime, tenantId, { project_id? })`
- `getPipelineProfile(runtime, tenantId, id)` (returns profile + draft definition + versions summary)
- `createPipelineProfile(runtime, tenantId, input)` — slug kebab, default name, default draft from `DEFAULT_PIPELINE.stages`; candidate draft version `pl-<slug>-v<next_seq>`.
- `updatePipelineProfile(runtime, tenantId, id, input)` — name/description/stages/budget; validates with `validatePipelineDefinition` using candidate version; never touches active version.
- `deletePipelineProfile(runtime, tenantId, id)` — deletes versions/profile.
- `publishPipelineProfile(runtime, tenantId, id, { created_by })` — validates draft, computes `seq = next_seq`, `pipeline_version = pl-<slug>-v<seq>`, inserts version with `active`, marks other versions `superseded`, updates profile `active_version`, `next_seq+1`.
- `listPipelineVersions(runtime, tenantId, profileId)`
- `activatePipelineVersion(runtime, tenantId, profileId, version)` — marks current active superseded, target active, updates profile `active_version`.
- `deliveryActivePipelines(runtime, tenantId, projectId?)` — returns active definitions and deterministic ETag from sorted active versions.

Routes (under existing auth + `requireModule("rules")`, `delivery:read` for `/delivery/*`):

- `GET /pipeline/profiles` (`project_id` query) → `{ items }`
- `POST /pipeline/profiles` → 201 profile
- `GET /pipeline/profiles/:id` → profile detail
- `PATCH /pipeline/profiles/:id` → updated profile
- `DELETE /pipeline/profiles/:id` → `{ deleted: true }`
- `POST /pipeline/profiles/:id/publish` → `{ profile, version }`
- `GET /pipeline/profiles/:id/versions` → `{ items }`
- `POST /pipeline/profiles/:id/versions/:version/activate` → `{ profile, version }`
- `GET /delivery/pipelines/active` → active `{ profiles: PipelineDefinition[] }` with ETag and 304 handling.

Invalid pipeline definitions map to `RulesError(422, "invalid_pipeline", message, { issues })`.

### D3. Runtime delivery and merge

- `RulePilotClientOptions.projectId?: string`; `RulePilotClient.getActivePipelines(forceRefresh?)`, `getCachedPipelines()`.
- Fetch `${apiBasePath}/pipelines/active?project_id=...` with bearer token and `if-none-match`; cache `Record<pipeline_id, PipelineDefinition>` with `expiresAt = now() + activeTtlMs`; `304` refreshes expiry; invalid profiles are skipped with warning log; transport/HTTP/parse failures return cached profiles (possibly expired) or `null`, never throw to search. No search warnings added (preserve fail-open vectors).
- Gateway config `rulepilot.projectId?: string` (validated optional non-empty string); bootstrap defaults it from `projConfig.projectId` so multi-project runtimes fetch their project profiles.
- In `createSearchLabRuntime.search`, after assignment resolution, fetch delivered profiles (cached) when `rulepilot` exists and merge `{...staticProfiles, ...delivered}` before `resolvePipelineForAssignment`; static YAML/builtin remains fallback and a delivered profile with slug `default` overrides the builtin default.

### D4. Console editor and relation view

- `RulesPipelinePage.vue` replaces read-only display with profile management: list profiles for active project; create profile dialog (slug/name); select/edit profile drawer with metadata inputs, stage editor (add/remove/move up-down; stage_id; kind select; provider/hook; failure_policy; timeout_ms; max_candidates; tunables rows key/type/default + config JSON textarea), Save draft, Publish, Delete; version history table with Activate action (rollback). Empty-state shows builtin default topology and existing catalog/provider slots as hints.
- Hook rows show current active ruleset's matched rules (type label + match pattern) per hook and link to `/rules/rulesets`; ruleset detail adds an explanatory banner/link to `/rules/pipeline`.
- API types/client add `PipelineProfile`, `PipelineVersion`, CRUD/publish/activate methods.
- Validation errors from the API are surfaced inline; no optimistic state on failure.

### D5. Testing & gates

- Rules route tests: CRUD/draft/publish/version/activate/delete, invalid draft no mutation, project isolation, delivery ETag/304/project filter.
- Runtime tests: RulePilot pipeline fetch/cache/304/fail-open/merge override using mock fetch; update `createMockRulePilot` to answer `/v1/delivery/pipelines/active` with `{ profiles: [] }` so existing vectors remain unchanged.
- Gateway test: delivered profile overrides default through `createGateway` mock fetch.
- Web tests: editor save/publish/rollback flow, ruleset relationship view; update navigation/page mocks.
- Run `pnpm build:pg`, `pnpm test`, `pnpm typecheck`, `pnpm build`, `pnpm test:e2e:fullstack`.

## Risks / Trade-offs

- **Schema change on baseline**: baseline `0001_init` update follows repo convention; existing local SQLite files may lack tables until recreated (demo uses fresh temp DB). Document/migrate local demo SQLite reset.
- **Delivery failure during publish**: TTL cache (`activeTtlMs`, default 60s) means gateway picks up changes after TTL; operators can invalidate caches via existing gateway `/internal/cache/invalidate` only for blocklist unless extended. Keep TTL documented; add `getActivePipelines(true)` not exposed to gateway invalidation to avoid scope creep.
- **Provider name validity**: control plane cannot know gateway-confirmed provider names; runtime missing provider follows `fail_open` (rank/rerank/ad_mix) or required error (recall). UI shows catalog provider hints and server validates structure only.
- **No approval gate**: publish is immediate; acceptable for this iteration, can add approvals later.

## Migration Plan

Modify baseline schema/migrations only; no data migration. New APIs and routes are additive. Gateway without delivery support ignores new endpoint; runtime fail-open preserves old behavior. Rollback: remove delivered profiles by deleting/deactivating them or reverting code; static YAML profiles remain valid.
