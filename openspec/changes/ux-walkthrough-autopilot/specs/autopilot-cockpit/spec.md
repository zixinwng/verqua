# Spec Delta

## MODIFIED Requirements

### Requirement: Decision Package Stream and Pipeline History Layout
The Autopilot page MUST group runs and AI rule suggestions into three count-badged tabs — Needs Your Decision (`待你拍板`), In Progress (`推进中`), Completed (`已完成`) — instead of a decision list plus collapsed history. Pending runs and pending suggestions MUST render as decision cards, in-flight runs as progress cards, and terminal runs plus resolved suggestions in Completed. Run detail MUST stay in a wide centered dialog.

#### Scenario: Mode bar and scan action
- **WHEN** the operator opens `/overview/autopilot`
- **THEN** the page displays the persisted mode badge, last patrol time and a scan-all action that calls patrol without opening a ruleset selector, while mode switching lives in the centered automation settings dialog

#### Scenario: Decision cards lead the page
- **WHEN** active decision-package runs and pending AI suggestions exist alongside in-flight and completed runs
- **THEN** decision cards and suggestion cards appear in the pending tab with cluster context, triage conclusion, visual preview and state-driven CTAs, while in-flight runs live in the in-progress tab and completed runs in the completed tab

#### Scenario: Legacy detail and actions remain accessible
- **WHEN** the operator opens a run detail from a pending, in-progress or completed card
- **THEN** a centered wide dialog shows readable source/preview/error sections with raw JSON collapsed in a debug section and keeps resume/cancel/detail selectors working

### Requirement: Adoption, Tune and Dismiss Actions
From `awaiting_adoption`, the API and UI SHALL support adopt with auto gate (`POST /api/rules/autopilot/runs/:id/adopt`), structured tune (`POST .../tune`) and dismiss with required reason (`POST .../dismiss`). Invalid transitions MUST return `409` and confirmations MUST use centered dialogs. Existing selectors and payloads MUST remain compatible.

#### Scenario: Adopt with auto gate
- **WHEN** the operator confirms adoption on an `awaiting_adoption` run
- **THEN** the API accepts the suggestion (optionally a subset of rule indexes) into the chosen/default ruleset, creates a release draft, requests the gate and moves the run to `waiting_gate`

#### Scenario: Tune validates and refreshes preview
- **WHEN** the operator edits rule priority/match/payload in the tune dialog and saves valid rules
- **THEN** the API validates each rule, persists the tuned suggestion, recomputes conflicts and preview snapshot, and returns the updated run

#### Scenario: Tune rejects invalid rules
- **WHEN** submitted tuned rules fail rule schema validation or introduce blocking conflicts
- **THEN** the API returns `422` or `409` with actionable details and leaves the original suggestion unchanged

#### Scenario: Dismiss requires a reason
- **WHEN** the operator dismisses a decision with a non-empty reason
- **THEN** the run moves to `dismissed`, the reason and decision are persisted in triage/decision records, and a missing reason is rejected with `422`

## ADDED Requirements

### Requirement: Autopilot State Tabs and Next-Step Guide
The Autopilot cockpit MUST show count-badged `待你拍板 (N)`, `推进中 (M)` and `已完成 (K)` tabs and default to pending. When pending has no runs or suggestions, it MUST render a next-step guide card with clickable gate/approval progress entries, links to `/experiments/list` and `/cases/items`, and a re-patrol button.

#### Scenario: State tabs with count badges
- **WHEN** an operator opens `/overview/autopilot` with pending, in-progress and completed runs or suggestions
- **THEN** the page shows the three tabs with matching counts, marks `待你拍板` active by default, and switches panels when tabs are clicked

#### Scenario: Empty pending tab shows next-step guide
- **WHEN** pending has zero runs and zero suggestions while one run is running the gate or waiting for approval
- **THEN** the pending tab renders the next-step guide with the in-progress count, clickable progress entries, the running experiments link, the Cases scan link, and a re-patrol button that calls patrol

### Requirement: Autopilot Action Feedback Continuity
After any decision action, the Autopilot page MUST NOT hide the acted-on record in collapsed history. It MUST show an immediate result banner with next-step links and keep the record visible in `推进中` or `已完成` with live progress. Adopting MUST show a `门禁验收中…` progress card; a polled `waiting_gate → gate_passed` transition MUST auto-return to pending with the card highlighted and a next-step callout.

#### Scenario: Adopt shows live gate progress instead of vanishing
- **WHEN** the operator confirms adoption and the API returns a `waiting_gate` run
- **THEN** the page activates `推进中`, shows an adoption result banner, and renders the run with a progressbar and `门禁验收中…`

#### Scenario: Gate pass automatically returns to pending with next step
- **WHEN** polling observes a run transition from `waiting_gate` to `gate_passed`
- **THEN** the page activates `待你拍板`, highlights the returned card, shows a `门禁已通过` banner, and renders a `下一步` callout pointing to submit approval or start experiment

#### Scenario: Submit approval leaves a result banner and progress record
- **WHEN** the operator confirms `提交审批上线`
- **THEN** the page activates `推进中`, shows a result banner linking to the release approvals page, and renders the run as `等待人工审批…` with its release-approval link

#### Scenario: Model brief leaves a Cases result banner and progress record
- **WHEN** the operator confirms `生成算法优化单`
- **THEN** the page activates `推进中`, shows a result banner linking to the linked Cases cluster, and renders the run with `算法优化单已同步` and the Cases brief/sample link

### Requirement: Autopilot Decision Action Hierarchy
Each decision card MUST expose one primary outcome-labeled action (`采纳并自动跑门禁`, `提交审批上线`, `发起线上 A/B 实验` when eligible, or `生成算法优化单`), one secondary `暂不采纳 / 驳回` action, and a `更多操作` menu. Every low-frequency menu action MUST include a short hint description and preserve its existing selector.

#### Scenario: Primary, secondary and more actions converge
- **WHEN** an operator views an `awaiting_adoption`, `gate_passed` or `model_track_recommended` decision card
- **THEN** the card shows one primary outcome button, one secondary dismiss/reject button, and a `更多操作` menu containing tune, temporary rule, sandbox and raw-log entries (as applicable) with hint text

### Requirement: Autopilot Header and Automation Settings
The Autopilot header MUST expose one primary action `一键全局巡检` and keep manual single-run creation as a secondary action. Automation mode selection MUST live in a centered `自动化设置` `ElDialog` (not a drawer or first-screen mode cards) and persist via `PATCH /api/rules/autopilot/settings`.

#### Scenario: Single primary patrol action
- **WHEN** an operator opens `/overview/autopilot`
- **THEN** the header shows `一键全局巡检` as the only primary button, a secondary `启动单条运行` button, and an `自动化设置` opener, with no three mode cards on the first screen

#### Scenario: Automation settings open in a centered dialog
- **WHEN** the operator opens `自动化设置` and selects another mode
- **THEN** a centered `ElDialog` lists the three modes with hints and selection state, sends `PATCH` with the selected mode, and no drawer is rendered
