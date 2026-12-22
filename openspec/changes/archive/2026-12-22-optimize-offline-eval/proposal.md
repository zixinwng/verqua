# Proposal: Optimize Offline Evaluation (`optimize-offline-eval`)

## Why
Verqua's offline evaluation module (`@verqua/eval` + `@verqua/web`) currently suffers from workflow gaps compared to QueryJudge and platform expectations:
1. New rounds default to `manual` (creating empty SERP rounds) instead of pulling live results from the project's search engine connector.
2. Benchmark query sets lack a project query library and deterministic sampling (random / stratified / PPS); selecting a query set dumps raw JSON into a textarea.
3. "黄金集与 LLM 校准" lacks a curated Standard Bank separated from auto-materialized reuse labels, sends `item_id` instead of product title during LLM calibration, and has no per-item mismatch table.
4. The rounds list is mislabeled "标注与仲裁", and dedicated **标注台** (`/eval/tasks`), **仲裁台** (`/eval/arbitration`), and **准入考试** (`/eval/exam`) workbenches do not exist.
5. Rater quality controls (qualification exam, in-task standard question mixing, and circuit breaker suspension) are missing.
6. Regression gates lack explanation, manual creation requires raw IDs/JSON and empty item arrays, and cannot auto-replay live SERP through the project connector + target ruleset.
7. Settings and dialogs rely on comma-separated strings and raw key:label inputs instead of structured controls.

## What Changes
- **Dual-dialect schema updates** (`@verqua/platform` + `@verqua/eval`, SQLite & PostgreSQL baseline `0001_init`):
  - `query_sets`: `method`, `spec_json`; `query_set_items`: `stratum`, `inclusion_prob`.
  - `eval_project_configs`: `qc_config`.
  - `eval_queries`: `query_type`.
  - `eval_gold_labels`: `is_standard`, `title`, `category`, `image_url`, `price`, `attrs`, `rationale`, `use_count`.
  - New tables: `eval_rater_qualifications`, `eval_exam_attempts`, `eval_golden_assignments`, `eval_golden_results`, `eval_resample_tasks`.
- **Platform query-set helper**: `createSampledQuerySet` exported from `@verqua/platform`.
- **Eval backend capabilities**:
  - Project query library CRUD + CSV/JSONL import (`GET/POST /projects/:id/queries*`, `DELETE /projects/:id/queries/:queryId`).
  - Deterministic sampling preview & creation (`POST /projects/:id/query-sets/preview`, `POST /projects/:id/query-sets/sample`).
  - Round creation supports `query_set_id`, optional `reuse_gold_labels`, preserves `category`/`daily_pv` in connector mode, `POST /rounds/:id/start`, `POST /rounds/:id/resample`, and enriched round summaries.
  - Scheme A Standard Bank (`is_standard = true`) separated from reuse labels (`is_standard = false`), full product snapshots, LLM calibration bug fix + per-item detail output.
  - Rater qualification exam, opaque in-task standard mixing, circuit breaker suspension & reinstatement, rating & blind arbitration workbenches covering all 4 disagreement types.
  - Regression gate auto-SERP replay when `baseline_items` / `candidate_items` are omitted/empty, plus `query_set_id` support.
- **Web console & navigation**:
  - Sidebar renamed/expanded to 7 items: `评测轮次`, `标注台`, `仲裁台`, `查询集` (with `项目查询库` sub-tab), `标准题库与校准`, `回归门禁`, `评测设置`, plus `/eval/exam`.
  - Structured controls replacing raw comma-separated / `key:label` / JSON text inputs across settings, wizards, gates, calibration, and round detail.
