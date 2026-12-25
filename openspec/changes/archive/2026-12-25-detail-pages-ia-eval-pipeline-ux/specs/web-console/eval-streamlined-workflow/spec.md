# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
