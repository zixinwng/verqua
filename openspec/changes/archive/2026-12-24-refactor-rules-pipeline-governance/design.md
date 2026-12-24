# Design

## Context

See `proposal.md` for motivation and scope. Current implementation facts shaping this design:

- `rule_pipeline_profiles` / `rule_pipeline_versions` live in `packages/rules` and carry only `active | superseded` statuses with immediate publish (`POST /pipeline/profiles/:id/publish`).
- `rule_sets` / `rule_items` / `rule_releases` / `rule_approvals` already implement dual-approval (`draft -> pending_gate -> pending_approval -> published_experiment -> active | superseded | rolled_back`).
- `@verqua/runtime` executes online search (`runtime.ts`) and sandbox preview (`sandbox-engine.ts`) through one shared stage pipeline engine (`pipeline/engine.ts`). `DEFAULT_PIPELINE` (`pl-default-v1`) runs 6 stages; `global blocklist` executes before `pre_recall` and wins over `fallback`, `pin`, and `ad_mix`.
- `packages/experiments` stores `algorithm_params_json` and `ruleset_version` on `exp_variants` and does not import `@verqua/rules` internals (cross-module wiring lives in `apps/api/src/app.ts`).
- `apps/api/src/pipeline-overview.ts` already aggregates rules profiles/releases/rules with experiment layers/variants to power `GET /rules/pipeline/overview`.
- Web tests heavily assert existing `data-test` selectors across `pipeline-visibility.test.ts`, `cases-rules-flow.test.ts`, `navigation.test.ts`, and `experiments-flow.test.ts`.

## Goals / Non-Goals

**Goals:**
- Provide true, ordered Pipeline ↔ Ruleset M:N bindings with zero regression on existing Golden Vectors (`contracts/vectors/*.json`).
- Unify pipeline and ruleset governance with dual-approval, experiment-only staging (`published_experiment`), rollback, and server-side admission checks on `POST /experiments`.
- Expose pipeline selection (draft, active, or specific version) in `POST /rules/sandbox/preview` and `/rules/sandbox`.
- Reorganize「干预与规则」around overview-first drilldown, dedicated detail pages, unified release center, and modal-only creation forms (`ElDialog`).

**Non-Goals:**
- Adding automated offline regression gates (`eval_gate_runs`) for pipeline topology changes in this iteration (pipeline approval uses dual-approval directly; gate integration can follow later without schema changes).
- Changing search adapter/provider implementations (`ES`/`OpenSearch`/`REST`) or modifying `contracts/vectors/pipeline.json`, `fail-open.json`, `query-hash.json`, `bucketing.json`, or `stage-pipeline.json` expectations.
- Historical data migration scripts (Verqua schema baseline resets `0001_init` directly).

## Decisions

### 1. M:N Binding References `ruleset_id` (Floating Active Version) + Version Snapshots
- **Choice**: Add join table `rule_pipeline_ruleset_bindings` (`id`, `tenant_id`, `project_id`, `profile_id`, `ruleset_id`, `priority_order`, `created_at`) with unique `(tenant_id, profile_id, ruleset_id)`. At runtime, each bound `ruleset_id` resolves to its current `active_ruleset_version`. When a pipeline version is created, the ordered `ruleset_bindings: string[]` list is snapshotted inside immutable `rule_pipeline_versions.definition_json`.
- **Rationale**: Separates *structural composition* (which rule packs a pipeline uses and in what order — governed by pipeline versioning & approval) from *routine rule operations* (editing a synonym or boost inside a ruleset — governed by ruleset versioning & approval). Operations teams do not have to re-approve 5 pipelines just to add one synonym rule.
- **Alternative considered**: Pinning `ruleset_version` inside the join table. Rejected because it creates approval fatigue and breaks continuous rule updates across shared rule packs.

### 2. Deterministic Multi-Ruleset Merge in `@verqua/runtime`
- **Choice**: Extend `PipelineDefinition` (`schema_version: "1.0"`) with optional `ruleset_bindings?: string[]`. Add pure-TS `mergeCompiledRulesets()` in `packages/runtime` accepting ordered `{ binding_order, ruleset }[]`:
  - Preserves each rule's `source_ruleset_version` metadata in applied traces/diagnostics.
  - Sorts executable rules per hook by `priority DESC, binding_order ASC, rule_id ASC`.
  - When an experiment variant supplies `ruleset_version`: if its `ruleset_id` or `ruleset_slug` matches a bound ruleset, replace that slot's envelope (preserving `binding_order`); otherwise append it at the end.
  - When `ruleset_bindings` is absent or empty, fall back identically to legacy single-ruleset resolution (`override_ruleset_version ?? assignment.ruleset_version ?? activeRuleset`).
- **Rationale**: Zero breaking change to runtime callers, pure TS (Workers/Node/browser compatible), deterministic tie-breaking, and full Golden Vector compatibility.
- **Global blocklist**: Remains strictly outside `ruleset_bindings`, evaluated before `pre_recall` (query block) and inside recall/pin/ad_mix (item/shop/category block).

### 3. Unified Pipeline Approval Lifecycle & Experiment-Only Delivery
- **Choice**: Extend `rule_pipeline_versions` with:
  - `status`: `draft | pending_approval | published_experiment | active | superseded | rolled_back`
  - Audit columns: `approval_requested_by`, `approved_by`, `approval_comment`, `requested_at`, `decided_at`, `published_at`, `rolled_back_at`, `linked_experiment_id`.
- Add routes:
  - `POST /pipeline/profiles/:id/releases` (create immutable `draft` snapshot from profile draft + current ordered bindings)
  - `GET /pipeline/releases` (project-scoped release list across all pipeline profiles)
  - `POST /pipeline/versions/:version/submit-approval` (`draft -> pending_approval`)
  - `POST /pipeline/versions/:version/approve` (`pending_approval -> published_experiment`, requires `approverId !== approval_requested_by`, emits `rules.pipeline.published`)
  - `POST /pipeline/versions/:version/reject` (`pending_approval -> draft`)
  - `POST /pipeline/versions/:version/activate` (`published_experiment | superseded -> active`, supersedes previous `active`)
  - `POST /pipeline/versions/:version/rollback` (`published_experiment | active -> rolled_back`, restores highest prior `superseded` seq to `active`, emits `rules.pipeline.rolled_back`)
- Delivery: `GET /v1/rules/delivery/pipelines/active` returns `{ profiles: PipelineDefinition[], experiment_versions: Record<string, PipelineDefinition> }` (backward-compatible extension of `profiles`). `RulePilotClient` caches both maps with ETag/304.
- Runtime resolution: `resolvePipelineForAssignment()` accepts optional `algorithm_params.pipeline.version`. If `version` matches an entry in `experiment_versions` (or the active profile's `pipeline_version`), use that exact snapshot; otherwise emit `PIPELINE_PROFILE_UNKNOWN` and fall back to default active profile.
- `experiments.concluded` handler in `packages/rules/src/events.ts` checks both `rule_releases` (by `ruleset_version`) and `rule_pipeline_versions` (by `linked_experiment_id` or `pipeline_version` in conclusion payload).
- **Alternative considered**: Keeping pipeline publish instantaneous with no approval. Rejected because unreviewed stage/provider/binding changes carry equal or higher outage risk than rule changes.

### 4. Decoupled Cross-Module Admission Guard on `POST /experiments`
- **Choice**: Add optional `validateVariantBindings?: (tenantId: string, projectId: string, variants: ExperimentVariantInput[]) => Promise<void>` to `ExperimentRoutesDeps`. In `apps/api/src/app.ts`, inject an implementation querying `rulesService`:
  - Reject any non-null `variant.ruleset_version` that is not in `published_experiment` or `active` status (or belongs to another project) with `ExperimentError(422, "ruleset_not_published", ...)`.
  - Reject any `algorithm_params.pipeline` referencing a non-`default` profile or explicit `version` that is not in `published_experiment` or `active` status with `ExperimentError(422, "pipeline_not_published", ...)`.
  - Allow system preset `default` when no explicit unpublished `version` is requested.
  - Also expose read-only helper `GET /rules/eligible-options?project_id=...` returning eligible published pipeline profiles/versions (plus system preset `default`) and published ruleset versions for `ExperimentsNewPage.vue`.
- **Rationale**: Preserves strict package isolation (`@verqua/experiments` never imports `@verqua/rules`), matching the existing `pipelineOverview` and `gateReplayResolver` injection patterns in `apps/api/src/app.ts`.

### 5. Dual-Dialect Schema Sync (5 Files in `packages/rules`)
Because Verqua enforces parity across SQLite/D1 and PostgreSQL via `pnpm build:pg`, every schema change updates all 5 files atomically:
1. `packages/rules/src/db/schema.sqlite.ts`
2. `packages/rules/src/db/schema.pg.ts`
3. `packages/rules/drizzle/0001_init.sql`
4. `packages/rules/drizzle-pg/0001_init.sql`
5. `packages/rules/src/db/migrations.ts`

New/updated objects (baseline `0001_init`, no `0002`):
- New table `rule_pipeline_ruleset_bindings` with indexes on `(tenant_id, profile_id, priority_order)` and `(tenant_id, ruleset_id)` plus unique `(tenant_id, profile_id, ruleset_id)`.
- Extended columns on `rule_pipeline_versions` (`approval_requested_by`, `approved_by`, `approval_comment`, `requested_at`, `decided_at`, `published_at`, `rolled_back_at`, `linked_experiment_id`).

### 6. Sandbox Pipeline Selection & Preview API
- `POST /rules/sandbox/preview` accepts:
  - `pipeline_profile_id?: string`
  - `pipeline_mode?: "draft" | "active"` (default `"draft"` when `pipeline_profile_id` is supplied without `pipeline_version`)
  - `pipeline_version?: string`
  - `ruleset_ids?: string[]` (overrides bound rulesets for preview; omitted + no `rules`/`ruleset_id` ⇒ load the pipeline's bound rulesets' active versions)
- Response adds `applied_rulesets: Array<{ ruleset_id, ruleset_slug, ruleset_version, binding_order }>` alongside existing `result.pipeline_id`, `result.pipeline_version`, `result.stage_traces`, and merged `conflicts`.

### 7. Web Console Information Architecture & Modal Standard
- **Routes**:
  - `TOP_NAV` `rules.to`: `/rules/pipeline`
  - Sidebar (`SIDEBAR_NAV.rules`): `管线总览 (/rules/pipeline)` → `规则集管理 (/rules/rulesets)` → `沙箱测试 (/rules/sandbox)` → `发布与审批 (/rules/releases)` → `全局黑名单 (/rules/blocklist)`
  - New detail routes (`meta: { module: "rules" }`): `/rules/pipelines/:id` (`RulesPipelineDetailPage.vue`) and `/rules/rulesets/:id` (`RulesRulesetDetailPage.vue`).
- **System default handling**: System preset `default` appears in `/rules/pipeline` table with a「创建默认管线覆盖」action (opens modal prefilled with `slug: "default"` and built-in stages) so users can customize/bind rulesets onto `default` cleanly.
- **Universal `ElDialog` modal standard**:
  - Create pipeline (`/rules/pipeline`), Create ruleset (`/rules/rulesets`), Add rule (`/rules/rulesets/:id`), Add blocklist entry (`/rules/blocklist`), Create pipeline/ruleset release, Submit approval, Request gate, Approve, Reject, Rollback all render in centered `ElDialog`.
  - AI rule suggestion lives inside a secondary tab/dialog in `/rules/sandbox` (auto-activates when `?cluster_id=` is present).
- **Seed data (`apps/api/src/seed.ts`)**: Seed a demo pipeline profile bound to the demo ruleset(s) with an `active` version and a `pending_approval` or `published_experiment` version so `/rules/pipeline`, `/rules/releases`, and `/experiments/new` immediately demonstrate M:N bindings, approval tabs, and approved-version selectors out of the box.

## Risks / Trade-offs

- **[Breaking API change: direct `POST /pipeline/profiles/:id/publish`]** → Remove/replace direct active publish with governed release + approval endpoints and update affected API/web tests and E2E scripts in the same change. For convenience, keep explicit docs in `openspec/specs/verqua-architecture.md`.
- **[Dual-dialect drift between SQLite and PostgreSQL]** → Update all 5 files in lockstep and run `pnpm build:pg` immediately after Phase 1 before implementing services.
- **[Existing web test suites asserting old routes/selectors]** → Preserve existing `data-test` names where semantics match (e.g. `pipeline-flow-overview`, `sandbox-pipeline-trace`, `ruleset-rules-table`), and update `navigation.test.ts`, `pipeline-visibility.test.ts`, `cases-rules-flow.test.ts`, and `experiments-flow.test.ts` to cover the new routes, dialogs, tabs, and selectors.
- **[Runtime performance with multiple bound rulesets]** → Rule lists are small deterministic sets cached per version inside `RulePilotClient`; merging runs in memory in sub-millisecond time. Bound ruleset fetches run in parallel via `Promise.all`.
- **[System preset `default` without DB profile row]** → Overview and `eligible-options` always include `default` (`pl-default-v1`) when no control-plane override is active, and sandbox supports omitting `pipeline_profile_id` (falling back to `DEFAULT_PIPELINE`).
