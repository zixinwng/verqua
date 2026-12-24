# Tasks

## 1. New experiment dialog wizard (UX-EX-01)

- [x] 1.1 Add ux-domain experiment locale keys in `apps/web/src/locales/ux/experiments.zh-CN.ts` and `experiments.en-US.ts` for dialog title/subtitle, mode switch labels, AI labels/actions, 3-step wizard labels/descriptions/buttons, context labels, status/traffic/runtime column labels, runtime formats and layer create action copy; keep placeholders identical and `en-US` free of CJK.
- [x] 1.2 Rewrite `apps/web/src/pages/experiments/ExperimentsNewPage.vue` to mount inside a centered 820px `ElDialog` (`data-test="experiment-new-dialog"`) opened by `/experiments/new`, keep route query prefill (`project_id`, `cluster_id`, `query_set_id`, `ruleset_version`, `pipeline_profile`, `pipeline_version`, `autopilot_run_id`), preserve the page root test id, and close/navigate back to `/experiments/list` on cancel/dialog close.
- [x] 1.3 Add the top mode switch (`experiment-mode-ai` / `experiment-mode-manual`) with independent state: AI first screen renders exactly three inputs (goal, candidate version, primary metric) + generate button; existing `planExperiment` API and plan preview content are preserved in a flat muted block (no `AiInsightCard`/`.sl-card`), and 「采纳并核对」 applies the plan and switches to manual mode on step 3 with an applied hint.
- [x] 1.4 Implement the manual 3-step wizard with clickable stepper (`experiment-wizard-step-1..3`), progress text, prev/next/create footer buttons (`experiment-wizard-prev`, `experiment-wizard-next`, `experiment-create-button`) and `v-show` panels (`experiment-wizard-panel-1..3`) preserving all existing field selectors; keep step 1 basic info and traffic plus occupancy bar, step 2 variants, step 3 guardrails/query set.
- [x] 1.5 Integrate step 1 traffic: move layer select into `experiment-section-traffic`, keep occupancy block and conflict/auto-allocate errors, place one `PercentRangeControl` directly under the occupancy bar with the auto-allocate button, and keep raw bucket inputs in the default-collapsed `experiment-range-advanced` disclosure.
- [x] 1.6 De-nest step 2 variants: render each variant as one `.sl-surface-muted` block with core fields (name, weight, ruleset version, pipeline version, control flag), move variant key, raw `algorithmParams` JSON and tunable rows into per-variant default-collapsed 「高级参数」 `AdvancedJsonDisclosure`; verify zero `.sl-card` inside dialog and no nested `.sl-card .sl-card`.
- [x] 1.7 Complete step 3 guardrails: 2×2 threshold grid with existing inputs, `AppSwitch` auto-pause (`experiment-guardrail-auto-pause`), optional query-set selector block with default-collapsed raw JSON disclosure (`experiment-query-set-advanced`) and query tags; preserve cluster/query-set context strip at dialog top including raw disclosures.
- [x] 1.8 Update/add `experiments-new-ux.test.ts` tests: centered 820px dialog and no drawer; AI-first 3-input screen; mode switching independence and state preservation; 3-step visibility/navigation; AI apply → prefilled manual step 3 confirm state; URL prefill inside dialog; no nested cards; percent range integration and converted submit payload.
- [x] 1.9 Update existing flows that mount `/experiments/new` to navigate manual mode/step 3 (or apply AI plan): `experiments-flow.test.ts`, `experiments-lifecycle-ux.test.ts`, `pipeline-visibility.test.ts`, `p2-governance.test.ts`, `autopilot-experiment-prefill.test.ts`; preserve prefilled ruleset/pipeline/query-set/cluster payload assertions.
- [x] 1.10 Add `pages/experiments/ExperimentsNewPage.vue` to the migrated-dialog guard in `global-ux-standards.test.ts` and verify it has zero `.sl-card` frames inside `ElDialog`.

## 2. Experiment list column convergence (UX-EX-02)

- [x] 2.1 Converge `ExperimentsListPage.vue` to 8 semantic columns: name (260px/min 240px ellipsis + tooltip), status+guardrail badges (176px), traffic allocation `<layer> · <P% (start-end)>` (230px ellipsis), policy versions (220px), runtime `<已跑 N 天 · MM-DD 创建>` / `未启动 · MM-DD 创建` (190px), lift preview (220px), decision (120px), actions (180px right sticky).
- [x] 2.2 Merge status and guardrail health into one badge cell and runtime merges running days + created date; keep start draft and view detail actions and fallback policy versions when summaries fail; remove unused `formatTime` import and old standalone columns.
- [x] 2.3 Update list assertions in `experiments-flow.test.ts` and `experiments-lifecycle-ux.test.ts` for 8 headers/labels, semantic widths/no-wrap, sticky first/last, merged traffic allocation text (`默认实验层 · 50% (0-5000)` / `20% (0-2000)`), merged status+guardrail cell text, runtime text with `12-15 创建`, and preserved lift/summary assertions.

## 3. Experiment layer management verification (UX-EX-03)

- [x] 3.1 Verify `ExperimentsLayersPage.vue` exists at `/experiments/layers` with route + sidebar entry, custom table showing name/description/salt/running count/occupancy bar visualization, no `ElDrawer`, and centered 480px create `ElDialog` with existing create/error selectors.
- [x] 3.2 Update the header primary action copy to 「+ 新建实验层」 via `ux.experiments.layers.createAction` (zh-CN/en-US) while keeping `experiment-layers-create-open`, dialog form selectors and submit behavior unchanged.

## 4. Localization, guards and verification

- [x] 4.1 Verify `i18n.test.ts` key/placeholder parity and no CJK in `en-US`; update `terminology.test.ts` catalog assertion to account for the scaffolded `locales/ux` directory while asserting experiments ux catalogs exist.
- [x] 4.2 Run `pnpm --filter @verqua/web test`, `pnpm --filter @verqua/web typecheck` and record actual results; confirm no backend/schema changes so `pnpm build:pg` is not required.
- [x] 4.3 Run `openspec validate ux-walkthrough-experiments --strict` and fix any spec format issues; do not archive.
