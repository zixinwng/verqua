# Design

## Context

See `proposal.md` for motivation and scope. Verqua's pipeline schema (`schema_version: "1.0"`) lives in `packages/runtime/src/pipeline/{types,definition,engine,providers}.ts`. Today `executePipeline` iterates a flat `stages[]` array sequentially and shares a single `state.candidates` list; `createDefaultProviders` only registers `adapter` (recall) and `baseline` (rank); `apps/gateway/src/config.ts` hardcodes only `"adapter"` and `"baseline"` as built-in providers; and `apps/web/src/pages/rules/RulesPipelineDetailPage.vue` exposes raw JSON `config`, blank `stage_id`s, unread `budget` fields, and dead `boundRulesets`/`saveBindings` scaffolding.

No database migrations are needed because pipeline definitions are stored in existing JSON columns (`rule_pipeline_profiles.draft_definition_json`, `rule_pipeline_versions.definition_json`).

## Goals / Non-Goals

**Goals:**
- Support true concurrent multi-way recall waves and deterministic candidate fusion (`rrf`, `weighted`, `max_score`) inside `schema_version: "1.0"` with zero external runtime dependencies (Node 22 / Workers / browser safe).
- Provide a built-in pure-TS `adapter_broad` recall provider so multi-recall fusion works out of the box in local dev, sandbox, and demo seed.
- Build a single zero-dependency native Vue 3 + SVG `<PipelineSwimlane>` component reused across `/rules/pipelines/:id` (`edit`), `/rules/sandbox` (`trace`), `/rules/releases` (`diff`), and `/rules/overview` (`readonly`).
- Make pipeline stage editing structured, pre-filled, and context-sensitive, removing dead UI fields (`budget`, `saveBindings`) and hiding raw JSON inside `<AdvancedJsonDisclosure>`.
- Seed a `multi-recall-demo` profile (`v1` active, `v2` pending approval) for immediate end-to-end exploration.

**Non-Goals:**
- Free-form infinite canvas, drag-to-wire arbitrary edges, minimap, or any third-party graph/layout package (`@vue-flow/core`, `dagre`, etc.).
- Conditional/branching DAG routing based on query intent or zero-result expressions (can be considered in a future change).
- Database schema changes or new API endpoints outside the existing pipeline/catalog/overview contracts.
- Enforcing pipeline-level `budget` inside `engine.ts` (explicitly deferred; UI inputs removed per user decision).

## Decisions

### 1. Backward-compatible `1.0` schema extension over a new `2.0` DAG schema
- **Decision**: Extend `PipelineStageKind` with `"fusion"` and add optional `parallel_group?: string` on `PipelineStageDefinition` (valid only on contiguous `recall` stages). Keep `schema_version: "1.0"` and `stages[]`.
- **Rationale**: Existing experiments (`algorithm_params.pipeline.tunables[stage_id]`), gateway delivery payloads, golden vectors, and persisted JSON rows remain 100% compatible with zero migration. A GitHub Actions-style swimlane maps cleanly to contiguous `parallel_group` columns without storing `x/y` layout coordinates that would pollute release diffs.
- **Alternative considered**: Separate `nodes`/`edges` + `ui_layout` schema (`2.0`). Rejected as unnecessary complexity for a constrained swimlane topology.

### 2. Concurrent recall waves and fusion semantics (`packages/runtime`)
- **Decision**: Group contiguous `recall` stages sharing a non-empty `parallel_group` into a wave executed via `Promise.allSettled`. Each branch runs against a read-only query snapshot (`state.effective_query`, `state.expanded_queries`, `state.request`), enforces its own `timeout_ms`, `max_candidates`, and `failure_policy`, and emits its own `StageTrace` (with optional `parallel_group`).
  - If any `required` branch rejects/times out, the wave throws that structured `SearchError`.
  - If a `fail_open` branch rejects/times out, it records `status: "failed_open"` and `warning_code: "STAGE_FAILED_OPEN"`, pushes a `STAGE_FAILED_OPEN` warning, and leaves sibling branches intact.
  - Preserve per-branch ordered `Candidate[]` lists in `pendingBranches: Array<{ stage_id: string; candidates: Candidate[] }>`.
  - When the next stage is `fusion`, consume `pendingBranches` (or wrap the single current `state.candidates` if no parallel wave preceded it):
    - `rrf` (default): `score += weight / (rrf_k + rank_1based)` (default `rrf_k = 60`, default `weight = 1`).
    - `weighted`: `score += weight * candidate.score` (default `weight = 1`).
    - `max_score`: retain highest `candidate.score` across branches.
    - Deterministic tie-break: `score DESC`, `source_order ASC`, `item_id ASC`. Record `stage_scores[stage.stage_id] = fusedScore`.
  - When no `fusion` stage immediately follows a wave, merge `pendingBranches` deterministically via existing `mergeCandidateBatch`.
- **Rationale**: Keeps `engine.ts` pure TS, preserves existing single-recall golden vectors verbatim, and ensures `tunables` (e.g. `rrf_k`) work seamlessly in online experiments.
- **Validation**: `validatePipelineDefinition` rejects `parallel_group` on non-`recall` stages, non-contiguous reuse of the same `parallel_group` name, and `fusion` providers outside `["rrf", "weighted", "max_score"]` (plus accepts default `rrf`).

### 3. Built-in `adapter_broad` recall provider
- **Decision**: Register `adapter_broad` in `createDefaultProviders` (`packages/runtime/src/pipeline/providers.ts`). Algorithm:
  - Derive up to 3 relaxed sub-queries from `input.query` without Node-only deps or NLP packages:
    - Split Latin/numeric tokens by whitespace/punctuation; drop shortest/last modifier when ≥ 2 tokens.
    - For CJK strings (≥ 4 chars), emit a prefix slice (e.g. first 2 chars / suffix 2 chars when unspaced) or split on spaces if spaced.
    - Exclude duplicates and exact match with `input.query` (unless no relaxed sub-query exists, in which case fall back to `input.query` with broader `top_k`).
  - Run sub-queries concurrently against `input.adapter` within `timeoutMs`, deduplicate by `item_id` keeping best score, multiply scores by `config.score_scale` (clamped finite positive number, default `0.85`).
- **Rationale**: Works cleanly in Node 22, Workers, and browser sandboxes; genuinely surfaces complementary recall candidates on `demo-v2` catalog queries (e.g., `"防晒冰袖男"`, `"无线降噪耳机"`, `"iphone16pro"`).

### 4. Gateway and control-plane catalog alignment
- **Decision**:
  - `apps/gateway/src/config.ts`: allow `recall` provider `"adapter_broad"` and `fusion` providers `"rrf" | "weighted" | "max_score"` as built-ins without requiring YAML remote provider entries.
  - `packages/rules/src/pipeline-catalog.ts`: add `"fusion"` to `stage_kinds`, `"adapter_broad"` to `recall.builtin`, add `{ kind: "fusion", builtin: ["rrf", "weighted", "max_score"], external: [] }`, and upgrade `multi-recall-fusion` template to contiguous `primary_recall` (`adapter`, `required`) + `broad_recall` (`adapter_broad`, `fail_open`) sharing `parallel_group: "main_recall"` followed by `recall_fusion` (`fusion`, `provider: "rrf"`, `config: { rrf_k: 60 }`).
  - `apps/api/src/pipeline-overview.ts`: forward optional `stage.parallel_group` when serializing overview stages.

### 5. Zero-dependency `<PipelineSwimlane>` architecture
- **Decision**: Place component at `apps/web/src/components/rules/PipelineSwimlane.vue` with a pure layout helper `apps/web/src/utils/pipelineSwimlane.ts` (easily unit-tested without DOM geometry APIs).
- **Column grouping**:
  - Pure function `groupStagesIntoColumns(stages)` groups contiguous `recall` stages sharing a non-empty `parallel_group` into a single multi-row column; all other stages form single-row columns.
  - Fixed synthetic anchor cards: `Query` on the far left (omitted in compact mode if constrained, or compact pill) and `SERP` on the far right.
  - Between adjacent columns, render fixed-width connector strips containing inline SVG cubic Bezier `<path>` elements computed directly from row counts and fixed CSS card/row heights (`CARD_H`, `ROW_GAP`), guaranteeing crisp fan-out/fan-in lines with zero `ResizeObserver` jitter or third-party layout libraries.
  - In `diff` mode, compute aligned diff columns comparing `baseline.stages` vs `candidate.stages` by `stage_id` (preserving removed stages in their approximate baseline slot with `removed` status, marking `added` and `modified` with semantic CSS tokens).
- **Props / Emits**:
  - `stages: PipelineStageDefinition[]`
  - `mode: "edit" | "trace" | "diff" | "readonly"`
  - `selectedStageId?: string | null`
  - `traces?: StageTrace[]` (for `trace`)
  - `baselineStages?: PipelineStageDefinition[]` (for `diff`)
  - `hookRuleCounts?: Record<string, { main: number; overlay: number; total: number }>` (for `readonly` / `edit`)
  - `missingHooks?: string[]` (semantic warning highlight)
  - `compact?: boolean`
  - Emits: `select(stageId)`, `insert({ afterColumnIndex, kind })`, `addParallelRecall(parallelGroup)`, `move({ stageId, direction })`, `remove(stageId)`, `drilldownHook(hook)`.
- **Styling**: Strictly uses `tokens.css` variables (`--surface-raised`, `--surface-muted`, `--line`, `--text-primary`, `--accent`, semantic status colors) so Light/Dark modes match `DESIGN.md`.

### 6. Structured low-friction stage inspector matrix

| `kind` | Visible Fields | Hidden / Collapsed | Auto-generated `stage_id` & Defaults |
| :--- | :--- | :--- | :--- |
| `rule_hook` | Hook selector (+ mapped rule types & active `Main` rules preview), optional failure policy (default: required) | `timeout_ms`, `max_candidates`, `tunables`, `config` | `query_rules` / `recall_rules` / `score_rules` / `finalize_rules` |
| `recall` | Provider selector (builtin + external), parallel group badge, failure policy (`default: required`), `timeout_ms`, `max_candidates`, `score_scale` (when `adapter_broad`), experiment tunables presets | Raw extra `config` inside `<AdvancedJsonDisclosure>` | `primary_recall` (`adapter`, `required`) / `broad_recall` (`adapter_broad`, `fail_open`, `timeout_ms: 350`, `score_scale: 0.85`) |
| `fusion` | Strategy selector (`rrf`/`weighted`/`max_score`), `rrf_k` (default `60`, shown for `rrf`), auto-populated upstream branch weights, `max_candidates`, experiment tunables preset (`rrf_k`) | Raw extra `config` inside `<AdvancedJsonDisclosure>` | `recall_fusion` (`provider: "rrf"`, `config: { rrf_k: 60 }`) |
| `rank` / `rerank` | Provider selector (builtin + registered ranking endpoints w/ health), `top_n`, `feature_fields` tag multi-select, failure policy (`default: fail_open`), `timeout_ms`, `max_candidates`, experiment tunables presets (`top_n`, `blend_weight`) | Raw extra `config` inside `<AdvancedJsonDisclosure>` | `baseline_rank` / `semantic_rerank` (`failure_policy: "fail_open"`) |
| `ad_mix` | Provider selector, structured `slots` positive-int list (prefilled `[2, 5]`), `max_ads` (prefilled `2`), failure policy (`default: fail_open`), `timeout_ms`, experiment tunables preset (`max_ads`) | Raw extra `config` inside `<AdvancedJsonDisclosure>` | `ad_mix` (`slots: [2, 5]`, `max_ads: 2`, `failure_policy: "fail_open"`) |

- Pipeline-level `budget` inputs are removed from the editor UI; `RulesPipelineDetailPage.vue` no longer carries dead `boundRulesets` / `saveBindings` code and reads matched rules from the active `Main` ruleset.
- `tunables` rows render type-aware widgets: `boolean` → `ElSwitch`, `number` → `default`/`min`/`max` numeric inputs, `string` → `default` + comma-separated `enum` tags.
- `RulesPipelinesPage.vue` create modal auto-generates kebab-case `slug` from name/template until manually edited.

### 7. Demo seed update (`apps/api/src/seed`)
- Add `DEMO_PIPELINE_MULTI_RECALL_PROFILE_ID = "rpp_demo_multi_recall"`, `DEMO_PIPELINE_MULTI_RECALL_V1 = "pl-multi-recall-demo-v1"`, `DEMO_PIPELINE_MULTI_RECALL_V2 = "pl-multi-recall-demo-v2"` in `constants.ts`.
- Seed profile `multi-recall-demo` (「多路召回 RRF 融合管线」) in `apps/api/src/seed/rules.ts` (preserving `semantic-rerank` as project default so existing overview/experiment assertions remain untouched):
  - `v1` (`active`): `query_rules` → parallel `[primary_recall (adapter, required), broad_recall (adapter_broad, fail_open, score_scale: 0.85)]` (`parallel_group: "main_recall"`) → `recall_fusion (rrf, rrf_k: 60)` → `recall_rules` → `score_rules` → `baseline_rank` → `finalize_rules`.
  - `v2` (`pending_approval`, requested by `reviewerId`): adds `semantic_rerank` and tunes `rrf_k: 45` so `/rules/releases` immediately showcases a multi-change swimlane diff against `v1`.

## Risks / Trade-offs

- **[Risk] Existing tests assert old flat `stage_traces` markup or removed `budget` / `boundRulesets` selectors** → Mitigation: Preserve `data-test="sandbox-pipeline-trace"` and `data-test="sandbox-stage-trace-<stageId>"` on trace swimlane nodes; run targeted Vitest suites for rules/sandbox/releases/overview and update only selectors intentionally removed with dead UI.
- **[Risk] Wide swimlanes on narrow viewports** → Mitigation: Wrap the swimlane track in `overflow-x: auto` with crisp fixed card width (`192px`, compact `156px` in `readonly`), and never force cards to squash below readable width.
- **[Risk] SVG Bezier connector alignment drift if node card heights vary** → Mitigation: Use fixed track row heights for connector anchor calculations (flex vertical centering inside each fixed-height lane slot) so computed start/end Y coordinates always match port dots exactly.
- **[Risk] `adapter_broad` may double upstream latency on remote ES adapters if unguarded** → Mitigation: Default secondary `adapter_broad` branch to `failure_policy: "fail_open"` with `timeout_ms: 350` in templates, inspector pre-fills, and demo seed, running concurrently with the primary recall branch.
- **[Risk] Existing `demo-seed-data` tests asserting exact row counts** → Mitigation: Check all seed tests during implementation and update expected pipeline profile/version counts only where strictly needed, keeping strict idempotency verified.
