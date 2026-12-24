# Proposal: Cases Overview with Live PV and Simplified Workflow (`add-cases-overview-live-metrics`)

## Why

问题治理现在缺少“先看态势再处理”的入口：运营无法一眼看到在线上有多少问题、涉及多少 Badcase、归纳成多少问题簇以及治理进度；同时导入/治理页面拆得过细，归纳与治理实际上操作同一张问题簇列表。新增独立问题概览首页，接入遥测实时 PV/CTR 指标，并用气泡大小与颜色深浅表达 PV 与严重程度；同时把多源导入收进发现问题弹窗，把归纳与治理合并为一个问题簇列表。

## What Changes

- Add `GET /v1/cases/overview` project-scoped aggregate API returning KPIs, signal-bucket distribution, lifecycle progress, top active clusters, live metrics window metadata and per-cluster PV/CTR/CVR/zero-result metrics with provenance.
- Inject shared `MetricsReader` into cases overview (apps/api wires telemetry embedded reader); live PV is fetched at request time for cluster member query hashes (batch/chunk, UTC day window 7/14/30 days), falling back to stored `affected_pv` with explicit `pv_source: "live" | "stored"` and coverage/known flags.
- Add independent Web homepage `/cases/overview` (`问题概览`): KPI cards, bubble map where bubble size = PV and color depth = severity, signal-bucket PV share bars, lifecycle progress stages, top online clusters table with PV share and live/stored badge, window selector + refresh, empty state; top nav “问题治理” defaults to overview.
- Simplify cases workflow to `问题概览 → 发现问题 → 问题簇（归纳与治理）`:
  - Move multi-source import into a modal opened from `/cases/items`; `/cases/import` redirects to `/cases/items?import=1`.
  - Merge 归纳问题与治理问题 back into the single `/cases/clusters` list (all queues available, merge available, lifecycle actions in cluster detail); `/cases/governance` redirects to `/cases/clusters?queue=pending_attribution`.
  - Sidebar: 问题概览、发现问题、问题簇; two-step stage nav `发现问题 -> 归纳与治理`.

## Capabilities

### New Capabilities

- `cases-overview`: live-PV-aware overview dashboard and aggregation API for case/cluster scale, type share, lifecycle progress, severity visualization and top active problems.

### Modified Capabilities

- `cases-workflow`: adjust discovery/import and cluster workspace organization (overview homepage, import dialog, merged induction+governance cluster list).

## Impact

- `packages/cases`: overview aggregation module/service/route/tests; route deps accept `MetricsReader`.
- `apps/api`: wire telemetry `MetricsReader` into cases routes; overview integration test with telemetry metrics.
- `apps/web`: `CasesOverviewPage.vue` + route, API types/client, `CasesItemsPage` import dialog extraction from `CasesImportPage`, `CasesClustersPage` unified mode, navigation/stage nav/locales/overview links and tests.
- Docs: architecture spec and AGENTS.
