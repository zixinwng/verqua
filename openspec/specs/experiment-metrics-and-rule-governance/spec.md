# experiment-metrics-and-rule-governance Specification

## Purpose

Define extended search experiment metrics (First-Click MRR, rewrite rate, P95 latency, segment breakdown, chi-square SRM, algorithm parameters) and rule lifecycle governance (grouping, conditional targeting, diagnostics, and blocklist impact estimation).

## Requirements

### Requirement: Extended Search Experiment Metrics, SRM Detection, and Algorithm Params
`@verqua/experiments` SHALL compute `first_click_mrr`, `rewrite_rate`, `p95_latency_ms`, `head`/`torso`/`tail` segment breakdowns, and chi-square SRM (`srm.chi2`, `srm.p_value`, `srm.breached`) in experiment reports, and propagate `algorithm_params` on variants.

#### Scenario: Experiment report detects SRM and computes MRR and P95 latency
- **WHEN** `GET /v1/experiments/experiments/:id/report` is called on an experiment with skewed variant exposures and latency/click-rank events
- **THEN** the report returns `srm.breached: true` and per-variant `first_click_mrr`, `rewrite_rate`, and `p95_latency_ms`

### Requirement: Rule Lifecycle Diagnostics and Blocklist Impact Estimation
`@verqua/rules` SHALL support rule `group_name` and `conditions`, expose ruleset diagnostics (`/v1/rules/rulesets/:id/diagnostics`) for expired/shadowed/disabled rules, and estimate affected historical queries/PV (`/v1/rules/blocklist/impact`) prior to blocklist insertion.

#### Scenario: Estimate blocklist PV impact before adding entry
- **WHEN** `POST /v1/rules/blocklist/impact` is called with `{ project_id, dimension: "blocked_query", value: "耳机", match_mode: "contains" }`
- **THEN** it returns `matched_queries`, `estimated_daily_pv`, and `sample_queries`

### Requirement: Experiment Run-State Pause and Resume
`POST /v1/experiments/experiments/:id/pause` SHALL transition only `running → paused`; `POST .../resume` SHALL transition only `paused → running`; other states SHALL return `409 invalid_state_transition`. Both endpoints SHALL update `updated_at` and preserve `started_at`, and paused experiments SHALL be excluded from compiled assignment configs.

#### Scenario: Pausing stops experiment assignment
- **WHEN** a running experiment is paused through `POST /experiments/:id/pause`
- **THEN** the experiment status becomes `paused` and a subsequent assignment config for its layer omits the experiment

#### Scenario: Resuming restores assignment eligibility
- **WHEN** a paused experiment is resumed through `POST /experiments/:id/resume`
- **THEN** the experiment status returns to `running` and the experiment appears in the assignment config again

#### Scenario: Invalid transition is rejected
- **WHEN** a caller pauses an already paused or draft experiment, or resumes a running experiment
- **THEN** the API responds with `409` and error code `invalid_state_transition` without changing the experiment status

### Requirement: Experiment Lifecycle Audit and Events
Experiment pause and resume SHALL append audit log entries (`experiment.paused` / `experiment.resumed`) with actor, resource and project context, and publish `experiments.experiment.paused` / `experiments.experiment.resumed` domain events carrying a non-empty `projectId`.

#### Scenario: Pause records audit and publishes event
- **WHEN** a running experiment is paused by an authenticated user
- **THEN** an audit log entry with action `experiment.paused` and an `experiments.experiment.paused` event containing the experiment id, name and project are recorded

#### Scenario: Resume records audit and publishes event
- **WHEN** a paused experiment is resumed
- **THEN** an audit log entry with action `experiment.resumed` and an `experiments.experiment.resumed` event are recorded

### Requirement: Relative Lift and Significance Classification
CTR and conversion-rate metric reports SHALL include per-variant `relative_lift`, two-proportion z-test `p_value` and `significance` (`control`, `significant_positive`, `significant_negative`, `not_significant` or `insufficient_sample`). Arms with fewer than 20 exposures in either group SHALL be `insufficient_sample` with null `z`/`p_value` and `significant: false`.

#### Scenario: Significant improvement is classified positive
- **WHEN** treatment has at least 20 exposures per arm and a significantly higher CTR than control
- **THEN** the CTR report marks the treatment with `significant: true`, a p-value below 0.05, a positive `relative_lift`, and `significance: "significant_positive"`

#### Scenario: Significant degradation is classified negative
- **WHEN** treatment has at least 20 exposures per arm and a significantly lower conversion rate than control
- **THEN** the conversion-rate report marks the treatment with `significance: "significant_negative"`

#### Scenario: Small samples are flagged as insufficient
- **WHEN** a non-control arm has fewer than 20 exposures
- **THEN** its significance is `insufficient_sample`, `z` and `p_value` are null, and `significant` is false

### Requirement: UTC Daily Trend Series
Experiment reports SHALL include `daily_series` aggregated by UTC calendar day (`YYYY-MM-DD`), sorted ascending, with each day containing every experiment variant's `exposures`, `clicks`, `conversions`, `zero_results`, `ctr`, `cvr` and `zero_result_rate`. Days without events for a variant SHALL report zero counts and rates, excluding `zero_result` events with `props.policy_blocked: true`.

#### Scenario: Events on multiple UTC days produce ordered series
- **WHEN** exposure, click and zero-result events for control and treatment occur on two different UTC dates
- **THEN** `daily_series` contains two dates in ascending order, each with both variants and rates computed from that day's counts

#### Scenario: Policy-blocked zero results are excluded from the trend
- **WHEN** a `zero_result` event carries `props.policy_blocked: true`
- **THEN** the corresponding day's `zero_results` and `zero_result_rate` do not include that event
