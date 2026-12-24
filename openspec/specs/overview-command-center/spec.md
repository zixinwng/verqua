# overview-command-center Specification

## Purpose

Turn the Overview page into a project-scoped search-quality command center that surfaces live online search health, a clickable governance-loop funnel, running experiment health and a role-aware Action Inbox, backed by provenance-aware telemetry and cross-module aggregation APIs.

## Requirements

### Requirement: Telemetry Search-Health Summary
The telemetry data plane SHALL expose a project-scoped window summary over the shared `MetricsReader` contract and `GET /api/telemetry/metrics/overview` returning current and previous-period PV, CTR, CVR, zero-result rate and P95 latency with deltas, `known` flags, `source(s)` and `updated_at`. Missing metrics MUST return `known: false` without fabricated zero values, and missing latency samples MUST report `latency_known: false` with null latency.

#### Scenario: Known window returns metrics, deltas and provenance
- **WHEN** a project has daily rollups and latency samples for the current and previous 7-day UTC windows
- **THEN** the summary returns numeric PV, CTR, CVR, zero-result rate and P95 latency for both windows, computed absolute/relative deltas, source list and the latest `updated_at`

#### Scenario: Telemetry absent returns unknown, not zero-filled
- **WHEN** a project has no telemetry rollup rows in the window
- **THEN** the summary returns `known: false`, `metrics_known: false` and null metric fields rather than zero values

#### Scenario: Latency samples absent while traffic metrics exist
- **WHEN** rollups exist for the window but no telemetry events carry `latency_ms`
- **THEN** traffic metrics are known and `p95_latency_ms` is null with `latency_known: false`

#### Scenario: Optional latency ingestion
- **WHEN** a telemetry event includes a non-negative `latency_ms`
- **THEN** ingest persists it and the event validation rejects negative or non-numeric latency values

### Requirement: Overview Command-Center Aggregation API
`GET /api/overview?project_id=&scope=&days=` SHALL return a unified project-scoped payload with telemetry health, latest offline eval NDCG/gate summary, governance-loop funnel counts, running-experiment cards (traffic %, core lift, guardrail light), role-aware Action Inbox items and `degraded_sections`. Module-disabled tenants MUST receive empty/disabled sections instead of errors, and change-request inbox data MUST only be returned to owner/admin roles.

#### Scenario: Full payload aggregates enabled modules
- **WHEN** an owner requests `/api/overview` for an active project with eval, cases, rules and experiments enabled
- **THEN** the response includes health, offline eval, loop funnel, active experiments, inbox items and provenance metadata for that project

#### Scenario: Non-admin never receives change requests
- **WHEN** an editor requests `/api/overview`
- **THEN** the pending change-request inbox item count is omitted and no change-request data is exposed

#### Scenario: Disabled module degrades gracefully
- **WHEN** the tenant disables the `experiments` module
- **THEN** the overview response marks experiments unavailable/empty and still returns the remaining enabled sections

#### Scenario: Single section failure is isolated
- **WHEN** one module aggregation throws while other modules respond
- **THEN** the API returns the remaining sections and lists the failed section in `degraded_sections`

### Requirement: Overview Search-Health Strip and Onboarding
The Overview page MUST render a top health strip with 7-day PV, CTR, CVR, zero-result rate, P95 latency (with period-over-period deltas and directional status colors) alongside the latest offline eval NDCG. When telemetry is unavailable (`known: false`) the page MUST show an explicit onboarding/integration guide and MUST NOT render fake zero metrics; provenance (`source`, `updated_at`) and appropriate project scoping MUST be visible.

#### Scenario: Health strip shows metrics and deltas
- **WHEN** the overview API returns known telemetry metrics and an offline NDCG of 0.842
- **THEN** the strip renders PV, CTR, CVR, zero-result rate, P95 latency with delta indicators and the NDCG tile

#### Scenario: Telemetry unknown shows integration guide
- **WHEN** the overview API returns `known: false` for telemetry health
- **THEN** the page shows a telemetry integration/onboarding guide with an admin link to `/admin/telemetry` only for admin roles, and no zero-valued metric cards are rendered

#### Scenario: Left/right health text carries provenance
- **WHEN** known metrics are displayed
- **THEN** the strip displays the metric window, source label and updated timestamp

### Requirement: Overview Asymmetric Command-Center Layout
The Overview page MUST remove the redundant right-side Enabled Modules and Quick Links cards and use an asymmetric 65/35 layout: left side with a hero next-action decision card, a clickable five-stage governance-loop funnel and a running-experiments strip; right side with a role-aware Action Inbox. Loading, empty and error states MUST be explicit and no uniform equal-weight tile wall of internal counters may remain the first view.

#### Scenario: Duplicate sidebar cards are removed
- **WHEN** the Overview page renders
- **THEN** no Enabled Modules or Quick Links cards are present and the left/right content uses the 65/35 hierarchy

#### Scenario: Empty and error states
- **WHEN** there are no running experiments or the overview request fails
- **THEN** the experiments strip shows an explicit empty state and request failure shows a retryable error state

### Requirement: Governance Loop Funnel and Drilldown
The Overview page SHALL render a five-stage clickable governance funnel: pending Badcase clusters, attributed pending handling split into rule/model tracks, gate/approval in progress, online experiments, and closed in the last 7 days with recovered PV. Each stage MUST link to a filtered drilldown route and display its count with PV context where available.

#### Scenario: Funnel stages drill down
- **WHEN** the operator clicks the pending-governance stage
- **THEN** navigation goes to `/cases/clusters?queue=pending_attribution`; clicking attributed pending goes to `/cases/clusters?status=attributed`, gate/approval goes to `/rules/releases`, running experiments goes to `/experiments/list`, and closed goes to the closed/verified cluster filter

#### Scenario: Attributed stage splits tracks
- **WHEN** attributed clusters include `synonym` and `ranking` root causes
- **THEN** the attributed stage displays separate rule-track and model/engineering-track counts

#### Scenario: Closed stage shows recovered PV
- **WHEN** clusters were verified or closed within the last 7 days
- **THEN** the closed stage shows the count and summed recovered PV for those clusters

### Requirement: Active Experiments Strip
The Overview page SHALL show only `running` experiments for the active project with readable experiment name, configured traffic percentage, core metric lift summary and a guardrail status light (healthy/warning/critical) linking to the experiment detail.

#### Scenario: Running experiment card shows health
- **WHEN** a running experiment has relative CTR lift and an open critical guardrail alert
- **THEN** its strip card shows the name, traffic percentage, lift value and critical guardrail indicator

#### Scenario: Only running experiments appear
- **WHEN** the project also has draft and concluded experiments
- **THEN** only the running experiment is rendered in the active experiments strip

### Requirement: Role-Aware Action Inbox
The Overview Action Inbox SHALL aggregate pending ruleset/pipeline release approvals, admin-only pending change requests, Autopilot decision packages/pending suggestions, critical experiment guardrail alerts, pending eval arbitration and manual review counts, each with a count, priority treatment and context-carrying action link. Zero-count entries MUST remain visible in an idle state and disabled modules MUST not render dead links.

#### Scenario: Approval counts and links
- **WHEN** there are pending ruleset/pipeline releases and pending change requests
- **THEN** the inbox shows the combined total with links to `/rules/releases` and (admin only) `/admin/approvals`

#### Scenario: Alert item carries experiment context
- **WHEN** an open critical guardrail alert references a specific experiment
- **THEN** its inbox action links to that experiment detail (or `/experiments/guardrails` when no single experiment is available)

#### Scenario: Role filtering
- **WHEN** an editor views the inbox
- **THEN** admin-only change-request items and links are hidden

### Requirement: Internationalized Next-Action Recommender
`recommendNextAction` MUST return translation keys and params (no hardcoded Chinese copy) rendered through vue-i18n in zh-CN and en-US, and MUST prioritize: experiment guardrail alerts > pending release/change approvals > Autopilot pending adoption > high-PV unattributed cluster > eval arbitration > routine eval. All Autopilot/suggestion routes MUST unify to `/overview/autopilot` and all other routes MUST be deterministic.

#### Scenario: Strict priority order
- **WHEN** alerts, approvals, Autopilot decisions, unattributed clusters and eval arbitration are all non-zero
- **THEN** alerts win; removing alerts selects approvals; then Autopilot decisions; then high-PV unattributed clusters; then eval arbitration; and finally the routine-eval fallback when all counts are zero

#### Scenario: Suggestion routes unified
- **WHEN** the recommended action is Autopilot pending adoption
- **THEN** its CTA target is `/overview/autopilot` (optionally with `cluster_id` context), never `/rules/sandbox`

#### Scenario: Copy is localized without hardcoding
- **WHEN** the next action is rendered under `zh-CN` and `en-US`
- **THEN** title, description, CTA and count interpolation come from locale dictionaries and the utility file contains no hardcoded Chinese text
