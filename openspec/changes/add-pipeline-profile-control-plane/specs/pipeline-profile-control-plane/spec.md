## Purpose

Persist, version, edit and deliver project-scoped pipeline profiles from the Verqua control plane so the gateway executes control-plane pipeline definitions and operators can manage them from the intervention console.

## ADDED Requirements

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

### Requirement: Dual-Dialect Schema Parity and Regression Safety
Pipeline persistence tables MUST exist with equivalent columns, types, constraints and indexes in SQLite/D1 and PostgreSQL baseline migrations and inline migration SQL, verified by `pnpm build:pg`. Existing pipeline golden vectors, runtime behavior without delivered profiles and ruleset/blocklist envelopes MUST remain valid.

#### Scenario: Schema gate validates both dialects
- **WHEN** `pnpm build:pg` runs after adding the pipeline profile tables
- **THEN** it validates SQLite/PostgreSQL schema parity, baseline SQL consistency and cross-package table name uniqueness

#### Scenario: Existing golden vectors stay unchanged
- **WHEN** the runtime test suite runs with no delivered pipeline profiles
- **THEN** all existing golden vector expectations pass without modification
