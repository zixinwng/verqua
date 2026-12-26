# Proposal

## Why

Verqua's search pipeline model is currently a strictly linear `stages[]` array executed sequentially, which cannot express true multi-way parallel recall or explicit rank fusion (such as RRF or weighted blending). At the same time, the pipeline editor forces operators through raw JSON `config` boxes, blank `stage_id` fields, unread pipeline-level `budget` inputs, and irrelevant controls on `rule_hook` stages, while sandbox traces, release reviews, and the strategy overview render pipeline topology as flat text lists instead of a clear visual flow.

## What Changes

- **Runtime parallel recall waves, `fusion` stage, and built-in `adapter_broad` recall provider** (`packages/runtime`, `apps/gateway`):
  - Extend `PipelineStageKind` with `"fusion"` (built-in strategies: `rrf`, `weighted`, `max_score`) with zero external HTTP provider dependency.
  - Extend `PipelineStageDefinition` with optional `parallel_group?: string` (valid only on contiguous `recall` stages) so same-group recall branches execute concurrently via `Promise.allSettled`, retain per-branch ranked candidate lists for downstream `fusion`, and record `parallel_group` in `StageTrace`.
  - Add a pure-TS built-in secondary recall provider `adapter_broad` (registered alongside `adapter`) that derives broadened sub-queries, deduplicates, and applies configurable `score_scale` (default `0.85`), remaining compatible with Node 22, Cloudflare Workers, and browser sandboxes.
  - Update gateway config validation so `adapter_broad` and built-in `fusion` providers validate cleanly without custom provider entries.
  - Keep `schema_version: "1.0"` fully backward-compatible: existing linear pipelines run unchanged with all golden vectors passing unmodified.
- **Control-plane catalog, validation, and upgraded template** (`packages/rules`):
  - Add `adapter_broad` to the `recall` provider slot and add a `fusion` provider slot (`["rrf", "weighted", "max_score"]`) in `GET /rules/pipeline/catalog`.
  - Upgrade the built-in `multi-recall-fusion` template to a true parallel recall (`parallel_group: "main_recall"` with `adapter` + `adapter_broad`) feeding a `fusion` (`rrf`) stage.
  - Enforce contiguous `parallel_group` and `fusion` validation in profile draft save/publish and preserve `parallel_group` in pipeline overview stage serialization.
- **Zero-dependency `<PipelineSwimlane>` reused across 4 `/rules/*` pages** (`apps/web`):
  - Build a native Vue 3 + SVG GitHub Actions-style swimlane component (zero third-party graph/layout dependencies, Light/Dark `tokens.css` aligned) with 4 modes:
    - `/rules/pipelines/:id` (`edit`): primary swimlane editor with between-column `+` insert anchors, recall column `+ Add parallel recall branch`, quick reorder/delete, semantic warnings (misplaced `pre_recall`, missing hooks required by active `Main` ruleset, parallel recalls without `fusion`), and click-to-edit structured stage inspector.
    - `/rules/sandbox` (`trace`): overlays `StageTrace` (`status`, `duration_ms`, `input_count → output_count`, `warning_code`, `parallel_group`) and applied rule counts while preserving existing `data-test="sandbox-pipeline-trace"` and `data-test="sandbox-stage-trace-<stageId>"` selectors.
    - `/rules/releases` (`diff`): highlights added/modified/removed stages in position inside the pipeline review dialog while keeping raw JSON collapsed.
    - `/rules/overview` (`readonly`): renders a compact read-only swimlane of the active default pipeline inside the baseline card with per-hook `Main`/`Overlay` counts and drilldown links.
- **Structured, low-friction pipeline editor**:
  - Remove unread pipeline-level `budget.timeout_ms` and `budget.max_candidates` inputs from the editor UI (keeping backend schema fields for backward compatibility).
  - Clean up dead `boundRulesets` / no-op `saveBindings` scaffolding in `RulesPipelineDetailPage.vue` and source hook rule previews from the active `Main` ruleset.
  - Show only relevant fields per stage `kind` (e.g., `rule_hook` hides `timeout_ms`, `max_candidates`, `tunables`, and `config`), pre-fill semantic unique `stage_id`s and defaults, replace raw JSON `config` with structured editors (`ad_mix` `slots`/`max_ads`, `rank`/`rerank` `top_n`/`feature_fields`, `fusion` strategy/`rrf_k`/per-branch weights, `adapter_broad` `score_scale`), add type-aware `tunables` with one-click A/B experiment presets, and tuck arbitrary extra JSON inside default-collapsed `<AdvancedJsonDisclosure>`.
  - Auto-derive editable kebab-case `slug` from name/template in the create-pipeline dialog on `/rules/pipelines`.
  - Maintain full `zh-CN` and `en-US` i18n parity with matching placeholders.
- **Demo seed update** (`apps/api/src/seed`):
  - Seed a ready-to-experience multi-way parallel recall + RRF fusion demo pipeline profile (`multi-recall-demo`, active `v1` plus a `v2` `pending_approval` snapshot for immediate swimlane diff review) while keeping all existing seeded profiles, experiments, SKU consistency, and idempotency intact.

## Capabilities

### New Capabilities

<!-- None: all changes evolve existing pipeline, control-plane, rules console IA, and demo seed capabilities. -->

### Modified Capabilities

- `pluggable-stage-pipeline`: Add `fusion` stage kind (`rrf`, `weighted`, `max_score`), contiguous `parallel_group` concurrent recall waves (`Promise.allSettled`), built-in `adapter_broad` recall provider, and optional `StageTrace.parallel_group`, preserving `1.0` linear pipeline and golden-vector compatibility.
- `pipeline-profile-control-plane`: Expose `adapter_broad` and `fusion` slots in catalog, validate `fusion` and contiguous `parallel_group`, upgrade `multi-recall-fusion` template to true parallel recall + RRF fusion, and preserve `parallel_group` in overview stage payloads.
- `web-console/rules-ia`: Introduce zero-dependency `<PipelineSwimlane>` reused across `/rules/pipelines/:id`, `/rules/sandbox`, `/rules/releases`, and `/rules/overview`; overhaul `/rules/pipelines/:id` into a structured, low-friction editor removing unread `budget` UI inputs and dead binding scaffolding; add auto-slug generation on `/rules/pipelines`; keep i18n parity and existing `data-test` selectors.
- `demo-seed-data`: Seed `multi-recall-demo` parallel recall + RRF fusion profile (`v1` active, `v2` pending approval) alongside existing demo profiles while maintaining SKU cross-consistency and strict idempotency.

## Impact

- **Affected packages/apps**: `packages/runtime`, `apps/gateway`, `packages/rules`, `apps/api/src/seed`, `apps/web`.
- **Database schema**: No DB schema/migration changes required; pipeline definitions continue to live in existing JSON columns (`rule_pipeline_profiles.draft_definition_json`, `rule_pipeline_versions.definition_json`).
- **Dependencies**: Zero new npm dependencies; swimlane layout and Bezier connectors are native Vue 3 + SVG.
- **Compatibility**: Backward-compatible with existing `schema_version: "1.0"` linear pipelines, experiment `algorithm_params.pipeline.tunables[stage_id]`, gateway delivery protocol, and existing golden vectors.
