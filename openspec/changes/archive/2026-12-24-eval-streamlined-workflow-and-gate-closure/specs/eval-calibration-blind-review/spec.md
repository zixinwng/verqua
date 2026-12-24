# Spec Delta: eval-calibration-blind-review

## ADDED Requirements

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
