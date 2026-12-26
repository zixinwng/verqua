## Why

Open-ended search queries increasingly expect a grounded, streaming AI Answer at the top of the SERP rather than only ranked document links. Verqua needs a complete, strictly opt-in Search AI Answer lifecycle (`AA-01` through `AA-06`) that keeps pure-search projects untouched while bringing trigger policy, multi-source RAG, immutable prompt versioning, 5-dim offline evaluation, blind human review/arbitration, unified regression gates, session resolution telemetry, anti-siphoning A/B reporting, 4-track badcase patrol, and MCP tooling into the existing platform.

## What Changes

- **Opt-in Protocol, Trigger Policy & Multi-Source RAG (`AA-01`)**: Add `ai_capabilities.search_ai_answer` project opt-in toggle (default `false`), pure-TS trigger/guardrail/token/RAG engine in `@verqua/runtime` supporting both built-in multi-source RAG (`serp`, `kb`, `tool`) and external HTTP service takeover, plus gateway SSE streaming (`POST /v1/ai-answer/stream`), TTFT fail-open timeout, and background config polling via `RulePilotClient.getActiveAiAnswerConfig()`.
- **Dual-Dialect Persistence & Prompt Registry (`AA-02`)**: Add `ai_answer_profiles`, `ai_answer_knowledge_sources`, `ai_answer_versions`, and `ai_answer_usage_daily` tables to `@verqua/platform` (5-file SQLite/D1 + PostgreSQL sync), immutable 5-element prompt snapshots (`prompt`, `context`, `model`, `policy`, `guardrails`), `/admin/llm` DB provider resolution, version diff/approval/publish/rollback workflow integrated into the unified approval inbox, and batch sandbox A/B comparison.
- **5-Dim Offline Eval, Blind Review, Arbitration & Unified Gates (`AA-03`)**: Add `eval_ai_answer_items` and `eval_ai_answer_scores` tables to `@verqua/eval` (5-file dual-dialect sync), `ai_answer_5dim` eval round creation in `RoundCreateWizard`, blind human rating (`EvalTasksPage`), disagreement arbitration (`EvalArbitrationPage`) with `arbitration > human > llm` precedence, and unified regression gate evaluation/detail views (`EvalGatesPage`/`EvalGateDetailPage`) supporting `ai_answer_5dim`.
- **Session Resolution Telemetry & Anti-Siphoning A/B Reports (`AA-04`)**: Extend `@verqua/shared` and `@verqua/sdk` with `ai_answer_*` telemetry events (`impression`, `expand`, `copy`, `citation_click`, `feedback`, `followup`), add `tel_events_tenant_project_session_idx` index in `@verqua/telemetry`, compute session resolution/reformulation/positive/citation-CTR/TTFT/cost metrics (`known: false` when empty, no zero-fill), and add anti-siphoning verdicts (`net_positive_zero_click`, `neutral`, `siphoning_warning`, `insufficient_data`) to `@verqua/experiments` reports and console views.
- **4-Track Badcase Patrol & MCP Tools (`AA-05`)**: Extend `@verqua/cases` routing/attribution with `ai_answer_trigger`, `ai_answer_prompt`, and `ai_answer_model` tracks alongside `data_engineering`, add automated patrol scanning telemetry/eval signals into `case_clusters` with sandbox jump and prompt revision suggestions, and expose opt-in MCP tools (`get_ai_answer_resolution_metrics`, `list_ai_answer_versions`, `compare_ai_answer_sandbox`, `run_ai_answer_eval_round`).
- **Opt-in Web Console & Demo Seed (`AA-06`)**: Add `/rules/ai-answers` (`RulesAiAnswersPage.vue`) with 5 tabs (`overview`, `versions`, `sandbox`, `eval`, `badcases`), `/api`-prefixed `aiAnswerApi` client (no double JSON serialization), mirrored `zh-CN.ts`/`en-US.ts` translations, overview zero-intrusion filtering, and idempotent demo seed (`exp_demo_ai_answer_v2`, `evr_demo_ai_answer_1`, `gate_demo_ai_answer_1`) keeping `proj_demo_main.ai_capabilities.search_ai_answer = false`.

## Capabilities

### New Capabilities
- `search-ai-answer`: Full opt-in Search AI Answer lifecycle covering protocol/SSE streaming, immutable prompt registry & sandbox diff, 5-dim offline eval & blind review/arbitration/gates, session resolution telemetry & anti-siphoning A/B reporting, 4-track badcase patrol & MCP tools, and Web console/demo seed integration.

## Impact

- **Packages**: `@verqua/shared`, `@verqua/runtime`, `@verqua/platform`, `@verqua/telemetry`, `@verqua/eval`, `@verqua/cases`, `@verqua/experiments`, `@verqua/rules`, `@verqua/sdk`, `@verqua/mcp`.
- **Apps**: `apps/gateway`, `apps/api`, `apps/web`.
- **Database**: 6 new tables (`ai_answer_knowledge_sources`, `ai_answer_profiles`, `ai_answer_versions`, `ai_answer_usage_daily`, `eval_ai_answer_items`, `eval_ai_answer_scores`) and 1 new telemetry index (`tel_events_tenant_project_session_idx`), synced identically across SQLite/D1 and PostgreSQL.
- **Zero-Intrusion Guarantee**: Pure-search projects with `ai_capabilities.search_ai_answer = false` see no AI Answer navigation, overview metric pollution, or active experiment bleed-through.
