# Proposal: Cases UX Walkthrough (`ux-walkthrough-cases`)

## Why

The walkthrough in `docs/ux-walkthrough-issues-and-requirements.md` (Section 五, UX-CA-01..08) found the Cases governance workspace had two different PV numbers for the same cluster, opaque lifecycle stages, missing time-window and online/offline metrics, untraceable provenance, and no way to expand one bad query into the family of similar bad queries. The global foundation (`TimeRangeFilter`, `TimeWindowBadge`, semantic tables, dialogs) is already available; this change applies it end-to-end across the Cases backend read models and web console.

## What Changes

- **CA-01 unified PV and overview/cluster alignment**: Clusters list and overview share the same `MetricsReader`-backed UTC window aggregation (`days`, same source selection, explicit `pv_source: live|stored` fallback), live-PV descending ordering and cluster metrics. The overview bottom table becomes 「高优待治理问题簇（Top N）」 with the same columns/status badges as the cluster list and a 「查看全部问题簇 →」 window-preserving link.
- **CA-02 navigation and pending AI organize**: Cases sidebar order becomes `问题概览 → 问题簇 → Badcase 明细` (with `/cases/badcases` alias); the clusters page surfaces a prominent 「AI 聚类未处理 Badcase（当前有 N 条待归簇）」 action that calls the existing organize endpoint and refreshes in place.
- **CA-03 detailed stage machine**: Cluster read models derive a `stage` (`pending_ai_attribution`, `pending_human_confirmation`, `pending_disposition`, rule draft/gate/approval states, model/data ticket states, offline/online verification states, merged/ignored/closed convergence) with track, sub-stage, reason/target and direct links to ruleset release, gate run, experiment, action ticket, eval round or target cluster.
- **CA-04 unified time windows**: Clusters list, cluster detail (including verification panel), Badcase list and Badcase detail dialog expose 7/14/30/90-day selectors that refresh all windowed metrics and label every PV/metric with its window and live/stored provenance.
- **CA-05 full online + offline metrics**: Badcase list/detail return and render windowed online metrics (PV, CTR, CVR, zero-result rate) plus offline round metrics (NDCG, TopK avg score, low-score count/rate, relevance score); cluster list/detail return always-on member-aggregate online (PV-weighted) and offline (average NDCG/low-score) metrics with explicit unknown states and no zero-fill.
- **CA-06 clickable Badcase KPI**: Cluster detail's 「Badcase 数量」 KPI becomes a hoverable interactive card (`查看明细 ↓`) that smooth-scrolls to and highlights the member Badcase section.
- **CA-07 provenance transparency**: Attribution metadata (LLM model/provider or heuristic engine + timestamp) is captured in attribution evidence and exposed on clusters and cases; Badcases and clusters expose four-tuple provenance (source type + experiment/arm or round link, active pipeline profile/version, linked ruleset version, disposition/verification links).
- **CA-08 AI similar Badcase discovery**: New project-scoped endpoints discover similar queries by combining LLM semantic/morphological expansion with project query library/online-log recall (heuristic fallback when LLM is unavailable), probe each candidate in real time through the active pipeline to flag zero-result / low-relevance / same-false-positive-rule risks with Top3 previews, and batch-create selected candidates into the current cluster (optionally into a regression QuerySet). Both cluster detail and Badcase detail dialog embed the discovery/selection UI.

## Capabilities

### Modified Capabilities

- `cases-overview`: overview top clusters share the cluster-list PV basis, enriched stage/offline fields and aligned table identity.
- `cases-governance`: cluster list/detail read models add windowed online/aggregate/offline metrics, stage machine, provenance, and the AI query-expansion discovery/import endpoints.
- `cases-workflow`: sidebar order changes to overview → clusters → Badcase details; Badcase list/detail gain windowed metrics, provenance and similar-case discovery.

## Impact

- **Backend (`packages/cases`)**: new `metrics.ts`, `offline-metrics.ts`, `provenance.ts`, `stage.ts`, `cluster-insights.ts`, `case-insights.ts`, `query-expansion.ts`; updates to `clustering.ts`, `overview.ts`, `model.ts`, `service.ts`, `routes.ts`, `attribution.ts`, `auto-diagnose.ts`, `index.ts`. `apps/api/src/auto-diagnosis.ts` captures active pipeline/ruleset identity. No schema changes (existing JSON metadata/evidence and cross-module read SQL with safe fallbacks).
- **Frontend (`apps/web`)**: new `api/ux/cases.ts`, `utils/casesUx.ts`, `components/cases/SimilarBadcaseDiscovery.vue`; updates to `navigation.ts`, `router.ts`, `CasesOverviewPage.vue`, `CasesClustersPage.vue`, `CasesClusterDetailPage.vue`, `CasesItemsPage.vue`, `CaseDetailDialog.vue`; new localized keys only in `locales/ux/cases.{zh-CN,en-US}.ts`.
- **Tests**: new backend `packages/cases/test/ux-cases.test.ts`; new web `apps/web/src/cases-ux-walkthrough.test.ts`; updated `navigation.test.ts` and `terminology.test.ts` (ignores the scaffolded `ux/` directory).
- **OpenSpec**: this change folder and delta specs for `cases-overview`, `cases-governance`, `cases-workflow`; no archive in this change.
