# Spec Delta

## MODIFIED Requirements

### Requirement: Pipeline Overview as Default Rules Entry with Interactive Drilldown
The top navigation entry for「干预与规则」SHALL default to `/rules/overview`, ordered with sidebar items `策略生效总览`, `规则集管理`, `沙箱测试`, `版本与发布`, `全局黑名单`, and `搜索管线`. Legacy `/rules/pipeline` SHALL redirect to `/rules/overview`. The overview SHALL show live baseline (default pipeline, active `Main`, blocklist count without `gb-*`), running experiments (reuse/diff badges), and a Hook breakdown dialog.

#### Scenario: Clicking top navigation opens pipeline overview with guardrail strip
- **WHEN** a user clicks「干预与规则」in the top navigation bar
- **THEN** the router navigates to `/rules/overview`, rendering the baseline guardrail strip (including global blocklist entry count linking to `/rules/blocklist`) and running experiment traffic allocation

#### Scenario: Clicking flow nodes drills down to detail views
- **WHEN** a user clicks a pipeline, ruleset, or rule row/link in the overview
- **THEN** the console opens the Hook breakdown modal or navigates to the corresponding `/rules/pipelines/:id` or `/rules/rulesets/:id` detail page

#### Scenario: Strategy overview answers the 3 core questions without version noise
- **WHEN** a user opens「干预与规则」
- **THEN** the app routes to `/rules/overview`, displays the baseline card and running experiment rows with pipeline reuse/diff badges, and never displays `blocklist_version` on the main screen

### Requirement: Unified Release and Approval Center
`/rules/releases` SHALL remain accessible (retaining `?ruleset_version=` deep links, release history, and rollback capabilities) and consolidate pipeline and ruleset governance into two tabs (`管线发布` and `规则集发布`) showing pending approval counts and rendering only actions valid for each record's current status. The page SHALL display a lightweight top banner guiding approvers to `/inbox?category=release` where all pending release approvals are aggregated.

#### Scenario: Switch between pipeline and ruleset releases with contextual actions
- **WHEN** a user opens `/rules/releases` and views a `pending_approval` pipeline version or ruleset release
- **THEN** the record displays approve and reject actions, while a `draft` record displays submit-approval or request-gate actions rather than all lifecycle buttons at once

#### Scenario: Releases page guides approvers to global approval inbox
- **WHEN** a user opens `/rules/releases`
- **THEN** a lightweight banner indicates that pending approvals are aggregated in `/inbox?category=release` with a direct link, while full release history and rollback remain available on the page
