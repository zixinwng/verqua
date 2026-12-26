# pluggable-stage-pipeline Specification

## Purpose

Define how Verqua executes online and sandbox search through a declarative, versioned, pluggable stage pipeline while rules remain a deterministic cross-cutting override layer and the existing response/rule contracts stay compatible.

## Requirements

### Requirement: Declarative Pipeline Definition and Versioning
`@verqua/runtime` and `@verqua/gateway` SHALL accept a versioned pipeline definition: an ordered list of stages, each with a unique `stage_id`, a `kind` (`recall`, `fusion`, `rank`, `rerank`, `ad_mix` or `rule_hook`), a provider binding or hook name, and an optional `parallel_group` identifier on contiguous `recall` stages. A built-in `default` profile MUST reproduce current behavior when no pipeline is configured, and responses MUST expose `meta.pipeline_id` and `meta.pipeline_version`.

#### Scenario: Default pipeline preserves existing behavior
- **WHEN** a runtime is created without pipeline configuration and receives a search request matching an existing pipeline golden vector
- **THEN** the ordered `item_ids`, `total`, `policy_blocked`, `applied_rules_count`, warning codes and upstream queries equal the existing vector, and `meta.pipeline_id` is `"default"` with a deterministic `meta.pipeline_version`

#### Scenario: Custom pipeline executes stages in declared order
- **WHEN** a pipeline definition orders `recall`, `fusion`, `rank`, `rerank` and `ad_mix` stages with distinct providers
- **THEN** each stage receives the output of the previous stage and the final response reflects the declared order

### Requirement: Pipeline Stage Options and Validation
Pipeline stages MAY declare `parallel_group` (for `recall` stages only), `max_candidates`, `timeout_ms`, `failure_policy`, `tunables` and static provider `config`. Validation and gateway configuration loading MUST reject duplicate `stage_id`, unknown stage `kind`, unbound providers or hooks, `parallel_group` on non-`recall` stages, non-contiguous reuse of the same `parallel_group` name, invalid `fusion` providers, invalid failure policies and invalid tunable definitions with a configuration error before any request executes.

#### Scenario: Invalid pipeline definition is rejected
- **WHEN** a pipeline definition contains a duplicate `stage_id` or an unbound provider
- **THEN** gateway configuration loading rejects it with a configuration error and no request runs against the partial pipeline

#### Scenario: Invalid parallel_group placement is rejected
- **WHEN** a pipeline definition sets `parallel_group` on a `rank` stage or reuses the same `parallel_group` name separated by another stage
- **THEN** pipeline definition validation rejects it with a `PipelineDefinitionError`

#### Scenario: Built-in fusion and adapter_broad pass gateway validation
- **WHEN** gateway configuration defines a pipeline with `recall` provider `"adapter_broad"` and a `fusion` stage with provider `"rrf"`, `"weighted"` or `"max_score"` without custom remote provider entries
- **THEN** gateway configuration loading accepts the pipeline definition cleanly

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
Search responses MUST add `meta.pipeline_id`, `meta.pipeline_version`, and compact `meta.stage_traces` entries containing stage id, kind, status, duration, input and output counts, optional `parallel_group`, and an optional warning code, without changing existing meta fields or the `SearchResultItem` shape except the optional ad `source`.

#### Scenario: Stage traces report ordered execution
- **WHEN** a search request executes a configured profile with multiple stages
- **THEN** `meta.stage_traces` lists each executed stage in declaration order with status, duration and candidate counts

#### Scenario: Parallel recall traces include parallel_group
- **WHEN** a search request executes two contiguous `recall` stages sharing `parallel_group: "main_recall"`
- **THEN** each branch's `meta.stage_traces` entry carries `parallel_group: "main_recall"` with its own `status`, `duration_ms`, `input_count`, and `output_count`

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

### Requirement: Concurrent Parallel Recall Waves
Contiguous `recall` stages that share the same `parallel_group` identifier SHALL execute concurrently via `Promise.allSettled`. Each branch MUST honor its own `timeout_ms`, `max_candidates`, `failure_policy`, and trace entry. A `fail_open` branch failure MUST record `STAGE_FAILED_OPEN` without aborting sibling branches, while a `required` branch failure MUST fail the request with a structured `SearchError`. When no `fusion` stage immediately follows a parallel wave, the engine MUST merge branch candidate lists deterministically using max-score deduplication with stable tie-breaks.

#### Scenario: Parallel recall branches run concurrently and isolate fail_open failure
- **WHEN** a `parallel_group` contains a `required` primary recall branch and a `fail_open` secondary recall branch that times out or throws
- **THEN** both branches are dispatched concurrently, the secondary branch reports `status: "failed_open"` with `STAGE_FAILED_OPEN`, and candidates from the primary branch still flow downstream

#### Scenario: Required branch failure aborts the wave with a structured error
- **WHEN** a `required` recall branch inside a `parallel_group` rejects or times out
- **THEN** the pipeline execution fails with the structured `SearchError` rather than silently returning partial candidates

### Requirement: Built-In Candidate Fusion Stage
`@verqua/runtime` SHALL support a built-in `fusion` stage kind accepting providers `"rrf"`, `"weighted"`, and `"max_score"` (defaulting to `"rrf"` when omitted in UI presets) with zero external HTTP dependency. When immediately preceded by a parallel recall wave, `fusion` SHALL combine the preserved per-branch ordered candidate lists:
- `rrf`: sums `weight_i / (rrf_k + rank_i)` using 1-based branch ranks (default `rrf_k = 60`, default `weight_i = 1`),
- `weighted`: sums `weight_i * score_i` (default `weight_i = 1`),
- `max_score`: keeps the highest score across branches with deterministic tie-breaking by `source_order` and `item_id`.
Fused candidates MUST retain stable tie-breaking, record `stage_scores[stage_id]`, respect `max_candidates`, and honor `tunables` overrides (such as `rrf_k`).

#### Scenario: RRF fusion combines multi-branch candidates deterministically
- **WHEN** two parallel recall branches return overlapping and unique items followed by a `fusion` stage configured with `provider: "rrf"` and `rrf_k: 60`
- **THEN** an item appearing near the top of both branches ranks above an item appearing in only one branch, and repeated runs produce the identical order and scores

#### Scenario: Weighted fusion applies branch weights and tunable rrf_k override
- **WHEN** a `fusion` stage defines per-branch `weights` under `config` or an experiment overrides a declared `rrf_k` tunable
- **THEN** fusion computes scores using the configured weights and effective tunable value

### Requirement: Built-In Broad Recall Provider
`@verqua/runtime` SHALL register a pure-TS built-in `adapter_broad` recall provider alongside `adapter` in `createDefaultProviders`, compatible with Node 22, Cloudflare Workers, and browser sandboxes. `adapter_broad` SHALL derive relaxed/broadened sub-queries for both CJK and Latin queries, query the underlying adapter, deduplicate returned items, and scale candidate scores by `config.score_scale` (default `0.85`).

#### Scenario: Broad recall expands relaxed sub-queries and scales scores
- **WHEN** `adapter_broad` executes with a multi-term query and `config.score_scale: 0.8`
- **THEN** it issues broadened sub-query lookups against the adapter, deduplicates results by `item_id`, and returns items with scores multiplied by `0.8`

### Requirement: ES and OpenSearch Rule Pushdown with Anti-Double-Boost
`@verqua/runtime` and `@verqua/adapters` SHALL compile eligible `block`/`filter` rules (including global blocklist IDs capped at 500 with a warning) into ES `bool.must_not`/`filter` clauses and eligible `boost`/`bury` rules into `function_score` (`max_boost: 10.0`). Each rule SHALL honor `apply_stage` (`auto | recall_pushdown | post_rank`), skip in-memory re-application once recorded in `pushed_down_rule_ids`, and fall back to post-recall evaluation on non-ES adapters.

#### Scenario: Pushed-down boost rule is not applied twice
- **WHEN** an ES/OpenSearch adapter reports a boost rule ID in `pushed_down_rule_ids`
- **THEN** the pipeline marks the rule applied, omits it from in-memory `score_adjust`, and prevents double boosting

#### Scenario: Blocklist truncation preserves dimensional block pushdown
- **WHEN** the global blocklist exceeds 500 item IDs alongside a dimensional `block` rule
- **THEN** the adapter truncates `__blocklist__` IDs to 500 with a warning while keeping the dimensional `block` rule ID in `pushed_down_rule_ids`

#### Scenario: Non-ES adapters fall back cleanly
- **WHEN** a pipeline runs against an adapter without pushdown capabilities
- **THEN** all compatible rules execute in `post_recall` and `score_adjust` hooks with unchanged semantics

### Requirement: Tiered Production Pagination with Session Cache and Search-After
The runtime SHALL enforce `pin` rules on the first page only, deduplicate cross-page results via `seen_ids`, and return `cursor`, `next_cursor`, `has_more`, and `pagination_mode`. Tier 1 SHALL cache finalized ranked candidates up to `budget.rank_window_size` (50–1000) for `budget.session_cache_ttl_sec` seconds, degrading gracefully on cache miss by preserving `decodedCursor.next_offset`. Tier 2 SHALL use ES `search_after` with deterministic tie-breaker sorting, optional PIT, and `budget.max_deep_page_offset`, skipping rank/rerank/ad-mix/score-adjust/finalize stages.

#### Scenario: Tier 1 cache miss preserves cursor offset
- **WHEN** a Tier 1 cursor expires from the in-memory `SessionCache`
- **THEN** the runtime re-executes recall and slices using `decodedCursor.next_offset` instead of resetting to page 1

#### Scenario: Tier 2 deep page skips rerank and pin hooks
- **WHEN** a request advances past the Tier 1 window using a `search_after` cursor within `max_deep_page_offset`
- **THEN** the engine requests the next sorted slice from ES/OpenSearch and marks `rank`, `rerank`, `ad_mix`, `score_adjust`, and `finalize` stages as `skipped`

### Requirement: Three-Step Pre-Recall Query Understanding and Drop-Term Fallback
The pipeline SHALL support a `query_understanding` stage kind and execute `pre_recall` in three steps (`Rewrite → QU → term-level Synonym`), preserving whole-phrase synonym compatibility. ES/OpenSearch DSL assembly SHALL build structured `bool` queries from `ParsedQuery` and perform a single drop-term retry emitting `QU_DROP_TERM_FALLBACK` when an initial strict query returns zero hits.

#### Scenario: Drop-term fallback recovers zero-hit structured queries
- **WHEN** a structured ES query derived from `ParsedQuery` returns zero hits and contains droppable optional terms
- **THEN** the adapter retries once without the lowest-weight optional term and records the `QU_DROP_TERM_FALLBACK` warning
