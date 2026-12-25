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

### Requirement: Optional Overlay Selection on Workbench Baseline and Candidate
The Query Workbench API (`apps/api/src/workbench.ts`) and `OverviewWorkbenchPage.vue` SHALL extend Round 2's `baseline` and `candidate` selection contract backward-compatibly with optional `overlay_ruleset_id`, `overlay_ruleset_version`, and `overlay_ruleset_mode` while preserving `bare: true` comparisons.

#### Scenario: Candidate side compares Main plus Overlay against baseline Main
- **WHEN** a workbench diagnosis request specifies `baseline: { ruleset_version: "rp-demo-main-v2" }` and `candidate: { ruleset_version: "rp-demo-main-v2", overlay_ruleset_version: "rp-demo-ov-v1" }`
- **THEN** both sides execute with the requested composition and `SerpDiffPanel` displays clear combined column labels

### Requirement: Workbench Summary Bar Omits Prominent Blocklist Version
`OverviewWorkbenchPage.vue` SHALL retain the blocklist hit/clear `StatusBadge` in the engine header while removing the prominent `workbench-blocklist-version` entry from the summary bar.

#### Scenario: Summary bar shows effective query and matched rules toggle without gb-* KPI
- **WHEN** the workbench renders a completed diagnosis
- **THEN** the summary bar shows the effective query and matched-rules toggle without displaying `gb-*` as a prominent field

### Requirement: Stable SERP Diff Hover and Click-to-Pin Rule Details
In `SerpDiffPanel`, hovering a product row SHALL only apply cross-column item and rule-chip highlighting without changing layout height. The item rule-detail panel (`data-test="serp-item-rule-detail"`) SHALL render solely for a clicked/pinned item directly below `.serp-diff-panel__grid`, with a close button, Escape dismissal, and a click-to-pin hint.

#### Scenario: Hovering a row highlights without shifting the grid
- **WHEN** a user hovers any before, after, or blocked product row with no item pinned
- **THEN** matching `item_id` rows across columns and matching rule chips receive highlight classes, and `serp-item-rule-detail` is NOT rendered

#### Scenario: Clicking a row pins rule details below the grid
- **WHEN** a user clicks a product row or presses Enter on it
- **THEN** `serp-item-rule-detail` renders directly below `.serp-diff-panel__grid` showing that item's matched rules and ranks

#### Scenario: Dismissing the pinned detail panel
- **WHEN** the user clicks the same row again, clicks the detail panel close button, or presses Escape
- **THEN** the pinned item resets and `serp-item-rule-detail` disappears
