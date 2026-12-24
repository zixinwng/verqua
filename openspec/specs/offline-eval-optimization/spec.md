# offline-eval-optimization Specification

## Purpose

Define the optimized offline evaluation workflow in Verqua, covering connector-first round creation, project query library and deterministic sampling, curated standard bank and LLM calibration, dedicated rating/arbitration/exam workbenches with rater quality controls, regression gate auto-replay, and structured UI controls.

## Requirements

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

### Requirement: Project Query Library and Deterministic Sampling
Users SHALL manage a project query library (sub-tab of `/eval/query-sets`), import CSV/JSONL queries with hash deduplication, and create reproducible sampled Query Sets using `random`, `stratified` (auto quantile or manual boundaries), or `pps` methods with persisted `method`, `spec`, `stratum`, and `inclusion_prob`.

#### Scenario: Import deduplicated queries into the library
- **WHEN** a user imports a CSV or JSONL file containing duplicate queries
- **THEN** the query library stores each unique query once by hash and reports the import result

#### Scenario: Preview and create a sampled Query Set
- **WHEN** a user previews and creates a `stratified` or `pps` sample from the query library
- **THEN** the resulting Query Set persists `method`, `spec_json`, and per-item `stratum` and `inclusion_prob` deterministically for the same input

### Requirement: Standard Bank and LLM Calibration
Curated standard questions (`is_standard = true`) SHALL be separated from auto-materialized reuse labels (`is_standard = false`). Full product snapshots SHALL be stored and passed to LLM calibration, which SHALL support selecting the LLM provider and Kappa threshold and SHALL return per-item calibration results.

#### Scenario: Run LLM calibration against standard questions
- **WHEN** a user triggers calibration with a selected provider and Kappa threshold
- **THEN** the calibration run evaluates curated standard questions using full product snapshots and returns Kappa, ECE, confusion matrix, and per-item mismatch details

### Requirement: Dedicated Rating, Arbitration, and Exam Workbenches
The web console SHALL provide dedicated **标注台** (`/eval/tasks`), **仲裁台** (`/eval/arbitration`), and **准入考试** (`/eval/exam`) workbenches supporting keyboard grading, symptom-tag chips, mandatory low-score and arbitration reasons, blind A/B ballot randomization across all four disagreement types, opaque in-task standard question mixing, and circuit breaker suspension with re-exam reinstatement.

#### Scenario: Rater works in the dedicated task workbench
- **WHEN** a qualified rater opens `/eval/tasks`
- **THEN** they can grade items with keyboard shortcuts and symptom tags, must provide a reason for low scores, and encounter mixed standard questions without revealing which are standard

#### Scenario: Circuit breaker suspends an unreliable rater
- **WHEN** a rater's in-task standard question accuracy falls below the configured threshold
- **THEN** the circuit breaker suspends the rater and requires passing a re-exam before reinstatement

### Requirement: Regression Gate Auto-Replay
Regression gates SHALL explain their relationship to synthetic eval rounds, SHALL accept `query_set_id` and empty or omitted `baseline_items` / `candidate_items`, SHALL auto-replay baseline versus target ruleset through the project connector, and SHALL present structured KPIs, threshold checks, and deep links.

#### Scenario: Gate auto-replays empty item arrays
- **WHEN** a user creates a regression gate without supplying `baseline_items` or `candidate_items`
- **THEN** the gate resolves queries from `query_set_id` or the project connector and replays both the baseline and target rulesets to compute KPI comparisons

### Requirement: Structured Eval UI Controls
Eval settings, wizards, filters, and dialogs SHALL replace raw comma-separated strings, `key:label` text inputs, and raw JSON textareas with structured Element Plus and ui-kit controls.

#### Scenario: Configure settings with structured controls
- **WHEN** a user edits grading levels, symptom tags, fingerprint fields, or gate thresholds
- **THEN** the UI provides structured editable controls and persists the same configuration payload as the API contract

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
