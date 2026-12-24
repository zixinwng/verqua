# Tasks

## 1. Dual-Dialect Schema & Migrations (`packages/rules`)

- [x] 1.1 Update all 5 dual-dialect files (`packages/rules/src/db/schema.sqlite.ts`, `packages/rules/src/db/schema.pg.ts`, `packages/rules/drizzle/0001_init.sql`, `packages/rules/drizzle-pg/0001_init.sql`, `packages/rules/src/db/migrations.ts`) to add `rule_pipeline_ruleset_bindings` (with unique `(tenant_id, profile_id, ruleset_id)` and lookup indexes) and extend `rule_pipeline_versions` with approval/lifecycle audit columns (`approval_requested_by`, `approved_by`, `approval_comment`, `requested_at`, `decided_at`, `published_at`, `rolled_back_at`, `linked_experiment_id`), then run `pnpm build:pg` and confirm zero dialect/parity errors.
- [x] 1.2 Extend `packages/rules/src/db/schema.shared.ts` with `PIPELINE_VERSION_STATUSES` and `ALLOWED_PIPELINE_VERSION_TRANSITIONS` mirroring the unified lifecycle, and verify `pnpm --filter @verqua/rules typecheck` passes.

## 2. Runtime Multi-Ruleset Merge & Pipeline Version Delivery (`packages/runtime`, `apps/gateway`)

- [x] 2.1 Write failing unit tests in `packages/runtime` covering `ruleset_bindings` validation on `PipelineDefinition`, deterministic `mergeCompiledRulesets()` ordering (`priority DESC, binding_order ASC, rule_id ASC`) with `source_ruleset_version`, variant `ruleset_version` replacement/append, empty-binding backward compatibility, global blocklist bypass precedence, and `algorithm_params.pipeline.version` resolution against `experiment_versions`.
- [x] 2.2 Implement `ruleset_bindings` in `packages/runtime/src/pipeline/{types.ts,definition.ts}`, `mergeCompiledRulesets()` in `packages/runtime/src/rules.ts` (or dedicated helper), and `experiment_versions` caching/resolution in `packages/runtime/src/{clients/rulepilot.ts,runtime.ts,sandbox-engine.ts}`, plus verify `pnpm --filter @verqua/runtime test` and existing `contracts/vectors/*.json` tests pass unchanged.
- [x] 2.3 Verify `apps/gateway` cleanly propagates delivered `experiment_versions` and `ruleset_bindings` without breaking existing gateway config or tests (`pnpm --filter @verqua/gateway test`).

## 3. Rules Backend: M:N Bindings, Approval Lifecycle, Sandbox & Overview (`packages/rules`, `apps/api`)

- [x] 3.1 Write failing tests in `packages/rules` for pipeline↔ruleset M:N binding CRUD/reordering, cross-project rejection (`400 cross_project_operation_forbidden`), bidirectional `referencing_pipelines` lookup on rulesets, and immutable binding snapshots inside created pipeline versions.
- [x] 3.2 Implement M:N binding helpers and routes in `packages/rules/src/{pipelines.ts,rulesets.ts,routes.ts}` (including `GET/PUT /pipeline/profiles/:id/rulesets` and `referencing_pipelines` on ruleset list/detail), and verify the new binding tests pass.
- [x] 3.3 Write failing tests in `packages/rules` for the pipeline approval state machine (`draft -> pending_approval -> published_experiment -> active | superseded | rolled_back`), self-approval rejection (`409 dual_approval_required`), rollback restoring prior active version, domain events (`rules.pipeline.published`, `rules.pipeline.rolled_back`), `experiments.concluded` handling, `/delivery/pipelines/active` returning `active` + `experiment_versions`, and `GET /rules/eligible-options`.
- [x] 3.4 Implement the unified pipeline release/approval routes (`/pipeline/profiles/:id/releases`, `/pipeline/releases`, `/pipeline/versions/:version/{submit-approval,approve,reject,activate,rollback}`), replace/migrate direct publish behavior, wire `experiments.concluded` in `packages/rules/src/events.ts`, extend delivery and eligible-options endpoints, and verify all `packages/rules` release/delivery tests pass.
- [x] 3.5 Write failing tests and implement sandbox pipeline selection in `packages/rules/src/{sandbox.ts,routes.ts}` (`pipeline_profile_id`, `pipeline_mode`, `pipeline_version`, `ruleset_ids[]`, automatic bound-ruleset resolution, `applied_rulesets`, merged conflicts, `stage_traces`), and verify `pnpm --filter @verqua/rules test` passes.
- [x] 3.6 Update `apps/api/src/pipeline-overview.ts` and its test (`apps/api/test/pipeline-overview.test.ts`) to expose bound rulesets, `profile_id` / `ruleset_id` drilldown identifiers, and multi-ruleset Hook rule attribution, confirming the overview test passes.

## 4. Experiment Admission Guard & Demo Seed (`packages/experiments`, `apps/api`)

- [x] 4.1 Write failing tests in `packages/experiments` and `apps/api` verifying `POST /experiments` rejects `draft`, `pending_approval`, `rolled_back`, cross-project, and unknown `ruleset_version` (`422 ruleset_not_published`) or `algorithm_params.pipeline` (`422 pipeline_not_published`), while allowing `published_experiment`, `active`, and system preset `default`.
- [x] 4.2 Add optional `validateVariantBindings` callback to `ExperimentRoutesDeps` in `packages/experiments/src/routes.ts` and wire it against `rulesService` in `apps/api/src/app.ts`; verify `pnpm --filter @verqua/experiments test` and `apps/api` admission tests pass.
- [x] 4.3 Update `apps/api/src/seed.ts` idempotently to seed demo pipeline↔ruleset bindings and sample `active` + `pending_approval`/`published_experiment` pipeline versions, verifying repeated startup/seed runs stay idempotent and pass `apps/api` tests.

## 5. Frontend API Client, Types, Navigation, Router & Copy (`apps/web`)

- [x] 5.1 Update `apps/web/src/{api/types.ts,api/client.ts}` with M:N binding, pipeline release/approval, `eligible-options`, and sandbox pipeline preview DTOs/methods; verify `pnpm --filter @verqua/web typecheck` passes.
- [x] 5.2 Update `apps/web/src/{navigation.ts,router.ts,locales/zh-CN.ts}` so「干预与规则」defaults to `/rules/pipeline` with sidebar order `管线总览` → `规则集管理` → `沙箱测试` → `发布与审批` → `全局黑名单`, register `/rules/pipelines/:id` and `/rules/rulesets/:id` (`meta: { module: "rules" }`), add readable Chinese labels for all new statuses/actions, and update `apps/web/src/navigation.test.ts` to verify.

## 6. Frontend Pages & Universal Modal Standard (`apps/web`)

- [x] 6.1 Refactor `RulesPipelinePage.vue` into the slim「管线总览」entry with global guardrail status strip (default pipeline, active rulesets, global blocklist link), clickable traffic-flow drilldown (pipeline/stage/ruleset/rule), pipeline directory table (including system preset `default` + create-override trigger), and centered `ElDialog` for creating pipelines (redirecting to `/rules/pipelines/:id`). Remove inline editing/topology/hook manual blocks and verify updated overview tests in `pipeline-visibility.test.ts`.
- [x] 6.2 Create `RulesPipelineDetailPage.vue` (`/rules/pipelines/:id`) with three tabs (`基本信息与阶段编排`, `关联规则集与 Hook 命中`, `版本与发布记录`), header actions (`去沙箱测试` deep-linking to `/rules/sandbox?pipeline_profile_id=...`, `创建版本` modal), and verify stage editing, M:N binding ordering, and version creation via component tests.
- [x] 6.3 Refactor `RulesRulesetsPage.vue` into a clean ruleset list (showing bound pipeline counts + `ElDialog` create modal linking to detail) and create `RulesRulesetDetailPage.vue` (`/rules/rulesets/:id`) replacing nested drawers, featuring Hook filter tabs, rules table, diagnostics dialog, referencing pipelines list, and centered `ElDialog` modals for adding rules and creating releases; update `cases-rules-flow.test.ts` and verify.
- [x] 6.4 Refactor `RulesSandboxPage.vue` into the pipeline-centric replay workbench (pipeline selector with `draft | active | version`, bound/overridden ruleset selector or ad-hoc JSON, query + env, DiffPanel, `applied_rulesets`, merged conflicts, `stage_traces`), moving AI rule suggestion into a secondary tab/dialog that preserves `?cluster_id=` prefill and 390px single-column responsive layout; verify sandbox tests pass.
- [x] 6.5 Refactor `RulesReleasesPage.vue` into the unified「发布与审批」center with `管线发布` and `规则集发布` tabs, pending counts, status-contextual action buttons, and centered `ElDialog` modals for submit approval, request gate, approve, reject, and rollback; verify `RulesBlocklistPage.vue` modal form and global-override notice remain clear, and run `cases-rules-flow.test.ts`.
- [x] 6.6 Update `ExperimentsNewPage.vue` to fetch `GET /rules/eligible-options` and replace free-text `ruleset_version` and `pipeline.profile`/`pipeline.version` inputs with approved-only dropdown selectors (plus system preset `default`); update `experiments-flow.test.ts` and verify.

## 7. Full Integration Verification & Documentation Sync

- [x] 7.1 Run repository verification gates: `pnpm build:pg`, `pnpm typecheck`, `pnpm test`, `pnpm --filter @verqua/web build`, and `pnpm test:e2e:fullstack` (confirming demo-search + api + gateway end-to-end loop passes with zero regressions).
- [x] 7.2 Sync `openspec/specs/verqua-architecture.md` and `AGENTS.md` to document `rule_pipeline_ruleset_bindings`, unified pipeline approval lifecycle, `experiment_versions` delivery, admission guard, sandbox pipeline preview, and updated「干预与规则」console routes/IA.

## Workflow follow-up

- Archive the change (`openspec archive refactor-rules-pipeline-governance`) after implementation and verification complete and merge requirements into `openspec/specs/`.
