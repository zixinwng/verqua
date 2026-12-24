# Design: Cases UX Walkthrough

## Context

- Cases already stored `affected_pv` snapshots and a five-state cluster lifecycle (`open → attributed → fixing → verified → closed`), while `overview.ts` computed live PV through `MetricsReader` in a UTC day window. `listClustersPage` sorted by stored `affected_pv`, so overview and clusters disagreed.
- Existing tables (`case_items`, `case_clusters`, `case_attributions`, `case_history_events`, `case_action_tickets`) and related module tables (`rule_releases`, `rule_sets`, `rule_pipeline_profiles`, `eval_rounds`, `eval_queries`, `eval_items`, `eval_gold_labels`, `eval_gate_runs`, `exp_experiments`, `exp_variants`, `query_sets`, `query_set_items`, `tel_events`) contain everything needed for metrics, stage and provenance. No schema migration is required: new non-domain facts are stored in existing JSON columns (`evidence_json`, `metadata_json`) and cross-module facts are read through guarded SQL supplied by the shared platform database (missing tables in isolated tests/tenants degrade to explicit `null`/`false`).
- Web already has `TimeRangeFilter`, `TimeWindowBadge`, `MetricTile` window labels, centered `ElDialog` policy and locale parity checks. New test strings must live only in the scaffolded `locales/ux/cases.*.ts` catalogs.

## Goals / Non-Goals

**Goals**

- One shared read-model implementation for cluster online metrics/PV and offline aggregates, reused by overview, cluster list, cluster detail and Badcase list/detail.
- Stable, deterministic stage derivation with explicit unknown/fallback handling when optional adjacent module tables or LLM providers are absent.
- Window parameters (`days`, validated 1..90) on cluster/case list/detail and verification paths without breaking default 7-day old clients.
- Full provenance (attribution model/provider/time, source/experiment arm or round, pipeline, ruleset, disposition links) on both aggregate entities.
- Reliable AI similar-case expansion with deterministic heuristic/library fallback and real-time probing through the existing `CaseAutoDiagnoser`.

**Non-Goals**

- No database schema changes or migrations.
- No automatic approval/activation semantics changes; existing release/experiment approval rules stay unchanged.
- No new external HTTP dependencies; LLM expansion uses `runtime.llmClient` when configured and falls back otherwise.

## Decisions

### 1. Shared metric basis (`packages/cases/src/metrics.ts`)

- `resolveMetricsWindow(days, now)` produces the same UTC half-open `[from, to)` window used by `overview.ts` and validates `days` (1..90, `422 invalid_params`).
- `loadQueryMetricSummaries` batches `MetricsReader.getQueryMetrics` in chunks of 200 and selects the best source per query (highest summed PV, tie-break lexicographic), marking unknown queries absent so aggregates stay `known: false` and never zero-fill.
- `aggregateOnlineMetrics(queryHashes, summaries)` and `resolveClusterPv(stored, metrics)` are the single implementation used by both `getCasesOverview` and cluster/case enrichment. `pv_source` is `"live"` only when at least one query was known, otherwise stored fallback is `"stored"`.

### 2. Cluster/case insight enrichment (`cluster-insights.ts`, `case-insights.ts`, `offline-metrics.ts`, `provenance.ts`, `stage.ts`)

- `computeClusterInsights` loads member cases, batches metrics for all cluster query hashes, computes member offline metrics via `OfflineMetricsLoader`, loads tickets/history/attributions, and fills `pv`, `pv_source`, `stored_affected_pv`, `metrics`, `offline_metrics`, `stage`, `provenance`, `attribution_meta`, `metrics_window` plus internal `resolved_case_count`.
- `listClustersPage` enriches all filtered rows before live-PV sorting (default and ascending PV sorts), then paginates; `updated_at_desc` fetches the requested page first and enriches only that page. Tie-breakers match overview: PV, resolved case count, id. `pending_unclustered_badcases` counts project cases with `status != 'closed'` and null/empty `cluster_id`.
- `getCasesOverview` calls the same enrichment for all clusters and derives top clusters from it, guaranteeing identical PV/source/stage/offline values to the cluster list for the same `days`.
- `computeCaseInsights` resolves per-case online metrics from the same batch loader and attaches `pv/pv_source/stored_affected_pv`, `metrics_window`, `offline_metrics`, and `provenance`.
- `OfflineMetricsLoader` derives round NDCG from `eval_gate_runs.metrics` (`candidate_ndcg ?? baseline_ndcg`) when available, otherwise computes NDCG@10 from `eval_items` ranks and `eval_gold_labels`/`eval_judgments` grades; TopK average score, low-score count/rate and average relevance use the same grades with `metadata.avg_score`/snapshot score fallbacks. Missing tables or data yield `known: false` and null values.
- `ProvenanceLoader` resolves experiment names/status and variant arm (`exp_variants.is_control` → control/treatment/unknown), evaluation round links, ruleset release/ruleset names/status, active pipeline profile/version (default descriptor `default`/`pl-default-v1` when none active), default LLM provider info, and deduped disposition links (`ruleset`, `gate_run`, `ticket`, `experiment`, `eval_round`, `cluster`). All SQL is wrapped in safe getters so isolated package tests without rules/eval/experiments tables still work.

### 3. Stage derivation (`stage.ts`)

- Convergence states (`merged`, `ignored`) are derived from history events (`from_status = "merged"`, click/note payload types, reason in `cluster.ignored` payload), with merge target id/title resolved from history and the target cluster row. Closed clusters without ignore/merge events report `closed`.
- Attribution phase separates `pending_ai_attribution` (no attribution/root cause) from `pending_human_confirmation` (AI attribution exists or root cause present without a human confirmation row), then `pending_disposition` when attributed and no disposition object exists.
- Rules track derives `rule_ai_draft` vs `rule_human_tuning` (handoff history/autopilot requester vs manual requester), `rule_gate_running` (linked gate queued/running), `rule_gate_blocked` (failed gate/rejected release), `rule_pending_approval`, `offline_eval_pending` (`published_experiment` awaiting an experiment), `online_experiment_running`, `offline_verified`, and `online_verified`.
- Model/data engineering tracks derive `model_pending_ticket`/`data_pending_ticket`, `*_ticket_pending` (open), `*_ticket_in_progress`, and `offline_eval_pending` when the latest ticket is resolved/closed.
- Every stage returns `track`, `sub_stage`, `reason`, `target_cluster_id/title`, `ticket_status`, and clickable `links`.

### 4. Attribution transparency & provenance capture

- `attributeCluster` stores `attribution_model` (`llm model` or `heuristic-rules`) and `attribution_provider` (LLM provider kind or `heuristic`) in `case_attributions.evidence_json` and history; `autoDiagnoseBadcase` stores `analysis_model`, `analysis_provider`, `analyzed_at` and diagnosis context `pipeline`/`ruleset` in case metadata. `apps/api/src/auto-diagnosis.ts` captures active pipeline/ruleset identity alongside the preview.
- `attributionMetaFromCluster` prefers stored model/provider evidence, falls back to `llm_providers` default provider or `heuristic-rules` for legacy `rule` rows, and distinguishes human confirmation/override timestamps. Old records remain readable with null model fields rendered as heuristic/unknown.

### 5. AI similar Badcase discovery (`query-expansion.ts`)

- `POST /api/cases/clusters/:id/discover-similar` and `/api/cases/cases/:id/discover-similar` resolve seed queries from cluster members or a case, expand via `tryGenerateStructured` LLM prompt (fallback reason `llm_not_configured` or provider error) and always augment with deterministic heuristic variants plus project query library (`query_set_items`/`eval_queries`) and online-log (`tel_events` search query frequency) recall using CJK bigram similarity and seed exclusion.
- Candidate online PV uses the shared `MetricsReader` window (`days`, default 7) with source `live`, and falls back to library snapshot `daily_pv` marked `snapshot` or `none`. `exists_as_case` marks duplicates.
- Each candidate is probed through the injected `CaseAutoDiagnoser` (active rules preview pipeline) with risk flags `zero_result` (empty/zero results), `low_relevance` (top score < 0.45) and `same_false_positive_rule` (matched rule id intersects member diagnosis metadata or verification SERP sample). Probe failures are recorded per candidate (`probe_errors`) and candidates are sorted high-risk first, live PV descending, non-existing first.
- `POST /api/cases/clusters/:id/expanded-badcases` accepts 1..200 unique queries, validates project ownership and ingest scope, ingests with `discovered_via: ai_query_expansion`, forces newly created/updated batch cases into the target cluster (vacated auto-created clusters from the same batch are recomputed and cleaned when empty), records a `cluster.expanded_badcases` history event, and optionally creates a regression QuerySet (`kind: regression`, `method: cases_cluster_expansion`) when `add_to_query_set` is true.

### 6. Web console integration

- `api/ux/cases.ts` exposes additive enriched DTOs and endpoints via `apiRequest`, avoiding shared client/type edits.
- Clusters page owns `days` (route query supported), shows `TimeRangeFilter` (`cases-clusters-window`), active window badge, pending organize button (`clusters-organize-pending`), and columns for PV/source, online aggregate, offline aggregate, status and detailed stage with direct links. Table is horizontally scrollable with explicit widths.
- Overview consumes the enriched overview API, titles the section 「高优待治理问题簇（Top N）」, links to `/cases/clusters?days=N`, and reuses shared label/tone helpers.
- Cluster detail owns one `days` ref shared by the top selector (`cluster-detail-window`) and verification selector (`cluster-verification-window`), refreshes cluster/members/verification on change (retaining stale data if a legacy endpoint returns an invalid payload), renders always-on online/offline aggregate panels, a clickable cases KPI (`cluster-kpi-cases`) scrolling/highlighting the members section (`cluster-members-section--highlight`), attribution metadata, provenance panel (`cluster-provenance`) and the discovery component (`cluster-discover-similar`).
- Badcase items page owns `days` (`cases-items-window`), adds online/offline columns with explicit time attribution, passes days through to `CaseDetailDialog` (`case-detail-window`) and refreshes list + open detail on window changes. The dialog renders online/offline metrics, provenance, and case-scoped discovery (`case-detail-discover-similar`).
- `SimilarBadcaseDiscovery.vue` is shared by cluster detail (cluster-scoped endpoint) and Badcase dialog (case-scoped endpoint), supports high-risk preselection, Top3 preview, optional regression QuerySet, and success/ineligible states.
- New copy lives only in `locales/ux/cases.zh-CN.ts` and `locales/ux/cases.en-US.ts` under `ux.cases.*` with mirrored keys/placeholders.

## Risks / Trade-offs

- **Cross-module raw SQL in cases enrichment**: wrapped in safe getters so missing/optional tables never break core cases flows; valid records in integrated environments produce full stage/offline/provenance data.
- **Live PV sorting requires loading matching clusters**: capped at 2000 rows per PV-sorted page (demo/control-plane scale), acceptable for the governance console.
- **Discovery probing latency**: bounded by candidate limit (default 12, max 30) and sequential diagnoser calls; probe failures degrade to candidates without risk flags rather than failing the request.
- **Legacy mocked endpoints in tests**: detail fetch falls back to a query-less request if a legacy endpoint ignores `days`; old `data-test` selectors and default 7-day behavior are preserved.

## Migration Plan

1. Land backend shared metric/insight modules and API route extensions; existing default requests stay backward compatible (default `days=7`).
2. Land web API/helper/discovery component and page integrations; keep existing selectors and fallback rendering for old mocked payloads.
3. Update navigation/locale tests and add walkthrough tests.
4. Verify with package and web tests/typechecks; archive only after review.
