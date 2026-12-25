## MODIFIED Requirements

### Requirement: Pipeline Overview as Default Rules Entry with Interactive Drilldown
The top navigation entry for「干预与规则」SHALL default to `/rules/overview`, ordered with sidebar items `策略生效总览`, `规则集管理`, `沙箱测试`, `发布与审批`, `全局黑名单`, and `搜索管线`. Legacy `/rules/pipeline` SHALL redirect to `/rules/overview`. The overview SHALL show live baseline (default pipeline, active `Main`, blocklist count without `gb-*`), running experiments (reuse/diff badges), and a Hook breakdown dialog.

#### Scenario: Clicking top navigation opens pipeline overview with guardrail strip
- **WHEN** a user clicks「干预与规则」in the top navigation bar
- **THEN** the router navigates to `/rules/overview`, rendering the baseline guardrail strip (including global blocklist entry count linking to `/rules/blocklist`) and running experiment traffic allocation

#### Scenario: Clicking flow nodes drills down to detail views
- **WHEN** a user clicks a pipeline, ruleset, or rule row/link in the overview
- **THEN** the console opens the Hook breakdown modal or navigates to the corresponding `/rules/pipelines/:id` or `/rules/rulesets/:id` detail page

#### Scenario: Strategy overview answers the 3 core questions without version noise
- **WHEN** a user opens「干预与规则」
- **THEN** the app routes to `/rules/overview`, displays the baseline card and running experiment rows with pipeline reuse/diff badges, and never displays `blocklist_version` on the main screen

### Requirement: Dedicated Pipeline and Ruleset Detail Pages
`/rules/pipelines` SHALL host the 4 built-in templates and pipeline directory with clone and set-default actions; `/rules/pipelines/:id` SHALL remove the ruleset binding tab and retain stage/Hook orchestration and version history. `/rules/rulesets` SHALL pin `Main` above tabbed `Overlay` lists (`active`/`absorbed`/`archived`); `/rules/rulesets/:id` SHALL provide patch-op editing, absorb/archive actions, and merge-batch history with revert/split dialogs.

#### Scenario: Open pipeline detail and jump to sandbox
- **WHEN** a user navigates to `/rules/pipelines/:id` and clicks「去沙箱测试」
- **THEN** the console navigates to `/rules/sandbox` with that pipeline profile preselected for preview

#### Scenario: Open ruleset detail without nested drawers
- **WHEN** a user clicks a ruleset in `/rules/rulesets`
- **THEN** the console navigates to `/rules/rulesets/:id` displaying Hook filter tabs, rules table, diagnostics trigger, and Git-style lifecycle controls without nested drawers

#### Scenario: Ruleset management pins Main above filtered Overlay tabs
- **WHEN** a user opens `/rules/rulesets`
- **THEN** the unique `Main` ruleset appears pinned at the top and overlays are filterable by `进行中`, `已吸收`, and `已归档`

### Requirement: Experiment Creation Selectors for Approved Pipelines and Rulesets
Aligned with Round 2 (`R2-05`), variant strategy selectors MUST live inside `ExperimentCreateDialog.vue` (preserving `/experiments/new → /experiments/list?create=1` redirection). Each variant SHALL default to 「复用线上管线」 (revealing pipeline profile/version dropdowns only when toggled to override) and allow selecting either a `Main` release or `Main active + Overlay` (`overlay_ruleset_version`).

#### Scenario: Experiment variant dropdown excludes draft versions
- **WHEN** a project has a `draft` pipeline version, a `published_experiment` pipeline version, and an `active` ruleset release
- **THEN** the experiment creation form allows selecting the `published_experiment` pipeline version, the system preset `default`, and the `active` ruleset release, and omits the `draft` versions

#### Scenario: Variant defaults to reusing the live pipeline
- **WHEN** a user opens the Create Experiment dialog at Step 2
- **THEN** each variant defaults to 「复用线上管线」 and offers approved `Main` and `Overlay` versions without exposing `absorbed` or `archived` overlays

## ADDED Requirements

### Requirement: De-Versioned Blocklist Console Page
`RulesBlocklistPage.vue` SHALL replace the primary `blocklist_version` KPI tile with active entry totals (org/project breakdown) and latest update timestamp plus an instant-effect hint and audit log link. Any ETag sync fingerprint (`blocklist_version`) MUST be tucked inside a default-collapsed disclosure.

#### Scenario: Blocklist page shows counts and timestamp instead of a version KPI
- **WHEN** a user opens `/rules/blocklist`
- **THEN** no `blocklist-version` `MetricTile` appears in the KPI strip and the ETag fingerprint is hidden inside a collapsed `<details>` block
