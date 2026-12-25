# Tasks

## Phase 1: P0 Quick Fixes (REQ-01, REQ-02, REQ-03)

- [x] 1.1 Fix `SerpDiffPanel.vue` hover flicker: decouple `hoveredItemId` from detail rendering, drive `serp-item-rule-detail` strictly by `pinnedItem`, move detail panel below `.serp-diff-panel__grid`, add close button, Escape dismissal, and pin hint (with zh-CN/en-US keys).
- [x] 1.2 Update `apps/web/src/serp-diff-panel.test.ts` to assert hover does not render `serp-item-rule-detail`, click/Enter renders it after `.serp-diff-panel__grid`, and re-click/close/Escape dismisses it.
- [x] 1.3 Extract `NAV_ICONS` into `apps/web/src/ui-kit/navIcons.ts` including `ChatDotRound`, wire into `AppShell.vue` and `ui-kit/index.ts`, and add icon completeness guard in `apps/web/src/navigation.test.ts`.
- [x] 1.4 Refactor `ExperimentsDetailPage.vue` to `PageHeader` → compact conditional SRM/conclusion/closure banners → top standard `ElTabs` (`report`, `config`, `alerts`, `interpret`) synced with `?tab=`, moving lifecycle events inside `config`, with zh-CN/en-US keys.
- [x] 1.5 Update `apps/web/src/experiments-flow.test.ts` and `apps/web/src/experiments-lifecycle-ux.test.ts` for the 4 standard `ElTabs` and `?tab=` sync.

## Phase 2: Eval Pipeline Loop (REQ-04)

- [x] 2.1 Extend `packages/eval/src/rounds.ts` and `packages/eval/src/routes.ts` with `execution_target`, `execution_snapshot`, `query_traces`, `matched_rules_summary`, `liveTargetResolver`, fingerprint-safe `attrs._eval_trace` storage, and clean legacy round degradation.
- [x] 2.2 Enrich `apps/api/src/eval-comparison-replay.ts` and wire `liveTargetResolver` in `apps/api/src/app.ts` to return rule hits, item scores, and resolved pipeline/ruleset metadata (including live active counterpart).
- [x] 2.3 Add backend unit/integration tests in `packages/eval/test/rounds.test.ts` (and `apps/api/test/eval-streamlined-workflow.test.ts` as needed) covering single-target, compare-baseline, default live snapshot, fingerprint isolation, and legacy degradation.
- [x] 2.4 Update `apps/web/src/api/types.ts` and `apps/web/src/api/client.ts` with `execution_target`, `EvalRuleHit`, `EvalExecutionSnapshot`, `EvalQueryTrace`, and `EvalMatchedRuleSummary`.
- [x] 2.5 Refactor `RoundCreateWizard.vue` Step 1 to show live active pipeline/ruleset echo, `single_target` vs `compare_baseline` mode switch, annotated target selectors, Step 2 cleanup, Step 3 summary, and zh-CN/en-US keys.
- [x] 2.6 Refactor `EvalRoundDetailPage.vue` with collapsible default-closed `WorkflowGuide`, top execution config summary strip, `?tab=` sync, `config` tab (full config, clickable matched rules summary table filtering query hits, per-query/item rule badges, legacy notice), and item rule badges in drilldown, with zh-CN/en-US keys.
- [x] 2.7 Update `apps/web/src/eval-streamlined-workflow.test.ts` and related eval tests for the Step-1 target selector, single-target vs compare-baseline modes, summary strip, and `config` tab.

## Phase 3: Unified Detail Pages (REQ-05)

- [x] 3.1 Refactor `RulesRankingModelDetailPage.vue` to 4 `ElTabs` (`overview`, `versions`, `jobs`, `bindings`) synced with `?tab=`, add model config summary card, render `bound_endpoints` and `bound_pipelines`, with zh-CN/en-US keys and tests in `apps/web/src/ranking-models.test.ts`.
- [x] 3.2 Refactor `CasesClusterDetailPage.vue` to 4 `ElTabs` (`overview`, `samples`, `routing`, `events`) synced with `?tab=`, keep header/window bar/4 KPI tiles at top, make cases KPI switch to `samples` before scrolling/highlighting, with zh-CN/en-US keys and updated tests in `apps/web/src/cases-ux-walkthrough.test.ts`.
- [x] 3.3 Add compact 2-row gate run configuration card (`gate-run-config`) between `PageHeader` and KPIs in `EvalGateDetailPage.vue` with zh-CN/en-US keys and tests.

## Verification & OpenSpec Archive

- [x] 4.1 Run `@verqua/web` tests (including `i18n.test.ts`, `global-ux-standards.test.ts`, `page-header-consistency.test.ts`, `terminology.test.ts`), `@verqua/eval` tests, `@verqua/api` tests, `pnpm typecheck`, and `pnpm build`.
- [x] 4.2 Sync all 5 delta specs into `openspec/specs/`, validate with `openspec validate --specs`, archive the change, and commit cleanly on `feat/detail-pages-ia-eval-pipeline-ux`.
