# cases-governance Specification

## Purpose

Make the Badcase governance loop trustworthy and actionable from discovery to closure: accurate server-side filtering and queue visibility, telemetry-driven anomaly discovery and batch disposition, human confirmation/override of AI attribution, root-cause-driven disposition routing into rule, model or engineering tracks, and evidence-backed fix verification and closure.

## Requirements

### Requirement: Server-Side Case Filtering and Pagination
`GET /v1/cases/cases` MUST support server-side filtering by existing `project_id`, `status`, `cluster_id` and `query_hash` plus new `search`, `signal_type` and `severity` parameters, and MUST return `{ items, total, limit, offset }` where `total` is the exact full filtered count. `search` matches query, title or id case-insensitively. Invalid filter values MUST return 422 `invalid_params`.

#### Scenario: Filters apply across all pages with exact total
- **WHEN** a project has 25 cases and 12 match `severity=high` and `signal_type=low_ctr`, and the client requests `limit=5&offset=5`
- **THEN** the response contains the next 5 matching cases and `total` equals 12 rather than the page size

#### Scenario: Search matches across query, title and id
- **WHEN** the client searches with `search=耳机`
- **THEN** cases whose query or title contains the keyword (case-insensitively) or whose id contains it are returned regardless of which server page they belong to

#### Scenario: Invalid filter is rejected
- **WHEN** the client passes an unknown severity or signal type
- **THEN** the API responds 422 with error `invalid_params`

### Requirement: Server-Side Cluster Filtering, Queue Counts and Pagination
`GET /v1/cases/clusters` MUST support `project_id`, `queue`, `status`, `attention`, `sort`, paging, `search`, `signal`/`signal_bucket`/`signal_type`, `root_cause`/`root_cause_category` and `severity`, returning `{ items, total, limit, offset, queue_counts }`. `total` MUST be the exact filtered count and `queue_counts` MUST report real-time counts for `all`, `pending_attribution`, `merge_suggestion`, `handoff_sent` and `to_verify` under project and non-queue filters.

#### Scenario: Cluster filters and total are server-side
- **WHEN** a project has 30 clusters and the client requests `signal_bucket=zero_result&root_cause_category=synonym&severity=high&limit=10`
- **THEN** the API applies all filters in the query and `total` reflects all matching clusters across pages

#### Scenario: Queue counts cover all five tabs
- **WHEN** a project has clusters in pending attribution, merge suggestion, handoff sent, fixing/verified and unrelated states
- **THEN** `queue_counts` reports the real-time count for each of the five queues, and switching `queue` returns matching items with the same non-queue filter context

#### Scenario: Search matches cluster title, id and representative queries
- **WHEN** the client passes `search=降噪`
- **THEN** clusters whose title, id or member query contains the keyword are returned

### Requirement: Cases Workspace Server Filtering and Queue Badge UI
`/cases/items` and `/cases/clusters` SHALL send search, signal, severity and root-cause filters to the backend and use the server `total` for pagination instead of filtering the current page or estimating totals. The five cluster queue tabs MUST display real-time counts returned by the server.

#### Scenario: Filters trigger server requests and accurate pagination
- **WHEN** the operator changes search, signal, severity or root cause filters on either page
- **THEN** the page requests the API with those parameters, displays only returned rows, and pagination uses the server total across all filtered pages

#### Scenario: Queue tabs show live counts
- **WHEN** the clusters page loads and returns `queue_counts`
- **THEN** each of the five queue tabs shows its corresponding count badge and updates after merge/ignore/status actions

### Requirement: Merge Suggestion Generation and Decisions
Cases MUST generate pending AI merge suggestions for semantically close open clusters with a pair of cluster summaries, similarity, reason code or legacy reason, target cluster and representative queries. Project-scoped endpoints MUST list pending suggestion cards, confirm a merge and record the decision, and ignore a suggestion. Decided suggestions MUST leave the `merge_suggestion` queue and counts, while legacy `ai_merge_suggestion` history payloads MUST stay readable.

#### Scenario: Organize generates a pending pair suggestion
- **WHEN** two open clusters in a project have highly similar centroids and organization or suggestion refresh runs
- **THEN** a pending merge suggestion with both cluster ids, similarity, reason code and representative queries is persisted without duplicating an existing pending pair

#### Scenario: Confirm merges the pair and clears the queue entry
- **WHEN** the operator confirms a pending suggestion for clusters A and B
- **THEN** the clusters are merged, a decision event is recorded, the suggestion no longer appears in the pending list and the `merge_suggestion` count decreases

#### Scenario: Ignore dismisses without merging
- **WHEN** the operator ignores a pending suggestion
- **THEN** the suggestion is marked dismissed, both clusters remain unchanged and the suggestion leaves the queue

### Requirement: Paired Merge Suggestion Cards UI
In the `merge_suggestion` queue, `/cases/clusters` SHALL render paired cards showing cluster A and cluster B summaries, affected PV and case counts, representative queries, similarity and reason, with centered `ElDialog` confirmations for one-click merge and ignore. Confirming or ignoring MUST refresh the queue, counts and suggestions list.

#### Scenario: Operator confirms a paired merge suggestion
- **WHEN** the operator clicks confirm on a merge suggestion card and confirms the centered dialog
- **THEN** the pair is merged via the backend, the cards and queue counts refresh, and the merged target cluster remains accessible

#### Scenario: Operator ignores a paired merge suggestion
- **WHEN** the operator clicks ignore on a merge suggestion card and confirms the centered dialog
- **THEN** the suggestion is dismissed through the backend, both clusters remain, and the card disappears after refresh

### Requirement: Telemetry Query Rewrite Metric
Telemetry query metrics MUST support rewrite rate: `QueryMetricsBucket` MAY include `rewrite_count` and `rewrite_rate`, and embedded rollups MUST persist rewrite counts for search events whose `props.rewritten` is true or `props.rewrite_count` is positive. Metrics reads MUST still return `known: false` with no buckets for unknown queries and MUST NOT fabricate rewrite values.

#### Scenario: Rewritten searches contribute rewrite count
- **WHEN** ten search events for one query are ingested, three of them with `props.rewritten=true`
- **THEN** the daily bucket reports `rewrite_count=3` and `rewrite_rate=0.3` alongside PV and other counters

#### Scenario: Unknown query remains explicitly unknown
- **WHEN** metrics are queried for a query hash with no telemetry rows
- **THEN** the item is returned with `known: false`, an empty bucket list and no fabricated rewrite rate

### Requirement: Telemetry Anomaly Badcase Scan
`POST /v1/cases/scan/telemetry` MUST scan a project's window (1–90 days, default 7) through the shared `MetricsReader` using configurable zero-result rate, low CTR ratio relative to the project baseline, high rewrite rate and minimum PV thresholds. It MUST be project-isolated and return 422 for invalid parameters.

#### Scenario: Scan detects above-threshold anomalies and ingests cases
- **WHEN** a project has known queries with zero-result rate above the configured threshold, CTR below the configured share of baseline CTR or rewrite rate above threshold with enough PV
- **THEN** the response lists matching candidates with metrics and anomaly flags, and non-dry-run ingestion creates `online_signal` cases carrying telemetry scan metadata and source provenance

#### Scenario: Invalid scan parameters are rejected
- **WHEN** the request passes a window outside 1–90 days or a threshold outside its valid range
- **THEN** the API responds 422 `invalid_params` without reading metrics or writing data

### Requirement: Telemetry Scan Safety and Idempotency
A Telemetry scan MUST skip `known: false` metrics explicitly, deduplicate repeated scans by scan key, support `dry_run`, and ingest candidates as `online_signal` Badcases with structured snapshot metadata and source provenance. Skipped unknown or duplicate queries MUST be reported in counters and MUST NOT increase affected PV or fabricate zero values.

#### Scenario: Unknown metrics are reported, not zero-filled
- **WHEN** the MetricsReader returns `known: false` items or unavailable metrics during a scan
- **THEN** those queries are counted as skipped/unknown and no Badcase or zero-valued metrics are created for them

#### Scenario: Repeating the same scan does not double ingest
- **WHEN** the identical scan parameters and window are submitted twice
- **THEN** the second run reports previously scanned queries as skipped duplicates and does not add affected PV again

#### Scenario: Dry run previews without writing
- **WHEN** the scan is requested with `dry_run=true`
- **THEN** candidates and counts are returned and no cases, history events or clusters are written

### Requirement: Telemetry Scan UI
`/cases/overview` and `/cases/items` SHALL provide a Telemetry anomaly scan action that configures window, thresholds and minimum PV, previews candidates with dry-run, shows known/unknown metric counts, renders explicit no-data states without zero-fill, and confirms ingestion with a result summary that refreshes the list or overview.

#### Scenario: Operator previews then imports anomalies
- **WHEN** the operator opens the scan dialog, adjusts thresholds, previews candidates and confirms import
- **THEN** the dialog shows candidate metrics and counts, calls the scan endpoint with the configured parameters, and refreshes the page after ingest

#### Scenario: No telemetry data is explicit
- **WHEN** the scan response reports zero known queries
- **THEN** the dialog shows an explicit no-data message and does not display fabricated zero rates or trigger ingestion

### Requirement: Batch Case Assignment and Closure
`POST /v1/cases/cases/batch/assign-cluster` and `POST /v1/cases/cases/batch/close` MUST operate atomically on 1–500 selected cases of one project. Assign-cluster MUST move cases into an existing same-project cluster and recompute affected cluster aggregates; close MUST mark cases closed with optional ignore marker and reason. Both MUST record per-case history with the actor and reject unknown ids or cross-project selections.

#### Scenario: Batch assign moves selected cases and recomputes clusters
- **WHEN** selected cases from two clusters are assigned to a target cluster in the same project
- **THEN** all selected cases point to the target cluster, source and target aggregates are recomputed, and history notes the batch assignment

#### Scenario: Batch close or ignore closes selected cases
- **WHEN** selected cases are closed with `mode=ignore` and a reason
- **THEN** those cases have status `closed`, carry the ignore metadata marker, and each receives a history transition event with actor and reason

#### Scenario: Cross-project batch selection is rejected
- **WHEN** any selected case id is missing or belongs to another project
- **THEN** the API rejects the whole batch without partial updates

### Requirement: Batch Create Evaluation from Cases
`POST /v1/cases/cases/batch/eval` MUST create an evaluation round for selected same-project cases through an injected eval bridge, passing deduplicated queries with available cluster/category and PV metadata. It MUST return the created round id and query count, record a per-case history event, and respect the `eval` module switch with a deterministic error when unavailable.

#### Scenario: Selected cases create an eval round
- **WHEN** the operator selects cases and confirms batch evaluation
- **THEN** a new manual round is created in the same project with the selected queries, the response returns the round id, and the UI can open the round

#### Scenario: Eval module disabled blocks batch eval
- **WHEN** the tenant has the `eval` module disabled
- **THEN** the batch eval request fails with a deterministic module-disabled error and no round is created

### Requirement: Cases Batch Selection UI
`/cases/items` SHALL support row multi-selection and batch action dialogs for assign cluster, close/ignore and create evaluation. Dialogs MUST be centered `ElDialog` confirmations showing selected counts and outcomes, refresh the list after success, and keep existing row-click detail and `data-test` behaviors.

#### Scenario: Selecting rows enables and runs batch actions
- **WHEN** the operator selects multiple rows and confirms an action in the corresponding dialog
- **THEN** the page calls the batch endpoint with all selected case ids, shows the result message and refreshes the server-filtered list

### Requirement: Human Attribution Confirmation and Override
`POST /v1/cases/clusters/:id/attribution/confirm` MUST let a human confirm or override `root_cause_category`, `severity`, `root_cause_summary`, `recommendation` and `assignee_id`. It MUST keep existing AI attribution rows intact, insert a `proposed_by=human` confirmed attribution with before/after evidence and changed fields, log a history event, move `open` to `attributed`, persist human severity with `severity_source=human`, and reject missing category or invalid values with 422.

#### Scenario: Confirming AI attribution records human confirmation
- **WHEN** a cluster with an AI attribution is confirmed without field changes
- **THEN** the cluster keeps its category/summary, a new human confirmed attribution and history event are recorded, and the AI attribution row remains unchanged

#### Scenario: Overriding root cause and owner is auditable
- **WHEN** the operator changes a `ranking` cluster to `data`, raises severity and assigns an owner
- **THEN** the cluster stores the new values with `severity_source=human`, the human attribution evidence contains the AI snapshot and changed fields, and the timeline exposes the change

#### Scenario: Cluster without attribution cannot be confirmed
- **WHEN** confirmation is requested for an open cluster with no root cause and no category supplied
- **THEN** the API responds 422 `invalid_params`

### Requirement: Cluster Detail Attribution HITL Controls
`/cases/clusters/:id` SHALL display AI attribution alongside human confirmation state, expose centered dialogs to confirm or override root cause category, severity, diagnosis summary, recommendation and owner, and render readable timeline summaries for human confirmation/override while keeping raw JSON collapsible. Existing attribution run and `data-test` selectors MUST remain available.

#### Scenario: Operator edits attribution in a centered dialog
- **WHEN** the operator opens the override dialog, changes category, severity, summary and owner and submits
- **THEN** the page calls the confirm API, updates the displayed attribution, refreshes the timeline and handles errors inline

### Requirement: Root-Cause Disposition Routing
`GET /v1/cases/clusters/:id/routing` MUST map the effective `root_cause_category` to a disposition track: `synonym`/`tokenization` → rules, `ranking`/`recall` → model optimization, `data`/`frontend`/`other` → data/engineering, and `null` → pending attribution. It MUST return track-specific structured actions, briefs and existing tickets for the cluster.

#### Scenario: Synonym cluster routes to the rules track
- **WHEN** the cluster root cause is `synonym` or `tokenization`
- **THEN** the routing response returns track `rules` with sandbox and Autopilot paths carrying the cluster id

#### Scenario: Ranking or recall cluster routes to model optimization
- **WHEN** the cluster root cause is `ranking` or `recall`
- **THEN** the routing response returns track `model` with a brief containing problem pattern, representative queries, positive/negative samples, feature/score evidence and expected PV, plus optional temporary-mitigation links

#### Scenario: Data or frontend cluster routes to data/engineering
- **WHEN** the cluster root cause is `data`, `frontend` or `other`
- **THEN** the routing response returns track `data_engineering` with abnormal items, SERP snapshots, repro queries and affected PV

#### Scenario: Unattributed cluster stays pending
- **WHEN** the cluster has no root cause category
- **THEN** the routing response returns track `pending` and indicates attribution must be confirmed before routing

### Requirement: Model and Data Task Tickets, QuerySet and Exports
Cases MUST persist structured model optimization and data/engineering tickets (`case_action_tickets`) with kind, title, status, assignee, external reference and frozen brief snapshot. Ticket creation MUST support optional QuerySet persistence into project query sets, publish a `cases.routing.ticket_created` event carrying `projectId` for outbound webhooks, and expose JSONL/CSV sample exports and Markdown brief exports; tickets MUST be listable, updatable and project-isolated.

#### Scenario: Creating a model optimization ticket with QuerySet and webhook
- **WHEN** the operator creates a model optimization ticket for a ranking cluster with a configured assignee and QuerySet persistence
- **THEN** a `case_action_tickets` row with the frozen brief is stored, a project QuerySet containing the cluster queries is created, a `cases.routing.ticket_created` event with project id is published, and the response reports the ticket, QuerySet id and webhook scheduling outcome

#### Scenario: Sample and brief exports are downloadable
- **WHEN** the operator exports samples as JSONL or CSV, or exports the brief as Markdown
- **THEN** the response returns filename, format and content with query/sample rows or the structured brief respectively

#### Scenario: Ticket lifecycle updates are isolated
- **WHEN** a ticket status, assignee or external reference is updated
- **THEN** the ticket and cluster timeline record the change, and another tenant or project cannot read or update the ticket

### Requirement: Root-Cause Routing Console
`/cases/clusters/:id` SHALL render a root-cause-driven disposition routing panel that switches the primary track summary and actions according to the confirmed root cause. Confirmations MUST use centered `ElDialog`s, and existing `cluster-handoff`, `cluster-handoff-sandbox-link` and `cluster-handoff-autopilot-link` selectors MUST remain present.

#### Scenario: Rules track shows rule actions
- **WHEN** the operator opens details of a synonym or tokenization cluster
- **THEN** the panel emphasizes Autopilot, Sandbox and handoff actions and keeps the handoff result and deep links with `cluster_id`

#### Scenario: Model track shows brief and task actions
- **WHEN** the operator opens details of a ranking or recall cluster
- **THEN** the panel renders the structured brief preview with samples and feature evidence, and offers sample export, QuerySet save, ticket creation with assignee, and optional temporary mitigation rule

#### Scenario: Data track shows abnormal evidence and ticket actions
- **WHEN** the operator opens details of a data, frontend or other cluster
- **THEN** the panel renders abnormal items, SERP snapshots and repro queries, and offers ticket creation, Markdown export and retest

#### Scenario: Existing handoff flow remains reachable
- **WHEN** the operator triggers handoff from a cluster detail
- **THEN** the handoff API is called, the result is shown, and the sandbox/Autopilot deep links remain available with `cluster_id` prefilled

### Requirement: Fix Verification API
`GET /v1/cases/clusters/:id/verification` MUST return linked ruleset/experiment IDs (with optional resolved labels), stored affected PV, and a 7-day daily trend of PV, zero-result rate and CTR from `MetricsReader` with explicit per-day `known`/source and no zero-fill. `POST /v1/cases/clusters/:id/verification/serp` MUST sample the latest SERP for a representative query via the injected diagnoser and persist it as a snapshot history event.

#### Scenario: Verification summarizes linked fixes and 7-day trend
- **WHEN** a fixing cluster has member query hashes with telemetry rows for some days
- **THEN** the response returns linked ruleset/experiment ids, aggregated known metrics, and a daily trend where days with data have values and missing days are marked `known: false` with null values and provenance

#### Scenario: Missing telemetry is explicit
- **WHEN** no metrics reader is configured or no telemetry rows exist for member queries
- **THEN** verification returns `known: false`, null metric values, empty sources and no fabricated zeros

#### Scenario: SERP sample is fetched and persisted
- **WHEN** the operator requests a SERP sample for a cluster in fixing state
- **THEN** the injected diagnoser returns the representative query snapshot, the response contains structured snapshot items with timestamp/connector/ruleset metadata, and the snapshot is recorded in cluster history

### Requirement: Fix Closure Confirmation API
`POST /v1/cases/clusters/:id/confirm-closure` MUST close a cluster in `fixing`, `to_verify` or `verified` state and record the current verification snapshot summary, optional note and actor in cluster history. Invalid states MUST be rejected with a deterministic error, and confirmation MUST be project-isolated and idempotent for an already closed cluster.

#### Scenario: Confirm closure records verification evidence
- **WHEN** the operator confirms closure with a note for a fixing or verified cluster
- **THEN** the cluster status becomes `closed` and its history records a closure event containing the verification snapshot, note and actor

#### Scenario: Confirming closure from a pending cluster is rejected
- **WHEN** closure is requested for an `open` or `attributed` cluster
- **THEN** the API responds 409/422 without changing the cluster status

### Requirement: Fix Verification Console
`/cases/clusters/:id` SHALL render the verification panel for `fixing`, `to_verify` and `verified` clusters with linked ruleset/experiment links, a 7-day trend with known/source badges, explicit no-metrics copy, structured latest SERP sample rows with a refresh action, and a centered confirm-closure dialog that reloads the cluster and timeline; `closed` clusters remain readable without the closure action.

#### Scenario: Verification panel shows linked versions, trend and SERP sample
- **WHEN** the operator opens a fixing cluster detail
- **THEN** the panel fetches verification and SERP sample, shows linked ruleset/experiment links, trend rows or known-false notice, structured SERP items and a confirm-closure button

#### Scenario: Confirm closure closes from the dialog
- **WHEN** the operator enters an optional note and confirms closure in the centered dialog
- **THEN** the page calls the confirm-closure endpoint, refreshes the cluster and timeline, and displays the closed status

### Requirement: Cases Governance Localization and Compatibility
All new Cases governance UI strings, statuses, track names, ticket states and event summaries MUST be defined through Web i18n locale keys in both zh-CN and en-US dictionaries with matching keys and placeholders, with no hardcoded Chinese in pages. New APIs MUST stay behind authentication, the `cases` module switch and project isolation; business events MUST carry `projectId`; existing routes, parameters, `data-test` selectors and behaviors relied on by tests MUST remain compatible.

#### Scenario: Every new label resolves in both locales
- **WHEN** the new Cases governance pages render with zh-CN or en-US locale
- **THEN** every new static label, track, status and timeline summary resolves from the locale dictionary and no raw i18n key or Chinese literal from page source is shown

#### Scenario: Project isolation and module switch are enforced
- **WHEN** a request uses another tenant/project cluster id or the tenant disables `cases`
- **THEN** the API returns not-found/cross-project or `403 module_disabled` consistently and no cross-project mutation occurs

### Requirement: Cluster signal bucket and source vocabulary for policy/zero-result events
`packages/cases` and the web client MUST accept `policy_risk` as a cluster signal bucket and `gateway_zero_result` as a case source alongside existing values, exposing them in filters, overview type distribution and zh-CN/en-US labels.

#### Scenario: Policy-risk cluster appears in overview and filters
- **WHEN** clusters include `signal_bucket=policy_risk` and cases include `source=gateway_zero_result`
- **THEN** `GET /api/cases/overview` reports the policy_risk bucket, `GET /api/cases/clusters?signal_bucket=policy_risk` returns matching clusters, and both locale dictionaries render readable labels.
