# eval-calibration-blind-review Specification

## Purpose

Define Gold Labels management, LLM judge calibration metrics (Cohen's Kappa, ECE, confusion matrix), and anonymized side-by-side blind review with QC agreement summary and arbitration.

## Requirements

### Requirement: Gold Labels Management and LLM Calibration
`@verqua/eval` SHALL expose Gold Labels CRUD (`/v1/eval/projects/:id/gold-labels`) and LLM calibration (`/v1/eval/projects/:id/calibrations`) computing Cohen's Kappa, ECE, and confusion matrix for the active project.

#### Scenario: Run LLM calibration against Gold Labels
- **WHEN** `POST /v1/eval/projects/:id/calibrations` is called for a project with gold labels
- **THEN** a calibration run is persisted with `kappa`, `ece`, `confusion_matrix`, and `passed` status

### Requirement: Side-by-Side Blind Review and QC Arbitration
`@verqua/eval` SHALL expose anonymized Side-by-Side blind pairs (`/v1/eval/rounds/:id/blind-pairs`), blind vote recording, QC agreement summary (`/v1/eval/rounds/:id/qc-summary`), and arbitration submission (`/v1/eval/rounds/:id/arbitrate`).

#### Scenario: Arbitrate QC disagreement on an item
- **WHEN** `POST /v1/eval/rounds/:id/arbitrate` is called for an item with conflicting human/QC grades
- **THEN** an `arbitration` judgment is recorded and takes precedence in resolved item grades
