# web-console/eval-streamlined-workflow Specification

## Purpose

Streamline the Verqua offline evaluation console around a clear three-step creation flow, live Telemetry query sourcing, state-driven round operations, calibration-to-gate closure, and a grouped navigation hierarchy with human workbench badges.

## Requirements

### Requirement: Telemetry Query Set Dialog
`EvalQuerySetsPage` and `RoundCreateWizard` Step 1 SHALL expose a "generate from Telemetry" entry opening a project-scoped centered dialog with window selection, preset filters (top PV / zero result / low CTR), threshold and limit controls, optional cluster filter, a preview table showing metrics and provenance, and a save action that persists the Query Set.

#### Scenario: Preview shows metrics and provenance
- **WHEN** an operator previews a Telemetry query set for a window with known data
- **THEN** the dialog lists candidate queries with PV, zero-result rate, CTR, CVR, source and updated-at provenance, and enables saving

#### Scenario: Explicit no-data state without zero fill
- **WHEN** the preview response has `known: false` or no items
- **THEN** the dialog renders an explicit no-data message with no fabricated zero metric rows and disables saving

#### Scenario: Created query set is selected in the wizard
- **WHEN** an operator creates a query set from the dialog opened inside RoundCreateWizard
- **THEN** the dialog closes, the query set list refreshes, and the new Query Set becomes the selected Step 1 query source

#### Scenario: Dialog is project scoped and localized
- **WHEN** the dialog opens for the active project
- **THEN** all requests use the active project id and every label, preset, empty state and error resolves from i18n keys present in both zh-CN and en-US with matching placeholders and no hard-coded page copy

### Requirement: Three-Step Round Creation with Mode Guidance
`RoundCreateWizard` SHALL present three steps (queries & target, mode & LLM, review & submit) with pre-annotation enabled by default for non-human modes and mode cards explaining trade-offs. In connector mode, Step 1 SHALL echo the live active pipeline and ruleset versions and offer `single_target` (default) or `compare_baseline` target selection with live-active indicators.

#### Scenario: Three steps and merged review submit
- **WHEN** an operator opens the round creation wizard
- **THEN** the step indicator has 3 steps, the review step shows the configuration summary (source mode, env, `top_k`, eval mode, effective pipeline and ruleset) together with the pre-annotation switch and submit button, and no raw mode enum is shown as visible copy

#### Scenario: Mode cards explain trade-offs
- **WHEN** the operator reaches the mode step
- **THEN** all four mode cards (`llm_cascade`, `llm_panel`, `llm_human`, `human`) display localized participation, cost/time and best-fit scenario copy

#### Scenario: Connector comparison target selection
- **WHEN** the source mode is connector and the operator selects `compare_baseline` with an eligible ruleset version or pipeline profile/version
- **THEN** the selection is sent as `comparison_target` on round creation, displayed in the review step, and hidden/reset in manual source mode

#### Scenario: Connector single-target selection with live active echo
- **WHEN** the source mode is connector in Step 1 under the default `single_target` mode
- **THEN** the wizard echoes the live active pipeline and ruleset versions, sends `execution_target` when overridden without creating a hidden baseline round, and hides/resets target overrides in manual mode

#### Scenario: Context prefill preserved
- **WHEN** the wizard opens from cluster, query set, or experiment context
- **THEN** prefilled cluster queries, `query_set_id`, experiment name/queries and the active project remain prefilled

### Requirement: State-Driven Round Detail Actions
`EvalRoundDetailPage` SHALL derive a linear state stepper (`draft → LLM pre-annotation → human review/arbitration → completed`) and expose exactly one state-driven primary action button plus secondary actions inside a "More actions" menu, with localized next-step guidance and preserved action selectors.

#### Scenario: Draft round primary action starts pre-annotation or labeling
- **WHEN** a draft LLM-mode round is opened
- **THEN** the stepper highlights the draft stage, the primary button runs AI pre-annotation, and secondary actions are reachable from the More actions menu

#### Scenario: Pre-annotated round guides human review
- **WHEN** a round has LLM judgments and no human/arbitration judgments
- **THEN** the stepper advances to the human review stage, the primary button leads to human review tasks, and the hint explains the next step

#### Scenario: Completed round shows completion guidance
- **WHEN** the round status is `done`
- **THEN** the stepper marks completed, the primary action focuses on reviewing insights/low-score triage, and secondary actions remain available in the More actions menu

#### Scenario: Comparison baseline auto-selected
- **WHEN** a round carries comparison metadata with a baseline round id
- **THEN** the detail page displays the comparison target and automatically loads that baseline round in the Compare tab

### Requirement: Query Set Save and ID-Based Handoffs
The round detail Insights tab SHALL save selected or all low-score queries as a standard Query Set through the Eval API, SHALL link to experiment creation using `/experiments/new?query_set_id=<id>` without putting JSON in the URL, and SHALL push low-score queries to Cases by query ids with clickable cluster links.

#### Scenario: Save as Query Set enables experiment link
- **WHEN** an operator clicks save query set on a round with low-score queries
- **THEN** the console posts the selected/all low-score scope, shows the saved Query Set name/version/count, and renders an experiment link containing `query_set_id=<id>` and no `query_set=` JSON

#### Scenario: Experiment creation resolves query set id
- **WHEN** `/experiments/new?query_set_id=<id>` is opened for the active project
- **THEN** the page loads the Query Set by id from the platform API and prefills the experiment query set without reading JSON from the URL

#### Scenario: Push to Cases shows cluster links
- **WHEN** an operator pushes selected low-score queries to Cases
- **THEN** the request includes `query_ids`, and the result renders links to each returned cluster detail `/cases/clusters/<cluster_id>` plus the clusters list

### Requirement: Calibration Prompt Settings and Lock UI
`EvalCalibrationPage` SHALL link a failed calibration to Eval settings focused on prompt/guidelines, and SHALL let an operator lock a passing calibration prompt version after a centered confirmation dialog; `EvalSettingsPage` SHALL edit guidelines and prompt, show prompt version and lock status, and unlock with confirmation.

#### Scenario: Failed calibration navigates to prompt settings
- **WHEN** the latest calibration run failed
- **THEN** the calibration page renders an action linking to `/eval/settings` with calibration context and prompt focus parameters

#### Scenario: Passing calibration locks prompt version
- **WHEN** an operator confirms locking a passing calibration run
- **THEN** the console calls the lock endpoint, shows the locked prompt version and model, and disables stale runs whose prompt no longer matches the current config

#### Scenario: Settings saves prompt and unlocks with dialog
- **WHEN** an operator saves scoring guidelines and prompt text and confirms unlocking the existing lock in a centered dialog
- **THEN** the form sends the new config fields, displays the derived prompt version, and clears the locked prompt after unlock

### Requirement: Gate Drawer Closure Actions
`EvalGatesPage` detail drawer SHALL show release-approval and experiment-creation CTAs when the verdict is `pass`, and for `fail` SHALL make regressed queries open a baseline-vs-candidate SERP diff dialog and allow pushing to Cases or opening Rules Sandbox with entity context.

#### Scenario: Pass verdict shows next-step CTAs
- **WHEN** a completed gate has verdict `pass` with a ruleset version and query set context
- **THEN** the drawer renders a release approval link carrying the ruleset version context and an experiment link prefilled with `ruleset_version`, `query_set_id` and cluster context

#### Scenario: Regressed query opens SERP diff
- **WHEN** an operator clicks a regressed query on a failed gate
- **THEN** the drawer opens a centered comparison dialog showing baseline and candidate items with ranks/grades, or an explicit unavailable state when round data is missing

#### Scenario: Push regressed queries to Cases and Sandbox
- **WHEN** an operator pushes regressed queries to Cases or opens Rules Sandbox from the drawer
- **THEN** the push calls the gate push endpoint and renders cluster links, and the sandbox link carries `ruleset_id` and the query text

### Requirement: Eval Sidebar Grouping and Workbench Badge
The Eval sidebar SHALL be grouped into 执行 (Rounds and merged workbench entry), 门禁 (Gates), and a collapsible 基础配置 group (Query Sets, Calibration, Settings), with the merged workbench entry showing live pending task plus arbitration counts and workbench pages offering tabs between tasks and arbitration while preserving all existing routes and deep links.

#### Scenario: Grouped sidebar and collapsible foundations
- **WHEN** an operator opens an Eval route
- **THEN** the sidebar shows the 执行 and 门禁 groups, the 基础配置 group starts collapsed unless the active route is inside it, and expanding it reveals Query Sets, Calibration and Settings with localized labels

#### Scenario: Merged workbench entry badge and active state
- **WHEN** the workbench summary returns pending task and arbitration counts and the operator opens `/eval/tasks` or `/eval/arbitration`
- **THEN** the merged entry displays the total pending badge and is active on both routes, and the workbench tabs switch between tasks and arbitration while preserving `round_id`

#### Scenario: Existing routes and queries remain valid
- **WHEN** an operator opens `/eval/rounds`, `/eval/gates`, `/eval/query-sets`, `/eval/calibration`, `/eval/settings`, `/eval/tasks?round_id=x`, `/eval/arbitration?round_id=x` or `/eval/exam`
- **THEN** each route renders its existing page and the merged entry active matching uses aliases without duplicating routes

### Requirement: Eval Execution Snapshot and Matched Rules Persistence
`createRound` SHALL accept optional `execution_target` (connector mode only, mutually exclusive with `comparison_target`) for single-target replay without creating a hidden baseline round. Connector rounds SHALL persist `execution_snapshot`, `query_traces`, and `matched_rules_summary` in `eval_rounds.config` plus item-level `score`/`matched_rules` under `eval_items.attrs._eval_trace` without altering `productFingerprint`.

#### Scenario: Single-target execution creates one round and persists trace
- **WHEN** a connector round is created with `execution_target` pointing to a published pipeline or ruleset
- **THEN** exactly one round is created (no hidden baseline round), `GET /rounds/:id` returns `execution_snapshot` with `eval_mode: "single_target"`, `query_traces`, and `matched_rules_summary`, and item `fingerprint` matches the value computed without `_eval_trace`

#### Scenario: Default connector round records live active snapshot
- **WHEN** a connector round is created without `execution_target` or `comparison_target`
- **THEN** `execution_snapshot` records connector metadata, env, `top_k`, and the project's live active pipeline and ruleset metadata

#### Scenario: Legacy round degrades cleanly
- **WHEN** `GET /rounds/:id` fetches a legacy round lacking `execution_snapshot` or `_eval_trace`
- **THEN** the response includes `execution_snapshot: null` and renders without error

### Requirement: Eval Round Detail Execution Summary and Config/Hits Tab
`EvalRoundDetailPage` SHALL collapse `WorkflowGuide` by default, render a compact execution summary strip under `PageHeader` with pipeline/ruleset links and eval mode badge, synchronize `activeTab` with `?tab=`, and expose a `config` tab showing execution config, a filterable matched-rules summary table, query/item rule badges, and legacy fallback hints. Query drilldown SHALL also display item rule badges when present.

#### Scenario: Summary strip links to executed pipeline and ruleset
- **WHEN** an operator opens a round detail page with an `execution_snapshot`
- **THEN** the summary strip displays the source/env/`top_k`, eval mode badge, and clickable links to the executed pipeline and ruleset

#### Scenario: Config tab displays rule hits summary and supports legacy fallback
- **WHEN** an operator switches to `?tab=config`
- **THEN** rounds with traces display the matched rules summary table and query/item rule hits (filtering by clicked rule row), while legacy rounds display a friendly notice explaining traces were not recorded
