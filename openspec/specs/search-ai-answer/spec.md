# search-ai-answer Specification

## Purpose

Provide a strictly opt-in, end-to-end Search AI Answer lifecycle across Verqua runtime, platform, telemetry, eval, cases, experiments, MCP, gateway, API, and Web console while guaranteeing zero intrusion on pure-search projects.

## Requirements

### Requirement: Project Opt-In and Zero-Intrusion Guarantee
Projects SHALL default to `ai_capabilities.search_ai_answer = false`; only the demo seed explicitly opts in `proj_demo_main` (`ai_capabilities_json = {"enabled":true,"search_ai_answer":true}`) so the AI Answer console is visible after a fresh demo reset. When disabled, pure-search navigation, overview NDCG/gate health, and active experiment summaries SHALL exclude AI Answer-only rounds, gates, and experiments.

#### Scenario: Pure-search overview ignores AI Answer gates and experiments
- **WHEN** a project has `ai_capabilities.search_ai_answer = false` and contains historical `ai_answer_5dim` gates or AI Answer experiments
- **THEN** `overview-command-center` excludes `ai_answer_5dim` gates from SERP `offline_eval` NDCG and hides pure AI Answer experiments from `active_experiments`

### Requirement: Pure-TS Trigger Policy, Multi-Source RAG, and Gateway SSE Streaming
`@verqua/runtime` SHALL provide a pure-TS, zero-Node-dependency AI Answer engine supporting trigger policy evaluation, multi-source retrieval (`serp`, `kb`, `tool`), citation/abstention guardrails, and optional external HTTP takeover. `RulePilotClient` SHALL cache and poll `/v1/delivery/ai-answer` with ETag support, and `apps/gateway` SHALL serve SSE streaming with TTFT fail-open protection.

#### Scenario: TTFT timeout fails open without crashing search
- **WHEN** the configured prompt version enforces a `ttft_timeout_ms` guardrail and upstream generation exceeds it
- **THEN** the streaming response fails open cleanly according to the guardrail policy

### Requirement: Dual-Dialect Immutable Prompt Registry, Approval Flow, and Sandbox Diff
`@verqua/platform` SHALL persist `ai_answer_knowledge_sources`, `ai_answer_profiles`, `ai_answer_versions`, and `ai_answer_usage_daily` identically across SQLite/D1 and PostgreSQL. Each version SHALL freeze an immutable 5-element snapshot (`prompt`, `context`, `model`, `policy`, `guardrails`), resolve LLM providers from `/admin/llm` config, integrate with the approval inbox, support rollback, and run batch sandbox A/B comparisons.

#### Scenario: Immutable version snapshot goes through review and rollback
- **WHEN** an operator creates a version, submits it for review, approves and publishes it, and later rolls back to a prior version
- **THEN** each snapshot remains immutable and the profile's active pointer switches atomically

### Requirement: 5-Dim Offline Evaluation, Blind Review, Arbitration, and Unified Gates
`@verqua/eval` SHALL persist `eval_ai_answer_items` and `eval_ai_answer_scores` identically across SQLite/D1 and PostgreSQL. The platform SHALL support creating `ai_answer_5dim` rounds in `RoundCreateWizard`, blind human rating (`EvalTasksPage`), disagreement arbitration (`EvalArbitrationPage`) with `arbitration > human > llm` precedence, and unified regression gates (`EvalGatesPage`/`EvalGateDetailPage`).

#### Scenario: Disagreement routes item to arbitration with precedence
- **WHEN** human/human or human/LLM scores diverge by `>= 0.3` or disagree on `severe_hallucination`
- **THEN** the item enters the blind arbitration queue and an arbitration score overrides both human and LLM scores

### Requirement: Session Resolution Telemetry and Anti-Siphoning A/B Reports
`@verqua/shared` and `@verqua/sdk` SHALL support `ai_answer_*` events (`impression`, `expand`, `copy`, `citation_click`, `feedback`, `followup`). `@verqua/telemetry` SHALL index `tel_events` by `(tenant_id, project_id, session_id, occurred_at)` and return `known: false` without zero-fill when empty (feedback-only counts as `known: true`). `@verqua/experiments` SHALL compute anti-siphoning verdicts (`net_positive_zero_click`, `neutral`, `siphoning_warning`, `insufficient_data`).

#### Scenario: Empty telemetry window returns unknown without zero-fill
- **WHEN** no `ai_answer_*` telemetry events exist in the requested window
- **THEN** resolution metrics return `known: false` and the experiment view displays an awaiting-data state

### Requirement: 4-Track Badcase Patrol and Opt-In MCP Tools
`@verqua/cases` SHALL support `ai_answer_trigger`, `ai_answer_prompt`, and `ai_answer_model` disposition tracks alongside `data_engineering`. `apps/api` SHALL provide automated badcase patrol creating/updating `case_clusters` (with non-null `cluster_key`) and sandbox jump links. `@verqua/mcp` SHALL expose `get_ai_answer_resolution_metrics`, `list_ai_answer_versions`, `compare_ai_answer_sandbox`, and `run_ai_answer_eval_round`.

#### Scenario: Patrol clusters AI Answer anomalies with routing track
- **WHEN** patrol scans failing eval items or negative telemetry signals
- **THEN** it creates or updates `case_clusters` with a non-null `cluster_key` and assigns the corresponding AI Answer disposition track

### Requirement: Opt-In Web Console, API Prefix Contract, and Demo Seed
`apps/web` SHALL provide `/rules/ai-answers` with 5 tabs (`overview`, `versions`, `sandbox`, `eval`, `badcases`), mirrored `zh-CN.ts`/`en-US.ts` copy, and `aiAnswerApi` calling `/api`-prefixed endpoints without double JSON encoding (raw `fetch` only for SSE). Demo seed SHALL add `exp_demo_ai_answer_v2`, `evr_demo_ai_answer_1` (reusing `evq_demo_001..003`), and `gate_demo_ai_answer_1` while enabling `proj_demo_main.ai_capabilities.search_ai_answer = true` by default (other seeded projects remain `false`).

#### Scenario: Console API client uses /api prefix and single JSON encoding
- **WHEN** the console loads AI Answer workbench, arbitration, or profile endpoints via `aiAnswerApi`
- **THEN** every `apiRequest` URL begins with `/api/` and request bodies are serialized exactly once
