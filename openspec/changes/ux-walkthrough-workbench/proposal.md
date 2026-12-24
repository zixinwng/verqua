# Proposal: Query Workbench UX Walkthrough (`ux-walkthrough-workbench`)

## Why

The walkthrough in `docs/ux-walkthrough-issues-and-requirements.md` (Chapter 2, UX-WB-01..03) found three connected gaps in the Query Diagnosis Workbench:

1. The result area renders a plain-text `DiffPanel` next to isolated rule badges, so operators cannot tell which baseline/intervention produced each SERP row or which rule or blocklist entry moved/removed an item.
2. The input bar only switches `primary` / `staging`, so validating a pipeline profile draft/version or a specific ruleset draft/history release requires leaving for Rules Sandbox.
3. There is no AI assistance to interpret the query, matched rules and before/after SERP, nor a one-click path from a diagnosis to a tagged Badcase or candidate fix rules.

This change delivers WB-01..03 end to end while keeping existing sandbox/autopilot `SerpDiffPanel` usages and selectors backward compatible.

## What Changes

- **WB-01 — Structured interactive SERP comparison**: extend `GET /v1/platform/workbench/query` engine output with `serp_diff`, `rule_details` (payload + ruleset provenance), `applied_rules`, `applied_rulesets` and `selection`. Enhance the shared `components/rules/SerpDiffPanel.vue` with rule chips above the diff, movement badges (`↑N` / `↓N` / `+新增` / `✕被拦截`), direct rule tags on each result (`同义词扩展`, `加权 ×1.5`, `置顶 #1`, `黑名单拦截`), hover/click rule-to-item highlighting, and item-to-rule detail with rule summary, priority and ruleset version. The workbench page uses this panel with `裸引擎/干预前基线` and `策略干预后结果` column labels; sandbox and autopilot keep their existing labels/tests.
- **WB-02 — Pipeline / ruleset version selector**: add project-scoped `GET /v1/platform/workbench/options` and accept `pipeline_profile_id` / `pipeline_version` / `pipeline_mode` plus `ruleset_id` / `ruleset_version` / `ruleset_mode` on the diagnosis query. Defaults to the active online combination (active gateway/active profile pipeline when available, otherwise active ruleset + default pipeline). Cross-project selections return `400 cross_project_operation_forbidden`, missing resources `404`, invalid modes `400`. The workbench input bar adds `管线版本` and `规则集版本` selects (online default, profile draft/active/all versions, ruleset draft/active/all releases), reruns the comparison immediately on change, and shows the active version combination above the diff.
- **WB-03 — AI one-click diagnosis**: add `POST /v1/platform/workbench/ai-diagnose` which runs the same engine selection and analyzes query, matched rules, rule details and before/after SERP for zero results, category drift, relevance drift, ranking anomalies and rule/blocklist false positives. Uses the configured LLM provider when present and deterministically falls back to a heuristic with `source: "heuristic"`, `fallback: true`, `llm_error` when unavailable or invalid. Returns a one-sentence diagnosis, root-cause inclination, evidence, suggested tags/signal/severity and a validated candidate fix rule. The web result area adds an AI section with the diagnosis summary, root-cause/issue badges, fallback note (admin link to `/admin/llm`), `一键归档为 Badcase（带入 AI 诊断标签）` calling `POST /api/cases/ingest/badcases` with AI tags/metadata/snapshot, and `一键生成候选修复规则` calling `POST /api/rules/ai/suggestions`; both surface success/error inline with navigation links to Cases, Sandbox, Rulesets and Autopilot.
- **Localization & tests**: all new copy lives under `apps/web/src/locales/ux/workbench.zh-CN.ts` and `workbench.en-US.ts` with identical keys/placeholders and no CJK in en-US. Frontend DTO/API lives in `apps/web/src/api/ux/workbench.ts` using `apiRequest`; shared `api/client.ts`/`api/types.ts` stay untouched. Backend and component/page tests cover WB-01..03.

## Capabilities

### New Capabilities

- `web-console/query-workbench`: interactive structured SERP comparison, pipeline/ruleset version selector with combination display, AI diagnosis section with Badcase archive and candidate fix rule actions, and workbench localization.

### Modified Capabilities

- `query-workbench`: diagnostic workbench query response gains structured SERP diff/rule attribution/version selection; new project-scoped options endpoint; new AI diagnosis endpoint with deterministic heuristic fallback.

## Impact

- **Backend**: `apps/api/src/workbench.ts`, `apps/api/src/app.ts` (pass LLM client to workbench routes), additive export of `sandbox-context` helpers from `packages/rules/src/index.ts`.
- **Web**: `apps/web/src/pages/OverviewWorkbenchPage.vue`, `apps/web/src/components/rules/SerpDiffPanel.vue`, new `apps/web/src/components/workbench/WorkbenchAiSection.vue`, new `apps/web/src/api/ux/workbench.ts`, new `apps/web/src/utils/workbenchRules.ts`, `apps/web/src/utils/serpDiff.ts`, `apps/web/src/locales/ux/workbench.{zh-CN,en-US}.ts`.
- **Tests**: new `apps/api/test/workbench-ux.test.ts`, extended `apps/web/src/workbench.test.ts` and `apps/web/src/serp-diff-panel.test.ts`.
- **No schema/migration changes**: reuses existing rule releases, pipeline profiles/versions, cases ingest and rule AI suggestions endpoints.
