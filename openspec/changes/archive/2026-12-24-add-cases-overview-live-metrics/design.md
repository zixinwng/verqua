# Design

## Context

- Cases module owns `case_clusters`/`case_items`; cluster status lifecycle open→attributed→fixing→verified→closed; `affected_pv` stored on cases/clusters.
- Telemetry data plane exposes shared `MetricsReader.getQueryMetrics({tenantId,projectId,queryHashes,from,to,granularity,source})`; unknown queries return `known:false`.
- Web has `MetricTile`, `StatusBadge`, CSS tokens; no chart library. Cases stage nav currently 3 steps; `/cases/import`/`/cases/governance` exist separately.

## Decisions

1. **Overview aggregation in `packages/cases/src/overview.ts`**: query all project clusters + cases, compute KPI/type/status aggregates. Inject optional shared `MetricsReader` via `CasesRouteDeps.metricsReader`; apps/api wires `telemetryService.createMetricsReader()`. Compute UTC day window `[today-(days-1), tomorrow)` with default 7, allow 1..90.
2. **Live PV aggregation**: batch unique query hashes (chunks of 200) through `MetricsReader`; per query choose best source by max PV; per cluster sum known query buckets -> `metrics.known/coverage`, clicks/conversions/ctr/cvr/zero_result_rate/sources/updated_at; if known use `pv_source="live"` else stored cluster `affected_pv` with `pv_source="stored"`. Cluster severity = max member case severity rank (fallback medium).
3. **Overview response**: `{project_id, generated_at, window:{from,to,days,granularity}, kpis, type_distribution, status_progress, top_clusters, active_clusters?}`. `type_distribution` for active (non-closed) clusters with cluster_count/share/badcase_count/pv/pv_share/severity; `status_progress` fixed stage order; `top_clusters` active sorted pv desc limit 12 with representative queries, root cause, case count, pv, pv_source, pv_share, severity, metrics.
4. **Web visualization**: `CasesOverviewPage.vue` draws CSS bubbles (`width/height` scaled sqrt by PV, min 48px max 140px) with severity classes `low/medium/high/critical` controlling color depth/opacity; bubbles link to cluster detail. Type share bars width by PV share with severity class; stage progress cards link `/cases/clusters?status=<status>`; top table with PV share bar & source badge. Window selector 7/14/30 triggers API reload. No chart dependency.
5. **Workflow cleanup**: extract import panels from `CasesImportPage.vue` into `CasesImportDialog.vue`; `CasesItemsPage` hosts dialog state (header button + `?import=1` auto-open + empty state action). Router redirects `/cases/import` -> `/cases/items?import=1` and `/cases/governance` -> `/cases/clusters?queue=pending_attribution`. `CasesClustersPage` removes `mode` prop/governance split: single queue set all+merge_suggestion+pending_attribution+handoff_sent+to_verify, merge selection always, heading keeps AI 问题簇 with stage header 归纳与治理. `CasesStageNav` becomes two steps (发现问题 -> 归纳与治理). Sidebar: 问题概览 `/cases/overview`, 发现问题 `/cases/items`, 问题簇 `/cases/clusters`; top nav cases defaults `/cases/overview`. Overview module route/quick link -> `/cases/overview`; inbox attribution -> `/cases/clusters?queue=pending_attribution`.

## Risks

- Large project query-hash set -> batch/chunk and aggregate coverage; cap not silently drop data.
- Live telemetry absent -> stored fallback explicit `pv_source="stored"` and UI badge, never fake live.
- Workflow test selectors move into dialog -> keep data-test ids and redirects for compatibility.
