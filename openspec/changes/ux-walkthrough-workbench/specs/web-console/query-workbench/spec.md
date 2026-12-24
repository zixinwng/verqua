# web-console/query-workbench Specification Delta

## ADDED Requirements

### Requirement: Interactive Structured SERP Comparison
The workbench SHALL render the before/after SERP as a structured interactive panel instead of plain text, labelled `裸引擎/干预前基线` and `策略干预后结果`. Each result MUST show a movement badge and directly matched rule tags; rule chips and results MUST support bidirectional highlighting and rule detail inspection. Sandbox and autopilot usages MUST remain backward compatible.

#### Scenario: Workbench shows structured before/after SERP with rule tags
- **WHEN** a diagnosis returns `serp_diff`, rule details and selection metadata
- **THEN** the workbench renders `裸引擎/干预前基线` and `策略干预后结果` columns with movement badges (`↑N`, `↓N`, `+新增`, `✕被拦截`), direct rule tags such as `加权 ×1.5`, `同义词扩展`, `置顶 #1` and `黑名单拦截`, and the version combination block

#### Scenario: Rule-to-item and item-to-rule highlighting
- **WHEN** an operator hovers or clicks a rule chip
- **THEN** the affected result rows are highlighted while unaffected rows are de-emphasized, and hovering a result shows a detail panel with each hit rule's summary, match condition, priority, ruleset version and rule id while highlighting the matching rule chips

#### Scenario: Shared panel keeps sandbox and autopilot behavior
- **WHEN** the shared SERP diff panel is rendered without workbench overrides (as in sandbox and autopilot)
- **THEN** it keeps its existing `规则前`/`规则后` labels, movement labels (`NEW`/`BLOCKED`), selectors and conflict/blocked rendering

### Requirement: Workbench Pipeline and Ruleset Version Selector
The diagnosis input bar SHALL provide optional pipeline and ruleset version selectors defaulting to the active online version, offering project pipeline profile drafts/active/versions and ruleset drafts/active/release versions. Changing a selection MUST rerun immediately when a query is present, and the result MUST display the version combination used.

#### Scenario: Selecting a pipeline or ruleset version reruns immediately
- **WHEN** an operator runs a diagnosis and then selects a pipeline profile draft/version or a ruleset draft/release version
- **THEN** the workbench sends the corresponding selection parameters to `/api/platform/workbench/query` without requiring another click, and updates the version combination display with the returned selection

#### Scenario: Selection before running only stores the choice
- **WHEN** an operator changes the pipeline or ruleset selection while the query input is empty
- **THEN** no diagnosis request is fired until the operator runs a query

### Requirement: AI One-Click Diagnosis and Follow-up Actions
The workbench result area SHALL provide an AI diagnosis section that calls the workbench AI endpoint with the current query and version selection. It MUST display a concise diagnosis, root-cause/issue badges, evidence, a fallback note and actions to archive a tagged Badcase or generate candidate fix rules via existing APIs with inline success/error and navigation links.

#### Scenario: AI diagnosis runs and displays heuristic fallback
- **WHEN** an operator clicks AI diagnosis on a completed diagnosis and the backend falls back to the deterministic heuristic
- **THEN** the section shows the one-sentence summary, root-cause/issue badges, evidence, suggested rule direction and a fallback note with an admin link to `/admin/llm`

#### Scenario: Archive as Badcase carries AI diagnosis tags
- **WHEN** an operator clicks `一键归档为 Badcase（带入 AI 诊断标签）`
- **THEN** the console posts to `/api/cases/ingest/badcases` with the AI suggested signal type, severity, symptom tags (including `ai_diagnosed` and detected issues), description/reasons, after-result snapshot and `metadata.ai_workbench_diagnosis`, then renders a success banner with links to `/cases/items` and the resulting cluster

#### Scenario: Generate candidate fix rules uses Rules AI suggestions
- **WHEN** an operator clicks `一键生成候选修复规则`
- **THEN** the console posts the query, target ruleset, detected anomalies and root-cause context to `/api/rules/ai/suggestions`, renders the returned rule types/payload summaries, and shows links to verify in `/rules/sandbox` with query/ruleset context, the target ruleset page and `/overview/autopilot`

#### Scenario: AI errors are surfaced without breaking the page
- **WHEN** the AI diagnosis or follow-up API fails
- **THEN** an inline error message is displayed and the existing diagnosis result remains visible

### Requirement: Workbench Localization Parity
All new workbench copy SHALL live under `ux.workbench.*` in the domain locale catalogs (`locales/ux/workbench.zh-CN.ts` and `workbench.en-US.ts`) with identical key sets and placeholders and no CJK characters in the en-US catalog. Shared main locale files MUST NOT need edits for these features.

#### Scenario: Both locales cover the new workbench keys
- **WHEN** the locale parity test runs
- **THEN** zh-CN and en-US expose identical `ux.workbench.*` keys and placeholders, and en-US values contain no Chinese characters
