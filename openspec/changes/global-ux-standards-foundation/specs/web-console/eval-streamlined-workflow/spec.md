# Spec Delta

## ADDED Requirements

### Requirement: Eval Judgment Drilldown Dialog
The round-detail judgment drilldown SHALL open in a centered 820px dialog instead of a right-side drawer. The dialog MUST show each item's rank, title, grade, source, judge reason, confidence, symptom tags and manual grade/reason/symptom controls in muted non-nested surfaces while preserving all existing drilldown, manual-submit and promote selectors.

#### Scenario: Judgment drilldown opens as a centered dialog
- **WHEN** an operator clicks a query's judgment drilldown action on the round detail page
- **THEN** a centered dialog shows the item evidence and manual judgment controls, manual submission posts the same payload, and no right-side drawer opens

### Requirement: Gate Creation Dialog Semantic Sections
The create-gate dialog SHALL group its fields into three semantic sections (what to verify, how to verify, and release thresholds) with short descriptions, a full-row regression query-set selector, and default-collapsed advanced controls where technical thresholds remain. Existing create-gate selectors and submitted payload fields MUST remain compatible.

#### Scenario: Gate creation form reads as grouped sections
- **WHEN** an operator opens the create-gate dialog
- **THEN** the dialog presents the target ruleset/version and query-set choices, evaluation mode and optional baseline round, and threshold settings in distinct sections without nested card borders, and submitting sends the same gate payload

## MODIFIED Requirements

### Requirement: Gate Drawer Closure Actions
`EvalGatesPage` list selection SHALL navigate to an independent `/eval/gates/:id` detail page instead of opening a right-side drawer. The detail page SHALL show release-approval and experiment-creation CTAs when the verdict is `pass`, and for `fail` SHALL make regressed queries open a baseline-vs-candidate SERP diff dialog and allow pushing to Cases or opening Rules Sandbox with entity context.

#### Scenario: Pass verdict shows next-step CTAs
- **WHEN** a completed gate has verdict `pass` with a ruleset version and query set context
- **THEN** the `/eval/gates/:id` page renders a release approval link carrying the ruleset version context and an experiment link prefilled with `ruleset_version`, `query_set_id` and cluster context

#### Scenario: Regressed query opens SERP diff
- **WHEN** an operator clicks a regressed query on a failed gate
- **THEN** the detail page opens a centered comparison dialog showing baseline and candidate items with ranks/grades, or an explicit unavailable state when round data is missing

#### Scenario: Push regressed queries to Cases and Sandbox
- **WHEN** an operator pushes regressed queries to Cases or opens Rules Sandbox from the gate detail page
- **THEN** the push calls the gate push endpoint and renders cluster links, and the sandbox link carries `ruleset_id` and the query text
