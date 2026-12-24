# Proposal: Eval Streamlined Workflow and Gate Closure (`eval-streamlined-workflow-and-gate-closure`)

## Why

The offline evaluation console is structurally fragmented: seven flat sidebar entries, no way to turn live Telemetry queries into an evaluation Query Set, a redundant 4-step round wizard that hides mode cost and cannot compare a target ruleset/pipeline offline, a round detail page with seven parallel header buttons and JSON-in-URL export, and calibration/gate pages that dead-end on failure or pass. This change closes the offline-eval loop described in the product audit (REQ-EV-01..04) while preserving existing APIs, project isolation, module switches and deep links.

## What Changes

- Add a project-scoped Telemetry-to-Query-Set capability: preview and create endpoints backed by the shared `MetricsReader` contract (window, top PV / zero-result / low CTR presets, optional `cluster_id`, provenance/`known`/`updated_at`, explicit no-data) plus a reusable web dialog exposed in `EvalQuerySetsPage` and `RoundCreateWizard` Step 1.
- Streamline `RoundCreateWizard` from 4 steps to 3 (merged review + submit), default pre-annotation on, enrich the four judge-mode cards with human/AI participation, relative cost/time and best-fit scenario (i18n), and support selecting a target Ruleset Version or Pipeline Profile/Version for connector rounds as an offline A/B comparison persisted in round config with a hidden baseline companion round.
- Refactor `EvalRoundDetailPage` header to a linear state stepper (`draft → LLM pre-annotation → human review/arbitration → completed`) with one state-driven primary button and secondary actions in a "More actions" menu; auto-select the comparison baseline.
- **BREAKING (internal UX contract):** save low-score queries as a real platform Query Set (`POST /api/eval/rounds/:id/query-sets`) and export to experiments via `/experiments/new?query_set_id=<id>` instead of URL-encoded JSON; push low-score queries by `query_ids` and render cluster links.
- Add judge prompt configuration (`scoring_guidelines`, `llm_prompt`, derived prompt version) to Eval project settings and calibration prompt version locking; calibration failure links to settings with context and locked passing prompt snapshots are used for subsequent pre-annotation and fast gates.
- Complete gate drawer closure: on pass show release approval and prefilled experiment CTAs; on fail make regressed queries open a baseline-vs-candidate SERP diff and allow pushing them to Cases or opening Rules Sandbox with entity context (`source_ref` persists `query_set_id`).
- Group the Eval sidebar into 执行 / 门禁 / collapsible 基础配置 with a merged Tasks+Arbitration entry carrying live pending badge counts (`GET /projects/:id/workbench/summary` + tabbed workbench pages), preserving every existing route and deep-link query.
- Schema: add `judge_config` JSON column to `eval_project_configs` across all five dialect locations (SQLite/PG schema, drizzle baselines, inline migrations) and verify with `pnpm build:pg`.

## Capabilities

### New Capabilities

- `web-console/eval-streamlined-workflow`: Eval console UX for Telemetry query-set dialog, 3-step round wizard with mode guidance and comparison target, state-driven round detail actions and ID-based handoffs, calibration prompt settings/lock UI, gate drawer closure actions, and grouped Eval navigation with workbench badge/tabs.

### Modified Capabilities

- `offline-eval-optimization`: extends Connector-First Round Creation with offline comparison targets and adds backend contracts for Telemetry-driven Query Sets, round Query Set persistence/ID handoffs, gate closure actions and workbench summary.
- `eval-calibration-blind-review`: adds scoring guidelines / LLM prompt configuration, prompt version metadata on calibration runs, and passing-prompt version locking used by subsequent evaluation rounds.
- `web-console/workspace-pages`: updates the compatibility requirement to allow the explicitly mandated UX changes (3-step wizard, `query_set_id` export, grouped sidebar, state-driven primary action) while still preserving routes, guards and unchanged selectors.

## Impact

- `packages/eval`: new telemetry query-set module, routes/deps (metrics reader, cluster resolver, comparison replay, gate push seam), `judge_config` schema/migrations/serialization, prompt version helper, calibration lock APIs, workbench summary, round comparison/link config and hidden baseline rounds, round Query Set save route, tests.
- `apps/api`: wire telemetry `MetricsReader`, cases cluster resolver, rules replay comparison resolver and gate-regressions-to-cases seam into `createEvalRoutes`; integration tests.
- `packages/cases`: pass through optional `gate_run_id` metadata on eval import (minimal, no schema change); tests.
- `apps/web`: API types/client, new Telemetry dialog, RoundCreateWizard, EvalQuerySetsPage, EvalRoundDetailPage, ExperimentsNewPage prefill, EvalCalibrationPage, EvalSettingsPage, EvalGatesPage, RulesReleasesPage/RulesSandboxPage query prefill, navigation/AppShell/AppLayout, workbench tabs, bilingual zh-CN/en-US i18n keys with placeholder parity, tests.
- Docs: `openspec/specs/verqua-architecture.md`, `AGENTS.md` key constraints when behavior lands.
