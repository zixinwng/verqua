# pluggable-stage-pipeline Specification

## Purpose

Define how Verqua executes online and sandbox search through a declarative, versioned, pluggable stage pipeline while rules remain a deterministic cross-cutting override layer and the existing response/rule contracts stay compatible.

## Requirements

### Requirement: Declarative Pipeline Definition and Versioning
`@verqua/runtime` and `@verqua/gateway` SHALL accept a versioned pipeline definition: an ordered list of stages, each with a unique `stage_id`, a `kind` (`recall`, `rank`, `rerank`, `ad_mix` or `rule_hook`) and a provider binding or hook name. A built-in `default` profile MUST reproduce current behavior when no pipeline is configured, and responses MUST expose `meta.pipeline_id` and `meta.pipeline_version`.

#### Scenario: Default pipeline preserves existing behavior
- **WHEN** a runtime is created without pipeline configuration and receives a search request matching an existing pipeline golden vector
- **THEN** the ordered `item_ids`, `total`, `policy_blocked`, `applied_rules_count`, warning codes and upstream queries equal the existing vector, and `meta.pipeline_id` is `"default"` with a deterministic `meta.pipeline_version`

#### Scenario: Custom pipeline executes stages in declared order
- **WHEN** a pipeline definition orders `recall`, `rank`, `rerank` and `ad_mix` stages with distinct providers
- **THEN** each stage receives the output of the previous stage and the final response reflects the declared order

### Requirement: Pipeline Stage Options and Validation
Pipeline stages MAY declare `max_candidates`, `timeout_ms`, `failure_policy`, `tunables` and static provider `config`. Gateway configuration loading MUST reject duplicate `stage_id`, unknown stage `kind`, unbound providers or hooks, invalid failure policies and invalid tunable definitions with a configuration error before any request executes.

#### Scenario: Invalid pipeline definition is rejected
- **WHEN** a pipeline definition contains a duplicate `stage_id` or an unbound provider
- **THEN** gateway configuration loading rejects it with a configuration error and no request runs against the partial pipeline

### Requirement: Deterministic Rule-Hook Override Layer
Ruleset rules MUST keep compiled envelope `schema_version: "2.0"` and the seven existing rule types. The engine SHALL evaluate `rewrite`/`synonym` at `pre_recall`, `block`/`fallback` at `post_recall`, `boost`/`bury` at `score_adjust`, and `pin` at `finalize` in priority order (priority descending, `rule_id` ascending). Rule `conditions` MUST be evaluated identically online and in sandbox.

#### Scenario: Conditional rule targeting matches online and sandbox
- **WHEN** a ruleset contains an active rule with `conditions.device: ["ios"]` and the same request with `device: "ios"` runs through online search and sandbox preview
- **THEN** both apply the rule, and the equivalent request with `device: "android"` applies it in neither path

#### Scenario: Omitting a hook skips only its bound rules
- **WHEN** a custom pipeline definition omits the `finalize` rule hook while the ruleset contains a `pin` rule
- **THEN** the `pin` rule is not applied and a warning is reported

### Requirement: Global Blocklist Precedence
The global blocklist MUST be enforced regardless of the selected pipeline profile and MUST win over `fallback`, `pin` and `ad_mix` candidates. Globally blocked items MUST never appear in the final response, while the request still succeeds with the applicable warning codes.

#### Scenario: Global blocklist overrides pin, fallback and ad placement
- **WHEN** a globally blocked item is also referenced by a `pin` rule, a `fallback` rule and an ad-mix candidate
- **THEN** the item is absent from the final response and the applicable warning code is reported without failing the request

### Requirement: Stage Failure, Budget and Determinism Guarantees
Every stage MUST run within its timeout and candidate cap under the request deadline. `rank`, `rerank` and `ad_mix` stages MUST support `failure_policy: "fail_open"`, retaining prior candidate state with a warning on failure; `required` stages MUST fail with a structured `SearchError`. Merging tie-breaks MUST be deterministic and final ranks MUST be continuous `1..N`.

#### Scenario: Rerank provider timeout fails open
- **WHEN** a configured rerank stage exceeds its timeout on a request
- **THEN** the response keeps the pre-rerank candidate order, includes a fail-open warning code in `meta`, and still returns HTTP 200 with organic results

#### Scenario: Required recall failure returns a structured error
- **WHEN** a `required` recall stage rejects or times out
- **THEN** the request fails with the structured upstream or timeout error rather than returning fabricated empty results

#### Scenario: Multi-recall duplicates merge deterministically
- **WHEN** two recall providers return the same `item_id` with different scores in a non-deterministic response order
- **THEN** the merged candidate appears once with the deterministic best score and stable tie-break order under the stage cap

### Requirement: Business Ad-Mix Stage and Candidate Provenance
An optional `ad_mix` stage SHALL merge ad-provider candidates into organic results using a deterministic slot, quota and dedup policy. Ad items MUST be marked with additive optional `source: "ad"`, MUST respect `top_k` and continuous ranks, and MUST NOT duplicate an organic `item_id`; ad-provider failure MUST return organic-only results with a warning.

#### Scenario: Ads occupy configured slots without duplication
- **WHEN** an `ad_mix` stage declares two ad slots and the ad provider returns one item already present in organic results
- **THEN** the duplicated item is not inserted, the remaining ad is placed only at a configured slot, and final ranks remain continuous `1..N`

#### Scenario: Ad provider failure returns organic results only
- **WHEN** the ad provider errors or times out during a request
- **THEN** the response contains only organic candidates, records a fail-open warning, and succeeds

### Requirement: Gateway Pipeline Configuration
The gateway SHALL accept optional per-project `pipeline` configuration with named profiles and provider bindings, resolve secret values from environment placeholders, redact secrets from diagnostic output, and reject unknown default profiles or invalid bindings during configuration load.

#### Scenario: Gateway config validates and redacts pipeline providers
- **WHEN** gateway configuration is loaded with a pipeline provider binding whose token is supplied via an environment placeholder
- **THEN** missing required provider fields fail configuration validation, and redacted config output replaces the token value

### Requirement: Experiment Pipeline Binding
Experiment variants MAY select a gateway pipeline profile and override declared stage `tunables` through `algorithm_params.pipeline`. Unknown profiles or non-tunable and invalid overrides MUST fall back to the project default profile and report a warning; the effective pipeline version MUST reflect applied overrides.

#### Scenario: Experiment variant selects pipeline profile
- **WHEN** an experiment variant carries `algorithm_params.pipeline` selecting a configured profile with an allowlisted tunable override
- **THEN** the search uses that profile with the override and `meta.pipeline_id`, `meta.pipeline_version` and `stage_traces` reflect the effective execution

#### Scenario: Unknown profile or invalid override fails open
- **WHEN** a variant references an unconfigured profile or overrides a parameter not declared tunable
- **THEN** the request runs the project default pipeline, succeeds, and reports a warning describing the ignored binding

### Requirement: Pipeline Execution Observability
Search responses MUST add `meta.pipeline_id`, `meta.pipeline_version`, and compact `meta.stage_traces` entries containing stage id, kind, status, duration, input and output counts and an optional warning code, without changing existing meta fields or the `SearchResultItem` shape except the optional ad `source`.

#### Scenario: Stage traces report ordered execution
- **WHEN** a search request executes a configured profile with multiple stages
- **THEN** `meta.stage_traces` lists each executed stage in declaration order with status, duration and candidate counts

### Requirement: Online/Sandbox Execution Parity
Online search and sandbox `executeRuleset` SHALL execute the same pipeline engine and rule-hook semantics. Sandbox preview MUST accept optional pipeline definitions and injected providers while preserving existing `RuntimeResult` fields including `simulated_mode`, `effective_query`, `expanded_queries`, `blocked_item_ids` and warnings.

#### Scenario: Online and sandbox produce identical rule outcomes
- **WHEN** the same request, ruleset, blocklist and adapter fixture run through online search and sandbox `executeRuleset` for the corresponding top-k
- **THEN** both return the same ordered `item_ids`, `policy_blocked`, applied rule count and warning codes

#### Scenario: Sandbox executes an injected custom pipeline
- **WHEN** sandbox preview is given a pipeline definition containing a rerank stage and an injected deterministic provider
- **THEN** the rerank stage runs in declared order and the sandbox result reflects its ordering

### Requirement: Web Console Pipeline Visibility
The Web console SHALL make pipeline behavior visible under 「干预与规则」: ruleset details SHALL show each rule's execution hook and readable condition badges; sandbox previews SHALL expose and render `pipeline_id`, `pipeline_version` and per-stage execution traces; and a read-only `/rules/pipeline` page SHALL render the catalog returned by `GET /rules/pipeline/catalog` together with project rule counts grouped by hook.

#### Scenario: Rule details expose hooks and readable conditions
- **WHEN** a ruleset drawer is opened with a rewrite rule carrying `conditions.device: ["ios"]`
- **THEN** the rule row shows the `pre_recall` hook label and a readable `device: ios` condition badge

#### Scenario: Sandbox preview shows pipeline stage traces
- **WHEN** a sandbox preview response contains `pipeline_id`, `pipeline_version` and `stage_traces` including a `failed_open` stage
- **THEN** the result card renders the pipeline identity and an ordered stage timeline with the failed-open status and warning code

#### Scenario: Pipeline page renders catalog and project hook distribution
- **WHEN** a user with the rules module opens `/rules/pipeline`
- **THEN** the page requests `/api/rules/pipeline/catalog`, renders the default pipeline stage topology, hook mapping and provider slots, and shows the active project's rules grouped by hook

### Requirement: Experiment Pipeline Binding Editor
The experiment creation form SHALL provide structured per-variant inputs for `algorithm_params.pipeline.profile` and allowlisted stage tunable rows (stage id, parameter key, value), serialize them into `algorithm_params.pipeline`, preserve unrelated raw `algorithm_params` keys, and reject incomplete tunable rows before submission.

#### Scenario: Structured pipeline fields serialize into algorithm_params
- **WHEN** a user creates an experiment with variant pipeline profile `alt` and tunable row `rank` / `top_n` / `30`
- **THEN** the created experiment variant contains `algorithm_params.pipeline: { profile: "alt", tunables: { rank: { top_n: 30 } } }` with numeric `30`

#### Scenario: Incomplete tunable row blocks submission
- **WHEN** a variant tunable row has a stage id but an empty parameter key or value
- **THEN** the form shows a validation error and does not send the create-experiment request

### Requirement: Golden Vector Compatibility
Existing golden vector files (`query-hash`, `bucketing`, `pipeline`, `fail-open`) MUST remain valid without expectation changes. New vectors MUST cover stage ordering, provider fail-open, multi-recall merging and ad-mix placement.

#### Scenario: Existing vectors remain unchanged after the pipeline migration
- **WHEN** the full runtime vector suite runs after the engine migration
- **THEN** the existing vector expectations pass unmodified and the new stage-pipeline vectors cover the added stage and failure semantics

### Requirement: Deterministic Main and Overlay Patch Composition
`@verqua/runtime` SHALL provide `composeMainWithOverlays(main, overlays)` to deterministically apply overlay patch operations (`disable`, `override`, `add`) against a `Main` compiled ruleset without relying on pipeline-level `ruleset_bindings`. Each surviving rule SHALL retain `source_ruleset_version`, and surviving rules SHALL be ordered by `priority DESC, overlayOrder ASC, rule_id ASC`. Responses SHALL expose optional `meta.main_ruleset_version` and `meta.overlay_ruleset_versions`.

#### Scenario: Overlay overrides and disables Main rules while adding a new rule
- **WHEN** `Main` contains rules `r1` and `r2`, and an `Overlay` contains `disable(r1)`, `override(r2)`, and `add(r3)`
- **THEN** the composed ruleset omits `r1`, uses the overlay's version of `r2` tagged with the overlay's `source_ruleset_version`, includes `r3`, and enforces global blocklist precedence above all rules

#### Scenario: Runtime ignores legacy ruleset_bindings on pipeline definitions
- **WHEN** a pipeline definition JSON contains a legacy `ruleset_bindings` field
- **THEN** `validatePipelineDefinition` ignores it cleanly and `resolveRuleset` never implicitly appends rules bound to the pipeline
