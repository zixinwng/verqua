# query-workbench Specification Delta

## ADDED Requirements

### Requirement: Structured SERP Diff and Rule Attribution in Workbench
The diagnostic workbench query response SHALL include structured SERP diff and rule attribution data alongside the legacy engine fields: `serp_diff` (items and blocked items with movement, rank deltas, score deltas and matched rule hits), `rule_details` (rule payload, group and ruleset id/slug/version provenance), `applied_rules`, `applied_rulesets`, `conflicts` and `selection`.

#### Scenario: Engine returns structured diff and rule provenance
- **WHEN** `GET /v1/platform/workbench/query` runs for a project with an active ruleset containing synonym and boost rules
- **THEN** the response `engine` keeps `before_items`/`after_items`/`matched_rules` and also contains `serp_diff` with item movements and matched rule hits, `rule_details` with rule payloads and ruleset versions, `applied_rulesets`, and `selection` describing the pipeline and ruleset combination used

#### Scenario: Existing engine error behavior is preserved
- **WHEN** the project has no connector configured
- **THEN** the workbench query still responds `200` with `engine.error = "project_connector_not_configured"` and empty item lists, and includes the resolved selection metadata

### Requirement: Project-Scoped Version Selection for Diagnosis
The workbench SHALL expose project-scoped selectable versions via `GET /v1/platform/workbench/options` and accept pipeline profile/version and ruleset/version selection parameters on the diagnosis query. Without selection it MUST use the active online combination; cross-project, missing or invalid selections MUST be rejected gracefully.

#### Scenario: Default uses the active online combination
- **WHEN** the query is called without version parameters
- **THEN** `engine.selection.mode` is `online` and reports the active online pipeline (when present) and active ruleset version, or the system default pipeline with the active ruleset

#### Scenario: Pipeline draft and version selection apply bound rules
- **WHEN** the query is called with `pipeline_profile_id` and `pipeline_mode=draft` or with a specific `pipeline_version`
- **THEN** the response runs the preview with that pipeline definition and its bound rulesets, and `engine.selection.pipeline` reports the selected profile, version and source

#### Scenario: Ruleset draft and release version selection
- **WHEN** the query is called with `ruleset_id` (draft/active) or `ruleset_version`
- **THEN** the preview uses the draft rule items or the compiled release payload respectively, and `engine.selection.ruleset.version` reports `draft:<slug>` or the release version

#### Scenario: Cross-project and invalid selections are rejected gracefully
- **WHEN** the query references a pipeline profile/version or ruleset/version belonging to another project, a missing resource, or an invalid mode
- **THEN** the API responds with `400 cross_project_operation_forbidden`, `404` (resource-specific error code), or `400 invalid_request` respectively instead of running a cross-project preview

#### Scenario: Options list is project scoped
- **WHEN** `GET /v1/platform/workbench/options?project_id=<id>` is called
- **THEN** it returns only that project's pipelines (with active version, draft version and version rows with statuses) and rulesets (with active version and release versions with statuses), plus the online combination

### Requirement: AI Diagnosis with Deterministic Heuristic Fallback
The workbench SHALL provide `POST /v1/platform/workbench/ai-diagnose` that analyzes the query, matched rules and before/after SERP and returns a one-sentence diagnosis, root cause, issues, evidence, Badcase tags and a validated candidate fix rule. It MUST fall back to deterministic heuristics when an LLM is unavailable, fails or returns invalid output.

#### Scenario: Heuristic diagnosis when LLM is unavailable
- **WHEN** `POST /v1/platform/workbench/ai-diagnose` is called for a query that returns zero results and no LLM client is configured
- **THEN** the response has `source: "heuristic"`, `fallback: true`, `llm_available: false`, `diagnosis.root_cause: "zero_result"`, `suggested_signal_type: "zero_result"`, `suggested_tags` containing `ai_diagnosed` and a `fallback` candidate rule

#### Scenario: LLM diagnosis is validated and degrades on invalid output
- **WHEN** an LLM client is configured and returns a valid diagnosis JSON
- **THEN** the response returns `source: "llm"`, `fallback: false` and the validated summary/tags/rule; when the LLM returns invalid output the response falls back to the heuristic with `fallback: true` and a non-empty `llm_error`

#### Scenario: Engine failure is surfaced
- **WHEN** the underlying engine fails (for example no connector is configured)
- **THEN** `POST /v1/platform/workbench/ai-diagnose` responds `502` with `error: "engine_error"` and the engine error code instead of throwing

## MODIFIED Requirements

### Requirement: Single-Query Cross-Module Diagnostic Workbench
`GET /v1/platform/workbench/query` SHALL aggregate live connector/sandbox SERP diff, matched rules/blocklist, active experiments, historical badcases, and latest eval judgments for a single query within a project while respecting `enabled_modules`. The engine section SHALL include structured SERP diff, rule attribution details and the selected pipeline/ruleset version combination while preserving the legacy `before_items`, `after_items` and `matched_rules` fields.

#### Scenario: Workbench diagnoses a query across enabled modules
- **WHEN** `GET /v1/platform/workbench/query?project_id=proj_1&query=耳机` is called
- **THEN** the response includes `engine` (`before_items`, `after_items`, `matched_rules`, `serp_diff`, `rule_details`, `selection`), `cases`, `experiments`, and `eval` sections scoped to `proj_1`
