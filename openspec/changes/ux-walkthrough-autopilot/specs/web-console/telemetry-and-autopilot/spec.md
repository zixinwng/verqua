# Spec Delta

## MODIFIED Requirements

### Requirement: Autopilot Readable Suggestions and Review Actions
The Autopilot page SHALL render AI rule suggestions as readable decision-flow cards instead of a legacy bottom table (`autopilot-suggestions-table` MUST NOT render). Pending suggestions MUST show cluster/query context, ruleset name, rule types and readable payload summaries with primary accept and secondary dismiss actions using centered dialogs and existing selectors; resolved suggestions MUST show read-only in the completed tab.

#### Scenario: Suggestion row resolves readable context
- **WHEN** suggestions reference a known cluster and ruleset
- **THEN** the pending tab shows suggestion cards with the cluster title or source query, ruleset name, rule type labels, formatted payload summaries and suggestion ID, and no `autopilot-suggestions-table` exists

#### Scenario: Accept pending suggestion with ruleset selection
- **WHEN** an operator clicks accept on a pending suggestion card, confirms the target ruleset and submits
- **THEN** the console posts `{ ruleset_id, accepted_indexes }` to `/api/rules/ai/suggestions/:id/accept`, closes the dialog, shows a success message and result banner, and moves the suggestion to the completed tab as `已采纳`

#### Scenario: Dismiss pending suggestion with confirmation
- **WHEN** an operator clicks dismiss on a pending suggestion card and confirms in the dialog
- **THEN** the console posts to `/api/rules/ai/suggestions/:id/dismiss` and moves the suggestion to the completed tab as `已忽略`

### Requirement: Autopilot Readable Runs and Structured Detail
The Autopilot page SHALL map `ruleset_id` to the ruleset name and display localized step and status labels on live progress cards inside the state tabs (with a step tracker and `门禁验收中…` progress). Run detail MUST open in a wide centered dialog showing readable `source`, `preview_snapshot` and `error` sections, a full-width SERP diff, and default-collapsed raw JSON.

#### Scenario: Run list shows localized labels
- **WHEN** runs reference a known ruleset and a status or step code
- **THEN** the in-progress and completed cards show the ruleset name, localized status and step labels, a step tracker and live progress for waiting runs instead of raw codes

#### Scenario: Detail drawer separates readable cards from raw JSON
- **WHEN** an operator opens a run with source, preview snapshot and error data
- **THEN** the centered dialog shows structured source, preview and error sections and the wide SERP diff, and raw JSON is only inside a collapsed debug disclosure

## ADDED Requirements

### Requirement: Autopilot Cockpit Action Hierarchy
The Autopilot header SHALL expose one primary `一键全局巡检` action with manual single run as secondary. Decision cards MUST converge to one primary outcome-labeled action, one secondary `暂不采纳 / 驳回`, and a `更多操作` menu whose low-frequency entries each include a short hint description while preserving existing selectors.

#### Scenario: Single primary cockpit path
- **WHEN** a new operator opens `/overview/autopilot`
- **THEN** the header shows one primary `一键全局巡检` button and a secondary `启动单条运行` button, and each decision card exposes one primary outcome button, one secondary reject button, and a `更多操作` menu with hint text

### Requirement: Autopilot Automation Settings Dialog
Automation mode selection (`suggest` / `semi_auto` / `guarded_auto`) SHALL move into a centered `自动化设置` `ElDialog` opened from the header instead of a drawer or first-screen mode cards, and selecting a mode SHALL call `PATCH /api/rules/autopilot/settings`.

#### Scenario: Automation mode change uses centered dialog
- **WHEN** the operator opens `自动化设置` and selects a mode
- **THEN** a centered `ElDialog` renders the three modes with hints, `PATCH /api/rules/autopilot/settings` is called with the selected mode, and no `ElDrawer` is rendered
