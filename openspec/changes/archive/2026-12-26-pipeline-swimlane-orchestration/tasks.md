# Tasks

## 1. Runtime Parallel Recall, Fusion & Broad Recall Provider

- [x] 1.1 Extend `PipelineStageKind` with `"fusion"`, add optional `parallel_group?: string` to `PipelineStageDefinition` and `StageTrace`, and export `FUSION_STRATEGIES = ["rrf", "weighted", "max_score"]` in `packages/runtime/src/pipeline/types.ts` and `definition.ts`; verify `validatePipelineDefinition` accepts contiguous `recall` `parallel_group` and `fusion` stages and rejects `parallel_group` on non-`recall` stages, non-contiguous reuse of the same `parallel_group`, and invalid `fusion` providers via runtime unit tests.
- [x] 1.2 Implement pure-TS built-in `adapter_broad` recall provider (CJK & Latin sub-query relaxation, deduplication, `config.score_scale` defaulting to `0.85`) and register it alongside `adapter` in `createDefaultProviders` in `packages/runtime/src/pipeline/providers.ts`; verify unit tests cover CJK/Latin broadening, deduplication, and `score_scale` without Node-only imports.
- [x] 1.3 Upgrade `packages/runtime/src/pipeline/engine.ts` to execute contiguous same-`parallel_group` `recall` stages concurrently via `Promise.allSettled`, enforce per-branch `timeout_ms`/`max_candidates`/`failure_policy`, emit `StageTrace.parallel_group`, preserve per-branch ordered lists for downstream `fusion` (`rrf` with `rrf_k`/weights, `weighted`, `max_score`, deterministic tie-break, `stage_scores`, tunable overrides), and fall back to `mergeCandidateBatch` when no `fusion` follows; verify new parallel/fusion unit tests pass and all existing golden vector tests pass unmodified.

## 2. Gateway, Control-Plane Catalog & Demo Seed

- [x] 2.1 Update `apps/gateway/src/config.ts` so built-in `recall` provider `"adapter_broad"` and `fusion` strategies (`"rrf"`, `"weighted"`, `"max_score"`) pass gateway config validation without custom YAML remote provider definitions; verify gateway config validation tests pass for both valid and invalid definitions.
- [x] 2.2 Update `packages/rules/src/pipeline-catalog.ts` (`stage_kinds` includes `"fusion"`, `recall.builtin` includes `"adapter_broad"`, new `fusion` slot with `["rrf", "weighted", "max_score"]`, upgraded `multi-recall-fusion` template with `parallel_group: "main_recall"` + `fusion (rrf)`), and forward optional `parallel_group` in `apps/api/src/pipeline-overview.ts`; verify rules and overview API tests confirm catalog slots, template structure, and overview stage serialization.
- [x] 2.3 Seed `multi-recall-demo` profile (`pl-multi-recall-demo-v1` active with parallel `adapter` + `adapter_broad` into `rrf` `fusion`; `pl-multi-recall-demo-v2` `pending_approval` adding `semantic_rerank` and `rrf_k: 45`) in `apps/api/src/seed/constants.ts` and `apps/api/src/seed/rules.ts` without changing `semantic-rerank` as default; verify seed tests pass including SKU consistency, multi-recall sandbox execution, and strict second-run idempotency (`{ seeded: false }`).

## 3. Zero-Dependency Swimlane Component & Structured Editor Helpers

- [x] 3.1 Create pure layout/diff/defaults helpers in `apps/web/src/utils/pipelineSwimlane.ts` (`groupStagesIntoColumns`, Bezier SVG path geometry from fixed row heights, `buildSwimlaneDiffColumns`, semantic `generateUniqueStageId`, per-kind smart defaults, semantic warnings for misplaced `pre_recall` / missing active-Main hooks / parallel recall without `fusion`, and slug derivation helper); verify unit tests in `apps/web/src/pipeline-swimlane.test.ts` cover grouping, diff alignment, ID collision suffixes, and warnings.
- [x] 3.2 Update hand-written API types in `apps/web/src/api/types.ts` (and `client.ts` exports if needed) for `PipelineStageKind` (`"fusion"`), `parallel_group`, and `StageTrace.parallel_group`; verify `pnpm --filter @verqua/web typecheck` succeeds for these contracts.
- [x] 3.3 Build native Vue 3 + SVG `apps/web/src/components/rules/PipelineSwimlane.vue` (zero third-party graph/layout deps, Light/Dark `tokens.css` variables) supporting `edit`, `trace`, `diff`, and `readonly` modes, horizontal scroll safety, fixed-height port alignment, between-column `+` insert anchors, `+ 添加并行召回路` on recall columns, and quick reorder/remove actions; verify component tests cover all 4 modes, parallel fan-out/fan-in SVG connectors, and preserved `data-test` hooks.
- [x] 3.4 Add matching `zh-CN` and `en-US` i18n keys with identical placeholders for swimlane controls, `fusion` / `adapter_broad`, structured inspector labels/hints, tunable presets, semantic warnings, and auto-slug hints; verify locale parity tests pass with zero raw keys or hardcoded Chinese in updated components.

## 4. Integration Across 4 Rules Pages

- [x] 4.1 Upgrade `apps/web/src/pages/rules/RulesPipelineDetailPage.vue` to use `<PipelineSwimlane mode="edit">` plus the structured context-sensitive stage inspector (`rule_hook` hides `timeout_ms`/`max_candidates`/`tunables`/`config`; `fusion` strategy/`rrf_k`/branch weights; `rank`/`rerank` `top_n`/`feature_fields`; `ad_mix` prefilled `slots`/`max_ads`; `adapter_broad` `score_scale`; type-aware `tunables` with A/B presets; raw extra `config` inside collapsed `<AdvancedJsonDisclosure>`; remove unread `budget` UI inputs and dead `boundRulesets`/`saveBindings` code, sourcing hook previews from active `Main` ruleset); add auto-derived editable `slug` in `apps/web/src/pages/rules/RulesPipelinesPage.vue`; verify detail/create page tests pass.
- [x] 4.2 Integrate `<PipelineSwimlane mode="trace">` into `apps/web/src/pages/rules/RulesSandboxPage.vue` replacing the flat `stage_traces` card list while preserving `data-test="sandbox-pipeline-trace"` and `data-test="sandbox-stage-trace-<stageId>"` (displaying `status`, `duration_ms`, `input_count → output_count`, `warning_code`, and `parallel_group`); verify `rules-batch-sandbox.test.ts` and trace swimlane assertions pass.
- [x] 4.3 Integrate `<PipelineSwimlane mode="diff">` into the pipeline release review dialog in `apps/web/src/pages/rules/RulesReleasesPage.vue` highlighting added/modified/removed stages against the active baseline with raw JSON collapsed by default; verify `rules-release-policy.test.ts` and diff dialog assertions pass.
- [x] 4.4 Integrate compact `<PipelineSwimlane mode="readonly">` into the baseline card of `apps/web/src/pages/rules/RulesStrategyOverviewPage.vue` showing active default pipeline stages, per-hook `Main`/`Overlay` rule counts, and click-through drilldown; verify overview page tests pass.

## 5. End-to-End Integration Verification

- [x] 5.1 Run targeted package test suites and typechecks (`packages/runtime`, `apps/gateway`, `packages/rules`, `apps/api`, `apps/web` tests + `typecheck` + `build:pg` check that schema gate remains green) and confirm zero regressions across existing rules/pipeline/sandbox/release/overview/golden-vector tests.
- [x] 5.2 Run `openspec validate "pipeline-swimlane-orchestration"` and confirm all planning/spec constraints remain satisfied with zero third-party graph dependencies added to `package.json`.

## Workflow follow-up

- Archive the change after implementation and review requirements are satisfied.
- Sync delta specs to `openspec/specs/` and validate with `openspec validate --specs`.
