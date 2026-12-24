# Tasks

## 1. UX-EV-01 Query set profile card

- [x] 1.1 Add `getQuerySetProfile` aggregation in `packages/eval/src/query-set-profile.ts` (total queries, PV coverage/traffic share, strata with sample queries, top-5 categories, query types, missing-field counts; graceful on missing fields) and route `GET /projects/:id/query-sets/:querySetId/profile`.
- [x] 1.2 Add `apps/web/src/api/ux/eval.ts` with profile fetch, local fallback builder, standard-bank candidate/promote/bulk-promote/lookup helpers.
- [x] 1.3 Upgrade `RoundCreateWizard` step 1 preview to the multi-dimensional profile card: stat tiles, strata distribution bar/legend, top categories, query-type distribution, representative samples per stratum, missing-field hint, and >500-query mode-aware duration/cost warning; keep `wizard-qs-preview` and fallback behavior.
- [x] 1.4 Add backend and wizard profile tests.

## 2. UX-EV-02 Baseline and independent overrides

- [x] 2.1 Extend `EvalComparisonTarget` with `combined` (pipeline + ruleset) in backend and web types; normalize in `rounds.ts`.
- [x] 2.2 Implement joint replay in `apps/api/src/eval-comparison-replay.ts` (pipeline definition + ruleset compiled rules) while preserving single-target behavior.
- [x] 2.3 Refactor wizard step 2 to label the baseline (step-1 env active online config) and present independent ruleset/pipeline override selects with combined-effect hint; update review summary and payload; show combined label on round detail.
- [x] 2.4 Add backend/API combined-target tests and frontend single + joint override tests.

## 3. UX-EV-03 Role-split rating and arbitration

- [x] 3.1 Compute `can_arbitrate` in eval workbench summary and project-role-aware arbitration selection; add backend test.
- [x] 3.2 Split Eval sidebar into 标注台 and 仲裁台 items with independent badges and `requiresArbitration`; compute capability in `AppLayout` with summary fallback; delete `EvalWorkbenchTabs.vue` and remove it from both pages.
- [x] 3.3 Add `meta.requiresArbitration` route guard blocking unauthorized `/eval/arbitration`; refresh `/auth/me` after login for project roles.
- [x] 3.4 Update navigation/sidebar tests and add annotator hidden-nav/route-block + role helper tests.

## 4. UX-EV-04 Gate concept guide and dialog

- [x] 4.1 Replace collapsed gate explainer with persistent 3-step guide and Releases/Autopilot primary-path links.
- [x] 4.2 Upgrade gate create dialog: mode cards with time/accuracy copy, baseline auto-replay hint, loose/standard/strict threshold presets, default-collapsed advanced thresholds with plain-language explanations; preserve `gate-form-*` selectors and payloads.
- [x] 4.3 Update gate flow tests for guide, presets, advanced disclosure and mode cards.

## 5. UX-EV-05 Query set action de-duplication

- [x] 5.1 Make query sets page header actions tab-aware (sets vs library); remove duplicate library toolbar import and sampling primary; add contextual `sample-filtered-library` action.
- [x] 5.2 Add `initialFilters` support to `QuerySetSamplingWizard` and pass current library filters (keyword/category/query type/PV).
- [x] 5.3 Add workbench test asserting tab-aware actions and filter passthrough.

## 6. UX-EV-06 / UX-EV-07 Standard bank workflow and calibration tabs

- [x] 6.1 Implement `packages/eval/src/standard-bank.ts` + routes for candidate listing/filtering, candidate promotion, gold-label bulk promotion and product metadata lookup; export and test.
- [x] 6.2 Rebuild `EvalCalibrationPage` with top-level 标准题库 / LLM 校准 tabs, status strip, reuse pool description/filter/select-all/batch promotion, and add-standard dialog tabs ordered round (default) → upload → manual with candidate filters/editable grade+reason/multi-select batch promote and manual auto lookup.
- [x] 6.3 Keep existing calibration/lock/history selectors and add calibration page tests for new tabs, reuse pool, candidate promotion and lookup.

## 7. UX-EV-08 Settings sub-tabs

- [x] 7.1 Split `EvalSettingsPage` into 评分体系与标签 / AI 裁判与 Prompt / 标注质检与熔断 / 标签复用设置 tabs with descriptions and preserved selectors.
- [x] 7.2 Add light/standard/strict QC presets with plain-language hints and fingerprint/qc-ratio explanations; preserve `focus=prompt` deep link focusing Prompt tab.
- [x] 7.3 Move save action to page header with unsaved-change indicator; update settings/settings-flow tests.

## 8. Localization, OpenSpec and verification

- [x] 8.1 Add all new copy under `apps/web/src/locales/ux/eval.zh-CN.ts` and `.en-US.ts` with mirrored keys/placeholders and no CJK in en-US; update tests where tabs/sidebar intentionally changed.
- [x] 8.2 Create OpenSpec change artifacts (`proposal.md`, `design.md`, `tasks.md`, delta specs) and validate with `openspec validate ux-walkthrough-eval --strict`.
- [x] 8.3 Run `pnpm --filter @verqua/web test`, `pnpm --filter @verqua/web typecheck`, `pnpm --filter @verqua/eval test`, `pnpm --filter @verqua/api test` and record outputs; no schema changes so `build:pg` is not required.

## Workflow follow-up

- Archive `ux-walkthrough-eval` after review and merge, syncing delta specs into `openspec/specs/`; do not archive directly from the apply step.
