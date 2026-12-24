# Design: Query Workbench UX Walkthrough

## Context

`OverviewWorkbenchPage.vue` previously called `GET /api/platform/workbench/query` with only `query`, `env` and `project_id`; the backend ran the active ruleset through `RulesService.preview` and returned flat `before_items`/`after_items` plus query-matched rule metadata. The page rendered a plain-text `DiffPanel`. The rules sandbox already had a structured multi-query `SerpDiffPanel` and shared `serp-diff` builders, and the platform already had LLM fallback helpers plus Cases ingest and Rules AI suggestion APIs. This change connects those existing pieces without new database tables.

## Backend Design

### Shared engine execution (`executeWorkbenchEngine`)

- Selection input: `pipeline_profile_id` (alias `pipeline_id`), `pipeline_version`, `pipeline_mode: draft|active`, `ruleset_id`, `ruleset_version`, `ruleset_mode: draft|active`.
- Online default (no selection): resolve the project's online pipeline by matching the latest gateway node's `active_versions_json.pipeline` for the project slug, falling back to a project pipeline profile with `active_version` (`default` slug preferred). If an online pipeline resolves, run `resolveSandboxPreviewContext` with `pipeline_version` and load bound ruleset releases/drafts. If no online pipeline exists or its context fails, preserve the previous behavior: active ruleset (`active_ruleset_version`) + system default pipeline, or empty rules.
- Explicit pipeline selection: `pipeline_version` loads a project-owned version row (and verifies profile match when both are provided); `pipeline_profile_id` with `pipeline_mode=draft` resolves the profile draft and bindings, `active` resolves `profile.active_version`. Cross-project resources return `RulesError(400, "cross_project_operation_forbidden")`; missing resources return 404; invalid modes return 400.
- Explicit ruleset selection: `ruleset_version` loads the compiled release payload (`rule_releases.compiled_payload_json`) so historical/draft/pending releases replay exactly; `ruleset_id` without version defaults to draft `rule_items` (or active release when `ruleset_mode=active`, falling back to current items if no compiled release exists yet). Rules are passed to `resolveSandboxPreviewContext` via its `rules` override so pipeline selection can be combined with a ruleset override; provenance and applied ruleset metadata are applied to the context before calling `RulesService.preview` with the already-resolved adapter.
- Preview input reuses `buildSandboxPreviewInput` and `RulesService.preview` (`executeRuleset` kernel), so workbench, sandbox and online behavior share the same rule/pipeline semantics.
- Engine response keeps all legacy fields (`connector`, `ruleset_version`, `blocklist_version`, `matched_rules`, `blocklist_blocked`, `blocked_item_ids`, `before_items`, `after_items`, `effective_query`, `expanded_queries`, `warnings`) and adds `serp_diff`, `rule_details` (rule payload + group + ruleset id/slug/version), `applied_rules`, `applied_rulesets`, `selection` and `conflicts`. `matched_rules` entries are extended additively with payload/provenance. Adapter/engine failures remain `200` with `engine.error` as before.
- `GET /v1/platform/workbench/options?project_id=` returns `online` (pipeline/ruleset), `pipelines` (profile metadata + active/draft version + all version rows) and `rulesets` (ruleset metadata + active version + all releases), all scoped to the resolved tenant project.

### AI diagnosis (`POST /v1/platform/workbench/ai-diagnose`)

- Reuses `executeWorkbenchEngine` with the same project/query/env/selection parameters so analysis matches the displayed SERP. Engine errors return `502 { error: "engine_error", engine_error, message, engine }`.
- Deterministic heuristic (`buildHeuristicWorkbenchDiagnosis`) evaluates:
  - `zero_result`: no after items (including blocklist policy block);
  - `rule_false_positive`: policy block, blocked top-3 item, or bury/block rule causing >=3-rank drop;
  - `relevance_drift`: query-token relevance of the before top-5 drops >=0.25 while a rewrite/synonym/fallback rule or query rewrite is active;
  - `category_drift`: top category changes and the original top category had >=50% share or disappears from after results;
  - `ranking_anomaly`: top-5 rank movement >=3, a new item enters top 3, or a pin rule moves items;
  - `healthy`: none of the above.
- Root-cause priority is `zero_result > rule_false_positive > relevance_drift > category_drift > ranking_anomaly > healthy`; inclination maps to `recall | ranking | rule | blocklist | data | none`. The heuristic emits a concise Chinese sentence, evidence lines, AI diagnosis tags (`ai_diagnosed`, root cause and issues), suggested signal type/severity, and a schema-validated candidate fix rule (`parseRuleInput`).
- When `llmClient` is configured, `tryGenerateStructured` requests the same JSON contract with the heuristic as reference context; the parser validates root cause/issues/enums and validates `suggested_rule` via `parseRuleInput`. Any LLM absence, error or invalid output returns the heuristic with `source: "heuristic"`, `fallback: true`, `llm_available`, and `llm_error`.

## Frontend Design

### Shared SERP diff panel (`components/rules/SerpDiffPanel.vue`)

- Backward compatible props remain (`queries`, `title`, `compact`); new optional props: `beforeLabel`, `afterLabel`, `rules` (explicit chip rules), `ruleDetails` (lookup details), `movementLabels` (templates such as `↑%n`, `+新增`, `✕被拦截`), `blocklistBlocked`, `blocklistVersion`. Existing selectors (`serp-before-item`, `serp-after-item`, `serp-diff-panel`, `serp-diff-blocked`, `serp-diff-conflicts`, query tabs) and default labels (`规则前`/`规则后`, `NEW`/`BLOCKED`) are preserved for sandbox/autopilot tests.
- Rule chips are aggregated from explicit `rules` or from `query.matched_rules` + item/blocked `matched_rules`; a blocklist pseudo-chip (`__blocklist__`) appears for blocklist/policy/block interception. Hover previews a rule, click pins/toggles it. Affected rows get `is-rule-highlight`/`data-highlighted="true"`; non-affected rows dim while a rule is active.
- Hovering/focusing/clicking a row pins/shows a muted detail panel (`serp-item-rule-detail`) listing each hit rule's type label, compact tag, payload summary, match mode/pattern, priority, ruleset label/version and rule id, plus blocklist interception details; active item highlights its rule chips in reverse.
- Labels use `ux.workbench.ruleTypes/ruleTags/serp` keys, falling back to existing `rules.*`/`serpDiff.*` keys for sandbox contexts. Payload summaries reuse `formatRulePayload` from `utils/ruleFormat.ts`.

### Workbench page (`OverviewWorkbenchPage.vue`)

- New API module `api/ux/workbench.ts` defines extended `WorkbenchDiagnosis`/`WorkbenchEngine`/selection/options/AI DTOs and wraps `apiRequest` for options, query, AI diagnosis, Cases ingest and Rules suggestions; shared `api/client.ts`/`api/types.ts` are untouched.
- Input bar grid: query, env, pipeline select, ruleset select. Options load on mount and project change (defensive against missing/malformed responses); changing either version select reruns immediately when a query is present. Option values encode `pipeline:<profileId>:draft|active`, `version:<pipelineVersion>`, `ruleset:<id>:draft|active`, `release:<rulesetId>:<version>`; empty value means online default.
- Result shows a version combination block (`workbench-version-combo`) with pipeline/ruleset labels and applied ruleset chips, four metric tiles (pipeline, ruleset, blocklist, matched rules), legacy effective query/matched-rule badges, and the structured SERP panel using rule details/chips built by `utils/workbenchRules.ts`. Movement labels are `↑%n`/`↓%n`/`+新增`/`✕被拦截`/`不变` (using `%n` to avoid vue-i18n placeholder stripping).
- `WorkbenchAiSection.vue` is keyed by a diagnosis run id so each new run resets AI state. It calls the AI endpoint with the last diagnosis request parameters, renders summary/root cause/issue/evidence/suggested rule badges, shows a warning fallback banner with admin `/admin/llm` link when `fallback` is true, archives a Badcase with AI tags + `metadata.ai_workbench_diagnosis` + after-items snapshot and inline success links (`/cases/items`, `/cases/clusters/:id`), and generates candidate fix rules via `/api/rules/ai/suggestions` with `cluster_context.root_cause_category` mapping and links to `/rules/sandbox` (query/ruleset/pipeline context), `/rules/rulesets/:id` and `/overview/autopilot`. Errors render inline.
- Localization: all new keys are nested under `ux.workbench.*` in the domain locale catalogs; `zh-CN`/`en-US` key sets and placeholders stay identical and en-US contains no CJK.

## Testing Strategy

- Backend: `apps/api/test/workbench-ux.test.ts` covers structured engine output, options listing, pipeline/ruleset draft/release selection and cross-project/missing/invalid errors, heuristic and LLM AI diagnosis plus fallback, engine error handling, and pure heuristic signal detection.
- Web: `apps/web/src/serp-diff-panel.test.ts` covers chip hover/click highlighting, item detail, reverse highlight and blocklist chip; `apps/web/src/workbench.test.ts` covers WB-01 rendering/interaction, WB-02 option loading/rerun/version combination, WB-03 AI diagnosis/archive/suggestion actions, fallback note and error handling while keeping the original archive/sandbox test.
- Gates: `pnpm --filter @verqua/web test`, `pnpm --filter @verqua/web typecheck`, `pnpm --filter @verqua/api test`, `pnpm --filter @verqua/api typecheck`, `openspec validate ux-walkthrough-workbench --strict`.

## Risks & Compatibility

- Default online behavior now prefers an active pipeline when gateway/profile data identifies one (e.g. demo `semantic-rerank`), which is the accurate "active online version"; projects without active pipelines keep the previous active-ruleset behavior.
- Adding the `sandbox-context` export to `@verqua/rules` is additive; no existing imports or schemas change.
- `SerpDiffPanel` default labels/movements remain unchanged unless overridden, protecting sandbox and autopilot flows.
