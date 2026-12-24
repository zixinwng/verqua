# Tasks

## 1. Shared metrics, offline metrics and provenance backend

- [x] 1.1 Add `packages/cases/src/metrics.ts` with validated UTC `days` window, batched best-source `MetricsReader` summaries, online metric aggregation, `pv_source` fallback and shared PV resolution; refactor `overview.ts` to consume it.
- [x] 1.2 Add `offline-metrics.ts` loader/aggregator deriving NDCG@10, TopK average score, low-score count/rate and average relevance from eval rounds/items/grades/gate metrics with `known`/coverage semantics and nulls when unavailable.
- [x] 1.3 Add `provenance.ts` loader resolving experiment name/status/arm, eval round links, ruleset release/ruleset metadata, active pipeline profile/version, default LLM provider and deduped disposition links; capture attribution model/provider in `attribution.ts`, auto-diagnosis model/provider/pipeline/ruleset in `auto-diagnose.ts` and `apps/api/src/auto-diagnosis.ts`.
- [x] 1.4 Add `stage.ts` stage machine derivation (pending AI/human attribution, disposition, rules draft/gate/blocked/approval/offline pending, model/data ticket states, offline/online verified, merged/ignored/closed) with track, reason, target cluster and links.
- [x] 1.5 Add `cluster-insights.ts` and `case-insights.ts` enrichment, extend `model.ts` DTO fields, and update `clustering.ts` list/detail enrichment, live-PV sorting, `metrics_window`, and `pending_unclustered_badcases`; make `overview.ts` top clusters reuse identical enrichment and values.

## 2. Windowed API routes and AI similar discovery

- [x] 2.1 Add `days` parsing to `GET /api/cases/cases`, `/cases/:id`, `/clusters`, `/clusters/:id` and pass `MetricsReader`/`now` through service methods; return `window` metadata and enriched items; validate `1..90` with `422 invalid_params`.
- [x] 2.2 Add `query-expansion.ts` with LLM expansion + deterministic heuristic/library/online-log recall, `MetricsReader` snapshot/live PV, real-time diagnoser probing with risk flags and Top3 preview, and `POST /clusters/:id/discover-similar` + `/cases/:id/discover-similar` routes.
- [x] 2.3 Add `POST /clusters/:id/expanded-badcases` with project/cluster validation, batch ingest, forced assignment into the target cluster, empty auto-created cluster cleanup, `cluster.expanded_badcases` history event and optional regression QuerySet creation; add service wrappers and exports.
- [x] 2.4 Add backend walkthrough tests (`packages/cases/test/ux-cases.test.ts`) covering CA-01 shared PV ordering, CA-03 stage keys/links, CA-04/05 windowed case/cluster online+offline metrics, CA-07 provenance/attribution, CA-08 discovery/import routes and validation.

## 3. Web console: shared foundations, navigation and cluster surfaces

- [x] 3.1 Add `apps/web/src/api/ux/cases.ts` enriched DTOs/client and `apps/web/src/utils/casesUx.ts` shared labels/formatters/window helpers; add mirrored locale catalogs under `locales/ux/cases.{zh-CN,en-US}.ts` only.
- [x] 3.2 Reorder Cases sidebar to 问题概览 → 问题簇 → Badcase 明细 (with `/cases/badcases` alias), update `navigation.test.ts`, and update `terminology.test.ts` to ignore the scaffolded `ux/` locale directory.
- [x] 3.3 Update `CasesOverviewPage.vue` to consume enriched overview data, render 「高优待治理问题簇（Top N）」 with shared columns/status/stage badges and a window-preserving 「查看全部问题簇 →」 link.
- [x] 3.4 Update `CasesClustersPage.vue` with unified window selector, window/source labels, online/offline aggregate columns, stage+track+direct links column, live PV fallback hints and the prominent pending-unclustered AI organize action that refreshes in place.
- [x] 3.5 Update `CasesClusterDetailPage.vue`: shared window control for detail+verification, clickable Badcase KPI with smooth scroll/highlight, always-on aggregate online/offline panels, attribution model metadata, four-tuple provenance panel, windowed member metrics and embedded discovery component.

## 4. Web console: Badcase surfaces and discovery UI

- [x] 4.1 Add `components/cases/SimilarBadcaseDiscovery.vue` with dual-source expansion trigger, fallback notice, candidate risk badges, real PV/live-snapshot labels, Top3 preview, high-risk preselect/multi-select, QuerySet option and batch import into current cluster.
- [x] 4.2 Update `CasesItemsPage.vue` with top window selector, explicit window meta, online+offline metric columns, live/stored PV labels, window propagation and dialog refresh on change.
- [x] 4.3 Update `CaseDetailDialog.vue` with unified window selector, online metrics window label, offline evaluation section with round link, four-tuple provenance + attribution model, and embedded similar-case discovery.
- [x] 4.4 Add frontend walkthrough tests (`apps/web/src/cases-ux-walkthrough.test.ts`) covering CA-01/03 list+overview consistency and stage links, CA-02 pending organize/navigation alias, CA-04/05/06/07 detail and dialog windows/aggregates/provenance/KPI scroll, and CA-08 cluster+case discovery and batch import flows.

## 5. Verification and documentation

- [x] 5.1 Run `pnpm --filter @verqua/cases test`, `pnpm --filter @verqua/cases typecheck`, `pnpm --filter @verqua/web typecheck`, `pnpm --filter @verqua/api test`, and web test suites; fix regressions.
- [x] 5.2 Run `pnpm --filter @verqua/web test` and ensure the walkthrough and existing Cases suites pass.
- [x] 5.3 Update `AGENTS.md` with Cases walkthrough capabilities/endpoints/UX and create OpenSpec proposal/design/tasks/delta specs (`cases-overview`, `cases-governance`, `cases-workflow`); validate with `openspec validate ux-walkthrough-cases --strict`.

## Workflow follow-up

- Archive `ux-walkthrough-cases` after review and merge, syncing deltas into main specs; do not archive directly from this change.
