# Spec Delta

## MODIFIED Requirements

### Requirement: Built-In Business Pipeline Templates
`GET /rules/pipeline/catalog` SHALL expose 4 read-only built-in business templates (`ecommerce-standard`, `content-retrieval`, `multi-recall-fusion`, and `ad-mix-search`). The `multi-recall-fusion` template MUST define a true parallel recall wave (`parallel_group: "main_recall"` with `adapter` as `required` and `adapter_broad` as `fail_open`) feeding a `fusion` stage (`provider: "rrf"`, `config: { rrf_k: 60 }`). `POST /pipeline/profiles` SHALL accept an optional `template_id` to clone a template's stages and budget without attaching any ruleset bindings.

#### Scenario: Creating a pipeline from the ad-mix template
- **WHEN** a user creates a pipeline profile with `template_id: "ad-mix-search"`
- **THEN** the new profile draft contains an `ad_mix` stage between ranking and `finalize` and carries no `ruleset_bindings`

#### Scenario: Creating a pipeline from the multi-recall-fusion template
- **WHEN** a user creates a pipeline profile with `template_id: "multi-recall-fusion"`
- **THEN** the new profile draft contains contiguous `recall` stages sharing `parallel_group: "main_recall"` (`adapter` and `adapter_broad`) immediately followed by a `fusion` stage with `provider: "rrf"`

## ADDED Requirements

### Requirement: Catalog Provider Slots for Broad Recall and Fusion
`GET /rules/pipeline/catalog` SHALL include `"fusion"` in `stage_kinds`, include `"adapter_broad"` in the built-in `recall` provider slot alongside `"adapter"`, and expose a `fusion` provider slot with built-in strategies `["rrf", "weighted", "max_score"]`.

#### Scenario: Catalog exposes broad recall and fusion strategies
- **WHEN** a client requests `GET /rules/pipeline/catalog`
- **THEN** `stage_kinds` includes `"fusion"`, the `recall` slot lists `builtin: ["adapter", "adapter_broad"]`, and the `fusion` slot lists `builtin: ["rrf", "weighted", "max_score"]`

### Requirement: Overview Preserves Parallel Group Metadata
`GET /rules/pipeline/overview` stage summaries for `default_pipeline` and `pipelines[]` SHALL preserve optional `parallel_group` on `recall` stages so read-only visualizations render parallel recall waves accurately.

#### Scenario: Default multi-recall pipeline overview exposes parallel_group
- **WHEN** a project's default pipeline contains contiguous `recall` stages with `parallel_group: "main_recall"`
- **THEN** `GET /rules/pipeline/overview` returns those stages with `parallel_group: "main_recall"` intact
