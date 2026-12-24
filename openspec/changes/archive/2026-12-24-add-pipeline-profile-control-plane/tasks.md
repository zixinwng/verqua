# Tasks

## 1. Dual-Dialect Schema

- [x] 1.1 Add `rule_pipeline_profiles` and `rule_pipeline_versions` to `packages/rules/src/db/{schema.sqlite.ts,schema.pg.ts,migrations.ts}` and both `drizzle*/0001_init.sql`; run `pnpm build:pg` and verify parity/uniqueness gates pass.
- [x] 1.2 Add migration/schema tests or extend existing rules migration tests to assert new tables/columns exist in SQLite; verify `pnpm --filter @verqua/rules test test/migrations.test.ts`.

## 2. Rules Pipeline Profile Service and Routes

- [x] 2.1 Implement `packages/rules/src/pipelines.ts` CRUD/draft/publish/versions/activate/delete/delivery with runtime validation and project isolation; add unit tests in `packages/rules/test/pipeline-profiles.test.ts` covering validation, draft isolation, publish, rollback, delete, project scoping, delivery ETag/304.
- [x] 2.2 Add authenticated routes in `packages/rules/src/routes.ts` and exports in `index.ts` for `/pipeline/profiles*` and `/delivery/pipelines/active`; verify route tests in `packages/rules/test/pipeline-profiles.test.ts` and existing rules tests pass.

## 3. Runtime and Gateway Delivery

- [x] 3.1 Extend `RulePilotClient` (`packages/runtime/src/clients/rulepilot.ts`) with pipeline delivery fetch/cache/ETag/fail-open and add `PipelineDefinition` types; update `runtime.ts` to merge delivered profiles over static profiles before resolution; update `createMockRulePilot` and add runtime tests in `packages/runtime/test/rulepilot.test.ts` and `pipeline-delivery.test.ts`.
- [x] 3.2 Add `rulepilot.projectId` gateway config validation and bootstrap default from project config, and add gateway delivery override/fail-open tests in `apps/gateway/test/pipeline.test.ts`/`config.test.ts`; verify runtime/gateway tests.

## 4. Console Editor and Ruleset Relationship

- [x] 4.1 Add web API types/client methods for pipeline profiles/versions and update mocks; verify `pnpm --filter @verqua/web typecheck`.
- [x] 4.2 Upgrade `RulesPipelinePage.vue` to list/create/edit drafts (stage add/remove/reorder, fields, tunables), publish, delete, version history and activate/rollback; add tests in `apps/web/src/pipeline-visibility.test.ts` and verify `pnpm --filter @verqua/web test`.
- [x] 4.3 Show active ruleset matched rules per hook on the pipeline page and add ruleset-detail link/hint to `/rules/pipeline`; update locale keys and test relationship assertions.
- [x] 4.4 Run `pnpm --filter @verqua/web test`, `pnpm --filter @verqua/web typecheck`, `pnpm --filter @verqua/web build`.

## 5. Docs and Full Gates

- [x] 5.1 Update `openspec/specs/verqua-architecture.md` and `AGENTS.md` with pipeline profile tables/routes/delivery/UI; verify `openspec validate add-pipeline-profile-control-plane --strict`.
- [x] 5.2 Run full gates: `pnpm build:pg`, `pnpm test`, `pnpm typecheck`, `pnpm build`, `pnpm test:e2e:fullstack`; verify no unexpected failures and restart local API/web demo to confirm the editor page loads.

## 6. Traffic-to-Pipeline Overview & Flow Visualization

- [x] 6.1 Implement `apps/api/src/pipeline-overview.ts` composing rules + experiments + runtime resolution and inject provider into `createRulesRoutes`; add `apps/api/test/pipeline-overview.test.ts` covering experiment branches, default residual, custom profile resolution, hook rule penetration, skipped hooks and unknown-profile fallback; verify `pnpm --filter @verqua/api test`.
- [x] 6.2 Expose `GET /rules/pipeline/overview` auth/module-guarded route and web API types/client; add route tests in rules/api and verify 401 unauthenticated behavior.
- [x] 6.3 Render flow board in `RulesPipelinePage.vue` (distribution bar, branch source cards, arrows, pipeline stage chains with hook rules/skipped warnings, status strip) with scoped styles and locale keys; add web test in `pipeline-visibility.test.ts` covering branches, 30/70 bar, hook rules and skipped hook.
- [x] 6.4 Update `openspec/specs/verqua-architecture.md` / `AGENTS.md` for overview read model, flow UI and preset/custom/override/draft status semantics; verify `openspec validate add-pipeline-profile-control-plane --strict`.

## Workflow follow-up

- After review, archive `add-pipeline-profile-control-plane` and sync specs.
