# Design

## Context

- `ExperimentsNewPage.vue` currently renders a full page with workspace + summary rail, four `FormSection` blocks and `PercentRangeControl` (foundation work), but AI planning and the manual form still compete vertically, the page is not a dialog, and the variant/guardrail flow is a single long scroll instead of a focused wizard.
- `ExperimentsListPage.vue` renders 11 semantic-width columns (foundation work) but keeps separate layer, traffic, status, guardrail, running-days and created-at columns, so on 1280–1440px laptops the table scrolls more than needed and status/guardrail attention signals are split.
- `ExperimentsLayersPage.vue` already exists at `/experiments/layers` with a sidebar entry, occupancy bars, no `ElDrawer` and a centered 480px create dialog (foundation). Only the header action copy ("创建实验层") differs from the walkthrough wording ("+ 新建实验层").
- `apps/web/src/locales/ux/experiments.*.ts` are scaffolded empty catalogs merged into `zh-CN.ts` / `en-US.ts` under `ux.experiments`; new strings must be added only there.

## Goals / Non-Goals

**Goals**

- Deliver UX-EX-01 as a single centered 820px `ElDialog` opened by `/experiments/new`, with top-level AI/manual mode switching and a 3-step manual wizard, zero nested `.sl-card` surfaces, integrated traffic/range control and collapsed advanced JSON/algorithm fields.
- Preserve every route query prefill, API call, payload field, validation rule, autopilot linking and existing `data-test` selector used by flows.
- Deliver UX-EX-02 by collapsing the experiment list to 8 columns with merged traffic allocation, status+guardrail badge, runtime (days+created) while keeping semantic widths, ellipsis tooltips and sticky horizontal scrolling.
- Verify UX-EX-03 and adjust only the layer page header action copy.
- Add test coverage for the new dialog/wizard and list behavior; update existing tests that expected a standalone new-experiment page.

**Non-Goals**

- No backend, API contract or database schema changes; no new experiment DTO fields.
- No changes to experiment detail, guardrail page, router paths, module guards or sidebar ordering.
- No edits to main locale files or the global `ui-kit` primitives.
- No changes to AI plan generation logic or heuristic/LLM response contract.

## Decisions

### 1. Dialog shell and route lifecycle

- `/experiments/new` remains the canonical route; `ExperimentsNewPage.vue` renders a minimal page root (`data-test="experiments-new-page"`) containing `<ElDialog v-model="dialogVisible" width="820px" align-center :close-on-click-modal="false">` with `dialogVisible = ref(true)`.
- Closing the dialog (X or cancel button) navigates to `/experiments/list`; successful creation also navigates to `/experiments/list` (existing behavior). No route changes are needed, so Cases/Autopilot/Eval/Experiments links with query params continue to work.
- Dialog body wrapper gets `data-test="experiment-new-dialog"` and `max-height: 74vh; overflow-y: auto` so long steps scroll inside the dialog without page overflow.
- Keep `ElDialog` default in-place teleport (append-to-body false) so existing jsdom tests and wrappers can inspect dialog content; tests also assert `.el-dialog` style width `820px` and absence of `.el-drawer`.

### 2. Modes and wizard state

- `mode: "ai" | "manual"` defaults to `"ai"` to preserve the AI-first entry ("AI 智能创建" listed first).
- AI panel:
  - `FormSection` with exactly three inputs: goal textarea (`experiment-goal`), candidate version input (`experiment-ruleset-version`, prefilled from route/plan) and primary metric input (`experiment-primary-metric`).
  - Generate button (`experiment-plan-button`) calls existing `experimentsApi.planExperiment` with `{ goal, ruleset_version?, primary_metric_id? }`.
  - Plan preview uses a flat `.sl-surface-muted` block (`experiment-plan-result`) rather than `AiInsightCard` (which carries `.sl-card`), keeping all source/unit/variant/analysis/rationale/risk text and the source badge.
  - 「采纳并核对」 (`experiment-apply-plan`) runs the existing `applyPlan` mapping (name, hypothesis → description, assignment unit, traffic share → 0..share buckets, zero-result guardrail, variants, analysis params, sole-layer default, treatment ruleset) and switches `mode = "manual"`, `activeStep = 3`, showing a plan-applied hint and focusing the final confirm step where the create button lives.
- Manual panel renders a stepper (`experiment-wizard-stepper`) with 3 clickable step buttons (`experiment-wizard-step-1..3`) and a progress text (`experiment-wizard-progress`); step panels use `v-show` so the DOM keeps all existing field selectors available and wizard state survives step/mode switching:
  - `experiment-wizard-panel-1`: `experiment-section-basic` (name, assignment unit, description; 实验层 select moved to traffic section) + `experiment-section-traffic` (layer select, occupancy bar, integrated range block).
  - `experiment-wizard-panel-2`: `experiment-section-variants`.
  - `experiment-wizard-panel-3`: `experiment-section-guardrails` (2×2 threshold grid, `AppSwitch` auto-pause, optional query-set block).
- Footer inside manual mode: cancel, prev (`experiment-wizard-prev`), next (`experiment-wizard-next`), and create (`experiment-create-button`, visible on step 3); AI mode footer has cancel only. Because panels use `v-show`, the create button exists in DOM once manual mode is active and tests navigate through the stepper/mode controls explicitly.
- `createError` (`experiment-create-error`) renders above the footer in all steps/modes; full validation still runs on submit. Step navigation itself does not block, preserving existing validation-on-submit tests and allowing users to jump to a later step for review.

### 3. Step 1 traffic integration

- Layer select keeps `data-test="experiment-layer"` and moves into `experiment-section-traffic`.
- Occupancy block (`experiment-occupancy`) stays a `.sl-surface-muted` block under the layer select showing segments/badges/conflict/auto-allocate error, loading and failure hints.
- Immediately below the occupancy block, a flat range header row shows the range title/hint and the one-click `experiment-auto-allocate` button (`AppButton secondary sm`), followed directly by one `PercentRangeControl` (`experiment-range-percentage`) configured with existing `experiment-range-*` test ids and `rangeConversionSummary`.
- Raw bucket inputs remain inside `AdvancedJsonDisclosure` (`experiment-range-advanced`, collapsed by default).

### 4. Step 2 variants without nested cards

- Each variant is a `.sl-surface-muted` block (`experiment-variant-row-N`) with no `.sl-card`.
- Core grid exposes: name (`experiment-variant-name-N`), weight (`experiment-variant-weight-N`), ruleset version select (`experiment-variant-ruleset-N`), pipeline version select (`experiment-variant-pipeline-profile-N`, wrapped in `experiment-variant-pipeline-N` label), and control radio (`experiment-variant-control-N`). Remove action stays visible in the block header.
- One `AdvancedJsonDisclosure` per variant (`experiment-variant-advanced-N`, title 「高级参数」, collapsed by default) contains:
  - variant key input (`experiment-variant-key-N`);
  - raw algorithm params textarea (`experiment-variant-algorithm-params-N`);
  - pipeline tunables group: title, add button (`experiment-variant-add-tunable-N`), empty hint, tunable rows (`experiment-variant-tunable-*`).
- All serialization/validation logic in `buildVariantAlgorithmParams` is unchanged.

### 5. Step 3 guardrails and query set

- Keep the 2×2 `.sl-form-grid--two` grid with existing four threshold inputs/test ids/placeholders.
- Replace the raw checkbox row with ui-kit `AppSwitch` bound to `guardrailAutoPause` (`test-id="experiment-guardrail-auto-pause"`), label from ux locale.
- Query-set block (flat divider block, no card): title/hint, existing `experiment-query-set-import` select with set options, `AdvancedJsonDisclosure` (`experiment-query-set-advanced`) containing the raw JSON textarea (`data-test="experiment-query-set"` to preserve tests) and invalid JSON error, plus query tags.
- Top-of-dialog context strip keeps cluster (`experiment-cluster-context`) and loaded query-set (`experiment-query-set`, with `experiment-query-set-raw` / preview disclosures) sections so route prefill is visible regardless of mode/step.

### 6. Experiment list convergence (UX-EX-02)

- Columns become exactly 8 (so `DataTable` auto-enables wide-table scroll + sticky first/last):
  1. `name` — semantic name, 260px/min 240px, ellipsis + tooltip, RouterLink with title.
  2. `status_guardrail` — 176px; renders status `StatusBadge` + guardrail health `StatusBadge` (if present) side-by-side.
  3. `traffic_allocation` — 230px, ellipsis + tooltip; string `<layer name> · <P% (start-end)>`.
  4. `policy_versions` — 220px; existing policy version badges.
  5. `runtime` — 190px; `已跑 {days} 天 · {date} 创建` when `running_days` exists else `未启动 · {date} 创建`; date is UTC `MM-DD` from `created_at`.
  6. `lift_preview` — 220px; existing Lift preview formatter and `experiment-lift-preview-<id>` test id.
  7. `decision` — 120px; decision badge.
  8. `actions` — 180px right aligned, sticky right; start draft button + view detail link.
- Row object keeps `guardrail_health` for the merged status slot; `layer_name`/`traffic`/`running_days`/`created_at` standalone columns are removed. If summary endpoint fails, fallback policy versions still render, traffic uses formatted range, runtime uses date with `未启动` and missing lift/guardrail/decision render `—`/absent badge.
- `experiments-status-badges` CSS keeps no-wrap flex with small gap.

### 7. Layer page verification (UX-EX-03)

- Verified existing `ExperimentsLayersPage.vue`: route `/experiments/layers` with `meta.module: "experiments"`, sidebar item `experiments-layers` in `navigation.ts`, custom table with explicit column widths, occupancy bar (`experiment-occupancy-bar` segments occupied/free) + summary text, no `ElDrawer`, and centered 480px `ElDialog` for creation with existing form test ids.
- Only functional gap: header primary button copy updated to 「+ 新建实验层」 via new `ux.experiments.layers.createAction` key (dialog submit keeps existing locale).

### 8. Localization and source guards

- All new keys live in `apps/web/src/locales/ux/experiments.zh-CN.ts` and `.en-US.ts` under `ux.experiments.{dialog,context,ai,wizard,list,layers}`; existing `experiments.*` / `uxStandards.*` keys are reused for unchanged labels.
- `en-US` mirror contains no CJK and identical placeholders (`stepIndicator {current}/{total}`, `variantTitle {index}`, `runtime {days}/{date}`, `runtimeNotStarted {date}`).
- `terminology.test.ts` catalog check is updated to ignore the scaffolded `ux` subdirectory when asserting root locale files, and assert `experiments.zh-CN.ts` / `experiments.en-US.ts` exist.
- `global-ux-standards.test.ts` migrated-dialog list adds `pages/experiments/ExperimentsNewPage.vue` to enforce zero `.sl-card` frames inside `ElDialog`.
- Existing tests that directly clicked create on `/experiments/new` now switch to manual mode + step 3 (or apply AI plan which lands on step 3); selectors remain valid because panels use `v-show`.

## Risks / Trade-offs

- **Dialog + `v-show` DOM presence**: All manual fields exist in DOM while AI mode is active, hidden via `display:none`. Tests must assert visibility via style or navigation; real users cannot focus/click hidden controls. This preserves legacy selectors and cross-module tests while still delivering a focused wizard UX.
- **Duplicate `data-test="experiment-query-set"`**: Retained from the existing page (top context section vs raw JSON textarea) because existing tests rely on both `wrapper.find('[data-test="experiment-query-set"]')` resolving the section and the disclosure containing a field with that id.
- **Default AI mode**: Existing flows that only fill manual fields must explicitly switch mode (or use AI plan); updated tests and design document this intentional behavior.
- **OpenSpec scaffold test**: `terminology.test.ts` previously failed against the scaffolded `locales/ux` directory on this branch; test updated minimally to validate root locale files plus ux catalogs.
- **No backend changes**: AI plan and create payloads rely on existing fields; no migration/rollback concerns.

## Migration Plan

1. Add ux locale catalogs for experiments (zh-CN/en-US).
2. Rewrite `ExperimentsNewPage.vue` as the centered dialog wizard preserving script logic/selectors/payload.
3. Converge `ExperimentsListPage.vue` to 8 columns with merged cells and runtime formatting.
4. Update `ExperimentsLayersPage.vue` header action copy.
5. Update/add web tests for wizard, list, layer page, guard and cross-module flows.
6. Run `pnpm --filter @verqua/web test`, `pnpm --filter @verqua/web typecheck`, and validate `openspec validate ux-walkthrough-experiments --strict`.
7. Rollback: frontend-only change; revert commit. No data/schema changes.
