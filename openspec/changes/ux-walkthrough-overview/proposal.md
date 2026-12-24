# Proposal: Overview Walkthrough UX Polish (`ux-walkthrough-overview`)

## Why

The local demo walkthrough in `docs/ux-walkthrough-issues-and-requirements.md` (Chapter 1, `UX-OV-01`..`UX-OV-06`) found that the Overview command center still has a conflicting page-local project scope switch, a fixed 7-day health window, unlabelled period-over-period deltas, abstract funnel terminology with no flow or bottleneck cues, competing left/right columns duplicating the top action, and no visible correlation between top health alerts and running experiments. These are page-domain UX defects on top of the already-landed global UX standards foundation.

## What Changes

- **OV-01 Global project scope**: remove the Overview header `overviewScope` selector and make Overview follow the global top-bar project switcher. Add an admin/owner-only top option `全部项目（组织视角）` (`ALL_PROJECTS_VALUE`) to the global switcher backed by persisted `allProjects` state in `useProjectStore`; Overview requests `scope=all` without `project_id` in that mode while keeping backend `scope=all` support and existing project-scoped requests unchanged for non-admins.
- **OV-02 Health time window**: keep the shared `TimeRangeFilter` segmented control (7/14/30/90, backend-supported up to 90 days) in the health card header, reloading the overview request with `days` and refreshing every health metric, window label, comparison window and delta labels.
- **OV-03 Comparison attribution**: label every health delta with `较前 N 天（环比）` (interpolated `days`), add `hintTitle` tooltip support to `MetricTile`, and show the previous UTC date range plus previous baseline value on hover across PV/CTR/CVR/zero-result/P95 metrics.
- **OV-04 Concrete funnel**: rename stages to actionable copy (`待归因问题簇`, `待定方案`, `待验收与审批`, `线上实验中`, `近 N 日已闭环`), add action expectations, track/gate breakdowns, recovered PV, directional arrows between stages, and bottleneck highlighting/badges for pending stages with `count > 0`.
- **OV-05 Single linear action center**: remove the 65/35 left/right grid and right-side Action Inbox; flow top-down from health → single action center → funnel → experiments. Merge the recommended next action and remaining non-zero inbox items into one section with a Top-1 hero card carrying a `P0/P1/P2/P3` priority badge, sorted remaining rows, hidden zero-count items and an `其他事项已清空` state, without duplicating Top-1.
- **OV-06 Health–experiment correlation**: add a clickable health summary strip `当前有 N 个线上实验运行中（合计覆盖 X% 流量）` that smoothly scrolls to the experiments section; surface per-metric affected-experiment alert badges (`受 N 个实验告警影响`) linking to the affected experiment via new `health.guardrail_alerts` payload; show `覆盖大盘流量 X%` and significant lift on experiment cards.
- **Backend additions (backward compatible)**: `GET /api/overview` adds `health.guardrail_alerts` (open alerts of running experiments mapped to `ctr` / `zero_result_rate` / `p95_latency_ms`) and inbox `priority_code` / `priority_rank` metadata.
- **Localization**: all new copy lives only in `apps/web/src/locales/ux/overview.zh-CN.ts` and `overview.en-US.ts` under `ux.overview.*` with matching keys/placeholders and no CJK in en-US.
- **Tests**: update and extend web Overview/project-switcher/next-action/terminology tests to prove OV-01..OV-06 plus API tests for the new overview fields.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `overview-command-center`: health time-window/comparison attribution, concrete funnel with bottlenecks, linear single action center, health–experiment correlation payload and UI; the previous 65/35 asymmetric layout and always-visible zero inbox rows are superseded.
- `web-console/closed-loop-guidance`: Overview next-action hero gains explicit priority badges and merges with the non-zero inbox list; zero-count inbox rows are hidden instead of remaining visible idle rows.
- `web-project-switcher`: global top-bar switcher gains the admin/owner `全部项目（组织视角）` organization-wide option and Overview follows it.

## Impact

- **Web**: `apps/web/src/pages/OverviewPage.vue`, `apps/web/src/layout/AppLayout.vue`, `apps/web/src/stores/project.ts`, `apps/web/src/utils/nextAction.ts`, `apps/web/src/ui-kit/MetricTile.vue`, new `apps/web/src/api/ux/overview.ts`, `apps/web/src/locales/ux/overview.{zh-CN,en-US}.ts`; tests `overview-command-center.test.ts`, `overview-pending-approvals.test.ts`, `project-switcher.test.ts`, `utils/nextAction.test.ts`, `terminology.test.ts`.
- **API host**: `apps/api/src/overview-command-center.ts` response/type additions and `apps/api/test/overview-command-center.test.ts`.
- **No schema/database or module-switch changes**; `pnpm build:pg` not required.
