# Experiment Metrics and Rule Governance Delta

## ADDED Requirements

### Requirement: Statistical lift with confidence intervals and significance labels
Metric reports for CTR and conversion rate SHALL include per-variant relative lift, absolute and relative 95% Wald confidence intervals, two-sided pooled two-proportion z-test p-value, and `significance` (`control | significant_positive | significant_negative | not_significant | insufficient_sample`). At least 20 exposures per arm are required; otherwise `z`, `p_value`, confidence intervals and `significant` SHALL be null/false with `insufficient_sample`.

#### Scenario: Significant lift reports CI and p-value
- **WHEN** control has 100 clicks in 1000 exposures and treatment has 150 clicks in 1000 exposures
- **THEN** treatment reports `relative_lift: 0.5`, a 95% confidence interval matching the unpooled Wald formula, `p_value < 0.05`, `significant: true` and `significance: "significant_positive"`

#### Scenario: Small sample is labeled insufficient instead of significant
- **WHEN** either arm has fewer than 20 exposures
- **THEN** the variant reports `significance: "insufficient_sample"`, `z: null`, `p_value: null`, confidence intervals `null` and `significant: false`

#### Scenario: Zero denominator remains honest
- **WHEN** control has zero exposures or a zero control rate
- **THEN** `control_rate` is `null` when control has no exposures, `relative_lift` is `null` when the control rate is zero, and no `NaN` or `Infinity` values appear in the report

### Requirement: Consistent pooled summary aggregation
Experiment reports SHALL include a server-computed `summary` aggregating raw events across all variants: total exposures, clicks, conversions, pooled CTR, CVR, exposure-weighted rewrite rate, click-pooled first-click MRR, pooled P95 latency and error rate, eliminating mixed simple-average and exposure-weighted KPI formulas.

#### Scenario: Summary uses pooled raw events
- **WHEN** control has 40 exposures with MRR 0.75 and rewrite rate 0.25 while treatment has 5 exposures with MRR 0.5 and rewrite rate 0.8
- **THEN** `summary.rewrite_rate` equals the exposure-weighted ratio of raw rewrite hits over 45 exposures and `summary.first_click_mrr` equals the pooled mean of `1/rank` over all clicks with a first-click rank, not the simple mean of variant MRRs

#### Scenario: Empty events produce empty summary without NaN
- **WHEN** an experiment has no events
- **THEN** summary exposures, clicks and conversions are `0`, rates and MRR are `0`, and `p95_latency_ms` is `null`

### Requirement: Sample size progress from planner parameters
Experiment reports SHALL expose `sample_size` computed from persisted planner `analysis_params` (`alpha`, `power`, `mde_rel`, primary metric) or documented defaults (`0.05`, `0.8`, `0.05`, source `default`), returning `required_per_arm`, `required_total`, per-arm/current totals, `remaining_total` and `progress` clamped to `[0, 1]`. Missing or zero/one baseline rates SHALL yield `null` requirements and progress with the resolved baseline reported.

#### Scenario: Planner parameters drive required sample size
- **WHEN** a report is computed for a primary CTR metric with control rate 0.1 and stored parameters `alpha: 0.05`, `power: 0.8`, `mde_rel: 0.05`
- **THEN** `sample_size.source` is `planner`, `required_per_arm` matches the two-proportion power formula, `required_total` equals `required_per_arm` times the number of variants, and `progress` equals `min(1, current_total / required_total)`

#### Scenario: Unavailable baseline is reported as null
- **WHEN** the control arm has zero exposures or a zero control rate for the primary metric
- **THEN** `baseline_rate` is reported honestly (`null` or `0`) and `required_per_arm`, `required_total`, `remaining_total` and `progress` are `null`

### Requirement: UTC day and hour trend series
`GET /v1/experiments/experiments/:id/report?granularity=day|hour` SHALL return UTC `trend_series.points` per bucket and variant containing exposures, clicks, conversions, zero_results (excluding `policy_blocked`), ctr, cvr and zero_result_rate. Default granularity SHALL be `day`; invalid values SHALL return HTTP `400 invalid_params`; experiments without events SHALL return empty points.

#### Scenario: Day granularity aggregates by UTC date
- **WHEN** events for control occur on `2026-12-15T01:00:00Z` and `2026-12-16T23:00:00Z`
- **THEN** the day report contains two control points with `bucket_start` `2026-12-15T00:00:00.000Z` and `2026-12-16T00:00:00.000Z` and correct per-bucket rates

#### Scenario: Hour granularity and invalid granularity
- **WHEN** the report is requested with `granularity=hour` and separately with `granularity=week`
- **THEN** the hour request returns points keyed by UTC hour starts while the invalid request returns HTTP `400` with error code `invalid_params`

### Requirement: Report guardrail evaluation
Experiment reports SHALL expose `guardrails` with per-variant statistics and breaches for each configured guardrail (zero-result rate, P95 latency, relative CTR drop versus control, error rate), exclude control variants from breaches, require data before breaching, and set `suggested_conclusion.type` to `rollback` naming the breaching guardrail type and variant when any guardrail breaches.

#### Scenario: Multiple guardrails report breaches
- **WHEN** a report has zero-result threshold 0.05, P95 latency max 500 ms, CTR drop max 0.1 and error rate max 0.02 and treatment breaches latency and CTR drop
- **THEN** `guardrails.p95_latency.breached` and `guardrails.ctr_drop.breached` are true, `breaching_variants` includes the treatment, and `suggested_conclusion.type` is `rollback`

#### Scenario: No data does not breach
- **WHEN** a variant has exposures but no latency samples, no clicks and no errors
- **THEN** P95 latency, CTR drop and error rate guardrails report `breached: false` for that variant rather than fabricating zero-rate breaches

### Requirement: Error event contract
Experiment telemetry SHALL accept an `error` event name in addition to `exposure`, `zero_result`, `click` and `conversion`. Error events SHALL be persisted in `exp_events`, counted per variant, and used to compute `error_rate = errors / exposures`.

#### Scenario: Error events are accepted and counted
- **WHEN** ingestion receives two `error` events and 20 exposures for the treatment variant
- **THEN** both events are accepted, stored with `event_name: "error"`, and the variant error rate is `0.1`

### Requirement: Guardrail evaluation and alert persistence on ingestion
`POST /v1/experiments/events` SHALL evaluate all configured guardrails after ingest for every touched experiment, ignore `policy_blocked` zero results, and persist or update `exp_alerts` rows (`zero_result_guardrail`, `p95_latency_guardrail`, `ctr_drop_guardrail`, `error_rate_guardrail`) with `severity: critical`, threshold/observed details and `suggested_conclusion: rollback`, deduplicating open or acknowledged alerts for the same experiment, type and variant.

#### Scenario: Each guardrail persists an alert
- **WHEN** ingested events breach zero-result rate, P95 latency, CTR drop and error rate thresholds for a treatment variant
- **THEN** four alerts with the corresponding `alert_type` values are stored for the experiment and repeated breaching events update them without duplicating rows

#### Scenario: Control and policy-blocked events do not trigger alerts
- **WHEN** the control variant exceeds a threshold or a zero-result event has `policy_blocked: true`
- **THEN** no guardrail alert is created or updated for those events

### Requirement: Auto-pause on critical guardrail breach
When `guardrail_auto_pause` is true and ingestion detects a critical guardrail breach on a `running` experiment, the experiment SHALL transition to `paused` once, record an `auto_paused` lifecycle event and audit log, publish `experiments.experiment.auto_paused` with non-empty `projectId`, and include the ID in the ingest result `auto_paused_experiments`. When the flag is false or the experiment is not running, status SHALL remain unchanged.

#### Scenario: Critical breach auto-pauses a running experiment
- **WHEN** a running experiment has `guardrail_auto_pause: true` and ingestion breaches the error rate guardrail
- **THEN** the experiment becomes `paused`, a lifecycle event of type `auto_paused` with the breach reason is stored, and `auto_paused_experiments` includes the experiment ID

#### Scenario: Auto-pause disabled or already paused is unchanged
- **WHEN** a breaching event is ingested for an experiment with `guardrail_auto_pause: false` or for an already paused experiment
- **THEN** no additional auto-pause transition, lifecycle event or `experiments.experiment.auto_paused` event is produced

### Requirement: Alert filtering and handling transitions
`GET /v1/experiments/alerts` SHALL accept optional `project_id`, `experiment_id`, `status` and `severity` filters. `PATCH /v1/experiments/alerts/:id` SHALL allow `open -> acknowledged|resolved` and `acknowledged -> resolved` (same-status idempotent; reopening `resolved` returns `409 invalid_state_transition`), store handler metadata and audit logs, and publish `experiments.alert.acknowledged`/`resolved` with `projectId`; unknown or cross-tenant alerts return `404 not_found`.

#### Scenario: Alerts filter by status and severity
- **WHEN** a project has one open critical alert and one acknowledged warning alert
- **THEN** `GET /alerts?project_id=...&status=open&severity=critical` returns only the open critical alert, and another project's query returns none of them

#### Scenario: Acknowledge then resolve records handler metadata
- **WHEN** an operator transitions an open alert to `acknowledged` with note `已确认，正在观察`, then to `resolved` with note `已恢复`
- **THEN** the alert stores `acknowledged_by/at` and `resolved_by/at/resolution_note`, audit rows and domain events are recorded with the project ID, repeating the same status is idempotent, and reopening a `resolved` alert returns HTTP `409 invalid_state_transition`

### Requirement: One-click pause linked experiment from alert
`POST /v1/experiments/alerts/:id/pause-experiment` SHALL pause a `running` linked experiment using the supplied reason (or a generated alert reason), acknowledge an `open` alert, remain idempotent when the experiment is already `paused`, reject `concluded` or `archived` experiments with `409 invalid_state_transition`, and return the updated alert, experiment and event publication status.

#### Scenario: Alert action pauses and acknowledges
- **WHEN** an operator calls pause-experiment on an open critical alert whose experiment is running with reason `护栏严重越界`
- **THEN** the experiment becomes `paused` with a lifecycle event, the alert status becomes `acknowledged`, and both entities are returned

#### Scenario: Already paused is idempotent and inactive is rejected
- **WHEN** the action is called on an alert for an already paused experiment and separately for a concluded experiment
- **THEN** the paused case returns success without a duplicate pause event while the concluded case returns HTTP `409 invalid_state_transition`
