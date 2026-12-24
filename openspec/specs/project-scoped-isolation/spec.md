# project-scoped-isolation Specification

## Purpose

Enforces strict `project_id` isolation across Eval, Cases, Rules, and Experiments, defines two-tier (organization compliance + project business) blocklist compilation, and requires project-scoped routing on internal domain events.

## Requirements

### Requirement: Eval configuration attached to platform projects
The Eval module SHALL store per-project evaluation settings (`grading_levels`, `fingerprint_fields`, `qc_ratio`, `symptom_tags_config`) in `eval_project_configs` keyed 1:1 to platform `projects.id`, SHALL lazily initialize default config when accessed for an existing platform project, SHALL NOT expose legacy Eval-only project CRUD routes or a separate `name` field on Eval config, SHALL expose top-level `GET /rounds` and `GET /gates` accepting optional `project_id`, SHALL normalize project slugs to canonical `project.id` for gate runs, and SHALL reject cross-project blind-pair comparisons.

#### Scenario: Read or update Eval config for a platform project
- **WHEN** an authenticated caller reads or updates Eval settings for a valid platform `project_id` in the current tenant
- **THEN** the Eval module returns or updates that project's `eval_project_configs` row (creating default settings if absent) without requiring a separate Eval-only project creation step

#### Scenario: Reject Eval operations for a project outside the tenant
- **WHEN** a caller creates a round, gate, or queries Eval records with a `project_id` not belonging to the authenticated tenant
- **THEN** the Eval module rejects the request with HTTP `404` and error code `project_not_found`

#### Scenario: Legacy Eval project CRUD routes are removed while config and top-level lists remain
- **WHEN** an authenticated caller invokes `GET /eval/projects`, `POST /eval/projects`, `GET /eval/projects/:id`, or `PATCH /eval/projects/:id`
- **THEN** the Eval module responds with HTTP `404`, while `GET/PATCH /eval/projects/:id/config` manages per-project Eval settings (without a `name` field) and `GET /eval/rounds` / `GET /eval/gates` filter by optional `project_id` (returning an empty list for an unknown `project_id`)

#### Scenario: Normalize project slug to canonical project ID on gate runs
- **WHEN** an authenticated caller creates or lists gate runs via `/eval/projects/:slug/gates` using a project's slug
- **THEN** the Eval module persists and returns the canonical `project.id` on the gate run and returns consistent results whether queried by slug, canonical ID, or `GET /eval/gates?project_id=<id>`

#### Scenario: Reject cross-project blind-pair comparisons
- **WHEN** a caller requests side-by-side blind pairs comparing a candidate round and a baseline round belonging to different projects
- **THEN** the Eval module rejects the request with HTTP `400` and error code `cross_project_operation_forbidden`

### Requirement: Project-scoped Cases isolation
All Cases records (`case_items`, `case_clusters`, `case_attributions`, `case_history_events`) SHALL carry a non-null `project_id`, and all queries, clustering, imports, and cluster merges SHALL operate strictly within a single project.

#### Scenario: Isolate clusters and items across projects
- **WHEN** two projects in the same tenant ingest identical queries as badcases
- **THEN** the Cases module creates separate `case_items` and `case_clusters` per `project_id` and listing with `project_id` returns only records for that project

#### Scenario: Reject merging clusters from different projects
- **WHEN** a caller submits `POST /v1/cases/clusters/merge` referencing cluster IDs from two different projects
- **THEN** the Cases module rejects the request with HTTP `400` and error code `cross_project_operation_forbidden`

### Requirement: Project-scoped Rules and unique release versioning
All `rule_sets`, `rule_releases`, `rule_approvals`, and `rule_autopilot_runs` SHALL carry a non-null `project_id`, enforce unique `(tenant_id, project_id, slug)` on `rule_sets`, generate globally unambiguous release versions in the format `rp-<project_slug>-<ruleset_slug>-v<n>`, and reject cross-project references across release gate requests, suggestion acceptance, and autopilot runs.

#### Scenario: Two projects share the same ruleset slug without collision
- **WHEN** project `main-search` and project `shop-search` both create a ruleset with slug `default` and publish version 1
- **THEN** both creations succeed and produce distinct release versions `rp-main-search-default-v1` and `rp-shop-search-default-v1`

#### Scenario: Reject referencing a ruleset from another project
- **WHEN** a caller starts an Autopilot run or release action with a `project_id` that does not match the target ruleset's `project_id`
- **THEN** the Rules module rejects the request with HTTP `400` and error code `cross_project_operation_forbidden`

#### Scenario: Reject gate request with mismatched project ID
- **WHEN** a caller requests a gate for a release while specifying a `project_id` that resolves to a different project than the release's `project_id`
- **THEN** the Rules module rejects the request with HTTP `400` and error code `cross_project_operation_forbidden`

#### Scenario: Accept suggestion rejects cross-project ruleset and scopes main fallback
- **WHEN** a caller accepts an AI rule suggestion with an explicit `ruleset_id` from another project, or omits `ruleset_id`
- **THEN** the Rules module rejects the cross-project `ruleset_id` with HTTP `400` and error code `cross_project_operation_forbidden`, and when `ruleset_id` is omitted it resolves or creates the `main` ruleset scoped strictly to the suggestion's `project_id`

#### Scenario: Start autopilot infers project from ruleset and rejects cross-project suggestion
- **WHEN** a caller starts an Autopilot run with `ruleset_id` and no explicit `project_id`, or passes a `suggestion_id` owned by a different project
- **THEN** the Rules module infers the run's project from `ruleset_id` when `project_id` is omitted and rejects a cross-project `suggestion_id` with HTTP `400` and error code `cross_project_operation_forbidden`

### Requirement: Two-tier blocklist management and merged compilation
The Rules module SHALL support organization-wide compliance blocklist entries (`project_id IS NULL`, manageable only by `owner`/`admin`) and project-scoped business blocklist entries (`project_id = <id>`), and SHALL deterministically merge both tiers when compiling a project's blocklist envelope.

#### Scenario: Project blocklist compilation merges organization and project entries
- **WHEN** an organization-level blocklist entry and a `main-search` project-level blocklist entry both exist and delivery requests the compiled blocklist for `main-search`
- **THEN** the compiled envelope contains both entries while a delivery request for `shop-search` contains the organization-level entry and excludes the `main-search` entry

#### Scenario: Non-admin cannot mutate organization-level blocklist
- **WHEN** a user with role `editor` attempts to create or delete a blocklist entry with `scope: "org"` (`project_id = null`)
- **THEN** the Rules module rejects the request with HTTP `403` and error code `forbidden`

### Requirement: Project-scoped Experiments isolation
All Experiments records (`exp_layers`, `exp_experiments`, `exp_events`, `exp_alerts`, `exp_conclusions`) SHALL carry a non-null `project_id`, enforce unique `(tenant_id, project_id, name)` on `exp_layers`, validate that an experiment's layer and variant `ruleset_version` references belong to the same project, and expose top-level `GET /alerts` accepting optional `project_id`.

#### Scenario: Reject creating an experiment with a cross-project ruleset version
- **WHEN** a caller creates an experiment in project `main-search` referencing a `ruleset_version` owned by project `shop-search`
- **THEN** the Experiments module rejects the request with HTTP `400` and error code `cross_project_operation_forbidden`

#### Scenario: Filter assignment config by project
- **WHEN** a caller requests `GET /v1/experiments/assignment/config?project_id=<id>`
- **THEN** the Experiments module returns only active experiments belonging to that `project_id`

#### Scenario: List experiment alerts filtered by optional project ID
- **WHEN** an authenticated caller requests `GET /v1/experiments/alerts` (or `/api/experiments/alerts`) with an optional `project_id` query parameter
- **THEN** the Experiments module returns only alerts belonging to the resolved project and returns an empty list when the supplied `project_id` does not exist in the tenant

### Requirement: Project-scoped DomainEventBus contract
Every business-module event published to `DomainEventBus` (`eval.*`, `cases.*`, `rules.*`, `experiments.*`) MUST carry a non-empty `projectId`, and cross-module consumers MUST restrict state transitions to records matching both `tenantId` and `projectId`.

#### Scenario: Reject business event missing projectId
- **WHEN** a producer attempts to publish an `eval.*`, `cases.*`, `rules.*`, or `experiments.*` event without a non-empty `projectId`
- **THEN** `DomainEventBus` rejects the publish with a validation error instead of broadcasting unscoped events

#### Scenario: Experiment conclusion updates only linked cases in the same project
- **WHEN** an `experiments.concluded` event is published for `main-search` with `cluster_ids`
- **THEN** the Cases consumer updates only matching clusters where `tenant_id` and `project_id` both match the event envelope

### Requirement: Project-scoped experiment lifecycle audit and linked context
`exp_lifecycle_events` SHALL carry non-null `tenant_id` and `project_id`, and lifecycle, alert handling and occupancy endpoints SHALL scope reads and writes to the authenticated tenant and resolved project. Creating or concluding experiments with `query_set_id` or `cluster_ids` SHALL validate same-project ownership (`400 cross_project_operation_forbidden` / `422 linked_entity_not_found`), and all new lifecycle and alert domain events SHALL carry non-empty `projectId`.

#### Scenario: Cross-project linked entities rejected on create and conclusion
- **WHEN** an experiment in `main-search` references a `query_set_id` or `cluster_ids` owned by `shop-search` during creation or conclusion
- **THEN** the API returns HTTP `400 cross_project_operation_forbidden` and leaves experiment and conclusion data unchanged

#### Scenario: Lifecycle events and alert filters stay inside the project
- **WHEN** two projects each have lifecycle events and alerts and a caller queries lifecycle events or `GET /alerts` with one project's `project_id`
- **THEN** only records for that project and tenant are returned, and unknown project IDs return an empty alert list or `404 not_found` for lifecycle records

#### Scenario: Lifecycle and alert events require projectId
- **WHEN** a producer attempts to publish `experiments.experiment.paused`, `experiments.experiment.ramped`, `experiments.experiment.auto_paused`, `experiments.alert.acknowledged` or `experiments.alert.resolved` without a non-empty `projectId`
- **THEN** `DomainEventBus` rejects the publish with a validation error instead of broadcasting an unscoped event
