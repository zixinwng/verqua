# Spec Delta: offline-eval-optimization

## MODIFIED Requirements

### Requirement: Connector-First Round Creation
The Eval round creation wizard SHALL default to fetching live SERP results from the active project's connector, SHALL support selecting a reusable Query Set directly (storing `query_set_id`), SHALL preserve `category` and `daily_pv` in connector mode, and SHALL support optional gold-label reuse; in connector mode it SHALL also accept an optional published ruleset version or pipeline profile/version comparison target.

#### Scenario: Create a round from the project connector
- **WHEN** a user opens the round creation wizard for the active project and selects the connector source
- **THEN** the wizard defaults to the project's connector, accepts a Query Set selection, and creates a round with live SERP results and `query_set_id` recorded

#### Scenario: Preserve query metadata in connector mode
- **WHEN** a round is created from connector results containing `category` and `daily_pv`
- **THEN** the round items retain those fields and optionally reuse gold labels when requested

#### Scenario: Create a connector round with an offline comparison target
- **WHEN** a round is created in connector mode with a published ruleset version or pipeline profile/version comparison target
- **THEN** the candidate round items are target-preview results, the baseline live SERP snapshot is persisted as a hidden companion baseline round, the response and round config expose the comparison target and baseline round id, and the project list hides the companion round

#### Scenario: Reject comparison target outside connector mode or unpublished target
- **WHEN** a comparison target is sent with manual source mode, belongs to another project, or references an unpublished ruleset/pipeline version
- **THEN** the API rejects the request with a 400/422 error and creates no rounds
## ADDED Requirements

### Requirement: Offline A/B Comparison Companion Round
Eval round creation SHALL support an optional comparison target only in connector mode, SHALL validate that the target release or pipeline version belongs to the project and is `published_experiment` or `active`, and SHALL persist the baseline snapshot and target metadata so the candidate round can be compared and pre-annotated together with its baseline.

#### Scenario: Preannotate candidate and baseline together
- **WHEN** a connector round with a comparison baseline is pre-annotated
- **THEN** both the candidate round and its linked baseline round receive LLM judgments using the same resolved judge prompt and the response reports the baseline round id and annotated count

#### Scenario: Hidden baseline remains accessible by id
- **WHEN** a client lists project rounds
- **THEN** the hidden companion baseline round is omitted from the list, but `GET /rounds/:id` returns its comparison metadata and items for the compare tab

### Requirement: Telemetry-Driven Query Set Generation
The Eval API SHALL preview and create project-scoped Query Sets from Telemetry metrics using the shared `MetricsReader` contract, SHALL support a UTC time window, top-PV / zero-result / low-CTR presets, limits, thresholds, and an optional Badcase cluster filter, and SHALL persist the selected queries with provenance metadata and derived average daily PV.

#### Scenario: Preview top-PV queries with provenance
- **WHEN** a client previews the top-PV preset for a project window where Telemetry returns known buckets for several queries
- **THEN** candidates are sorted by PV descending and include PV, CTR, CVR, zero-result rate, source provenance and updated-at timestamp

#### Scenario: Zero-result and low-CTR thresholds filter candidates
- **WHEN** a client previews the zero-result or low-CTR preset with minimum PV and rate thresholds
- **THEN** only known queries satisfying the preset threshold are returned, ordered by zero-result rate descending or CTR ascending respectively

#### Scenario: Unknown metrics are never zero-filled
- **WHEN** a cluster filter requests query hashes with no Telemetry rows or the window has no metric rows
- **THEN** the preview returns an explicit empty result with `known: false`, no fabricated zero metrics, and reports the unknown count

#### Scenario: Persist generated Query Set with metadata
- **WHEN** a client creates a Query Set from a telemetry preview
- **THEN** the Query Set is stored with method `telemetry`, spec metadata describing window, preset, filters, cluster and provenance, per-item queries, tags and average daily PV, and is scoped to the active project

#### Scenario: Cluster filter is project isolated
- **WHEN** the optional `cluster_id` belongs to another project or does not exist
- **THEN** the API rejects the request with `400 cross_project_operation_forbidden` or `404 cluster_not_found`

### Requirement: Round Query Set Persistence and ID Handoffs
The Eval API SHALL save selected or all low-score queries of a round as a project Query Set and SHALL support pushing low-score queries by query ids while returning cluster ids for link-based propagation.

#### Scenario: Save low-score queries as Query Set
- **WHEN** a client posts a round's selected low-score query ids to the round query-set endpoint
- **THEN** a Query Set with method `low_score` is created in the round's project with provenance metadata, matching items and symptom tags, and the response returns the Query Set and items

#### Scenario: Empty selection save rejected
- **WHEN** a client posts a round query-set request whose selected queries match no low-score query
- **THEN** the API responds with `422 queries_empty` and creates no Query Set

#### Scenario: Push low-score queries by id
- **WHEN** a client posts `query_ids` to the round push-to-cases endpoint
- **THEN** only matching low-score queries are forwarded to Cases with the round id and the response returns pushed count and cluster ids

### Requirement: Gate regression Push and Context
The Eval API SHALL persist optional `query_set_id` in gate `source_ref`, SHALL allow pushing selected or all regressed queries of a gate run to Cases, and SHALL return the affected cluster ids.

#### Scenario: Push regressed queries to Cases
- **WHEN** a client posts to `/gates/:gate_run_id/push-to-cases` with or without a query filter
- **THEN** the matching regressed queries are imported to Cases with gate context, organized into clusters, and the response returns pushed count and cluster ids

#### Scenario: Gate source context keeps query set reference
- **WHEN** a gate is created with a `query_set_id`
- **THEN** the stored `source_ref` retains the `query_set_id` so downstream experiment creation can reuse the entity reference

### Requirement: Eval Workbench Summary
The Eval API SHALL expose a project-scoped workbench summary returning pending rating task count and pending arbitration count for the active user without creating assignments.

#### Scenario: Summary returns counts without side effects
- **WHEN** an authenticated user requests `/projects/:id/workbench/summary`
- **THEN** the response contains `pending_tasks`, `pending_arbitrations` and `total_pending`, and no golden assignment, resample task or other write is created
