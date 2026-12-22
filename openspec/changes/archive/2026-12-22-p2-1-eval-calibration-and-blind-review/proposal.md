# Proposal: Eval Gold Set, LLM Calibration & Side-by-Side Blind Review (`p2-1-eval-calibration-and-blind-review`)

## Why
`@verqua/eval` already has `eval_gold_labels` and `eval_calibration_runs` tables in its schema, and `qc_ratio` on `eval_project_configs`, but lacks full HTTP CRUD + UI for Gold Set management, LLM calibration dashboards (Kappa/ECE/confusion matrix), and Side-by-Side blind review with QC arbitration. Without these, algorithm and QA teams cannot audit LLM judge reliability or run unbiased relevance evaluations.

## What Changes
1. **Gold Labels & LLM Calibration API (`@verqua/eval`)**:
   - Expose `GET /projects/:id/gold-labels`, `POST /projects/:id/gold-labels` (single/batch upsert), and `DELETE /projects/:id/gold-labels/:labelId`.
   - Expose `POST /projects/:id/calibrations` (runs LLM judge against Gold Labels, computes Cohen's Kappa, Expected Calibration Error (ECE), accuracy, confusion matrix, and `passed` against threshold, storing in `eval_calibration_runs`) and `GET /projects/:id/calibrations`.
2. **Side-by-Side Blind Review & QC Arbitration API (`@verqua/eval`)**:
   - Expose `GET /rounds/:id/blind-pairs?baseline_round_id=...` returning randomized anonymized A/B SERP pairs (`side_a`, `side_b` with masked origin) and `POST /rounds/:id/blind-votes` recording blind preference (`A | B | tie`) without revealing which side is baseline vs candidate.
   - Expose `GET /rounds/:id/qc-summary` (primary human vs QC sample agreement rate & disagreement list) and `POST /rounds/:id/arbitrate` (records `source: "arbitration"` final judgment).
3. **Web Console (`@verqua/web`)**:
   - Add `/eval/calibration` ("黄金集与 LLM 校准") page with Gold Labels table/import, Calibration trigger, Kappa/ECE `MetricTile`s, and confusion matrix.
   - Add "盲评对比" & "质检仲裁" tabs/drawers in `EvalRoundDetailPage.vue`.
