# rules-pipeline-governance Specification

## Purpose

Defines many-to-many pipeline-to-ruleset bindings, deterministic multi-ruleset runtime merging, unified pipeline version approval and release governance, experiment admission guards, and sandbox replay against selected pipeline drafts or versions.

## Requirements

### Requirement: Unified Pipeline Version Approval and Release Lifecycle
Pipeline versions SHALL follow the governed lifecycle `draft -> pending_approval -> published_experiment -> active | superseded | rolled_back`, enforce the owning project's approval policy (default dual approval with `409 dual_approval_required`), emit `rules.pipeline.published` and `rules.pipeline.rolled_back` domain events, handle `experiments.concluded`, and allow rollback to restore the previous active version.

#### Scenario: Dual approval is required to publish a pipeline version for experiments
- **WHEN** user A creates a pipeline release draft and submits it for approval under the default `dual_review` policy, and user A attempts to approve it
- **THEN** the API rejects self-approval with `409 dual_approval_required`; when user B approves it, the version transitions to `published_experiment` and emits `rules.pipeline.published`

#### Scenario: Rollback restores previous active pipeline version
- **WHEN** active pipeline version `pl-main-v2` is rolled back while `pl-main-v1` is `superseded`
- **THEN** `pl-main-v2` becomes `rolled_back`, `pl-main-v1` is restored to `active`, and `rules.pipeline.rolled_back` is emitted

#### Scenario: Experiment conclusion updates linked pipeline version
- **WHEN** `experiments.concluded` is received for an experiment linked to a `published_experiment` pipeline version
- **THEN** decision `rollout` activates that version and supersedes the prior active version, while decision `rollback` rolls it back

### Requirement: Gateway Delivery of Active and Experiment Pipeline Versions
The delivery endpoint `GET /v1/rules/delivery/pipelines/active` SHALL deliver both active pipeline profiles and `published_experiment` pipeline versions with ETag/304 support, and the runtime SHALL resolve an optional `algorithm_params.pipeline.version` without disturbing traffic on the active version.

#### Scenario: Experiment variant hits published experiment pipeline version
- **WHEN** `pl-default-v1` is `active` and `pl-default-v2` is `published_experiment`
- **THEN** default traffic executes `pl-default-v1`, while a variant specifying `{ profile: "default", version: "pl-default-v2" }` executes `pl-default-v2`

### Requirement: Experiment Admission Guard for Published Pipelines and Rulesets
`POST /experiments` SHALL reject variants referencing unpublished, pending, rolled-back, or nonexistent ruleset versions (`422 ruleset_not_published`), overlay versions passed via `algorithm_params.overlay_ruleset_version` whose parent ruleset is `absorbed` or `archived` (`422 ruleset_not_eligible`), or unpublished pipeline profile/version bindings (`422 pipeline_not_published`), while allowing `published_experiment`, `active`, and the system preset `default`.

#### Scenario: Reject draft ruleset or draft pipeline in experiment creation
- **WHEN** a user submits `POST /experiments` with a variant referencing a `draft` ruleset version or a `draft` pipeline version
- **THEN** the API returns `422` with `ruleset_not_published` or `pipeline_not_published` and does not create the experiment

#### Scenario: Allow system default preset and published versions
- **WHEN** a user submits `POST /experiments` with system preset `default` and a `published_experiment` ruleset version
- **THEN** validation passes and the experiment is created

#### Scenario: Absorbed overlay is rejected for new experiments
- **WHEN** `POST /experiments` references an `absorbed` or `archived` overlay version in `ruleset_version` or `algorithm_params.overlay_ruleset_version`
- **THEN** the request fails with HTTP `422` and error code `ruleset_not_eligible`

### Requirement: Sandbox Execution with Selected Pipeline Draft or Version
`POST /rules/sandbox/preview` SHALL accept `pipeline_profile_id`, `pipeline_mode` (`draft` or `active`), and `pipeline_version` independently of rule selection. When selecting `main_ruleset_version` with `overlay_ruleset_version`/`overlay_ruleset_id`, or an overlay ruleset by itself, the sandbox SHALL compose the overlay patch onto `Main` without pulling bindings from the pipeline, returning `applied_rulesets`, per-rule provenance, merged conflicts, and `stage_traces`.

#### Scenario: Preview pipeline draft with bound rulesets
- **WHEN** a user calls `POST /rules/sandbox/preview` with `{ pipeline_profile_id: "rpp_1", pipeline_mode: "draft", ruleset_id: "rs_main", query: "降噪耳机" }`
- **THEN** the preview executes the draft stages against the explicitly selected ruleset and returns `pipeline_id`, `pipeline_version`, `applied_rulesets`, merged conflicts, and `stage_traces`

#### Scenario: Preview with explicit temporary rules override
- **WHEN** a user calls `POST /rules/sandbox/preview` with a pipeline selection plus explicit `rules[]`
- **THEN** the preview runs the selected pipeline stages with the supplied temporary rules and returns `stage_traces` reflecting that pipeline's stage order

#### Scenario: Switching pipeline in sandbox never alters selected rules
- **WHEN** a caller previews `Main v2 + Overlay A` against pipeline `default` and then against pipeline `semantic-rerank`
- **THEN** both previews apply the exact same composed ruleset without appending rules bound to either pipeline

### Requirement: Cluster and Query Set Batch Sandbox Preview
`POST /v1/rules/sandbox/batch-preview` (also under `/api`) SHALL accept exactly one of `cluster_id` or `query_set_id` plus single-preview pipeline/ruleset selection fields, replay up to the requested limit of that project source's queries (default 10, max 25) through the shared runtime kernel, and return source, pipeline, applied-ruleset/conflict metadata, an aggregate summary, and per-query structured diffs. Single preview SHALL remain backward compatible.

#### Scenario: Batch replay from a Badcase cluster
- **WHEN** an authenticated caller posts `cluster_id` for a project cluster with four representative queries and a selected pipeline or ruleset configuration
- **THEN** the API replays all four queries with that configuration and returns the cluster source metadata, pipeline identity, applied rulesets, conflicts, aggregate summary, and four ordered query diff results

#### Scenario: Batch replay from a query set with limit and top_k
- **WHEN** a caller posts `query_set_id` and `limit: 2`, `top_k: 5` for a query set with more than two items
- **THEN** the API replays only the first two query-set items and computes each query's before/after items at `top_k` 5

#### Scenario: Invalid or isolated batch source is rejected
- **WHEN** a caller omits both sources, supplies both sources, references an unknown source, references a cluster or query set from another project, or selects a source with no queries
- **THEN** the API rejects the request with `422 invalid_params`, `404 sandbox_source_not_found`, `400 cross_project_operation_forbidden`, or `422 queries_empty` respectively and returns no partial batch result

#### Scenario: Batch result matches single-query preview
- **WHEN** the same query, project, pipeline, ruleset selection, env, and `top_k` are evaluated through single preview and through batch preview
- **THEN** the effective query, expanded queries, ordered item ids/ranks/scores, blocked items and warnings are identical for that query

### Requirement: Per-Query Structured SERP Diff and Rule Provenance
Each batch query result SHALL expose outcome (`improved` | `unchanged` | `regressed`), conflict flag/codes, runtime warnings, blocked items, matched rule provenance (rule id, type, match, ruleset slug/version when bound), and item diffs with before/after rank, rank delta, before/after score, score delta and movement (`up` | `down` | `new` | `blocked` | `dropped` | `same`). The summary SHALL count outcomes, conflict queries, coverage and side-effect item totals.

#### Scenario: Item movement and score deltas are classified
- **WHEN** a query's before top-k ranks are compared with its after top-k items
- **THEN** an item whose rank improves is `up` with positive rank delta, an item whose rank worsens is `down`, an item present only after is `new`, an item in the blocked list is `blocked`, an item present only before and not blocked is `dropped`, an item with unchanged rank is `same`, and score delta is after score minus before score when both exist

#### Scenario: Query outcome follows deterministic rules
- **WHEN** a query is policy-blocked, blocks any item, or has down/dropped items without any up/new item and no query rewrite, its outcome is `regressed`; when not regressed and it has an up/new item or a rewritten/expanded query, its outcome is `improved`; otherwise its outcome is `unchanged`
- **THEN** `summary.improved`, `summary.unchanged`, and `summary.regressed` equal the corresponding query counts and `summary.total` equals the number of replayed queries

#### Scenario: Conflicts are detected per query and summarized
- **WHEN** a preview conflict entry applies to a replayed query (by match pattern or by intersecting applied rule ids), or a runtime risk warning such as missing pin, globally blocked pin, missing fallback item, failed-open stage, or omitted rule hook occurs for that query
- **THEN** that query has `has_conflict: true` with the corresponding codes, `summary.conflict_queries` counts it, and informational warnings such as `fallback_secondary_recall` do not set the conflict flag

#### Scenario: Matched rules carry provenance
- **WHEN** rules from one or more rulesets are applied during a replay
- **THEN** the query's applied rules list includes each applied rule id, type, match mode/pattern, and the ruleset slug and version it came from, and single-query preview also returns applied rule provenance without removing existing fields

### Requirement: Sandbox to Release Draft and Gate Handoff
`POST /v1/rules/sandbox/release` SHALL snapshot a ruleset into an immutable release draft and request its offline gate in one call using `project_id`, `ruleset_id`, optional `cluster_id`/`query_set_id`/`queries`, gate options and context fields. It SHALL reject empty rulesets, blocking conflicts, and missing gate queries without creating a gate side effect, and SHALL reuse an identical `draft` release or idempotently report an identical `pending_gate` release.

#### Scenario: One-click creates release draft and requests offline gate
- **WHEN** a caller posts a ruleset with enabled rules and a `cluster_id` context
- **THEN** the API creates or reuses the immutable draft version, resolves ordered gate queries from the cluster's representative queries, transitions the release to `pending_gate`, persists the handoff context in `preview_snapshot`, emits `rules.gate.requested` with non-empty `projectId` and `source_ref` containing `ruleset_id`/`ruleset_version`, and returns the release with the gate event id

#### Scenario: Gate query and context precedence
- **WHEN** explicit `queries[]` are supplied alongside `cluster_id`/`query_set_id`, or neither source yields queries and rules have non-`any` match patterns
- **THEN** explicit queries take precedence, otherwise cluster representative queries, query-set items, then compiled rule match patterns are used, and the response/context records the source identifiers plus optional pipeline profile/version and env/top_k

#### Scenario: Repeated handoff is safe
- **WHEN** the same ruleset content is handed off again while the latest release is an identical `draft` or `pending_gate` version
- **THEN** the API reuses that release instead of allocating a new version, and for an already `pending_gate` release returns the existing release without emitting a second `rules.gate.requested` event

#### Scenario: Invalid handoff has no release side effect
- **WHEN** the ruleset has no enabled rules, its ruleset content has a blocking conflict, the ruleset belongs to another project, or no gate queries can be resolved
- **THEN** the API returns `422 ruleset_empty`, `409 blocking_conflicts`, `400 cross_project_operation_forbidden`, or `422 gate_queries_required` respectively, creates no release draft, emits no gate event, and records no handoff audit

### Requirement: Project-Scoped Release Approval Policy Enforcement
Ruleset releases and pipeline versions SHALL enforce the owning project's `approval_policy.mode`: `dual_review` (default) rejects self-approval with `409 dual_approval_required`; `self_review` lets the requester approve their own release or pipeline version; `gate_auto_admit` auto-publishes a ruleset release when its gate completes `pass` with zero conflicts while pipeline versions still need approval. Non-user actors SHALL be rejected with `403 human_approval_required`.

#### Scenario: Default dual review still blocks self-approval
- **WHEN** a ruleset release is `pending_approval` and its requester attempts to approve it under a project using `dual_review`
- **THEN** the API returns `409 dual_approval_required`, and a different human user can approve it

#### Scenario: Self review allows requester approval
- **WHEN** the project policy is `self_review` and the requester approves their own `pending_approval` ruleset release or pipeline version through the HTTP API as a human user
- **THEN** the approval succeeds, transitions to `published_experiment`, emits the corresponding published event with `projectId`, and records an audit entry for the self-approved decision

#### Scenario: Non-user actors can never approve
- **WHEN** an API token, AI, system, or automation actor calls a ruleset release or pipeline version approve endpoint, even under `self_review`
- **THEN** the API rejects the request with `403 human_approval_required` and leaves the release or pipeline version in `pending_approval`

#### Scenario: Gate auto-admit publishes eligible ruleset releases
- **WHEN** a project policy is `gate_auto_admit`, a `pending_gate` ruleset release completes its gate with verdict `pass`, and its conflict summary has no blocking or warning entries
- **THEN** the release transitions directly to `published_experiment` without a manual approval, its approval record/status is marked auto-admitted, `rules.ruleset.published` is emitted with `projectId` and auto-admitted metadata, and an audit entry records the automatic admission

#### Scenario: Ineligible gate completion does not auto-admit
- **WHEN** the gate verdict is `pass` but any conflict exists, or the verdict is `fail` or `inconclusive`, under `gate_auto_admit`
- **THEN** the release follows the existing lifecycle (pending approval on a clean-enough pass, draft on fail) and `rules.ruleset.published` is not emitted

#### Scenario: Pipeline versions under gate auto-admit still need approval
- **WHEN** a project uses `gate_auto_admit` and a pipeline version is `pending_approval`
- **THEN** self-approval by its requester still returns `409 dual_approval_required` and a different human approver can publish it

### Requirement: Git-Style Main and Overlay Ruleset Lifecycle
Each project SHALL maintain at most one `kind = "main"` ruleset (`rp-<project_slug>-main-v<n>`) as its live baseline. Additional rulesets SHALL be `kind = "overlay"` with `lifecycle_status` (`active` | `absorbed` | `archived`), `base_main_version`, optional ephemeral campaign flags (`is_ephemeral`, `expires_at`), and absorption backlinks.

#### Scenario: Creating a second main ruleset in the same project is rejected
- **WHEN** a user attempts to create another `kind = "main"` ruleset in a project that already has one
- **THEN** the API returns `409 main_ruleset_exists`

#### Scenario: Absorbed or archived overlays are strictly read-only
- **WHEN** a user attempts to add, update, delete, or release rules on an overlay whose `lifecycle_status` is `absorbed` or `archived`
- **THEN** the API returns `409 ruleset_readonly`

#### Scenario: Archiving an ephemeral campaign overlay without polluting Main
- **WHEN** a user invokes `POST /rulesets/:id/archive` on an active `is_ephemeral` overlay
- **THEN** the overlay becomes `lifecycle_status = "archived"` and `Main` remains unchanged

### Requirement: Overlay Patch Operations and Cross-Pack Conflict Precheck
`rule_items` in an `overlay` ruleset SHALL support `op` values `add`, `override`, and `disable` (requiring `target_main_rule_id` for `override` and `disable`). `main` rulesets MUST reject `op != "add"`. Diagnostics and absorb previews on an `overlay` SHALL run `detectConflicts` against the composed `Main active + Overlay` rule set.

#### Scenario: Cross-pack boost/bury stacking is warned before release
- **WHEN** an overlay adds a `boost` rule targeting the same item or category already boosted by `Main active`
- **THEN** overlay diagnostics and absorb preview report a `boost_bury_stacking` warning

### Requirement: Absorb Merge and Immutable Batch History
The rules control plane SHALL persist immutable `rule_merge_batches` (`absorb` | `revert_batch` | `split_edit`) and store pending merge plans in `rule_releases.merge_plan_json`. Approving or auto-admitting a merge candidate SHALL atomically update `Main` items, activate the new `Main` version, insert a batch record, and mark absorbed overlays read-only.

#### Scenario: Absorbing an overlay advances Main and locks the overlay read-only
- **WHEN** an absorb candidate for an active overlay is created via `POST /rulesets/:id/absorb` and approved under the project approval policy
- **THEN** a new active `Main v(N+1)` release is published, a `rule_merge_batches` record is created, affected `Main` items carry `source_batch_id`, and the overlay transitions to `lifecycle_status = "absorbed"` with `absorbed_into_version` set

### Requirement: Safe Historical Revert and Cherry-Pick Split
Reverting or splitting a historical merge batch SHALL always issue a new `Main` candidate release without mutating historical releases. Reverts MUST detect subsequent modifications on affected rules and require explicit `conflict_resolutions` (`keep_current` | `restore_before`).

#### Scenario: Revert detects subsequent conflicts instead of silently overwriting
- **WHEN** a later merge batch modified a rule introduced by an earlier batch and a user requests revert without supplying `conflict_resolutions` for that rule
- **THEN** the API returns `409 merge_conflict` listing the conflicted rule IDs

#### Scenario: Cherry-pick split drops selected rules into a new Main version
- **WHEN** a user submits `POST /rulesets/:id/merge-batches/:batchId/split` with `drop_rule_ids` and the resulting candidate is approved
- **THEN** a new `Main v(N+2)` version removes/restores only the selected rules while preserving other healthy rules from that batch and keeping historical release snapshots untouched

### Requirement: De-Versioned Blocklist Presentation Contract
The backend and Gateway delivery endpoint `GET /v1/rules/delivery/blocklist/active` SHALL continue computing `blocklist_version` (`gb-org<N>-p<M>`) for `ETag`/`304` caching and audit metadata, while console overview, blocklist, and workbench primary UI surfaces omit `gb-*` version KPIs.

#### Scenario: Gateway ETag updates automatically on blocklist change
- **WHEN** a blocklist entry is added or removed
- **THEN** `blocklist_version` and the delivery `ETag` advance immediately without any manual publish step
