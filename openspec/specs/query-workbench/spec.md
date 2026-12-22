# query-workbench Specification

## Purpose

Define project-scoped versioned benchmark Query Sets and the single-query cross-module diagnostic workbench that aggregates engine, rules, experiments, cases, and eval evidence for one query.

## Requirements

### Requirement: Project-Scoped Versioned Query Sets
The platform SHALL store versioned benchmark Query Sets (`query_sets`, `query_set_items`) scoped by `(tenant_id, project_id)` and expose `/v1/platform/query-sets` endpoints for creation, item management, and reuse in Eval rounds and Experiments.

#### Scenario: Create Query Set and reuse in Eval Round
- **WHEN** a user creates a `regression` Query Set for a project and adds queries
- **THEN** `GET /v1/platform/query-sets/:id` returns the queries and version, and `RoundCreateWizard` can import them into a new Eval round

### Requirement: Single-Query Cross-Module Diagnostic Workbench
`GET /v1/platform/workbench/query` SHALL aggregate live connector/sandbox SERP diff, matched rules/blocklist, active experiments, historical badcases, and latest eval judgments for a single query within a project while respecting `enabled_modules`.

#### Scenario: Workbench diagnoses a query across enabled modules
- **WHEN** `GET /v1/platform/workbench/query?project_id=proj_1&query=耳机` is called
- **THEN** the response includes `engine` (`before_items`, `after_items`, `matched_rules`), `cases`, `experiments`, and `eval` sections scoped to `proj_1`
