# Spec Delta: Offline Evaluation Optimization

## Purpose

Define the optimized offline evaluation workflow in Verqua, covering connector-first round creation, project query library and deterministic sampling, curated standard bank and LLM calibration, dedicated rating/arbitration/exam workbenches with rater quality controls, regression gate auto-replay, and structured UI controls.

## ADDED Requirements

### Requirement: Connector-First Round Creation
The Eval round creation wizard SHALL default to fetching live SERP results from the active project's primary or staging connector, SHALL support selecting a reusable Query Set directly (storing `query_set_id`), SHALL preserve `category` and `daily_pv` in connector mode, and SHALL support optional gold-label reuse.

#### Scenario: Create a round from the project connector
- **WHEN** a user opens the round creation wizard for the active project and selects the connector source
- **THEN** the wizard defaults to the project's connector, accepts a Query Set selection, and creates a round with live SERP results and `query_set_id` recorded

#### Scenario: Preserve query metadata in connector mode
- **WHEN** a round is created from connector results containing `category` and `daily_pv`
- **THEN** the round items retain those fields and optionally reuse gold labels when requested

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
