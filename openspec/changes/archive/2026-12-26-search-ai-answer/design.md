## Context

Verqua is a unified search quality platform across offline eval, badcase governance, rules/pipelines, experiments, and gateway delivery. Adding Search AI Answer (`AA-01`..`AA-06`) must obey strict constraints:
- Pure-TS `@verqua/runtime` with zero Node-only dependencies (Node 22 / Workers / browser compatible).
- Dual-dialect schema parity across SQLite/D1 and PostgreSQL (5-file sync + `pnpm build:pg`).
- Strict project-level opt-in (`ai_capabilities.search_ai_answer`, default `false`) so existing pure-search workflows remain unchanged.
- Reuse existing platform primitives: unified approval inbox, `change_requests`/approval policy, `/admin/llm` provider configs, `eval_queries`, `case_clusters`, `experiments`, and `tel_events`.

## Goals / Non-Goals

**Goals:**
- Support both built-in multi-source RAG (`serp` + `kb` + `tool`) and external HTTP AI Answer takeover behind one gateway SSE contract.
- Guarantee reproducible releases via immutable 5-element prompt snapshots (`prompt`, `context`, `model`, `policy`, `guardrails`), diff review, approval inbox integration, and one-click rollback.
- Integrate AI Answer into Verqua's existing eval (`RoundCreateWizard`, `EvalTasksPage`, `EvalArbitrationPage`, `EvalGatesPage`/`EvalGateDetailPage`), experiments (`ExperimentsListPage`, `ExperimentsDetailPage`), and badcase governance (`CasesClusterDetailPage`) instead of creating disconnected silos.
- Provide trustworthy telemetry with `known: false` semantics when no data exists and anti-siphoning verdicts combining SERP CTR, overall CVR, GMV, and session resolution rate.

**Non-Goals:**
- Enabling AI Answer by default for existing demo or pure-search projects.
- Running a separate vector database or distributed queue inside core packages (embedded/HTTP retriever contracts only).
- Replacing existing SERP ranking, QU, or suggestion pipelines.

## Decisions

1. **Opt-in Flag Location**: Store `ai_capabilities.search_ai_answer` on project configuration (`@verqua/platform`). Gate navigation entries, API/overview summaries, eval/experiment filters, and MCP exposure accordingly. When `false`, `overview-command-center.ts` excludes `mode === "ai_answer_5dim"` gates from SERP NDCG and excludes pure AI Answer experiments from `active_experiments`.
2. **Pure-TS Runtime Engine**: Isolate trigger evaluation, multi-source knowledge retrieval, citation verification/abstention guardrails, HMAC/token helpers, external HTTP streaming proxy, and generation orchestration under `packages/runtime/src/ai-answer/` with zero Node imports. `RulePilotClient` fetches and caches `/v1/delivery/ai-answer` with ETag support and polls it alongside blocklist updates.
3. **Immutable Version Snapshots**: Every `ai_answer_versions` record freezes prompt templates, context retrieval config (`source_slugs`, `serp_top_k`, `max_total_chars`), model/provider reference (resolved dynamically from `/admin/llm` DB configs), trigger policy snapshot, and guardrails snapshot (`min_evidence`, `ttft_timeout_ms`, `verify_citations`, `abstain_insufficient`). Mutations require creating a new version; publishing updates the profile's active pointer and supports instant rollback.
4. **Score Precedence & Disagreement Arbitration**: Store item outputs in `eval_ai_answer_items` and multi-source ratings in `eval_ai_answer_scores` (`llm`, `human`, `arbitration`). Effective item score follows strict `arbitration > human > llm` precedence. Disagreements (`>= 0.3` delta or severe hallucination mismatch) route automatically to the blind arbitration queue (`EvalArbitrationPage`).
5. **Dual-Arm Telemetry & Anti-Siphoning Verdict**: Index `tel_events` by `(tenant_id, project_id, session_id, occurred_at)` so session resolution and query reformulation rates are computed accurately without schema bloat. Feedback-only events still mark metrics `known: true`; empty windows return `known: false` without zero-filling.
6. **4-Track Badcase Attribution**: Reuse `case_clusters` and `DispositionTrack` union extended with `ai_answer_trigger | ai_answer_prompt | ai_answer_model` alongside `data_engineering`. Patrol (`apps/api/src/ai-answer/patrol.ts`) scans telemetry/eval signals and populates `cluster_key`, routing track, and prompt revision suggestions with direct sandbox deep links.
7. **API Client Contract**: Centralize console calls in `apps/web/src/api/ai-answer.ts` using `/api/...` paths and passing plain objects (never pre-stringified JSON) to `apiRequest`, leaving raw `fetch` strictly for SSE `streamPreview`.

## Risks / Trade-offs

- **Risk**: AI Answer eval/gate/experiment seed records polluting pure-search overview KPIs or `gates[0]` ordering.
  - **Mitigation**: Reuse `evq_demo_001..003` (zero change to query counts), timestamp `gate_demo_ai_answer_1` earlier than `gate_demo_v2_retry_pass`, and filter `ai_answer_5dim` in overview calculations.
- **Risk**: Slow upstream LLM degrading search page UX.
  - **Mitigation**: Enforce per-version `ttft_timeout_ms` guardrails and fail-open SSE fallback without blocking SERP results.
- **Risk**: Double-encoding or missing `/api` prefix causing 404s in workbench/arbitration tabs.
  - **Mitigation**: Covered by `globalThis.fetch` contract tests in `apps/web/src/ai-answer.test.ts`.
