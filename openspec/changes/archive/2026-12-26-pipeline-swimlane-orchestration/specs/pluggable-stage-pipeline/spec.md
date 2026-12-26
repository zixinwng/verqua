# Spec Delta

## MODIFIED Requirements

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

### Requirement: Pipeline Execution Observability
Search responses MUST add `meta.pipeline_id`, `meta.pipeline_version`, and compact `meta.stage_traces` entries containing stage id, kind, status, duration, input and output counts, optional `parallel_group`, and an optional warning code, without changing existing meta fields or the `SearchResultItem` shape except the optional ad `source`.

#### Scenario: Stage traces report ordered execution
- **WHEN** a search request executes a configured profile with multiple stages
- **THEN** `meta.stage_traces` lists each executed stage in declaration order with status, duration and candidate counts

#### Scenario: Parallel recall traces include parallel_group
- **WHEN** a search request executes two contiguous `recall` stages sharing `parallel_group: "main_recall"`
- **THEN** each branch's `meta.stage_traces` entry carries `parallel_group: "main_recall"` with its own `status`, `duration_ms`, `input_count`, and `output_count`

## ADDED Requirements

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
