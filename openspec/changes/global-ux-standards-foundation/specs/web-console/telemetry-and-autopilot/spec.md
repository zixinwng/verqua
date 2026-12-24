# Spec Delta

## ADDED Requirements

### Requirement: Autopilot Run Detail Wide Dialog
Autopilot run detail SHALL open in a wide centered dialog (at least 960px on desktop, scrollable body) rather than a right-side drawer. The dialog MUST present triage/brief context, run metadata, source, error and step history in readable sections, render the multi-query SERP diff in a full-width body, and keep raw JSON in a default-collapsed debug disclosure. Existing detail, submit-approval, experiment-link, resume and cancel selectors MUST remain available.

#### Scenario: Opening run detail uses a wide centered dialog
- **WHEN** an operator opens a run from Autopilot history or a decision card
- **THEN** a centered wide dialog shows the structured run sections and full-width SERP diff, raw JSON stays collapsed, and follow-up actions in the dialog call the same APIs as before

## MODIFIED Requirements

### Requirement: Autopilot Readable Suggestions and Review Actions
The Autopilot page SHALL render each suggestion with human-readable context: target cluster title or query, target ruleset name, suggested rule types and readable payload summaries, instead of raw IDs alone. Pending suggestions MUST provide accept and dismiss actions that call `POST /api/rules/ai/suggestions/:id/accept` and `/dismiss`, with a centered confirmation dialog allowing the operator to select or confirm the target ruleset before accepting.

#### Scenario: Suggestion row resolves readable context
- **WHEN** suggestions reference a known cluster and ruleset
- **THEN** the row shows the cluster title or source query, the ruleset name, rule type labels and formatted payload summaries

#### Scenario: Accept pending suggestion with ruleset selection
- **WHEN** an operator clicks accept on a pending suggestion, confirms the target ruleset and submits
- **THEN** the console posts `{ ruleset_id, accepted_indexes }` to `/api/rules/ai/suggestions/:id/accept`, closes the dialog, shows a success message and refreshes suggestions

#### Scenario: Dismiss pending suggestion with confirmation
- **WHEN** an operator clicks dismiss and confirms in the dialog
- **THEN** the console posts to `/api/rules/ai/suggestions/:id/dismiss` and refreshes the suggestion list

### Requirement: Autopilot Readable Runs and Structured Detail
The run list SHALL map `ruleset_id` to the ruleset name and display current step and status using readable Chinese labels. Run detail SHALL be shown in a wide centered dialog that presents `source`, `preview_snapshot` and `error` as readable muted sections, displays the full-width visual SERP diff, and places raw JSON under a default-collapsed “原始调试数据” disclosure.

#### Scenario: Run list shows localized labels
- **WHEN** runs reference a known ruleset and a step/status code
- **THEN** the list displays the ruleset name and localized Chinese step and status labels rather than raw codes

#### Scenario: Detail drawer separates readable cards from raw JSON
- **WHEN** an operator opens a run with source, preview snapshot and error data
- **THEN** the centered dialog shows structured source, preview and error sections plus the wide SERP diff, and raw JSON is only inside a collapsed debug section

### Requirement: Experiment Traffic Range Percentage Controls
The new-experiment page SHALL configure the traffic range in one integrated compound control: dual-handle percentage range slider, inline start/end percentage inputs and live bucket conversion summary. It MUST convert bidirectionally to submitted `range_start`/`range_end` (0–10000); raw bucket inputs stay only in a default-collapsed advanced section; AI-plan apply keeps both in sync; validation enforces `0 ≤ start < end ≤ 10000`.

#### Scenario: Percentage input converts to bucket range
- **WHEN** the operator enters 0% start and 25% end or moves the range handles to those values
- **THEN** the summary and raw advanced inputs show `0` and `2500`, and the created experiment payload submits `range_start: 0`, `range_end: 2500`

#### Scenario: Applying AI plan syncs both representations
- **WHEN** the AI plan has `traffic_share: 20` and the operator applies it
- **THEN** the raw range is `0`–`2000` and the integrated percentage controls show `0%`–`20%`

#### Scenario: Raw advanced input updates percentages
- **WHEN** the operator edits the raw bucket range inputs in the expanded advanced settings
- **THEN** the percentage inputs, range handles and summary reflect the converted percentage values while the raw advanced section remains collapsed by default

#### Scenario: Slider and inline inputs move together
- **WHEN** the operator drags the start or end range handle and then edits the corresponding inline percentage input
- **THEN** the start and end values stay ordered, each interaction updates the same pair of percentage values, and the live bucket summary recalculates immediately
