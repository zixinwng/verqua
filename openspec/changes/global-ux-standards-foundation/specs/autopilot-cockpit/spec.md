# Spec Delta

## MODIFIED Requirements

### Requirement: Decision Package Stream and Pipeline History Layout
The Autopilot page MUST render a patrol/mode bar, a primary "Needs Your Decision" card stream for active `awaiting_adoption`, `gate_passed` and `model_track_recommended` runs, and a collapsed pipeline history with a visual step tracker. The `run_id`-first raw table MUST NOT be primary; raw JSON/IDs stay secondary, and run detail opens in a wide centered dialog rather than a drawer.

#### Scenario: Mode bar and scan action
- **WHEN** the operator opens `/overview/autopilot`
- **THEN** the page displays the persisted mode, last patrol time and a scan-all action that calls patrol without opening a ruleset selector

#### Scenario: Decision cards lead the page
- **WHEN** active decision-package runs exist alongside completed history runs
- **THEN** decision cards appear in the primary hero stream with cluster context, triage conclusion, visual preview and state-driven CTAs, while history runs live in the collapsed pipeline section

#### Scenario: Legacy detail and actions remain accessible
- **WHEN** the operator opens a run detail from history
- **THEN** a centered wide dialog shows readable source/preview/error sections with raw JSON collapsed in a debug section and keeps resume/cancel/detail selectors working

### Requirement: Multi-Query Visual SERP Before/After Comparison
Autopilot preview snapshots and sandbox preview SHALL provide normalized SERP diff data for up to five representative queries (switchable), including before/after ranks, movement badges (`up`, `down`, `new`, `same`, `blocked`), score deltas, matched-rule provenance and conflict summaries. The UI MUST use a shared structured comparison component in Autopilot decision cards/detail dialog and Rules Sandbox, replacing key-value `beforeItems` summaries in the primary path.

#### Scenario: Representative queries are switchable
- **WHEN** a cluster has five representative queries and a decision package preview completes
- **THEN** the preview contains all five query diffs and the operator can switch among them to inspect before/after results

#### Scenario: Movement, score delta and blocked items render
- **WHEN** a rule moves an item up, demotes another, adds a new item and blocks another
- **THEN** the comparison renders `↑`, `↓`, `NEW` and `BLOCKED` badges with rank deltas, score deltas and the blocked item listed

#### Scenario: Matched rules and conflicts highlighted
- **WHEN** rules matched the query/item and conflict detection returns warnings or blocking entries
- **THEN** matched rule labels/provenance appear on affected items and the conflict summary is visible with rule references

#### Scenario: Legacy preview fallback
- **WHEN** a historical run only has the legacy single-query snapshot without normalized query diffs
- **THEN** the UI derives a single before/after comparison from the legacy data instead of showing a flat `beforeItems: 10 items` summary
