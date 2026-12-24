# Tasks

## 1. Backend structured diagnosis and version selection

- [x] 1.1 Extend `apps/api/src/workbench.ts` engine output with structured `serp_diff`, `rule_details` (payload + ruleset provenance), `applied_rules`, `applied_rulesets`, `conflicts` and `selection` while preserving all existing engine fields and error behavior.
- [x] 1.2 Reuse `resolveSandboxPreviewContext`/`buildSandboxPreviewInput`/`RulesService.preview` (additive `sandbox-context` export from `packages/rules/src/index.ts`) to resolve online active pipeline/ruleset defaults and project-scoped pipeline profile draft/active/version and ruleset draft/active/release selections; reject cross-project (`400 cross_project_operation_forbidden`), missing (`404`) and invalid mode (`400`) selections.
- [x] 1.3 Add `GET /v1/platform/workbench/options` and `/api/...` returning project-scoped `online`, `pipelines` (profile + draft/active/all versions) and `rulesets` (ruleset + active/all releases).

## 2. Backend AI diagnosis

- [x] 2.1 Implement deterministic heuristic analysis (`buildHeuristicWorkbenchDiagnosis`) covering zero results, rule/blocklist false positives, relevance drift, category drift, ranking anomalies and healthy, with one-sentence summary, root-cause inclination, evidence, suggested tags/signal/severity and validated candidate rule.
- [x] 2.2 Add `POST /v1/platform/workbench/ai-diagnose` and `/api/...` reusing engine selection, optional LLM provider via `tryGenerateStructured` with validated JSON parsing, deterministic fallback (`source`, `fallback`, `llm_available`, `llm_error`), and graceful `502 engine_error` when the engine fails.
- [x] 2.3 Wire `deps.llmClient` into `registerWorkbenchRoutes` in `apps/api/src/app.ts`.
- [x] 2.4 Add backend tests in `apps/api/test/workbench-ux.test.ts` for structured diff/attribution, options, pipeline/ruleset version selection and isolation, heuristic/LLM AI diagnosis and fallback, engine errors and heuristic signals.

## 3. Frontend structured SERP diff (WB-01)

- [x] 3.1 Add `apps/web/src/api/ux/workbench.ts` with extended DTOs and `apiRequest`-based options/query/AI-diagnosis/archive/suggestion helpers without editing shared `api/client.ts` or `api/types.ts`.
- [x] 3.2 Add `apps/web/src/utils/workbenchRules.ts` for compact rule tags (`同义词扩展`, `加权 ×1.5`, `置顶 #1`, `屏蔽拦截`, `黑名单拦截`), type labels, payload summaries and chip/detail projection; add `serpQueriesFromWorkbench` fallback in `utils/serpDiff.ts`.
- [x] 3.3 Enhance `apps/web/src/components/rules/SerpDiffPanel.vue` with before/after label overrides, movement label overrides, rule chips with hover/click pinning and affected-row highlighting, reverse item hover detail (rule summary, match, priority, ruleset version, blocklist interception) and blocklist chip while preserving existing selectors/defaults for sandbox and autopilot.
- [x] 3.4 Upgrade `OverviewWorkbenchPage.vue` to use the structured panel with `裸引擎/干预前基线` and `策略干预后结果` labels, rule chips/details and version combination summary; keep legacy archive and sandbox action selectors.

## 4. Frontend version selector (WB-02)

- [x] 4.1 Add pipeline and ruleset version selects to the diagnosis input bar, loading project options on mount/project change and rerunning immediately on change when a query is present.
- [x] 4.2 Display the active pipeline/ruleset version combination and applied rulesets in the result area, with fallbacks for legacy responses.

## 5. Frontend AI diagnosis (WB-03)

- [x] 5.1 Add `apps/web/src/components/workbench/WorkbenchAiSection.vue` with one-click AI diagnosis, summary/root-cause/issue/evidence/suggested-rule rendering, heuristic fallback note with admin LLM link, and inline error handling.
- [x] 5.2 Wire `一键归档为 Badcase（带入 AI 诊断标签）` to `POST /api/cases/ingest/badcases` with AI tags/signal/severity/description/metadata/snapshot and success links to Cases items/clusters.
- [x] 5.3 Wire `一键生成候选修复规则` to `POST /api/rules/ai/suggestions` with query/context/anomalies/ruleset and render returned rules with links to Sandbox, target Ruleset and Autopilot.
- [x] 5.4 Reset AI state per diagnosis run and pass the last diagnosis selection parameters to the AI endpoint.

## 6. Localization, tests and verification

- [x] 6.1 Add all new copy under `apps/web/src/locales/ux/workbench.zh-CN.ts` and `workbench.en-US.ts` with identical keys/placeholders and no CJK in en-US; keep main locale files untouched.
- [x] 6.2 Extend `apps/web/src/serp-diff-panel.test.ts` for bidirectional rule/item highlighting, detail panel and blocklist chip.
- [x] 6.3 Extend `apps/web/src/workbench.test.ts` for WB-01 structured diff/attribution/version combo, WB-02 version switching/immediate rerun, WB-03 AI diagnosis/archive/suggestion actions and errors.
- [x] 6.4 Run `pnpm --filter @verqua/api typecheck`, `pnpm --filter @verqua/api test`, `pnpm --filter @verqua/web typecheck`, `pnpm --filter @verqua/web test` and `openspec validate ux-walkthrough-workbench --strict`; fix regressions and record results.

## Workflow follow-up

- Archive `ux-walkthrough-workbench` after review and merge, syncing the deltas into `openspec/specs/query-workbench/spec.md` and `openspec/specs/web-console/query-workbench/spec.md`; do not archive directly from the apply step.
