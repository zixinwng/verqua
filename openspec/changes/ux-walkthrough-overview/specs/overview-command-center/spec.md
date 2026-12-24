# Spec Delta

## MODIFIED Requirements

### Requirement: Overview Command-Center Aggregation API
`GET /api/overview?project_id=&scope=&days=` SHALL return the existing payload plus `health.guardrail_alerts` (open alerts for running experiments mapped to health metrics) and inbox `priority_code`/`priority_rank`. `scope=all` aggregates tenant projects with `project_id: null`; disabled modules return empty sections and non-admins never receive change-request data.

#### Scenario: Full payload aggregates enabled modules
- **WHEN** an owner requests `/api/overview` for an active project with eval, cases, rules and experiments enabled
- **THEN** the response includes health, offline eval, loop funnel, active experiments, inbox items and provenance metadata for that project

#### Scenario: Full payload adds correlation and priority metadata
- **WHEN** a running experiment has open guardrail alerts and the project has pending releases and clusters
- **THEN** `health.guardrail_alerts` lists alerts with experiment identity and mapped metric, and inbox items carry `priority_code` (`P0`..`P3`) and `priority_rank`

#### Scenario: Organization-wide scope succeeds
- **WHEN** an owner requests `/api/overview?scope=all&days=7`
- **THEN** the response returns `scope: "all"`, `project_id: null`, and aggregated health, running experiments, alerts and inbox data across tenant projects

#### Scenario: Non-admin never receives change requests
- **WHEN** an editor requests `/api/overview`
- **THEN** the pending change-request count and link are omitted and no change-request data is exposed

#### Scenario: Disabled module degrades gracefully
- **WHEN** the tenant disables the `experiments` module
- **THEN** the overview response marks experiments empty, `health.guardrail_alerts` is empty, and remaining enabled sections still return

#### Scenario: Disabled experiments module has no alert correlation
- **WHEN** the tenant disables the `experiments` module while eval, cases and rules remain enabled
- **THEN** `active_experiments` and `health.guardrail_alerts` are empty arrays and no experiment inbox rows are returned

#### Scenario: Single section failure is isolated
- **WHEN** one module aggregation throws while other modules respond
- **THEN** the API returns the remaining sections and lists the failed section in `degraded_sections`

### Requirement: Overview Search-Health Strip and Onboarding
The Overview page MUST render a top health strip using `TimeRangeFilter` with backend-supported presets 7/14/30/90 days (default 7) and refresh all metrics, window labels and comparison labels on change. Every health delta MUST be labelled `较前 N 天（环比）` with a tooltip showing the previous UTC window range and baseline. Unknown telemetry MUST show onboarding without fake zeros.

#### Scenario: Health strip shows comparison-attributed metrics
- **WHEN** the overview API returns known telemetry, previous-window values and NDCG 0.842
- **THEN** PV, CTR, CVR, zero-result rate and P95 latency render with deltas suffixed by `较前 7 天（环比）`, hover tooltips show the previous range and baseline, and the NDCG tile renders with its snapshot window

#### Scenario: Health strip shows metrics and deltas
- **WHEN** the overview API returns known telemetry metrics and an offline NDCG of 0.842
- **THEN** the strip renders PV, CTR, CVR, zero-result rate and P95 latency with delta indicators and the NDCG tile

#### Scenario: Changing the time window refreshes everything
- **WHEN** the operator selects 14 days in the health card segmented control
- **THEN** the request uses `days=14` and the health window, metric window labels, comparison caption, hints and tooltips update to the 14-day comparison

#### Scenario: Telemetry unknown shows integration guide
- **WHEN** the overview API returns `known: false` for telemetry health
- **THEN** the page shows a telemetry integration/onboarding guide with an admin link to `/admin/telemetry` only for admin roles, and no zero-valued metric cards are rendered

#### Scenario: Left/right health text carries provenance
- **WHEN** known metrics are displayed
- **THEN** the strip displays the metric window, source label and updated timestamp

### Requirement: Overview Asymmetric Command-Center Layout
The Overview page MUST replace the legacy 65/35 left/right columns and separate Action Inbox with one top-down linear flow: health strip, single merged action center, governance funnel, then running experiments. Removed Enabled Modules and Quick Links cards MUST NOT return, and loading/error/empty states MUST remain explicit.

#### Scenario: Single top-down reading flow
- **WHEN** the Overview page renders
- **THEN** no `.overview__grid`, `.overview__inbox`, Enabled Modules or Quick Links cards exist, and document order is health strip, action center (`ai-action-inbox`), funnel (`overview-loop-funnel`), then experiments

#### Scenario: Duplicate sidebar cards are removed
- **WHEN** the Overview page renders
- **THEN** no Enabled Modules or Quick Links cards are present and the page uses the single linear command-center flow instead of left/right columns

#### Scenario: Empty and error states
- **WHEN** there are no running experiments or the overview request fails
- **THEN** the experiments section shows an explicit empty state and request failure shows a retryable error state

### Requirement: Governance Loop Funnel and Drilldown
The Overview page SHALL render a five-stage clickable funnel with concrete labels and action expectations: `待归因问题簇`, `待定方案` (rule/model tracks), `待验收与审批` (gate/approval split), `线上实验中`, and `近 N 日已闭环` with recovered PV. Adjacent stages MUST have direction arrows and pending stages with `count > 0` MUST be marked as bottlenecks.

#### Scenario: Funnel stages drill down
- **WHEN** the operator clicks the pending-governance stage
- **THEN** navigation goes to `/cases/clusters?queue=pending_attribution`; clicking attributed pending goes to `/cases/clusters?status=attributed`, gate/approval goes to `/rules/releases`, running experiments goes to `/experiments/list`, and closed goes to the closed/verified cluster filter

#### Scenario: Concrete stage labels and action hints
- **WHEN** the funnel renders with attributed rule-track 3/model-track 1 and gate 1/approval 0
- **THEN** stages show the concrete labels, breakdowns `规则轨 3 / 模型轨 1` and `门禁中 1 / 待审批 0`, action expectations such as `点击确认根因`, and the closed stage shows `近 7 日已闭环` with `挽回 PV 900`

#### Scenario: Attributed stage splits tracks
- **WHEN** attributed clusters include `synonym` and `ranking` root causes
- **THEN** the attributed stage displays separate rule-track and model/engineering-track counts

#### Scenario: Closed stage shows recovered PV
- **WHEN** clusters were verified or closed within the last 7 days
- **THEN** the closed stage shows the count and summed recovered PV for those clusters

#### Scenario: Arrows and bottleneck highlights
- **WHEN** pending_governance, attributed_pending and gate_or_approval have counts greater than 0
- **THEN** four `→` arrows connect the five stages, the three pending stages carry bottleneck classes/attributes and badges, and experiments_running/closed_recent are not marked as bottlenecks

### Requirement: Active Experiments Strip
The Overview page SHALL show only `running` experiments with readable name, `覆盖大盘流量 X%` coverage, core lift versus control with significance marking (for example `CTR +12.0% · 显著`), guardrail status and open-alert count, linking to the experiment detail.

#### Scenario: Running experiment card shows coverage and significant lift
- **WHEN** a running experiment has 25% traffic, relative CTR lift +12% and an open guardrail warning
- **THEN** its card shows `覆盖大盘流量 25%`, `CTR +12.0% · 显著`, guardrail status and alert count, and links to `/experiments/:id`

#### Scenario: Running experiment card shows health
- **WHEN** a running experiment has relative CTR lift and an open critical guardrail alert
- **THEN** its strip card shows the name, traffic coverage, lift value and critical guardrail indicator

#### Scenario: Non-significant lift omits significance marker
- **WHEN** a running experiment has a negative CVR lift that is not statistically significant
- **THEN** its card shows `CVR -2.1%` without the significance marker

#### Scenario: Only running experiments appear
- **WHEN** the project also has draft and concluded experiments
- **THEN** only the running experiment is rendered in the active experiments strip

### Requirement: Role-Aware Action Inbox
The Overview page SHALL merge the next-action hero and role-aware inbox into one action center. A Top-1 hero card MUST carry a `P0 线上紧急` / `P1 需审批` / `P2 AI 待拍板` / `P3 待归因或仲裁` badge; remaining non-zero items MUST sort by priority without duplicating Top-1; zero-count items MUST be hidden with `其他事项已清空` shown when empty; admin-only change requests stay hidden from non-admins.

#### Scenario: Top-1 hero does not duplicate in the list
- **WHEN** pending approvals have count 3 and attributed clusters count 4 while alerts and eval arbitration are zero
- **THEN** the hero shows the approvals action with `P1 需审批`, `inbox-pending-approvals` appears once, remaining rows are only non-zero items sorted by priority, and zero-count items are not rendered

#### Scenario: Approval counts and links
- **WHEN** there are pending ruleset/pipeline releases and pending change requests
- **THEN** the action center shows the combined total with links to `/rules/releases` and (admin only) `/admin/approvals`

#### Scenario: P0 alert tops the action center
- **WHEN** alerts count 2, approvals 3, Autopilot 2, attributions 4, manual review 1
- **THEN** the hero shows the alert action with `P0 线上紧急` and links to the affected experiment, and remaining rows sort as pending approvals (`P1`), Autopilot (`P2`), attributions (`P3`), manual review (`P3`)

#### Scenario: Alert item carries experiment context
- **WHEN** an open critical guardrail alert references a specific experiment
- **THEN** its action item links to that experiment detail (or `/experiments/guardrails` when no single experiment is available)

#### Scenario: Role filtering
- **WHEN** an editor views the action center
- **THEN** admin-only change-request items and links are hidden

#### Scenario: Cleared remaining list
- **WHEN** only one non-zero inbox item exists
- **THEN** it is rendered in the hero and the action list shows `其他事项已清空` instead of idle zero-count rows

### Requirement: Internationalized Next-Action Recommender
`recommendNextAction` MUST return translation keys/params without hardcoded copy and prioritize alerts > pending approvals > Autopilot > high-PV unattributed clusters > eval arbitration > routine eval. It SHALL return `priorityCode` (`P0` alerts, `P1` approvals, `P2` Autopilot, `P3` attribution/arbitration, `null` clear), and `actionPriorityMeta` MUST map inbox keys to codes and deterministic ranks.

#### Scenario: Strict priority order
- **WHEN** alerts, approvals, Autopilot decisions, unattributed clusters and eval arbitration are all non-zero
- **THEN** alerts win; removing alerts selects approvals; then Autopilot decisions; then high-PV unattributed clusters; then eval arbitration; and finally the routine-eval fallback when all counts are zero

#### Scenario: Strict priority order with priority codes
- **WHEN** each pending source is evaluated in priority order
- **THEN** alerts return `priorityCode: "P0"`, approvals `"P1"`, Autopilot `"P2"`, attributions and eval arbitration `"P3"`, and the all-zero clear state returns `priorityCode: null`

#### Scenario: Suggestion routes unified
- **WHEN** the recommended action is Autopilot pending adoption
- **THEN** its CTA target is `/overview/autopilot` (optionally with `cluster_id` context), never `/rules/sandbox`

#### Scenario: Copy is localized without hardcoding
- **WHEN** the next action is rendered under `zh-CN` and `en-US`
- **THEN** title, description, CTA and count interpolation come from locale dictionaries and the utility file contains no hardcoded Chinese text

## ADDED Requirements

### Requirement: Overview Health-Experiment Correlation
When running experiments exist, the Overview health card SHALL show a clickable summary strip `当前有 N 个线上实验运行中（合计覆盖 X% 流量）` scrolling to the experiments section. Metric tiles matching open running-experiment alerts MUST show `受 N 个实验告警影响` badges linking to the affected experiment.

#### Scenario: Health summary strip scrolls to experiments
- **WHEN** two running experiments cover 25% and 30% of traffic
- **THEN** the health strip shows `当前有 2 个线上实验运行中（合计覆盖 55% 流量）` and clicking it calls smooth `scrollIntoView` on the experiments section

#### Scenario: Guardrail alerts badge matching health tiles
- **WHEN** open alerts map to zero-result rate for two experiments, CTR for one experiment and P95 latency for one experiment
- **THEN** the zero-result tile badge shows `受 2 个实验告警影响` linking to the first affected experiment, the CTR and P95 tiles show `受 1 个实验告警影响` linking to the affected experiment, and metric tiles without matching alerts show no badge
