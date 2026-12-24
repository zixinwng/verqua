# autopilot-cockpit Specification

## Purpose

Reconceive Autopilot as a human-on-the-loop search-optimization cockpit: patrol active clusters under a persisted mode, present decision-package cards with visual SERP Before/After evidence, complete adoption-to-approval/experiment handoffs, and guard against rule-only fixes when the root cause requires model or engineering work.

## Requirements

### Requirement: Autopilot Mode and Patrol Settings
The rules module SHALL persist per-project Autopilot settings (`mode` in `suggest | semi_auto | guarded_auto`, `last_patrol_at`, `last_patrol_summary`) exposed via `GET/PATCH /api/rules/autopilot/settings`. Settings MUST be project-scoped, reject cross-project access, and report `llm_available`. Mode changes MUST NOT auto-approve releases or start production traffic.

#### Scenario: Read defaults and update mode
- **WHEN** an operator requests settings for a project with no saved row
- **THEN** the API returns `mode: "suggest"` and `last_patrol_at: null`; patching `mode: "semi_auto"` persists and returns the updated setting

#### Scenario: Invalid mode rejected
- **WHEN** a PATCH supplies a mode outside `suggest | semi_auto | guarded_auto`
- **THEN** the API rejects the request with a validation error and leaves stored settings unchanged

### Requirement: Scan All Active Clusters Patrol
`POST /api/rules/autopilot/patrol` SHALL scan active clusters for the project without requiring a user-selected ruleset, resolve the project default/main ruleset automatically (idempotently), deduplicate against existing active decisions, and persist `last_patrol_at` plus a summary (`scanned`, `created`, `skipped_existing`, `skipped_needs_attribution`, `by_track`). Clusters without attribution MUST be reported as `needs_attribution` rather than receiving blind rule proposals.

#### Scenario: Patrol creates rule-track proposals in Suggest mode
- **WHEN** a project in `suggest` mode patrols an attributed `synonym` cluster with no active decision
- **THEN** the API creates a run that generates rules and previews top representative queries, stops at `awaiting_adoption`, updates `last_patrol_at`, and returns `created >= 1` with rule-track counts

#### Scenario: Patrol auto-gates in Semi-Auto mode
- **WHEN** a project in `semi_auto` mode patrols a rule-track cluster
- **THEN** the run auto-adopts the suggestion into the default ruleset, creates a release draft and requests the offline gate, stopping at `waiting_gate` (then `gate_passed`/`gate_failed` on gate completion)

#### Scenario: Guarded Auto still requires human approval
- **WHEN** a project in `guarded_auto` mode patrols a low-risk rule-track cluster whose gate passes
- **THEN** the release is moved to `pending_approval` for human decision and the run is not auto-approved and no production traffic or experiment is started automatically

#### Scenario: Patrol is idempotent for existing decisions
- **WHEN** patrol runs again while a cluster already has an active decision or in-flight run
- **THEN** that cluster is counted in `skipped_existing` and no duplicate run is created

#### Scenario: Cross-project patrol input rejected
- **WHEN** the request supplies cluster ids belonging to another project
- **THEN** the API returns `400 cross_project_operation_forbidden`

### Requirement: Decision Package Stream and Pipeline History Layout
The Autopilot page MUST render a patrol/mode bar (three modes, last patrol time, Scan All Active Clusters action without forced ruleset selection), a primary "Needs Your Decision" card stream for active `awaiting_adoption`, `gate_passed` and `model_track_recommended` runs, and a collapsed/secondary pipeline history with a visual step tracker (`诊断 → 生成规则 → 沙箱回放 → 离线门禁 → 审批 → 线上实验`). The `run_id`-first raw log table MUST NOT be the primary view; raw JSON and IDs MUST stay in secondary detail.

#### Scenario: Mode bar and scan action
- **WHEN** the operator opens `/overview/autopilot`
- **THEN** the page displays the persisted mode, last patrol time and a scan-all action that calls patrol without opening a ruleset selector

#### Scenario: Decision cards lead the page
- **WHEN** active decision-package runs exist alongside completed history runs
- **THEN** decision cards appear in the primary hero stream with cluster context, triage conclusion, visual preview and state-driven CTAs, while history runs live in the collapsed pipeline section

#### Scenario: Legacy detail and actions remain accessible
- **WHEN** the operator opens a run detail from history
- **THEN** the drawer shows readable source/preview/error cards with raw JSON collapsed in a debug section and keeps resume/cancel/detail selectors working

### Requirement: Multi-Query Visual SERP Before/After Comparison
Autopilot preview snapshots and sandbox preview SHALL provide normalized SERP diff data for up to five representative queries (switchable), including before/after ranks, movement badges (`up`, `down`, `new`, `same`, `blocked`), score deltas, matched-rule provenance and conflict summaries. The UI MUST use a shared structured comparison component in Autopilot decision cards/drawer and Rules Sandbox, replacing key-value `beforeItems` summaries in the primary path.

#### Scenario: Representative queries are switchable
- **WHEN** a cluster has five representative queries and a decision package preview completes
- **THEN** the preview contains all five query diffs and the operator can switch among them to inspect before/after results

#### Scenario: Movement, score delta and blocked items render
- **WHEN** a rule moves an item up, demotes another, adds a new item and blocks another
- **THEN** the comparison renders `↑`, `↓`, `NEW` and `BLOCKED` badges with rank deltas, score deltas and the blocked item listed

#### Scenario: Matched rules and conflicts highlighted
- **WHEN** rules matched the query/item and conflict detection returns warnings or blocking entries
- **THEN** matched rule labels/provenance appear on affected items and the conflict summary is visible with rule references

#### Scenario: Legacy preview fallback
- **WHEN** a historical run only has the legacy single-query snapshot without normalized query diffs
- **THEN** the UI derives a single before/after comparison from the legacy data instead of showing a flat `beforeItems: 10 items` summary

### Requirement: Adoption, Tune and Dismiss Actions
From `awaiting_adoption`, the API and UI SHALL support state-driven actions: adopt and auto-request the offline gate (`POST /api/rules/autopilot/runs/:id/adopt`), tune suggested rules with structured validation and preview recomputation (`POST /api/rules/autopilot/runs/:id/tune`), and dismiss with a required reason (`POST /api/rules/autopilot/runs/:id/dismiss`). Invalid transitions MUST return `409` and confirmations MUST use centered Element Plus dialogs.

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

### Requirement: Gate-Passed Run State and Approval Submission
When an Autopilot-linked gate passes, the run MUST transition to `gate_passed` and record `gate_run_id`; gate failure remains `gate_failed`. `POST /api/rules/autopilot/runs/:id/submit-approval` SHALL idempotently ensure the release approval request and return the release/approval link.

#### Scenario: Gate pass produces a decision card
- **WHEN** `eval.gate.completed` with `verdict: "pass"` arrives for a waiting Autopilot run
- **THEN** the run becomes `gate_passed`, records `gate_run_id`, and appears in the decision stream with approval/experiment actions

#### Scenario: Gate failure marks failed
- **WHEN** `eval.gate.completed` with `verdict: "fail"` arrives for a waiting Autopilot run
- **THEN** the run becomes `gate_failed` and records the failed gate step

#### Scenario: Submit approval is idempotent
- **WHEN** the operator clicks submit approval twice for the same `gate_passed` run
- **THEN** the endpoint returns the same pending release/approval context without error or duplicate approval rows

### Requirement: Experiment Handoff Prefill and Eligibility
The `gate_passed` decision package SHALL expose an experiment handoff prefilled with `ruleset_version`, `cluster_id`, `query_set_id`, pipeline profile/version and Autopilot run id. Experiment creation MUST remain blocked until the release is approved (`published_experiment` or `active`), with an explicit blocked reason and approval link otherwise.

#### Scenario: Experiment prefill carries context
- **WHEN** the release is eligible and the operator clicks "Create A/B experiment"
- **THEN** `/experiments/new` opens prefilled with the release `ruleset_version` on the treatment variant, cluster context, query set loaded by `query_set_id`, pipeline profile/version, and the autopilot run id, and creating the experiment links it back to the run

#### Scenario: Experiment blocked before approval
- **WHEN** the release is still `pending_approval` or `pending_gate`
- **THEN** the experiment CTA reports that approval is required, links to `/rules/releases`, and does not submit an inadmissible experiment

### Requirement: Root-Cause Track Classification and Guard
When a linked cluster's `root_cause_category` is `ranking` or `recall` (model track) or `data` or `frontend` (engineering track), the linked run MUST be `model_track_recommended`, state that rules are temporary mitigation only, recommend model/engineering work, and offer brief generation or temporary fallback rules. Rule-track categories proceed on the rules track.

#### Scenario: Ranking or recall cluster guarded
- **WHEN** patrol or manual start links a `ranking` or `recall` cluster
- **THEN** the run is created as `model_track_recommended` with a model-track triage, the card shows the temporary-mitigation warning, and no rules are generated until the operator chooses the temporary-rule option

#### Scenario: Data or frontend cluster guarded
- **WHEN** the linked cluster root cause is `data` or `frontend`
- **THEN** the triage track is engineering and the brief is framed as a data/engineering investigation

#### Scenario: Rule-track categories proceed
- **WHEN** the linked cluster root cause is `synonym`, `tokenization` or `other`
- **THEN** the triage track is rules and the run proceeds to suggestion generation/preview

### Requirement: Temporary Fallback Rule Option
From a model/engineering-track decision package, the system SHALL allow generating temporary fallback rules only, flagged as temporary, preview them and move the run to `awaiting_adoption`; triage track, temporary flag, decision and brief MUST persist in run detail.

#### Scenario: Temporary fallback rule option
- **WHEN** the operator chooses "generate temporary fallback rules" on a model/engineering-track run
- **THEN** the system generates deterministic fallback rules flagged temporary, previews them and moves the run to `awaiting_adoption` with the temporary flag visible in detail

### Requirement: Optimization Brief Generation and Cases Sync
Generating a brief MUST produce a structured brief (track, root cause, summary, evidence, affected PV, representative queries, recommended actions, source `llm | heuristic`) and publish a `rules.autopilot.triage_brief_created` event carrying `projectId`. The Cases module MUST consume the event idempotently and append a readable brief entry to the linked cluster timeline; if the Cases module is disabled the run records sync as skipped.

#### Scenario: Brief synced to Cases timeline
- **WHEN** an operator generates a model-track brief for a cluster and the cases module is enabled
- **THEN** the run persists triage/brief with sync status synced and `GET /api/cases/clusters/:id/events` contains one brief event with a readable summary and the brief payload

#### Scenario: Event delivery is idempotent
- **WHEN** the same triage brief event is delivered twice
- **THEN** Cases records only one brief history event for that brief id

#### Scenario: Cases module disabled
- **WHEN** the cases module is disabled for the tenant
- **THEN** the brief is still persisted on the run, the event is skipped by module gating, and the run reports sync status skipped without failing the action

### Requirement: LLM-Unavailable Fallback and Cockpit Localization
When no LLM is configured or generation degrades, Autopilot MUST fall back to deterministic suggestions/briefs, record a machine-readable warning and show a non-blocking heuristic-fallback notice (admin users get a link to `/admin/llm`). All Autopilot copy, mode labels, statuses, root-cause labels, alerts, triage tracks and actions MUST be localized in zh-CN and en-US with no hardcoded Chinese in primary UI/logic paths.

#### Scenario: Deterministic fallback notice
- **WHEN** no LLM client is available and the operator runs patrol
- **THEN** suggestions/briefs are produced with `provider: "rule-fallback"` or heuristic warnings, the page shows a non-blocking fallback banner, and admins see the LLM configuration link

#### Scenario: English locale renders cockpit copy
- **WHEN** the console locale is `en-US`
- **THEN** mode labels, decision statuses, triage warnings, root-cause labels, alert labels and CTA copy render in English from locale dictionaries
