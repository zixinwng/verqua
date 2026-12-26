# pipeline-profile-control-plane Specification

## Purpose

Persist, version, edit and deliver project-scoped pipeline profiles from the Verqua control plane so the gateway executes control-plane pipeline definitions and operators can manage them from the intervention console.

## Requirements

### Requirement: Pipeline Profile Persistence and Versioning
`@verqua/rules` SHALL persist project-scoped pipeline profiles in `rule_pipeline_profiles` with a current draft and nullable active version pointer, and immutable published snapshots in `rule_pipeline_versions`. Published versions MUST follow `pl-<slug>-v<n>` with a monotonically increasing per-profile `seq`, and activating an older version MUST supersede the previously active version without mutating historical definitions.

#### Scenario: Publish creates immutable active version and rollback activates an older one
- **WHEN** a profile's draft is published twice and the first version is later activated
- **THEN** the versions list contains two immutable snapshots with statuses `superseded`/`active`, the profile's `active_version` points to the first version, and its definition differs from the second version only by version

#### Scenario: Project isolation for pipeline profiles
- **WHEN** a profile is created in project A and a request in project B lists profiles or deliveries
- **THEN** project B does not see project A's profile

### Requirement: Pipeline Profile Editing API and Validation
The rules module SHALL expose authenticated APIs to create, list, read, update draft metadata/stages, delete a profile, publish a draft, list versions and activate a version. Every draft save and publish MUST validate the definition with the runtime pipeline validator (unique `stage_id`, known stage kind, provider or hook binding, valid failure policy/timeout/cap/tunables) and MUST reject invalid definitions with a 4xx error without changing persisted state.

#### Scenario: Invalid draft save is rejected without mutating state
- **WHEN** an authenticated rules user saves a draft containing a duplicate `stage_id` or an unbound `rank` provider
- **THEN** the API returns a 4xx validation error and the stored draft and versions remain unchanged

#### Scenario: Draft edit does not affect active delivery
- **WHEN** a published profile's draft stages are edited and saved without publishing
- **THEN** the delivery endpoint still returns the previously active version until the draft is published

### Requirement: Pipeline Delivery to Gateway
`GET /rules/delivery/pipelines/active` SHALL return active compiled pipeline definitions for the token's tenant, filtered by `project_id` when supplied, with an `ETag` and `304` support and protected by the existing `delivery:read` scope. `@verqua/runtime` RulePilot client SHALL fetch and cache these definitions with TTL, parse/validate each profile, merge them over static/YAML profiles before request-time profile resolution, and fail open to cached/static profiles on delivery errors.

#### Scenario: Delivered profile overrides the default pipeline at runtime
- **WHEN** the gateway delivery endpoint returns an active `default` profile whose stages differ from the built-in default
- **THEN** a gateway search resolves that delivered profile and reports its `pipeline_id`/`pipeline_version` in `meta`

#### Scenario: Pipeline delivery failure keeps requests working
- **WHEN** the pipeline delivery endpoint is unreachable or returns invalid JSON
- **THEN** search requests continue with cached or static/YAML pipeline profiles and existing fail-open behavior

### Requirement: Pipeline Console Editor and Ruleset Relationship View
The Web console `/rules/pipeline` page SHALL let users create and edit profiles as drafts, add/remove/reorder stages, edit stage kind/provider/hook/failure policy/timeout/candidate cap/tunables, save draft, publish, inspect version history and activate/rollback a version. The page SHALL list the active ruleset's matched rules per hook, and ruleset detail SHALL link to the pipeline page explaining that rule types execute at pipeline hook positions.

#### Scenario: Editing and publishing a profile from the console
- **WHEN** an operator edits stage order and a tunable in `/rules/pipeline` and clicks save then publish
- **THEN** the page calls the draft update and publish APIs, refreshes the profile with a new active version, and shows the version in history

#### Scenario: Ruleset-pipeline relationship is visible
- **WHEN** an operator opens the pipeline page for a project with an active ruleset containing a `pin` rule
- **THEN** the `finalize` hook row lists that matched rule (or its readable type/match) and the ruleset detail links to `/rules/pipeline`

### Requirement: Pipeline Traffic Overview Read Model
`GET /rules/pipeline/overview` SHALL return `default_pipeline`, `main_ruleset`, `blocklist_summary` (org/project/total entry counts and latest update timestamp), and per-layer running experiment branches showing `reuses_default_pipeline`, `main_ruleset_version`, `overlay_ruleset_version`, `overlay_ruleset_name`, and per-hook `stage_rule_counts` grouped by source (`main` vs `overlay`).

#### Scenario: Branch maps experiment variant and traffic share to a custom pipeline
- **WHEN** a running experiment has a treatment variant with 50% sub-range and `algorithm_params.pipeline.profile` targeting a published control-plane profile
- **THEN** the overview returns a 50% treatment branch pointing at that profile/version with its variant ruleset and hook rule distribution

#### Scenario: Unknown requested profile falls back to default
- **WHEN** a running variant requests a profile slug with no active control-plane version
- **THEN** the branch effective pipeline is the default profile/version and `fallback_reason` records the requested profile and fallback

#### Scenario: Remaining layer traffic enters the default pipeline
- **WHEN** running experiments in a layer cover 60% of bucket ranges
- **THEN** the layer includes a default-source branch with 40% share using the active ruleset version

#### Scenario: Overview flags experiments reusing vs diverging from the default pipeline
- **WHEN** variant A uses the project default pipeline and variant B overrides `algorithm_params.pipeline` to `semantic-rerank`
- **THEN** variant A has `reuses_default_pipeline: true` and variant B has `reuses_default_pipeline: false` with its effective pipeline version

### Requirement: Pipeline Flow Visualization and Profile Status
The `/rules/pipeline` page SHALL render the traffic overview as a flow board: per-layer distribution bar, experiment/variant/group source cards with ruleset version and share, arrow-connected resolved pipeline stage chains with hook rules for that branch's ruleset version and skipped-hook warnings, plus a pipeline status strip distinguishing 系统预设, 自定义, 覆盖系统默认 and 草稿未生效.

#### Scenario: Flow board shows experiment-to-pipeline and rule penetration
- **WHEN** the overview contains an experiment branch bound to a custom profile and a default branch
- **THEN** the page shows both bar segments, the experiment name/group and profile/version, and the matched rule badges inside each hook stage or a skipped-hook warning

#### Scenario: Pipeline status strip separates preset and custom profiles
- **WHEN** the overview includes the built-in default pipeline and an active custom pipeline
- **THEN** their status badges read 系统预设 and 自定义 with referenced branch counts and configured share percentages

### Requirement: Dual-Dialect Schema Parity and Regression Safety
Pipeline persistence tables MUST exist with equivalent columns, types, constraints and indexes in SQLite/D1 and PostgreSQL baseline migrations and inline migration SQL, verified by `pnpm build:pg`. Existing pipeline golden vectors, runtime behavior without delivered profiles and ruleset/blocklist envelopes MUST remain valid.

#### Scenario: Schema gate validates both dialects
- **WHEN** `pnpm build:pg` runs after adding the pipeline profile tables
- **THEN** it validates SQLite/PostgreSQL schema parity, baseline SQL consistency and cross-package table name uniqueness

#### Scenario: Existing golden vectors stay unchanged
- **WHEN** the runtime test suite runs with no delivered pipeline profiles
- **THEN** all existing golden vector expectations pass without modification

### Requirement: Project Default Pipeline Selection
Each project SHALL designate one default online pipeline profile via `rule_pipeline_profiles.is_default` managed through `POST /pipeline/profiles/:id/set-default`. When no explicit default profile is active, resolution falls back to an active `slug = "default"` profile and then the built-in system preset `pl-default-v1`.

#### Scenario: Setting a custom profile as project default updates overview baseline
- **WHEN** an operator sets profile `ecommerce-v2` as default via `POST /pipeline/profiles/:id/set-default`
- **THEN** sibling profiles in the same project have `is_default = false` and `GET /rules/pipeline/overview` reports `ecommerce-v2` as `default_pipeline`

### Requirement: Built-In Business Pipeline Templates
`GET /rules/pipeline/catalog` SHALL expose 4 read-only built-in business templates (`ecommerce-standard`, `content-retrieval`, `multi-recall-fusion`, and `ad-mix-search`). The `multi-recall-fusion` template MUST define a true parallel recall wave (`parallel_group: "main_recall"` with `adapter` as `required` and `adapter_broad` as `fail_open`) feeding a `fusion` stage (`provider: "rrf"`, `config: { rrf_k: 60 }`). `POST /pipeline/profiles` SHALL accept an optional `template_id` to clone a template's stages and budget without attaching any ruleset bindings.

#### Scenario: Creating a pipeline from the ad-mix template
- **WHEN** a user creates a pipeline profile with `template_id: "ad-mix-search"`
- **THEN** the new profile draft contains an `ad_mix` stage between ranking and `finalize` and carries no `ruleset_bindings`

#### Scenario: Creating a pipeline from the multi-recall-fusion template
- **WHEN** a user creates a pipeline profile with `template_id: "multi-recall-fusion"`
- **THEN** the new profile draft contains contiguous `recall` stages sharing `parallel_group: "main_recall"` (`adapter` and `adapter_broad`) immediately followed by a `fusion` stage with `provider: "rrf"`

### Requirement: Catalog Provider Slots for Broad Recall and Fusion
`GET /rules/pipeline/catalog` SHALL include `"fusion"` in `stage_kinds`, include `"adapter_broad"` in the built-in `recall` provider slot alongside `"adapter"`, and expose a `fusion` provider slot with built-in strategies `["rrf", "weighted", "max_score"]`.

#### Scenario: Catalog exposes broad recall and fusion strategies
- **WHEN** a client requests `GET /rules/pipeline/catalog`
- **THEN** `stage_kinds` includes `"fusion"`, the `recall` slot lists `builtin: ["adapter", "adapter_broad"]`, and the `fusion` slot lists `builtin: ["rrf", "weighted", "max_score"]`

### Requirement: Overview Preserves Parallel Group Metadata
`GET /rules/pipeline/overview` stage summaries for `default_pipeline` and `pipelines[]` SHALL preserve optional `parallel_group` on `recall` stages so read-only visualizations render parallel recall waves accurately.

#### Scenario: Default multi-recall pipeline overview exposes parallel_group
- **WHEN** a project's default pipeline contains contiguous `recall` stages with `parallel_group: "main_recall"`
- **THEN** `GET /rules/pipeline/overview` returns those stages with `parallel_group: "main_recall"` intact
