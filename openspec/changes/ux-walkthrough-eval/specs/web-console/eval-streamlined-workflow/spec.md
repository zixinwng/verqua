# Spec Delta

## ADDED Requirements

### Requirement: Query Set Profile Summary Card
`RoundCreateWizard` step 1 SHALL replace the first-8-tag preview with a multi-dimensional query set profile card backed by `GET /projects/:id/query-sets/:querySetId/profile` and a local fallback. The card MUST show totals, PV coverage/share, strata, top categories, query types, representative samples per stratum and missing-field hints, plus a mode-aware duration/cost warning above 500 queries.

#### Scenario: Large query set shows profile and cost warning
- **WHEN** an operator selects a query set with more than 500 queries
- **THEN** the preview card shows totals, PV coverage/share, a strata bar with representative samples, top categories and query types, and a large-set warning with mode-specific estimated duration and cost

#### Scenario: Profile endpoint unavailable falls back
- **WHEN** the profile endpoint fails or returns an unexpected shape
- **THEN** the wizard computes an approximate profile from the loaded query set items and still renders the summary card and sample queries

### Requirement: Baseline and Independent Comparison Overrides
`RoundCreateWizard` step 2 SHALL label the baseline as the step-1 environment's active online configuration and offer independent ruleset and pipeline override selects defaulting to follow the current online version. Single overrides keep `ruleset`/`pipeline` targets; setting both sends a `combined` target with a combined-effect split-round hint. Round detail MUST render combined targets.

#### Scenario: Single-variable override
- **WHEN** the operator overrides only the ruleset version (or only the pipeline version)
- **THEN** round creation sends `comparison_target` with `type: "ruleset"` (or `type: "pipeline"`) and the review step shows that single target

#### Scenario: Joint override warns about combined effect
- **WHEN** the operator selects both a ruleset version and a pipeline version
- **THEN** the wizard shows the combined-effect hint recommending split rounds, and submitting sends `comparison_target.type = "combined"` with both selections

### Requirement: Role-Split Rating and Arbitration Navigation
The Eval sidebar SHALL split 标注台 and 仲裁台 into independent entries with independent pending badges. Arbitration capability MUST derive from tenant role plus effective project role, exposed as `can_arbitrate` on the workbench summary. Annotators MUST NOT see 仲裁台 and `/eval/arbitration` MUST be guarded; in-page workbench tabs MUST be removed.

#### Scenario: Admin sees separate items and badges
- **WHEN** an administrator opens an Eval route and the workbench summary returns pending task and arbitration counts
- **THEN** the sidebar shows separate 标注台 and 仲裁台 entries with their own badge counts and active states, and no in-page workbench tab switcher exists

#### Scenario: Annotator hidden and blocked
- **WHEN** an annotator (without project_admin role) opens `/eval/tasks` or navigates directly to `/eval/arbitration`
- **THEN** 标注台 remains visible (with exam entry), 仲裁台 is absent from navigation, and `/eval/arbitration` redirects to `/eval/tasks`

### Requirement: Gate Concept Guide and Preset Thresholds
`EvalGatesPage` SHALL show a persistent three-step concept guide with primary-path links to Releases and Autopilot. The create-gate dialog MUST group fields into 测什么/怎么测/放行红线, explain modes with cards and baseline auto-replay, and offer loose/standard/strict presets with the four decimal thresholds inside a collapsed custom advanced area. Existing `gate-form-*` selectors and payloads MUST remain.

#### Scenario: Guide is always visible
- **WHEN** an operator opens `/eval/gates`
- **THEN** the three concept steps and the primary-path links render without needing to expand an explainer

#### Scenario: Presets and advanced thresholds
- **WHEN** an operator opens the create-gate dialog
- **THEN** mode cards, the baseline auto-replay hint and loose/standard/strict presets are visible, custom thresholds live in a default-collapsed details area, choosing a preset updates the submitted thresholds, and all existing `gate-form-*` selectors submit the same payload shape

### Requirement: Tab-Aware Query Set Creation Actions
`EvalQuerySetsPage` header actions SHALL depend on the active tab: 查询集 shows primary sampling plus telemetry and manual actions; 项目查询库 shows a single primary import action. The library toolbar MUST NOT duplicate the import or unfiltered primary sampling action; a contextual sampling action MAY pass current filters into the wizard, and the wizard MUST apply those filters on open.

#### Scenario: No duplicate primary action on either tab
- **WHEN** the operator switches between 查询集 and 项目查询库
- **THEN** each tab's header exposes one primary action, the library tab offers no duplicate import or identical sampling trigger, and the contextual sampling action pre-fills the current library filters into the wizard preview spec

### Requirement: Eval Settings Sub-Tabs and QC Presets
`EvalSettingsPage` SHALL organize settings into four sub-tabs (评分体系与标签, AI 裁判与 Prompt, 标注质检与熔断, 标签复用设置) with short descriptions. The QC tab MUST offer 轻量/标准/严格 presets with plain-language hints; the reuse tab MUST explain fingerprint fields and QC ratio. Save MUST live in the header with an unsaved indicator; `focus=prompt` MUST activate the Prompt sub-tab and highlight the prompt section.

#### Scenario: Tabs and QC preset
- **WHEN** an operator opens `/eval/settings`, switches to 标注质检与熔断 and applies the 轻量 preset
- **THEN** the unsaved indicator appears, saving sends the light preset QC values, and the indicator clears after save

#### Scenario: Prompt deep link focuses tab
- **WHEN** an operator opens `/eval/settings?from=calibration&calibration_run_id=cal-1&focus=prompt`
- **THEN** the AI 裁判与 Prompt tab is active, the calibration context banner is visible and the prompt section is highlighted

## MODIFIED Requirements

### Requirement: Three-Step Round Creation with Mode Guidance
`RoundCreateWizard` SHALL present three steps (queries, comparison/mode, review-and-submit), keep pre-annotation on by default for non-human modes, and explain each mode card with participation, cost/time and scenario. Step 1 previews a selected query set profile; step 2 labels the baseline and offers independent ruleset/pipeline overrides (joint selection sends `combined` with a split-round hint).

#### Scenario: Three steps and merged review submit
- **WHEN** an operator opens the round creation wizard
- **THEN** the step indicator has 3 steps, the review step shows the configuration summary together with the baseline note, comparison target, pre-annotation switch and submit button, and no raw mode enum is shown as visible copy

#### Scenario: Mode cards explain trade-offs
- **WHEN** the operator reaches the mode step
- **THEN** all four mode cards (`llm_cascade`, `llm_panel`, `llm_human`, `human`) display localized participation, cost/time and best-fit scenario copy

#### Scenario: Connector comparison target selection
- **WHEN** the source mode is connector and the operator selects a ruleset version and/or pipeline profile/version
- **THEN** the selection is sent as `comparison_target` on round creation (single target or `combined`), displayed in the review step, and hidden/reset in manual source mode

#### Scenario: Context prefill preserved
- **WHEN** the wizard opens from cluster, query set, or experiment context
- **THEN** prefilled cluster queries, `query_set_id`, experiment name/queries and the active project remain prefilled

### Requirement: Eval Sidebar Grouping and Workbench Badge
The Eval sidebar SHALL be grouped into 执行 (Rounds, 标注台, 仲裁台), 门禁 (Gates), and a collapsible 基础配置 group (Query Sets, Calibration, Settings), preserving routes and deep links. 标注台 and 仲裁台 are independent entries with independent live badges; 仲裁台 is shown only to arbitration-capable roles and its route is guarded. In-page workbench tabs are removed.

#### Scenario: Grouped sidebar and collapsible foundations
- **WHEN** an operator opens an Eval route
- **THEN** the sidebar shows the 执行 and 门禁 groups, the 基础配置 group starts collapsed unless the active route is inside it, and expanding it reveals Query Sets, Calibration and Settings with localized labels

#### Scenario: Merged workbench entry badge and active state
- **WHEN** the workbench summary returns pending task and arbitration counts for an arbitration-capable user
- **THEN** 标注台 displays the pending task badge and is active on `/eval/tasks`, 仲裁台 displays the pending arbitration badge and is active on `/eval/arbitration`, and no in-page workbench tabs render

#### Scenario: Existing routes and queries remain valid
- **WHEN** an operator opens `/eval/rounds`, `/eval/gates`, `/eval/query-sets`, `/eval/calibration`, `/eval/settings`, `/eval/tasks?round_id=x`, `/eval/arbitration?round_id=x` or `/eval/exam`
- **THEN** each route renders its existing page and active matching preserves aliases without duplicating routes
