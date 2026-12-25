# experiment-lifecycle Specification

## Purpose

Define the full online experiment lifecycle: context-aware creation with linked entities, traffic layer bucket occupancy and collision safety, runtime pause/resume/staged ramp controls with audit and events, and conclusion closure into rules, pipelines and Badcase clusters.

## Requirements

### Requirement: Context-aware experiment creation and linked configuration
`POST /v1/experiments/experiments` SHALL accept and persist `guardrail_zero_result_max`, `guardrail_p95_latency_max_ms`, `guardrail_ctr_drop_max_rel`, `guardrail_error_rate_max`, `guardrail_auto_pause`, `analysis_params`, `query_set_id`, and `cluster_id`/`cluster_ids`, validate numeric ranges and linked entity ownership in the same project, and return these fields on experiment detail and list responses.

#### Scenario: Create persists guardrail, analysis and linked context fields
- **WHEN** a caller creates an experiment with all guardrail thresholds, `guardrail_auto_pause: true`, planner `analysis_params`, `query_set_id` and `cluster_ids`
- **THEN** the response and persisted `exp_experiments` row return those exact values, with `linked_cluster_ids` deduplicated and `analysis_params` echoed as an object

#### Scenario: Reject invalid guardrail thresholds
- **WHEN** a caller creates an experiment with `guardrail_p95_latency_max_ms <= 0`, `guardrail_ctr_drop_max_rel` or `guardrail_error_rate_max` outside `[0, 1]`, or a non-boolean `guardrail_auto_pause`
- **THEN** the API returns HTTP `400` with error code `invalid_request`

#### Scenario: Reject cross-project or missing linked entities
- **WHEN** a caller creates an experiment whose `query_set_id` or `cluster_ids` belong to another project or do not exist
- **THEN** the API returns HTTP `400 cross_project_operation_forbidden` for a project mismatch or `422 linked_entity_not_found` for a missing entity, and does not create the experiment

### Requirement: Layer bucket occupancy API
`GET /v1/experiments/layers/:id/occupancy?project_id=&width=` SHALL return the layer's 10000-bucket occupancy derived from `running` and `paused` experiments as contiguous `segments` (`occupied` or `free`), committed `experiments`, `free_ranges` and a `suggested_range` (first free range of at least `width` buckets when `width` is supplied; otherwise the first free range). Unknown layers or cross-project layer access SHALL return `404 not_found`.

#### Scenario: Occupancy reports occupied and free ranges
- **WHEN** a layer has a running experiment covering buckets `0-2000` and a paused experiment covering `4000-5000`
- **THEN** occupancy returns segments `0-2000` occupied, `2000-4000` free, `4000-5000` occupied, `5000-10000` free, and `free_ranges` with both free intervals

#### Scenario: Suggested range respects requested width
- **WHEN** the caller requests occupancy with `width=2500` for the same layer
- **THEN** `suggested_range` is the first free range with at least 2500 buckets (`5000-10000`), and `null` when no free range is wide enough

### Requirement: Bucket collision safety and variant recomputation
Creating an experiment in `running` or `paused` status, and starting, resuming or ramping an experiment SHALL reject overlapping bucket ranges with any other `running` or `paused` experiment in the same layer with HTTP `409 bucket_conflict` including conflicting experiment IDs. Ramped experiments SHALL recompute variant sub-ranges proportionally from their current sub-range weights.

#### Scenario: Starting or resuming into an occupied range is rejected
- **WHEN** a draft or paused experiment's range overlaps another running or paused experiment in the same layer and the operator calls start or resume
- **THEN** the API returns HTTP `409 bucket_conflict` with the conflicting experiment IDs and leaves the experiment status unchanged

#### Scenario: Ramp recomputes variant sub-ranges
- **WHEN** a running experiment covering `0-2000` with two equal variants is ramped to `traffic_pct: 50`
- **THEN** the experiment covers `0-5000` and the variant sub-ranges become `0-2500` and `2500-5000`, with both `config_version` and layer `allocation_version` incremented

### Requirement: Pause and resume controls with audit
`POST /v1/experiments/experiments/:id/pause` SHALL transition only `running` to `paused`, and `POST /v1/experiments/experiments/:id/resume` only `paused` to `running`. Both SHALL require a non-empty `reason`, preserve `started_at`, increment `config_version` and layer `allocation_version`, record a lifecycle event plus platform audit log, and publish `experiments.experiment.paused` or `experiments.experiment.resumed` with non-empty `projectId`.

#### Scenario: Pause immediately removes traffic and records audit
- **WHEN** an operator pauses a running experiment with reason `线上异常止血`
- **THEN** the experiment status becomes `paused`, `started_at` is unchanged, the experiment disappears from `GET /assignment/config`, a `paused` lifecycle event and audit row are stored, and an `experiments.experiment.paused` event carrying the project ID is published

#### Scenario: Invalid transition or missing reason is rejected
- **WHEN** pause is called on a `draft` or `paused` experiment, resume is called on a `running` experiment, or either is called with an empty reason
- **THEN** the API returns `409 invalid_state_transition` for the invalid state or `400 invalid_request` for the missing reason

#### Scenario: Resume validates bucket collisions and keeps original start time
- **WHEN** an operator resumes a paused experiment with a reason while its range does not overlap another running or paused experiment
- **THEN** status becomes `running`, `started_at` remains the original value, and a `resumed` lifecycle event, audit row and `experiments.experiment.resumed` event are recorded

### Requirement: Staged traffic ramp
`POST /v1/experiments/experiments/:id/ramp` SHALL accept a non-empty `reason` with `traffic_pct` (`1..100`, width `round(traffic_pct * 100)` anchored at current `range_start`) or explicit `range_start`/`range_end`. It SHALL allow only `running` or `paused` experiments, validate ranges and collisions, update experiment/variant ranges and versions, and record a `ramped` lifecycle event, audit log and project-scoped event.

#### Scenario: Staged ramp expands traffic in steps
- **WHEN** a running experiment with `range_start: 0` and range width 2000 is ramped with `traffic_pct: 50` and a reason
- **THEN** `range_end` becomes `5000`, variant sub-ranges are recomputed, `config_version` and layer `allocation_version` increment, the response includes the updated experiment, lifecycle event and `event_published`, and a `ramped` audit entry plus `experiments.experiment.ramped` event with projectId are stored

#### Scenario: Ramp rejects invalid ranges and inactive experiments
- **WHEN** ramp targets a `draft`, `concluded` or `archived` experiment, requests a range beyond `10000`, or overlaps another running or paused experiment
- **THEN** the API returns `409 invalid_state_transition` for inactive state, `422 invalid_range` for out-of-bounds range, or `409 bucket_conflict` for overlap, without mutating the experiment

#### Scenario: Ramp on a paused experiment updates range without resuming
- **WHEN** ramp is called on a `paused` experiment with a valid range and reason
- **THEN** the range is updated and the experiment remains `paused` while a `ramped` lifecycle event is recorded

### Requirement: Experiment lifecycle control permissions
Mutating experiment lifecycle and alert actions SHALL require an authenticated human member with role `editor` or higher, or an API token with `experiments:write` or `*`. `viewer` users SHALL receive HTTP `403 forbidden`, tokens without the scope SHALL receive `403 insufficient_scope`, and the tenant `experiments` module switch SHALL still gate every route.

#### Scenario: Viewer cannot mutate experiments
- **WHEN** a `viewer` member calls pause, resume, ramp, create, conclusion or alert handling endpoints
- **THEN** the API returns HTTP `403 forbidden` without mutating records

#### Scenario: Write-scoped token can control experiments
- **WHEN** an API token with scope `experiments:write` calls pause or ramp and a token with only `experiments:read` calls the same endpoint
- **THEN** the write-scoped token succeeds while the read-only token receives `403 insufficient_scope`

### Requirement: Experiment lifecycle event log
`GET /v1/experiments/experiments/:id/lifecycle-events` SHALL return newest-first persisted lifecycle events (`started`, `paused`, `resumed`, `ramped`, `auto_paused`, `concluded`) with `event_type`, `actor_type`, `actor_id`, `reason`, `from_status`, `to_status`, `range_start`, `range_end`, `payload`, and `created_at`, scoped to the tenant and experiment project; unknown or cross-tenant experiments SHALL return `404 not_found`.

#### Scenario: Lifecycle events are ordered newest first
- **WHEN** an experiment is started, ramped, paused and resumed in sequence
- **THEN** the lifecycle-events endpoint returns `resumed`, `paused`, `ramped`, `started` in that order with reasons, actors and bucket ranges

#### Scenario: Lifecycle events are isolated by tenant
- **WHEN** a caller from another tenant requests lifecycle events for an unknown or foreign experiment ID
- **THEN** the API returns HTTP `404 not_found`

### Requirement: Conclusion context and closure summary
Conclusion confirmation SHALL accept optional top-level `cluster_ids` (merged and deduplicated into `evidence.cluster_ids`), optional `activate_winner` (default `true`), and structured evidence metadata, validate linked cluster ownership, record a `concluded` lifecycle event, and return a `closure` summary with winning `variant_key`, `ruleset_version`, `pipeline_version` and `cluster_ids` alongside `event_published`.

#### Scenario: Conclusion persists cluster IDs and returns closure summary
- **WHEN** a human-confirmed rollout for a variant with `ruleset_version` and pipeline version is submitted with top-level `cluster_ids: ["clu_1"]`
- **THEN** the stored conclusion evidence contains `cluster_ids: ["clu_1"]`, a `concluded` lifecycle event is recorded, and the response includes `closure` with the winning variant, ruleset version, pipeline version and cluster IDs

#### Scenario: Conclusion rejects cross-project linked clusters
- **WHEN** the conclusion request references a cluster that does not exist or belongs to another project
- **THEN** the API returns `422 linked_entity_not_found` or `400 cross_project_operation_forbidden` and stores no conclusion

### Requirement: Cross-module rollout and rollback closure
For human-confirmed `rollout` or `rollback`, `experiments.concluded` SHALL carry `projectId`, winning variant versions, cluster/case IDs and `activate_winner`. Rules SHALL activate only approved (`published_experiment`) linked ruleset/pipeline versions when rollout has `activate_winner !== false`; Cases SHALL advance linked clusters to `verified` (the `to_verify` queue) on rollout or `attributed` on rollback and append history with linked experiment/policy identifiers.

#### Scenario: Rollout activates approved winner and advances cluster to verification
- **WHEN** a human-confirmed rollout is submitted for a treatment variant whose ruleset release and pipeline version are `published_experiment` and whose linked cluster is `fixing`
- **THEN** the ruleset release and pipeline version become `active`, the linked cluster becomes `verified` and is returned by `queue=to_verify`, and its history records the experiment ID and ruleset version

#### Scenario: Unapproved winner is not activated
- **WHEN** the winning ruleset version or pipeline version is still `draft` or `pending_approval`, or the conclusion sets `activate_winner: false`
- **THEN** the conclusion is recorded and clusters advance for rollout, but the unapproved or opted-out policy versions are not activated and remain in their prior status

#### Scenario: Rollback marks linked clusters attributed with history
- **WHEN** a human-confirmed rollback is submitted with linked clusters
- **THEN** the linked clusters transition to `attributed`, a history event includes the experiment ID and rollback reason, and approved linked policy versions are rolled back by existing Rules contracts

### Requirement: Overlay-Aware Experiment Conclusion and Rollout
`confirmConclusion` SHALL extract optional `algorithm_params.overlay_ruleset_version` from the winning variant and emit it in `experiments.concluded` and the `closure` summary. On `rollout`, `Main` releases activate directly, non-ephemeral `Overlay` rulesets generate a `Main` absorb candidate (preserving approval), and `is_ephemeral` overlays remain ready for archival.

#### Scenario: Non-ephemeral overlay rollout creates an absorb candidate without bypassing approval
- **WHEN** an experiment targeting a non-ephemeral active `Overlay` concludes with `decision = "rollout"` and `human_confirmed = true`
- **THEN** the rules control plane creates a `Main` absorb candidate release referencing that experiment and leaves the overlay active until human approval completes

#### Scenario: Ephemeral campaign overlay rollout does not pollute Main
- **WHEN** an experiment targeting an `is_ephemeral` overlay concludes with `decision = "rollout"`
- **THEN** no absorb release is automatically created and the overlay remains ready for archival

### Requirement: Experiment Detail Top ElTabs Information Architecture
`ExperimentsDetailPage` SHALL render `PageHeader` and compact conditional status banners (SRM breach, conclusion/closure) above four standard `ElTabs` (`report` default, `config`, `alerts`, `interpret`) synchronized with `?tab=` via `router.replace`, placing lifecycle event logs inside the `config` tab.

#### Scenario: First viewport exposes standard tabs and report
- **WHEN** a user opens `/experiments/:id` without a `tab` query parameter
- **THEN** the page displays `ElTabs` directly under the header/conditional banners with `report` active by default showing KPIs and variant comparison

#### Scenario: Deep link and refresh preserve active tab
- **WHEN** a user opens `/experiments/:id?tab=config` or switches to the `config` tab
- **THEN** the URL query updates to `?tab=config`, and the `config` tab renders the configuration panel, variant pipeline bindings, lifecycle event log, and collapsed raw JSON
