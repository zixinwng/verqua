# Proposal

## Why

Following recent iterations (A/B experiment configuration details, the home AI assistant, and ranking model registry), full-site UX walkthroughs uncovered five high-frequency defects and information architecture gaps:

1. Hovering product rows in Query Workbench (`SerpDiffPanel`) dynamically inserts a detail panel above the comparison grid, causing an infinite flicker loop (P0).
2. The Overview sidebar item "AI Assistant" references `ChatDotRound`, which is missing from `AppShell`'s icon registry (P0).
3. `ExperimentsDetailPage` pushes its report and sub-tabs more than two viewports below the fold behind full configuration and lifecycle cards using button-styled fake tabs (P0).
4. `RoundCreateWizard` hides pipeline/ruleset selection under Step 2 "comparison target", never shows the live active pipeline/ruleset, forces baseline duplication for single-target runs, and `EvalRoundDetailPage` omits execution configuration and matched rule traces (P0/P1).
5. Remaining detail pages (`RulesRankingModelDetailPage`, `CasesClusterDetailPage`, `EvalGateDetailPage`) diverge in IA: ranking model detail omits already-returned `bound_endpoints`/`bound_pipelines`, cluster detail stacks 7 sections vertically, and gate detail buries run configuration at the bottom (P1).

## What Changes

- **REQ-01 (`SerpDiffPanel`)**: Decouple row hover from layout height changes. Hover only highlights matching items across columns and matching rule chips. Move the rule detail panel below `.serp-diff-panel__grid` and render it only for a clicked/pinned item, with an explicit close button, Escape dismissal, and discoverability hint.
- **REQ-02 (`AppShell` navigation icons)**: Extract `NAV_ICONS` into a shared `ui-kit/navIcons.ts` module including `ChatDotRound`, wire it into `AppShell` (desktop sidebar and mobile drawer), and add a unit test guarding every `SIDEBAR_NAV` item icon.
- **REQ-03 (`ExperimentsDetailPage`)**: Reorganize into `PageHeader` → compact conditional SRM/conclusion/closure banners → top standard `ElTabs` (`report` default, `config`, `alerts`, `interpret`) synchronized with `?tab=`. Move lifecycle events into the `config` tab.
- **REQ-04 (Offline Eval pipeline loop)**:
  - Frontend wizard (`RoundCreateWizard`): Move connector target/comparison controls into Step 1, echo current live active pipeline and ruleset, add `single_target` (default) vs `compare_baseline` mode selection, annotate live options, keep Step 2 focused on mode/LLM/gold reuse, and summarize effective targets in Step 3.
  - Backend (`packages/eval`, `apps/api`): Add backward-compatible `execution_target` (single-target replay without creating a hidden baseline round), persist `execution_snapshot`, `query_traces`, and `matched_rules_summary` in `eval_rounds.config` plus fingerprint-isolated `_eval_trace` in `eval_items.attrs`, enrich `createEvalComparisonReplay` with rule hits/scores/resolved target metadata, and return `execution_snapshot: null` cleanly for legacy rounds.
  - Frontend round detail (`EvalRoundDetailPage`): Collapse `WorkflowGuide` by default, add a compact execution configuration summary strip right under `PageHeader`, sync `activeTab` with `?tab=`, add a `config` tab with full configuration + matched rule summary table (click to filter queries) + per-query/item rule hits (with graceful legacy fallback), and show item rule badges in drilldown.
- **REQ-05 (Unified console detail pages)**:
  - Standardize `PageHeader` → compact summary/status row → top `ElTabs` + `?tab=` URL sync across detail pages.
  - `RulesRankingModelDetailPage`: Add 4 tabs (`overview`, `versions`, `jobs`, `bindings`), a model config summary card, and render `bound_endpoints` (with health/latency/deploy/test actions) and `bound_pipelines` (with links to `/rules/pipelines/:id`).
  - `CasesClusterDetailPage`: Keep header, window bar, and 4 KPI tiles at top; group sections into 4 tabs (`overview`, `samples`, `routing`, `events`); clicking the cases KPI switches to `samples` and highlights members.
  - `EvalGateDetailPage`: Add a compact 2-row gate run configuration card between `PageHeader` and the KPI grid (trigger source link, baseline/candidate round links, query set & env, mode & threshold tier) while keeping bottom raw JSON disclosure.

## Capabilities

### New Capabilities

(None)

### Modified Capabilities

- `query-workbench`: Specify hover/click decoupling and below-grid pinned rule detail behavior in `SerpDiffPanel`.
- `web-console/shell-and-page-header-alignment`: Specify complete sidebar icon registration (including `ChatDotRound` for AI Assistant) and automated guard coverage.
- `experiment-lifecycle`: Specify `ExperimentsDetailPage` top `ElTabs` (`report`, `config`, `alerts`, `interpret`), `?tab=` URL sync, compact conditional banners, and lifecycle log placement inside `config`.
- `web-console/eval-streamlined-workflow`: Specify Step-1 connector execution/comparison target selection with live active echo, `single_target` vs `compare_baseline` modes, backend `execution_snapshot` and `matched_rules` persistence (with legacy degradation), and `EvalRoundDetailPage` execution summary bar and `config` tab.
- `web-console/workspace-pages`: Specify the cross-console detail page `ElTabs` + `?tab=` standard, `RulesRankingModelDetailPage` 4-tab layout with `bindings`, `CasesClusterDetailPage` 4-tab layout, and `EvalGateDetailPage` top gate run config card.

## Impact

- **Frontend (`apps/web`)**: `SerpDiffPanel.vue`, `ui-kit/navIcons.ts`, `ui-kit/AppShell.vue`, `ui-kit/index.ts`, `ExperimentsDetailPage.vue`, `RoundCreateWizard.vue`, `EvalRoundDetailPage.vue`, `RulesRankingModelDetailPage.vue`, `CasesClusterDetailPage.vue`, `EvalGateDetailPage.vue`, `api/types.ts`, `api/client.ts`, `locales/{zh-CN,en-US}.ts` & `locales/ux/*.ts`, and matching Vitest suites.
- **Backend (`packages/eval`, `apps/api`)**: `packages/eval/src/rounds.ts`, `packages/eval/src/routes.ts`, `apps/api/src/eval-comparison-replay.ts`, `apps/api/src/app.ts`, and matching unit/integration tests.
- **Database Schema**: Zero migrations required. Execution snapshots, query traces, and matched rule summaries persist in `eval_rounds.config` JSON; item-level scores and rule hits persist under `eval_items.attrs._eval_trace` without affecting `productFingerprint`.
- **Compatibility**: Existing `comparison_target` payloads, legacy rounds without snapshots/traces, existing route paths, and existing `data-test` hooks remain compatible.
