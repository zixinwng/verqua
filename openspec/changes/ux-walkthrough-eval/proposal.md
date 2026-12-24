# Proposal: Eval UX Walkthrough Polish (`ux-walkthrough-eval`)

## Why

The local Demo walkthrough of the offline evaluation module surfaced eight UX and workflow gaps (docs/ux-walkthrough-issues-and-requirements.md, Section 四 UX-EV-01..08): query sets are previewed as a blind first-8 tag list, comparison targets are mutually exclusive and do not name the baseline, annotators can see and open the arbitration desk, the regression gate concept and threshold form are opaque, the query sets page duplicates its primary sampling action, the standard question bank hides batch promotion behind a manual form and an unexplained reuse-label concept, the calibration page stacks every concern on one long page, and Eval settings is an unstructured long waterfall.

## What Changes

- **UX-EV-01 Query set profile card**: add a project-scoped query set profile aggregation endpoint (`GET /api/eval/projects/:id/query-sets/:querySetId/profile`) summarizing total queries, daily PV coverage and traffic share, strata distribution with representative samples (2-3 per stratum), top-5 categories, query-type distribution and missing-field counts. `RoundCreateWizard` step 1 renders this compact profile card and shows a mode-aware estimated duration/cost warning for large query sets (> 500 queries), falling back to a client-side approximation when the endpoint is unavailable.
- **UX-EV-02 Baseline and independent comparison overrides**: label the baseline explicitly as the step-1 environment's active online configuration and replace the mutually exclusive comparison radio with two independent override selects (ruleset version + pipeline version, both default to follow current online). Support single-variable override and a new `combined` comparison target that replays the chosen pipeline definition with the chosen ruleset payload, warns that the result is the combined effect and recommends splitting rounds for attribution.
- **UX-EV-03 Role-split rating and arbitration**: remove the in-page `EvalWorkbenchTabs` switcher, split the Eval sidebar into separate 标注台 and 仲裁台 entries with independent pending badges, compute arbitration capability from tenant role + effective project role, expose `can_arbitrate` on the workbench summary, hide 仲裁台 for annotators, and block direct `/eval/arbitration` navigation via a route guard.
- **UX-EV-04 Gate concept guide and dialog**: show a persistent three-step concept guide on `EvalGatesPage` (with primary-path links to Releases and Autopilot), add mode cards with time/accuracy explanations, provide loose/standard/strict threshold presets folding the four decimal thresholds under a custom advanced disclosure with plain-language explanations, and clarify the baseline auto-replay behavior.
- **UX-EV-05 Query set page action de-duplication**: make header actions tab-aware (sets tab: sample from library primary + telemetry + manual; library tab: import library primary), remove the duplicate primary sampling toolbar action, and turn the toolbar sampling action into a contextual "sample from current filters" action that pre-fills category/query type/PV/keyword filters into the sampling wizard.
- **UX-EV-06 Standard question management workflow**: make round-candidate promotion the default tab of the add-standard-question dialog with source (arbitration/human-consistent/LLM high/LLM low), grade and symptom-tag filters, editable grade/reason, and multi-select batch promotion; rename the reuse pool to 历史标签复用池（自动复用库） with plain-language explanation and filter + batch promote; add backend candidate listing, bulk promote and product metadata lookup endpoints; make CSV/JSONL upload secondary and manual entry last with automatic product lookup by item id.
- **UX-EV-07 Calibration top-level tabs**: split `EvalCalibrationPage` into 标准题库 and LLM 校准 top-level tabs with a compact status strip (standard count + latest Kappa verdict + shortcut to calibration), keeping gold-label, reuse pool, calibration metrics, prompt locking and history available.
- **UX-EV-08 Settings sub-tabs**: group `EvalSettingsPage` into four sub-tabs (评分体系与标签 / AI 裁判与 Prompt / 标注质检与熔断 / 标签复用设置), add light/standard/strict QC presets with plain-language field hints, keep the `from=calibration&focus=prompt` deep link focusing the Prompt tab, and place the save action with an unsaved-change indicator in the page header.
- **Localization**: all new copy lives under `apps/web/src/locales/ux/eval.{zh-CN,en-US}.ts` (`ux.eval.*`) with mirrored keys/placeholders.

## Capabilities

### New Capabilities

- None (extends existing offline evaluation capabilities).

### Modified Capabilities

- `web-console/eval-streamlined-workflow`: query set profile card, independent comparison overrides/baseline, role-split sidebar and route guard, persistent gate guide + preset thresholds, tab-aware query set actions, settings sub-tabs and calibration tabs.
- `eval-calibration-blind-review`: standard-bank candidate listing/filtering, bulk promotion, reuse-pool batch promotion, product metadata lookup and top-level calibration tabs.
- `offline-eval-optimization`: query set profile aggregation API, combined comparison target replay, role-aware workbench summary (`can_arbitrate`), and standard-bank/lookup endpoints.

## Impact

- **Backend**: `packages/eval/src/rounds.ts` (`combined` target normalization), new `packages/eval/src/query-set-profile.ts`, new `packages/eval/src/standard-bank.ts`, `packages/eval/src/workbench.ts` (`can_arbitrate`), `packages/eval/src/routes.ts` (new endpoints + project-role-aware arbitration), `packages/eval/src/index.ts`, `apps/api/src/eval-comparison-replay.ts` (joint replay).
- **Frontend**: `apps/web/src/components/eval/RoundCreateWizard.vue`, `QuerySetSamplingWizard.vue`, `EvalQuerySet...`, removal of `EvalWorkbenchTabs.vue`, `apps/web/src/pages/eval/*.vue`, `navigation.ts`, `router.ts`, `layout/AppLayout.vue`, `pages/LoginPage.vue`, `api/types.ts`, new `api/ux/eval.ts`, `locales/ux/eval.{zh-CN,en-US}.ts`.
- **Tests**: eval web flows/calibration/workbench/streamlined/navigation tests, terminology locale test, package eval workflow tests, API integration test.
- **No database schema changes**.
