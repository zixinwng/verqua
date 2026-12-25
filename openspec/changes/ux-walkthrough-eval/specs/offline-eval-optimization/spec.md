# Spec Delta

## ADDED Requirements

### Requirement: Query Set Profile Aggregation API
The Eval API SHALL aggregate a project query set profile from `query_set_items` and project `eval_queries`. The profile MUST include total queries, PV-known count/coverage, total and library daily PV with traffic share (null if unknown), strata (head/mid/tail/zero-result plus optional unknown) with samples, top-5 categories, query-type buckets, and missing-field counts, degrading gracefully on missing fields.

#### Scenario: Aggregate profile for a mixed query set
- **WHEN** a client requests `GET /projects/:id/query-sets/:querySetId/profile` for a query set with head/mid/tail/zero-result items and one item missing fields
- **THEN** the response reports accurate totals, coverage, traffic share, strata counts with samples, category/query-type buckets and missing counts

#### Scenario: Cross-project or missing query set rejected
- **WHEN** the query set belongs to another project or does not exist
- **THEN** the API rejects the request with `400 cross_project_operation_forbidden` or `404 query_set_not_found` / `404 project_not_found`

### Requirement: Joint Ruleset and Pipeline Comparison Target
Eval round creation SHALL accept `comparison_target.type = "combined"` with both a ruleset version and a pipeline `{ profile, version, profile_id? }` alongside existing single targets. Combined replay MUST validate both targets and replay the candidate pipeline with the candidate ruleset's compiled rules. Invalid combined payloads MUST return `400 invalid_request`.

#### Scenario: Combined replay applies both overrides
- **WHEN** a connector round is created with a published combined ruleset + pipeline comparison target
- **THEN** the replay applies the candidate pipeline and ruleset together, the response exposes the combined target and a hidden baseline round id, and the baseline round config records the same combined target

#### Scenario: Invalid combined target rejected
- **WHEN** a combined comparison target omits `pipeline` or references an unpublished target
- **THEN** the API rejects the request with 400/422 and creates no rounds

## MODIFIED Requirements

### Requirement: Eval Workbench Summary
The Eval API SHALL expose a project-scoped workbench summary returning pending rating task count, pending arbitration count and `can_arbitrate` without creating assignments. `can_arbitrate` MUST be true only for effective `project_admin` users and false for annotators, viewers and tokens; arbitration next-case MUST use the same capability check.

#### Scenario: Summary returns counts without side effects
- **WHEN** an authenticated user requests `/projects/:id/workbench/summary`
- **THEN** the response contains `pending_tasks`, `pending_arbitrations`, `total_pending` and `can_arbitrate`, no golden assignment, resample task or other write is created, and an annotator receives `can_arbitrate: false`

### Requirement: Standard Bank and LLM Calibration
Curated standard questions (`is_standard = true`) SHALL be separated from auto-materialized reuse labels (`is_standard = false`). The Eval API SHALL support round candidate filtering/promotion, reuse-label bulk promotion and product metadata lookup, while full product snapshots SHALL continue to feed LLM calibration with provider/Kappa selection and per-item results.

#### Scenario: Run LLM calibration against standard questions
- **WHEN** a user triggers calibration with a selected provider and Kappa threshold
- **THEN** the calibration run evaluates curated standard questions using full product snapshots and returns Kappa, ECE, confusion matrix, and per-item mismatch details

#### Scenario: Candidate and reuse promotion feeds the standard bank
- **WHEN** a user filters round candidates or reuse labels and batch promotes selected entries
- **THEN** the selected labels become active standard questions available to calibration without disturbing existing gold-label APIs
