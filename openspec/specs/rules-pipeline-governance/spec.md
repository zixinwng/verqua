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
Pipeline versions SHALL follow the governed lifecycle `draft -> pending_approval -> published_experiment -> active | superseded | rolled_back`, enforce dual approval (`approverId !== requestedBy`), emit `rules.pipeline.published` and `rules.pipeline.rolled_back` domain events, handle `experiments.concluded`, and allow rollback to restore the previous active version.

#### Scenario: Dual approval is required to publish a pipeline version for experiments
- **WHEN** user A creates a pipeline release draft and submits it for approval, and user A attempts to approve it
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
