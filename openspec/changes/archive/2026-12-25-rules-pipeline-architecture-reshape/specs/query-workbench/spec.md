## ADDED Requirements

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
