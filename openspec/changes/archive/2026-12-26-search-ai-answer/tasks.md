## 1. Opt-in Protocol, Trigger Policy, Multi-Source RAG & Gateway SSE (AA-01)

- [x] 1.1 Add project-level `ai_capabilities.search_ai_answer` flag (default `false`) in `@verqua/platform` and `AdminProjectsPage.vue`.
- [x] 1.2 Implement pure-TS AI Answer engine under `packages/runtime/src/ai-answer/` (`trigger`, `knowledge`, `guardrails`, `external`, `token`, `engine`, `types`).
- [x] 1.3 Add `RulePilotClient.getActiveAiAnswerConfig()` with ETag caching and background polling plus gateway SSE endpoint and TTFT fail-open handling (`apps/gateway/src/app.ts`).
- [x] 1.4 Add runtime and gateway unit tests (`packages/runtime/test/ai-answer.test.ts`, `apps/gateway/test/ai-answer.test.ts`, `apps/api/test/ai-answer-protocol.test.ts`).

## 2. Dual-Dialect Registry, Sandbox Diff & Approval Flow (AA-02)

- [x] 2.1 Add `ai_answer_knowledge_sources`, `ai_answer_profiles`, `ai_answer_versions`, and `ai_answer_usage_daily` across SQLite/D1 and PostgreSQL (5-file sync in `@verqua/platform`).
- [x] 2.2 Implement immutable 5-element snapshot versioning, diff, submit/approve/reject/publish/rollback routes, unified approval inbox integration, and `/admin/llm` DB provider resolution in `apps/api/src/ai-answer/`.
- [x] 2.3 Implement batch sandbox A/B comparison with manual/query-set/cluster sources and optional prompt/model overrides, plus registry/sandbox tests (`apps/api/test/ai-answer-registry-sandbox.test.ts`).

## 3. 5-Dim Eval, Blind Review, Arbitration & Unified Gates (AA-03)

- [x] 3.1 Add `eval_ai_answer_items` and `eval_ai_answer_scores` across SQLite/D1 and PostgreSQL (5-file sync in `@verqua/eval`) and update `packages/eval/test/migrations.test.ts`.
- [x] 3.2 Implement `packages/eval/src/ai-answer-eval.ts` with `arbitration > human > llm` precedence, blind rating queue, and disagreement arbitration queue.
- [x] 3.3 Expose eval/task/arbitration/gate routes in `apps/api/src/ai-answer/eval-routes.ts` and support `eval_target: "ai_answer"` in `packages/eval/src/{routes,rounds}.ts`.
- [x] 3.4 Integrate AI Answer target into `RoundCreateWizard.vue`, `EvalRoundsPage.vue`, `EvalTasksPage.vue`, `EvalArbitrationPage.vue`, `EvalGatesPage.vue`, and `EvalGateDetailPage.vue`, verified by `packages/eval/test/ai-answer-eval.test.ts`.

## 4. Session Resolution Telemetry & Anti-Siphoning A/B Reports (AA-04)

- [x] 4.1 Extend `@verqua/shared` and `@verqua/sdk` with `ai_answer_*` telemetry event types and helpers.
- [x] 4.2 Add `tel_events_tenant_project_session_idx` across SQLite/D1 and PostgreSQL (5-file sync in `@verqua/telemetry`) and implement `packages/telemetry/src/ai-answer-metrics.ts` with `known` semantics (including feedback-only signals).
- [x] 4.3 Add anti-siphoning verdict calculation to `packages/experiments/src/report.ts` and surface AI Answer version binding/badges/metrics in `ExperimentsListPage.vue`, `ExperimentCreateDialog.vue`, and `ExperimentsDetailPage.vue`.
- [x] 4.4 Add telemetry and experiment report tests (`packages/telemetry/test/ai-answer-resolution.test.ts`, `packages/experiments/test/ai-answer-report.test.ts`).

## 5. 4-Track Badcase Patrol & Opt-in MCP Tools (AA-05)

- [x] 5.1 Extend `@verqua/cases` (`schema.shared.ts`, `attribution.ts`, `routing.ts`) and `CasesClusterDetailPage.vue` with `ai_answer_trigger`, `ai_answer_prompt`, and `ai_answer_model` tracks.
- [x] 5.2 Implement `apps/api/src/ai-answer/patrol.ts` (including NOT NULL `cluster_key`) to scan telemetry/eval signals into attributed badcase clusters with sandbox deep links.
- [x] 5.3 Add `get_ai_answer_resolution_metrics`, `list_ai_answer_versions`, `compare_ai_answer_sandbox`, and `run_ai_answer_eval_round` in `packages/mcp/src/index.ts` and `apps/api/src/assistant/`.
- [x] 5.4 Add routing, MCP, and full-loop API tests (`packages/cases/test/ai-answer-routing.test.ts`, `packages/mcp/test/mcp.test.ts`, `apps/api/test/ai-answer-full-loop.test.ts`).

## 6. Web Console, Demo Seed & Merge Verification (AA-06)

- [x] 6.1 Build `apps/web/src/pages/rules/RulesAiAnswersPage.vue` (5 tabs), `apps/web/src/api/ai-answer.ts` (`/api` prefix + plain object bodies), router/navigation entries, and mirrored `zh-CN.ts`/`en-US.ts` locales.
- [x] 6.2 Add idempotent demo seed (`apps/api/src/seed/ai-answer.ts`: `exp_demo_ai_answer_v2`, `evr_demo_ai_answer_1`, `gate_demo_ai_answer_1`) and overview zero-intrusion filtering (`apps/api/src/overview-command-center.ts`).
- [x] 6.3 Add Web contract & flow tests (`apps/web/src/ai-answer.test.ts`) and verify `pnpm build`, `pnpm build:pg` (72 tables), `vue-tsc` (0 errors outside pre-existing `RulesSuggestPage.vue`), and full `pnpm test` after merging into `main` (`558f7b4`).
