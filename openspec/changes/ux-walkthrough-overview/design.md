# Design: Overview Walkthrough UX Polish

## Context

- The Overview page already consumes only `GET /api/overview` (`apps/api/src/overview-command-center.ts`) and uses the foundation `TimeRangeFilter`, `MetricTile` and `useTimeWindow` primitives.
- The global project switcher lives in `AppLayout.vue` and reads `activeProjectId` from `useProjectStore`. Some other pages pass `activeProjectId` to project-scoped APIs, so an organization-wide view must not corrupt the concrete active project id used elsewhere.
- New locale keys must stay in the per-domain `ux/overview.*` catalogs (not the large `zh-CN.ts` / `en-US.ts` files). New API DTO extensions are isolated in `apps/web/src/api/ux/overview.ts`.
- Backend overview responses keep existing fields backward compatible; new fields only add correlation/priority metadata.

## Decisions

### 1. Global all-projects scope (OV-01)

- `useProjectStore` keeps `activeProjectId` as a concrete project id and adds persisted `allProjects` / computed `isAllProjects`, with `setAllProjects()` and `setActiveProject()` (which clears all-projects mode). `ALL_PROJECTS_VALUE = "all"` is the switcher option value.
- `AppLayout.vue` renders the `全部项目（组织视角）` option as the first option only when `canAccessAdmin(auth.role)` (owner/admin). Selecting it calls `setAllProjects()`; selecting a project calls `setActiveProject()`. A watcher resets all-projects mode back to the concrete project if the role is not admin.
- `OverviewPage.vue` removes `overviewScope`, `overview-scope-toggle` and the header select. Its loader uses `scope: "all"` and omits `project_id` when `projectStore.isAllProjects` is true; otherwise it sends the concrete `project_id` and `scope: "project"`. The backend keeps `scope=all` aggregation over all tenant projects.
- Non-admin roles never see the all-projects option; other pages continue to receive a concrete project id.

### 2. Health window and comparison attribution (OV-02, OV-03)

- The header `TimeRangeFilter` uses presets `[7, 14, 30, 90]` (new `days` triggers `run()`); 180-day support remains conditional on API validation, which caps `days` at 90 today.
- `comparisonDays` follows `data.window.days`; every health metric hint renders `<delta> (<percent>) · 较前 N 天（环比）` via `ux.overview.health.comparisonWindow`.
- `MetricTile` gains optional `hintTitle` applied as the native `title` on `hint` (`data-test="metric-hint"`) and an optional `footer` slot used for alert badges. Overview computes tooltips from `telemetry.previous_window` converted with `inclusiveUtcWindowDates` (displaying the previous UTC inclusive range `from ~ to`) and previous PV/CTR/CVR/zero-result/P95 values.
- Metric deltas remain directional: higher-is-better for PV/CTR/CVR, lower-is-better for zero-result rate and P95.

### 3. Concrete funnel and bottlenecks (OV-04)

- Stage labels/action hints/breakdowns use new `ux.overview.funnel.*` keys:
  - `pending_governance`: `待归因问题簇` · `点击确认根因`
  - `attributed_pending`: `待定方案` · `规则轨 X / 模型轨 Y` · `点击推进规则或建算法单`
  - `gate_or_approval`: `待验收与审批` · `门禁中 X / 待审批 Y` · `点击处理门禁与审批`
  - `experiments_running`: `线上实验中` · `查看运行中实验`
  - `closed_recent`: `近 N 日已闭环` · `挽回 PV X` · `查看已验证闭环`
- Each adjacent stage is separated by a visible `→` arrow (`data-test="funnel-arrow"`); stages with pending backlog (`count > 0` for the three pending keys) receive `.is-bottleneck`, `data-bottleneck="true"` and a `瓶颈` badge. `closed_recent` uses the selected window `days`.

### 4. Single linear action center (OV-05)

- Remove the `.overview__grid` / `.overview__inbox` two-column layout. Render sections in DOM order: health strip → action center (`data-test="ai-action-inbox"`) → funnel → experiments.
- `nextAction.ts` adds `priorityCode` to `recommendNextAction` and exports `actionPriorityMeta` / `inboxKeyForActionKind`: P0 alerts, P1 approvals, P2 AI decisions, P3 attribution/arbitration/manual-review. Remaining inbox rows sort by backend `priority_rank` when present, otherwise by the deterministic P-code rank.
- The action center contains one Top-1 hero (`data-test="overview-next-action"`) with `P0..P3` badge, count, next-action copy/CTA and pending-approval breakdown links; the hero carries the inbox `data-test`/tone class for the Top-1 item. Remaining rows render non-zero items only in sorted order with their original `data-test` IDs. Zero-count items are hidden; when no remaining rows exist the `其他事项已清空` message is shown. Top-1 is never repeated in the list.

### 5. Health–experiment correlation (OV-06)

- Backend `OverviewCommandCenterResponse.health` adds `guardrail_alerts: OverviewGuardrailAlert[]` built from open alerts of running experiments while building active experiment cards. Each alert records experiment identity and maps `alert_type` → health metric (`zero_result_guardrail` → `zero_result_rate`, `p95_latency_guardrail` → `p95_latency_ms`, `ctr_drop_guardrail` → `ctr`; other types map to `null`).
- Backend inbox items add `priority_code` and `priority_rank`.
- Frontend health section shows a clickable summary strip when running experiments exist: `当前有 N 个线上实验运行中（合计覆盖 X% 流量）` (sum of `traffic_pct`, capped at 100). Clicking calls `scrollIntoView({ behavior: "smooth", block: "start" })` on the experiments section (via template ref, no DOM id lookup).
- Matching metric tiles render a footer `router-link` badge (`受 N 个实验告警影响`) to the first affected experiment detail; experiment cards show `覆盖大盘流量 X%` and existing significant lift text (`CTR +12.0% · 显著` / no significance marker when not significant).

### 6. Localization and API typing

- New keys live only in `apps/web/src/locales/ux/overview.zh-CN.ts` and `overview.en-US.ts` with identical structure/placeholders and no CJK in en-US. Existing `overview.*` / `nextAction.*` keys remain untouched.
- `apps/web/src/api/ux/overview.ts` defines `OverviewResponseWithCorrelation` (augmenting `health.guardrail_alerts` and inbox priority metadata) and `uxOverviewApi.getOverview` using shared `apiRequest`; shared `api/client.ts` and `api/types.ts` are not modified.

## Compatibility

- Existing data-test IDs for health metrics, time range, provenance, hero CTA, inbox rows/links, funnel stages, experiments and onboarding are preserved. IDs for removed/merged elements (`overview-scope-toggle`, idle zero rows, `.overview__grid`) are intentionally gone and tests updated.
- Backend adds fields only; existing consumers ignore unknown fields and web normalizes missing `guardrail_alerts` to `[]`.
- No database/schema changes, so no `build:pg` impact.

## Verification

- `pnpm --filter @verqua/web test` (full web suite), `pnpm --filter @verqua/web typecheck`
- `pnpm --filter @verqua/api test` (focused overview API test plus full API suite)
- `openspec validate ux-walkthrough-overview --strict`
