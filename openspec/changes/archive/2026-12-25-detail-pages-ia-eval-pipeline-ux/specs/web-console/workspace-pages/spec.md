# Spec Delta

## ADDED Requirements

### Requirement: Unified Multi-Tab Detail Page Skeleton
Complex entity detail pages across the console (`ExperimentsDetailPage`, `EvalRoundDetailPage`, `RulesRankingModelDetailPage`, `CasesClusterDetailPage`) SHALL follow a unified skeleton: `PageHeader` → compact single-line summary/status bar → top standard `ElTabs` synchronized with the URL `?tab=` query parameter.

#### Scenario: Multi-tab detail pages persist tab via query string
- **WHEN** a user selects a tab on any unified detail page and reloads the URL
- **THEN** the URL reflects `?tab=<key>` and the same tab remains active after reload

### Requirement: Ranking Model Detail Four-Tab Layout and Bindings View
`RulesRankingModelDetailPage` SHALL expose four `ElTabs` (`overview` default, `versions`, `jobs`, `bindings`) synced with `?tab=`. `overview` SHALL add a model configuration summary card; `bindings` SHALL render `bound_endpoints` (with health, latency, deploy and test actions) and `bound_pipelines` (with links to `/rules/pipelines/:id`) and empty-state CTAs.

#### Scenario: Bindings tab displays endpoints and linked pipelines
- **WHEN** `getModelDetail` returns bound endpoints and bound pipelines and the user opens `?tab=bindings`
- **THEN** both lists render with status badges, endpoint actions, and a clickable link to `/rules/pipelines/:profile_id`

### Requirement: Problem Cluster Detail Four-Tab Layout
`CasesClusterDetailPage` SHALL keep `PageHeader`, the window bar, and four KPI tiles above four `ElTabs` (`overview` default, `samples`, `routing`, `events`) synced with `?tab=`. Clicking the cases KPI tile SHALL activate `samples`, scroll to, and highlight the members section.

#### Scenario: Clicking cases KPI navigates to samples tab
- **WHEN** a user opens a cluster detail page on `overview` and clicks the cases count KPI tile
- **THEN** the active tab switches to `samples`, scrolls to the members section, and applies the highlight state

### Requirement: Eval Gate Detail Top Configuration Summary Card
`EvalGateDetailPage` SHALL render a compact two-row gate run configuration card between `PageHeader` and the KPI grid displaying trigger source (ruleset/pipeline version with link), baseline and candidate round links, query set name/id and environment, gate mode, and threshold preset tier (`relaxed`, `standard`, `strict`, or `custom`), while preserving the bottom `source_ref` and collapsed raw JSON disclosure.

#### Scenario: Gate detail surfaces run configuration above KPIs
- **WHEN** a user opens `/eval/gates/:id`
- **THEN** the gate run configuration card appears above the KPI grid with clickable round and release links and the derived threshold tier
