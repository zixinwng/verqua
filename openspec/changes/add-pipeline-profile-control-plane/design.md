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

### D6. Compose traffic, experiments, pipelines and rules into a visual overview

- Keep module boundaries: `apps/api/src/pipeline-overview.ts` composes `@verqua/rules` (`listPipelineProfiles`, `listPipelineVersions`, `getRelease`, `listRules`) and `@verqua/experiments` (`listLayers`, `listExperiments`) plus `@verqua/runtime` (`resolvePipelineForAssignment`, `RULE_HOOK_FOR_TYPE`, `DEFAULT_PIPELINE`) and exposes it through an injected `pipelineOverview` callback on `createRulesRoutes`. Route: `GET /rules/pipeline/overview?project_id=...` under rules auth + module guard; 503 if no provider wired in isolated route tests.
- Traffic calculation: only `running` experiments; group branches by layer; each variant branch gets `share_pct = (sub_end - sub_start) / 100` (variant subranges already partition the experiment range); default residual per layer is `100 - unionCoverage(experiment ranges)` and only rendered when > 0 or no branches exist; layers with no running experiments collapse to the first layer / synthetic default layer at 100% default branch. Planned/config share is explicitly labelled; no fake real-time attribution.
- Branch pipeline resolution mirrors runtime: build delivered active profiles (`{ default: DEFAULT_PIPELINE, ...activeControlPlaneProfiles }`) and call `resolvePipelineForAssignment(base, "default", variant.algorithm_params)`, so unknown/unpublished requested profiles fall back to default with `fallback_reason`; branch `pipeline_origin` is `system_preset` (builtin default) or `control_plane`; `pipeline_version` is the effective version (including tunable hash).
- Rules penetration: load rules per used `ruleset_version` from the release `compiled_payload.rules` (active ruleset list fallback); map each rule type to hook via `RULE_HOOK_FOR_TYPE`; attach rules to pipeline stage hook entries grouped by ruleset version; collect rules whose hook is missing from the pipeline into `skipped_hooks`. Pipelines list contains default preset (or control-plane override), all custom profiles active or draft-only, with reference counts/share.
- UI board (`RulesPipelinePage.vue` top section) displays per-layer stacked distribution bar, branch rows from source card (share %, experiment/variant/group or default, ruleset version/rule count/source, fallback warning) through an arrow to resolved pipeline (origin badge, effective version, horizontal stage chain with provider/hook annotations) where rule-hook stages show the rules for that branch's ruleset version, plus skipped hook warnings; a status strip lists every pipeline with 系统预设 / 自定义 / 覆盖默认 / 草稿未生效 badge and referenced branch count/share. Existing editor/version/API management stays below. No new DB tables; overview is computed read-only.

### D7. Testing & gates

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
