# rules-pipeline-governance Specification

## Purpose

Defines many-to-many pipeline-to-ruleset bindings, deterministic multi-ruleset runtime merging, unified pipeline version approval and release governance, experiment admission guards, and sandbox replay against selected pipeline drafts or versions.

## Requirements

### Requirement: Pipeline-to-Ruleset Many-to-Many Bindings
The rules control plane SHALL persist ordered many-to-many bindings between pipeline profiles and rulesets scoped by tenant and project, expose bidirectional queries, reject cross-project bindings, and snapshot the ordered binding list into each immutable pipeline version when created.

#### Scenario: Bind multiple rulesets to one pipeline and reuse across pipelines
- **WHEN** an operator binds rulesets `rs-a` (order 0) and `rs-b` (order 1) to pipeline `pl-main`, and binds `rs-a` to pipeline `pl-promo`
- **THEN** both pipelines list `rs-a` in their ordered bindings, `pl-main` keeps `rs-a` before `rs-b`, and `rs-a` reports both `pl-main` and `pl-promo` as referencing pipelines

#### Scenario: Reject cross-project binding
- **WHEN** a request attempts to bind a ruleset belonging to project B onto a pipeline profile belonging to project A
- **THEN** the API rejects the request with `400 cross_project_operation_forbidden`

#### Scenario: Snapshot bindings into immutable pipeline version
- **WHEN** a pipeline version is created from a profile whose draft binds `rs-a` and `rs-b`
- **THEN** the created version's immutable definition captures `ruleset_bindings: ["rs-a", "rs-b"]` even if the draft bindings change later

### Requirement: Deterministic Multi-Ruleset Merge and Experiment Override in Runtime
The runtime SHALL resolve each bound ruleset to its current `active` release version, merge rules deterministically by `priority DESC, binding_order ASC, rule_id ASC`, preserve `source_ruleset_version`, support experiment variant override/append, preserve legacy behavior when bindings are empty, and keep global blocklist precedence above all rules and pipelines.

#### Scenario: Merge rules from multiple bound rulesets deterministically
- **WHEN** a pipeline binds `rs-a` and `rs-b` and both contain enabled rules targeting the same query
- **THEN** rules execute in order of `priority DESC`, then `binding_order ASC`, then `rule_id ASC`, and applied rule traces preserve each rule's `source_ruleset_version`

#### Scenario: Variant ruleset replaces matching bound ruleset or appends if unbound
- **WHEN** an experiment variant specifies `ruleset_version: "rp-demo-rs-a-v3"` on a pipeline bound to `rs-a` and `rs-b`
- **THEN** `rp-demo-rs-a-v3` replaces the active version of `rs-a` while `rs-b` stays active; if the variant specifies an unbound ruleset `rs-c`, `rs-c` is appended after bound rulesets

#### Scenario: Backward compatibility and global blocklist bypass
- **WHEN** a pipeline defines no `ruleset_bindings` and a query matches the global blocklist
- **THEN** empty-binding execution reproduces legacy single-ruleset resolution unchanged, and global blocklist blocks the query before entering any pipeline stage or rule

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
`POST /experiments` SHALL reject variants referencing unpublished, pending, rolled-back, or nonexistent ruleset versions (`422 ruleset_not_published`) or pipeline profile/version bindings (`422 pipeline_not_published`), while allowing `published_experiment`, `active`, and the system preset `default`.

#### Scenario: Reject draft ruleset or draft pipeline in experiment creation
- **WHEN** a user submits `POST /experiments` with a variant referencing a `draft` ruleset version or a `draft` pipeline version
- **THEN** the API returns `422` with `ruleset_not_published` or `pipeline_not_published` and does not create the experiment

#### Scenario: Allow system default preset and published versions
- **WHEN** a user submits `POST /experiments` with system preset `default` and a `published_experiment` ruleset version
- **THEN** validation passes and the experiment is created

### Requirement: Sandbox Execution with Selected Pipeline Draft or Version
`POST /rules/sandbox/preview` SHALL accept optional `pipeline_profile_id`, `pipeline_mode` (`draft` or `active`), `pipeline_version`, and `ruleset_ids[]`, automatically loading the selected pipeline's bound rulesets when no explicit `rules` or `ruleset_id` override is provided, and returning `applied_rulesets`, merged conflicts, and `stage_traces`.

#### Scenario: Preview pipeline draft with bound rulesets
- **WHEN** a user calls `POST /rules/sandbox/preview` with `{ pipeline_profile_id: "rpp_1", pipeline_mode: "draft", query: "降噪耳机" }`
- **THEN** the preview executes the draft stages against the pipeline's bound rulesets' active versions and returns `pipeline_id`, `pipeline_version`, `applied_rulesets`, merged conflicts, and `stage_traces`

#### Scenario: Preview with explicit temporary rules override
- **WHEN** a user calls `POST /rules/sandbox/preview` with a pipeline selection plus explicit `rules[]`
- **THEN** the preview runs the selected pipeline stages with the supplied temporary rules and returns `stage_traces` reflecting that pipeline's stage order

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
