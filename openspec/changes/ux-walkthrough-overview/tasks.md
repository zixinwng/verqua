# Tasks

## 1. Global project scope (UX-OV-01)

- [x] 1.1 Extend `useProjectStore` with persisted `allProjects` / `isAllProjects`, `setAllProjects()`, `ALL_PROJECTS_VALUE`, and clear all-projects mode on `setActiveProject`/`reset`/empty load.
- [x] 1.2 Add the admin/owner-only top option `全部项目（组织视角）` to the `AppLayout.vue` global project switcher, handle selection, and reset all-projects mode for non-admin roles.
- [x] 1.3 Remove `overviewScope` and `data-test="overview-scope-toggle"` from `OverviewPage.vue`; drive Overview `scope=all` / `project_id` from the global store while keeping backend `scope=all` support.
- [x] 1.4 Add project-switcher tests for admin all-projects option/request/return and non-admin option hiding/reset.

## 2. Health time window and comparison attribution (UX-OV-02, UX-OV-03)

- [x] 2.1 Keep the backend-supported `TimeRangeFilter` presets `[7, 14, 30, 90]` in the health header and verify switching reloads `days`, metrics, window labels and comparison labels.
- [x] 2.2 Extend `MetricTile` with optional `hintTitle` tooltip and `footer` slot without breaking existing props/rendering.
- [x] 2.3 Label all health deltas with `较前 N 天（环比）` (interpolated) in the header caption and metric hints; attach tooltips with previous UTC range and previous baseline values.
- [x] 2.4 Extend Overview tests for comparison labels, tooltips and 14-day window refresh.

## 3. Concrete funnel and bottleneck cues (UX-OV-04)

- [x] 3.1 Add `ux.overview.funnel.*` labels/hints/breakdowns and render concrete five-stage copy, arrows between stages, `近 N 日已闭环` with recovered PV.
- [x] 3.2 Highlight pending stages with `count > 0` via bottleneck class/attribute and badge; update funnel tests for copy, arrows and highlighting.

## 4. Linear single action center (UX-OV-05)

- [x] 4.1 Remove the 65/35 grid and right-side Action Inbox; render health → action center → funnel → experiments in top-down order.
- [x] 4.2 Add priority metadata (`P0`..`P3`) in `nextAction.ts` and backend inbox `priority_code`/`priority_rank`.
- [x] 4.3 Merge next action and inbox into one action center with Top-1 hero priority badge, sorted remaining non-zero rows, hidden zero rows and `其他事项已清空` state; do not duplicate Top-1.
- [x] 4.4 Update Overview and next-action tests for linear layout, Top-1 hero, priority ordering, hidden zero rows and cleared state.

## 5. Health–experiment correlation (UX-OV-06)

- [x] 5.1 Add backend `health.guardrail_alerts` from open running-experiment alerts mapped to metrics; add API test assertions.
- [x] 5.2 Add clickable health summary strip (`当前有 N 个线上实验运行中（合计覆盖 X% 流量）`) scrolling smoothly to experiments.
- [x] 5.3 Add per-metric `受 N 个实验告警影响` badges linking to affected experiments and experiment card `覆盖大盘流量 X%` + significant lift copy.
- [x] 5.4 Add web test covering multiple running experiments/alerts and API type wrapper `apps/web/src/api/ux/overview.ts`.

## 6. Localization, docs and verification

- [x] 6.1 Add all new keys only under `apps/web/src/locales/ux/overview.zh-CN.ts` and `overview.en-US.ts` with mirrored keys/placeholders and no CJK in en-US; update terminology catalog guard for the `ux/` directory.
- [x] 6.2 Create OpenSpec change `ux-walkthrough-overview` with proposal, design, tasks and delta specs for `overview-command-center`, `web-console/closed-loop-guidance` and `web-project-switcher`.
- [x] 6.3 Run `pnpm --filter @verqua/web test`, `pnpm --filter @verqua/web typecheck`, `pnpm --filter @verqua/api test` and `openspec validate ux-walkthrough-overview --strict`; fix regressions.
