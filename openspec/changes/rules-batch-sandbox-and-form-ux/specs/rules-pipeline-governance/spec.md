# rules-pipeline-governance Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
