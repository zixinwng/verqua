# web-console/rules-ia Specification

## Purpose

Defines the reorganized information architecture for the「干预与规则」console module, including pipeline overview drilldown, dedicated pipeline and ruleset detail pages, unified release and approval center, modal-only creation forms, and approved-version selectors in experiment creation.

## Requirements

### Requirement: Pipeline Overview as Default Rules Entry with Interactive Drilldown
The top navigation entry for「干预与规则」SHALL default to `/rules/pipeline`, ordered with sidebar items `管线总览`, `规则集管理`, `沙箱测试`, `发布与审批`, and `全局黑名单`. The overview SHALL show a global guardrail strip (default pipeline, active rulesets, global blocklist), clickable traffic-flow nodes (pipeline, stage, ruleset, rule) that drill down, and a pipeline directory table.

#### Scenario: Clicking top navigation opens pipeline overview with guardrail strip
- **WHEN** a user clicks「干预与规则」in the top navigation bar
- **THEN** the router navigates to `/rules/pipeline`, rendering the global guardrail strip (including global blocklist status linking to `/rules/blocklist`), traffic distribution flow, and pipeline directory table

#### Scenario: Clicking flow nodes drills down to detail views
- **WHEN** a user clicks a pipeline, ruleset, or rule node in the overview flow diagram
- **THEN** the console navigates to the corresponding `/rules/pipelines/:id` detail page, `/rules/rulesets/:id` detail page, or opens the rule/stage inspection detail

### Requirement: Dedicated Pipeline and Ruleset Detail Pages
The console SHALL provide dedicated detail pages `/rules/pipelines/:id` (tabbed for basic info and stage editor, bound rulesets and Hook hits, version and release history, plus a「去沙箱测试」button) and `/rules/rulesets/:id` (replacing nested drawers, showing rules filtered by Hook, diagnostics, and referencing pipelines).

#### Scenario: Open pipeline detail and jump to sandbox
- **WHEN** a user navigates to `/rules/pipelines/:id` and clicks「去沙箱测试」
- **THEN** the console navigates to `/rules/sandbox` with that pipeline profile preselected for preview

#### Scenario: Open ruleset detail without nested drawers
- **WHEN** a user clicks a ruleset in `/rules/rulesets`
- **THEN** the console navigates to `/rules/rulesets/:id` displaying Hook filter tabs, rules table, diagnostics trigger, and the list of pipelines binding that ruleset

### Requirement: Unified Release and Approval Center
`/rules/releases` SHALL consolidate pipeline and ruleset governance into two tabs (`管线发布` and `规则集发布`) showing pending approval counts and rendering only actions valid for each record's current status.

#### Scenario: Switch between pipeline and ruleset releases with contextual actions
- **WHEN** a user opens `/rules/releases` and views a `pending_approval` pipeline version or ruleset release
- **THEN** the record displays approve and reject actions, while a `draft` record displays submit-approval or request-gate actions rather than all lifecycle buttons at once

### Requirement: Universal Modal Standard for Creation Forms
All creation and lifecycle action forms under「干预与规则」(create pipeline, create ruleset, add rule, add blocklist entry, create release, submit approval, request gate, approve, reject, and rollback) SHALL render inside centered modal dialogs (`ElDialog`), eliminating inline creation forms and drawer-on-drawer nesting.

#### Scenario: Creating a pipeline or adding a rule opens a centered dialog
- **WHEN** a user clicks「新建管线」on `/rules/pipeline` or「新增规则」on `/rules/rulesets/:id`
- **THEN** a centered `ElDialog` opens for form submission, and creating a pipeline navigates to `/rules/pipelines/:id` on success

### Requirement: Experiment Creation Selectors for Approved Pipelines and Rulesets
`ExperimentsNewPage.vue` SHALL replace free-text inputs for variant `ruleset_version` and `pipeline.profile` / `pipeline.version` with dropdown selectors populated exclusively from eligible published (`published_experiment` or `active`) versions plus the system preset `default`.

#### Scenario: Experiment variant dropdown excludes draft versions
- **WHEN** a project has a `draft` pipeline version, a `published_experiment` pipeline version, and an `active` ruleset release
- **THEN** the experiment creation form allows selecting the `published_experiment` pipeline version, the system preset `default`, and the `active` ruleset release, and omits the `draft` versions
