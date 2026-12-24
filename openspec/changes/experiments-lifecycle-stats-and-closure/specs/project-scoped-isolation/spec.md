# Project-Scoped Isolation Delta

## ADDED Requirements

### Requirement: Project-scoped experiment lifecycle audit and linked context
`exp_lifecycle_events` SHALL carry non-null `tenant_id` and `project_id`, and lifecycle, alert handling and occupancy endpoints SHALL scope reads and writes to the authenticated tenant and resolved project. Creating or concluding experiments with `query_set_id` or `cluster_ids` SHALL validate same-project ownership (`400 cross_project_operation_forbidden` / `422 linked_entity_not_found`), and all new lifecycle and alert domain events SHALL carry non-empty `projectId`.

#### Scenario: Cross-project linked entities rejected on create and conclusion
- **WHEN** an experiment in `main-search` references a `query_set_id` or `cluster_ids` owned by `shop-search` during creation or conclusion
- **THEN** the API returns HTTP `400 cross_project_operation_forbidden` and leaves experiment and conclusion data unchanged

#### Scenario: Lifecycle events and alert filters stay inside the project
- **WHEN** two projects each have lifecycle events and alerts and a caller queries lifecycle events or `GET /alerts` with one project's `project_id`
- **THEN** only records for that project and tenant are returned, and unknown project IDs return an empty alert list or `404 not_found` for lifecycle records

#### Scenario: Lifecycle and alert events require projectId
- **WHEN** a producer attempts to publish `experiments.experiment.paused`, `experiments.experiment.ramped`, `experiments.experiment.auto_paused`, `experiments.alert.acknowledged` or `experiments.alert.resolved` without a non-empty `projectId`
- **THEN** `DomainEventBus` rejects the publish with a validation error instead of broadcasting an unscoped event
