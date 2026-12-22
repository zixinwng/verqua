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
