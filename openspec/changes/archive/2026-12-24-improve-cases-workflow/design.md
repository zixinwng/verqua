# Design

## Context

- `cases` currently has deterministic char-bigram clustering, manual add form with 7 fields, raw JSON snapshot drawer and no eval import entry in `/cases/import`.
- Telemetry (`@verqua/telemetry`) now provides `MetricsReader`/`getQueryMetrics` with provenance and `known: false` semantics; LLM exists via `CasesRuntime.llmClient` (`tryGenerateStructured`); apps/api already owns `adapterResolver` and `rulesService` and composes workbench diagnostics.

## Decisions

1. **AI cluster organizer in `packages/cases` (`organize.ts`)**: LLM receives case list + open clusters, returns groups with titles/existing cluster ids/case ids. Validate all ids belong to target set, dedupe assignment, create/reuse clusters in a transaction, reassign cases, insert history payloads, recompute aggregates. Fallback returns deterministic grouping (`source: "deterministic"`, `fallback: true`) and leaves ingest output intact.
2. **Eval import**: `POST /v1/cases/import/eval` accepts already-filtered candidates from web (web uses eval public APIs) so cases never import eval internals. Item mapping: `source: queryjudge`, `signal_type: zero_result` when zero_result else `low_relevance`, severity high for zero else medium, `affected_pv = daily_pv`, `snapshot_items = top_k_items`, `metadata.avg_score`, `round_id`. Batch id `eval_round_<roundId>`. After ingest, call organizer for the batch. Existing `eval.round.completed` event handler also invokes organizer after ingest.
3. **Auto diagnosis boundary**: `packages/cases` exposes `CaseAutoDiagnoser` interface and `POST /auto-diagnose`; `apps/api` injects an implementation built from adapterResolver + active rules preview + `TelemetryService.getQueryMetrics` (7-day daily window, sum buckets, preserve `known`, `sources`, `updated_at`, window). Cases module runs LLM analysis (`tryGenerateStructured`) with deterministic heuristic fallback and ingests via `ingestBadcases` with `source: "online_signal"`, snapshot items (rank/title/item_id/score/category/price), metadata `{auto_diagnosed, metrics, diagnosis_context}`. `affected_pv` = sum telemetry PV when known.
4. **Response/UI**: `auto-diagnose` returns `{case, analysis, evidence, ingest}`; import eval returns `{ingest, organization}`. Web detail drawer renders snapshot rows/metrics/provenance from typed or generic fields and keeps collapsible raw JSON. Add smart-add dialog (query only) and eval import panel on `/cases/import`.

## Risks

- LLM output malformed → strict parse + deterministic fallback; never block import.
- Telemetry multi-source double count → aggregate selected buckets by source; use best source (max PV) for summary while preserving provenance sources; unknown stays known false.
- Duplicate eval imports retain existing `ingestBadcases` merge semantics.
