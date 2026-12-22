# Design: Eval Gold Set, LLM Calibration & Side-by-Side Blind Review

## 1. Backend (`@verqua/eval`)
- Reuse existing `eval_gold_labels` & `eval_calibration_runs` tables (`packages/eval/src/db/schema.*.ts`), plus `eval_judgments` (`source: "human" | "arbitration" | "llm" | "reused" | "resample"`).
- **Gold Labels (`packages/eval/src/gold-labels.ts`)**:
  - `listGoldLabels(db, tenantId, projectId)`
  - `upsertGoldLabels(db, tenantId, projectId, items)` (computes `query_hash` & `fingerprint` using project `fingerprint_fields`).
  - `deleteGoldLabel(db, tenantId, projectId, id)`.
- **Calibration (`packages/eval/src/calibration.ts`)**:
  - `runCalibration(db, { tenantId, projectId, llmConfigId?, llmClient, kappaThreshold })`:
    - Loads `eval_gold_labels` for `(tenant_id, project_id)` (returns `422 gold_labels_empty` if none).
    - Scores each gold label with resolved `LlmClient` (or deterministic heuristic fallback when unconfigured).
    - Computes Cohen's Kappa (`kappa`), ECE (`ece`), confusion matrix (`matrix[expected][predicted]`), and `passed = kappa >= kappaThreshold`.
    - Inserts into `eval_calibration_runs` and returns serialized calibration run.
- **Blind Review & QC Arbitration (`packages/eval/src/blind-qc.ts`)**:
  - `buildBlindPairs(db, tenantId, roundId, baselineRoundId)`: deterministically masks `baseline` vs `candidate` as `side_a` / `side_b` (per-query hash parity) and stores/reads blind votes in `eval_rounds.config` (`blind_votes[]`) or `eval_judgments` so no extra migration is strictly needed unless desired.
  - `getQcSummary(db, tenantId, roundId)`: compares primary `human` judgments vs `resample` QC judgments per `item_row_id` and returns `{ total_qc_items, agreed_count, agreement_rate, disagreements }`.
  - `arbitrateItem(db, { tenantId, roundId, itemRowId, grade, reason, annotatorId })`: inserts `source: "arbitration"` judgment (highest precedence in `resolveItemJudgment`).

## 2. Web Console (`@verqua/web`)
- `EvalCalibrationPage.vue` (`/eval/calibration`, sidebar under Eval):
  - Gold Labels list + batch import/add dialog.
  - "运行 LLM 校准" button -> Kappa, ECE, Accuracy `MetricTile`s + Confusion Matrix table.
- `EvalRoundDetailPage.vue`:
  - Adds "盲评对比" tab (side-by-side masked SERP A vs B + A/B/平局 vote buttons) and "质检仲裁" tab (disagreement list + final arbitration grade/reason submit).
