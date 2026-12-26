# Spec Delta

## MODIFIED Requirements

### Requirement: Dedicated Pipeline and Ruleset Detail Pages
`/rules/pipelines` SHALL host the 4 built-in templates and pipeline directory with clone and set-default actions, and its create-pipeline dialog SHALL auto-derive an editable kebab-case `slug` from the entered name or selected template. `/rules/pipelines/:id` SHALL render a zero-dependency GitHub Actions-style swimlane editor (`<PipelineSwimlane mode="edit">`) as its primary orchestration surface with a structured click-to-edit stage inspector, remove dead `boundRulesets`/`saveBindings` scaffolding, omit unread pipeline-level `budget` UI inputs, and retain version history. `/rules/rulesets` SHALL pin `Main` above tabbed `Overlay` lists (`active`/`absorbed`/`archived`); `/rules/rulesets/:id` SHALL provide patch-op editing, absorb/archive actions, and merge-batch history with revert/split dialogs.

#### Scenario: Open pipeline detail and jump to sandbox
- **WHEN** a user navigates to `/rules/pipelines/:id` and clicks「去沙箱测试」
- **THEN** the console navigates to `/rules/sandbox` with that pipeline profile preselected for preview

#### Scenario: Create pipeline dialog auto-derives editable slug
- **WHEN** a user opens「新建管线」on `/rules/pipelines` and picks a template or edits the name
- **THEN** the `slug` field pre-fills a valid kebab-case suggestion that the user can still override before submitting

#### Scenario: Open ruleset detail without nested drawers
- **WHEN** a user clicks a ruleset in `/rules/rulesets`
- **THEN** the console navigates to `/rules/rulesets/:id` displaying Hook filter tabs, rules table, diagnostics trigger, and Git-style lifecycle controls without nested drawers

#### Scenario: Ruleset management pins Main above filtered Overlay tabs
- **WHEN** a user opens `/rules/rulesets`
- **THEN** the unique `Main` ruleset appears pinned at the top and overlays are filterable by `进行中`, `已吸收`, and `已归档`

### Requirement: Batch Sandbox Replay and Structured SERP Diff
The `/rules/sandbox` replay tab SHALL support single-query and batch replay from a Cluster or Query Set, prefill batch source from `cluster_id`/`query_set_id` route queries, show summary counts/filters and expandable per-query structured SERP diff cards with movement badges, score deltas, rule provenance and conflicts, and use the same structured diff for single replay while preserving existing selectors and `.diff-panel`. Single replay traces SHALL be visualized using `<PipelineSwimlane mode="trace">` displaying per-stage status, duration, candidate funnel (`input_count → output_count`), warning codes, and parallel recall wave grouping while keeping `data-test="sandbox-pipeline-trace"` and `data-test="sandbox-stage-trace-<stageId>"` selectors.

#### Scenario: Run batch replay from a problem cluster
- **WHEN** a user selects cluster batch mode, chooses a project cluster, keeps the pipeline/ruleset configuration, and clicks batch replay
- **THEN** the page posts `cluster_id`, project and preview configuration to `/api/rules/sandbox/batch-preview`, then renders a summary bar with improved/unchanged/regressed/conflict counts and coverage stats plus per-query cards

#### Scenario: Filter and expand batch diff cards
- **WHEN** batch results contain queries in different outcome buckets and the user filters by `regressed` or expands one query card
- **THEN** only matching query cards remain, and the expanded card shows before/after items with `↑`/`↓` rank movement deltas, `NEW`/`BLOCKED`/`DROPPED` badges, score deltas, matched rule id/type/ruleset version, warnings and blocked item ids

#### Scenario: Deep links preselect batch context
- **WHEN** a user opens `/rules/sandbox?cluster_id=clu_1` or `/rules/sandbox?query_set_id=qset_1`
- **THEN** replay batch mode is preselected with that cluster or query set, and for `cluster_id` the AI suggestion tab still prefills the same source cluster

#### Scenario: Single replay renders structured SERP diff with legacy compatibility
- **WHEN** a user runs a single-query preview that rewrites the query, adds/raises/drops items, blocks an item, or reports conflicts/stage traces
- **THEN** the result area renders the structured before/after SERP diff and still shows applied rulesets, pipeline/stage traces, warnings and conflict labels inside the existing `data-test` regions with a `.diff-panel` element

#### Scenario: Single replay renders trace swimlane with parallel recall grouping
- **WHEN** a user runs a single-query preview whose stage traces include parallel recall branches
- **THEN** `<PipelineSwimlane mode="trace">` renders inside `data-test="sandbox-pipeline-trace"` with `data-test="sandbox-stage-trace-<stageId>"` nodes showing `duration_ms`, `input_count → output_count`, status, warning codes, and `parallel_group`

### Requirement: Rules UX Internationalization and Compatibility
All new rules console labels, badges, filters, hints, validation and error messages SHALL resolve through i18n keys without hardcoded Chinese in page code, adding matching `zh-CN` and `en-US` keys with identical placeholders; existing `data-test` selectors and flow behaviors SHALL be preserved.

#### Scenario: New copy resolves in the active locale
- **WHEN** the rules sandbox, pipeline swimlane, pipeline editor, ruleset editor, release center, and admin project form render in the configured locale
- **THEN** no raw i18n key or hardcoded Chinese appears in page source, and all new keys resolve to non-empty strings with matching placeholder names across available locales

#### Scenario: Existing rules tests keep working
- **WHEN** the existing web suite for sandbox preview, AI suggestion acceptance, ruleset rule editing, release approval, and blocklist runs
- **THEN** its selectors and flows still pass, with only intentionally changed raw-input field interactions covered by the structured controls or collapsed advanced fallback

## ADDED Requirements

### Requirement: Zero-Dependency Reusable Pipeline Swimlane Component
The Web console SHALL provide a reusable native Vue 3 + SVG `<PipelineSwimlane>` component (zero third-party graph, flow, or layout libraries) styled with Light/Dark `tokens.css` variables. It SHALL arrange stages left-to-right into columns, stack contiguous same-`parallel_group` `recall` stages vertically with SVG Bezier fan-out/fan-in connectors, and support four modes:
- `edit` on `/rules/pipelines/:id`: between-column `+` insert anchors, `+ 添加并行召回路` on recall columns (auto-assigning `parallel_group` and suggesting/inserting a downstream `fusion` node), quick reorder/remove actions, and semantic warnings (misplaced `pre_recall`, missing hooks required by the active `Main` ruleset, parallel recalls without `fusion`).
- `trace` on `/rules/sandbox`: overlays execution status, `duration_ms`, `input_count → output_count`, and warning badges per stage.
- `diff` on `/rules/releases`: renders added, modified, and removed stages in position against the active baseline version inside the pipeline review dialog while keeping raw JSON collapsed.
- `readonly` on `/rules/overview`: renders a compact swimlane of the active default online pipeline inside the baseline card showing per-hook `Main`/`Overlay` rule counts with click-through drilldown.

#### Scenario: Operator adds a parallel recall branch and inserts a hook in edit mode
- **WHEN** an operator clicks `+ 添加并行召回路` on the recall column in `/rules/pipelines/:id` and inserts a `score_adjust` hook between `fusion` and `rank`
- **THEN** the swimlane renders the two recall nodes stacked vertically sharing a `parallel_group` connected into the downstream `fusion` node, and places the new hook node in the chosen column without manual coordinate dragging

#### Scenario: Release review dialog renders swimlane diff against active baseline
- **WHEN** an operator opens a `pending_approval` pipeline release whose definition adds or modifies a stage relative to the active version
- **THEN** the dialog renders `<PipelineSwimlane mode="diff">` visually distinguishing added, modified, and removed nodes in place with raw JSON collapsed by default

#### Scenario: Strategy overview shows compact readonly swimlane of default pipeline
- **WHEN** an operator opens `/rules/overview`
- **THEN** the baseline card displays a compact `<PipelineSwimlane mode="readonly">` for the active default pipeline with per-hook rule counts and clickable drilldown

### Requirement: Structured Low-Friction Pipeline Stage Inspector
When a stage is selected in `/rules/pipelines/:id`, the inspector panel SHALL show only fields relevant to that stage `kind`, auto-generate unique semantic `stage_id`s on insert, replace raw JSON `config` editing with structured controls, and keep arbitrary extra JSON inside a default-collapsed `<AdvancedJsonDisclosure>`. Pipeline-level `budget.timeout_ms` and `budget.max_candidates` inputs SHALL NOT be displayed in the editor UI.
- `rule_hook`: show Hook selector (with mapped rule types and active `Main` rules preview) and optional failure policy; hide `timeout_ms`, `max_candidates`, `tunables`, and `config`.
- `recall`: show Provider selector (builtin + external with health status), parallel group summary, failure policy with explicit default explanation (`default: required`), timeout, `max_candidates`, and `score_scale` when provider is `adapter_broad`.
- `fusion`: show strategy selector (`rrf`, `weighted`, `max_score`), `rrf_k` input (for `rrf`, default `60`), auto-populated per-branch weights derived from upstream parallel recall `stage_id`s, and `max_candidates`.
- `rank` / `rerank`: show Provider selector (builtin + registered ranking endpoints with health status), `top_n`, `feature_fields` tag/multi-select (default passthrough all), failure policy (`default: fail_open`), timeout, and `max_candidates`.
- `ad_mix`: show Provider selector, structured `slots` positive-integer list (prefilled `[2, 5]`), `max_ads` (prefilled `2`), failure policy (`default: fail_open`), and timeout.
- `tunables`: provide per-stage one-click A/B experiment preset checkboxes plus type-aware custom rows (`boolean` switch, `number` with `min`/`max`, `string` with `enum`).

#### Scenario: Selecting a rule_hook hides irrelevant execution fields
- **WHEN** an operator selects a `rule_hook` node in `/rules/pipelines/:id`
- **THEN** the inspector displays the Hook selector, mapped rule types, matched active `Main` rules preview, and failure policy, and does NOT render `timeout_ms`, `max_candidates`, `tunables`, or raw `config` inputs

#### Scenario: Selecting a fusion stage configures strategy and branch weights structurally
- **WHEN** an operator selects a `fusion` node preceded by parallel recalls `primary_recall` and `broad_recall`
- **THEN** the inspector lets the operator pick `rrf`, `weighted`, or `max_score`, edit `rrf_k` (default `60`) for `rrf`, adjust weights for `primary_recall` and `broad_recall`, and toggle `rrf_k` exposure as an A/B tunable without editing raw JSON

#### Scenario: Selecting ad_mix provides prefilled structured slots and max_ads
- **WHEN** an operator inserts a new `ad_mix` stage into the pipeline
- **THEN** the stage is pre-filled with a unique `stage_id` (e.g., `ad_mix`), `slots: [2, 5]`, and `max_ads: 2`, editable via structured inputs while raw JSON stays collapsed
