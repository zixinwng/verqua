# Spec Delta

## ADDED Requirements

### Requirement: Experiment Pause and Resume Controls
The experiment detail page SHALL show a `暂停实验` action when status is `running` with a second confirmation explaining assignment stops, and a `恢复实验` action when status is `paused`. Confirming pause or clicking resume SHALL call the corresponding API and refresh state.

#### Scenario: Pausing from the detail page requires confirmation
- **WHEN** an operator clicks 暂停实验 on a running experiment and confirms the warning
- **THEN** the page calls the pause endpoint, shows the paused status and replaces the action with 恢复实验

#### Scenario: Cancelling pause sends no request
- **WHEN** an operator clicks 暂停实验 and cancels the confirmation
- **THEN** no pause request is sent and the experiment stays running

#### Scenario: Resuming from the detail page
- **WHEN** an operator clicks 恢复实验 on a paused experiment
- **THEN** the page calls the resume endpoint and restores the running status and pause action

### Requirement: Experiment Lift Significance and Trend Visuals
The variant comparison table SHALL show each treatment arm's signed relative CTR and CVR lift, p-value and a significance badge labeled 显著正向 / 显著负向 / 不显著 / 样本不足 (control shown as baseline). The report tab SHALL render a dependency-free trend chart from `daily_series` distinguishing control and treatment variants, with an empty state when no series exist.

#### Scenario: Comparison table shows lift and significance badges
- **WHEN** the report contains a treatment arm with positive significance and another with insufficient sample
- **THEN** the table shows signed relative lift percentages, p-values and the corresponding 显著正向 / 样本不足 badges while control shows baseline

#### Scenario: Daily trend chart renders series
- **WHEN** `daily_series` contains multiple dates for control and treatment
- **THEN** the report tab renders the SVG trend chart with a legend distinguishing both variants and dated points

### Requirement: De-Developerized Experiment Conclusion Dialog
The conclusion dialog SHALL use a project-scoped multi-select of problem clusters, optional structured `关键指标` and `结论备注` fields and a default-collapsed raw evidence JSON section, remaining backward compatible with existing evidence payloads.

#### Scenario: Submitting structured conclusion with selected cluster options
- **WHEN** the operator selects clusters from the project cluster options, enters key metrics and a note, and submits a conclusion
- **THEN** the request contains `decision`, `variant_key`, `reason`, `human_confirmed: true`, `cluster_ids` including the selected IDs and `evidence` with `cluster_ids`, `key_metrics` and `note`

#### Scenario: Raw JSON evidence remains compatible in advanced section
- **WHEN** the operator expands the advanced section and enters a JSON object as raw evidence
- **THEN** the submitted `evidence` includes those JSON keys merged with selected `cluster_ids` and structured fields without failing validation

#### Scenario: Cluster list unavailable still permits submission
- **WHEN** loading project clusters fails
- **THEN** the dialog remains usable with an empty cluster selector and conclusions can still be submitted without cluster ids
