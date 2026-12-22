# Spec Delta

## MODIFIED Requirements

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
