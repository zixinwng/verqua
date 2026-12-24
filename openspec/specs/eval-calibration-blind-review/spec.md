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

### Requirement: Judge Prompt Configuration and Versioning
Eval project configuration SHALL store scoring guidelines and an LLM judge prompt, SHALL expose them through project config read/update APIs, SHALL derive a deterministic prompt version from effective prompt, guidelines, grading levels and symptom tags, and SHALL record prompt version, prompt hash and prompt snapshot on calibration runs.

#### Scenario: Save scoring guidelines and judge prompt
- **WHEN** an operator updates `scoring_guidelines` or `llm_prompt` through the project config endpoint
- **THEN** the config is persisted in the eval project config, returned on subsequent reads with a derived `prompt_version`, and unaffected fields keep their existing values

#### Scenario: Calibration run records prompt metadata
- **WHEN** a calibration run executes against standard labels
- **THEN** the LLM judge receives the effective system prompt built from the configured prompt and scoring guidelines, and the run exposes `prompt_version`, `prompt_sha256` and `prompt_matches_current`

#### Scenario: Invalid prompt config rejected
- **WHEN** a client submits non-string or overly long scoring guidelines or LLM prompt values
- **THEN** the config update fails with `400 invalid_request` and no configuration change is persisted

### Requirement: Calibration Prompt Version Lock
The Eval API SHALL lock a passing calibration run's prompt version for subsequent evaluation rounds and SHALL reject locking failing runs or runs whose prompt no longer matches the current project prompt; locked prompt snapshots SHALL be used by pre-annotation and fast gate grading until unlocked.

#### Scenario: Lock passing calibration prompt
- **WHEN** an operator locks a passing calibration run whose prompt version matches the current project prompt
- **THEN** the project config returns a `locked_prompt` object with calibration run id, prompt version, hash, llm config id, model, kappa and lock timestamp

#### Scenario: Reject failing or stale calibration lock
- **WHEN** a client attempts to lock a failing calibration run or a passing run whose prompt hash differs from the current prompt
- **THEN** the API returns `422 calibration_not_passed` or `409 prompt_changed_after_calibration` and leaves any existing lock unchanged

#### Scenario: Locked prompt used by subsequent pre-annotation and gates
- **WHEN** a project has a locked prompt and a round is pre-annotated or a `fast_llm` gate grades items
- **THEN** the LLM judge system prompt is the locked snapshot, the round/pre-annotation response reports the locked prompt version and source, and the lock remains applied even after config prompt fields are edited

#### Scenario: Unlock restores current config prompt
- **WHEN** an operator deletes the calibration prompt lock
- **THEN** the project config returns `locked_prompt: null` and subsequent pre-annotation/gates use the current config prompt with a new derived version
