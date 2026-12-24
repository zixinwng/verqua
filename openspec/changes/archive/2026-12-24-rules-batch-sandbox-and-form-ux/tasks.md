# Tasks

## 1. Batch Sandbox Preview Backend and Runtime Provenance

- [x] 1.1 Write failing tests for runtime applied-rule exposure and structured diff classification (`packages/runtime` focused test if present, new `packages/rules/test/sandbox-batch.test.ts` cases for item movement, outcome rules, conflict relevance, summary totals); expose sorted `applied_rule_ids` from `executeRuleset` in `packages/runtime/src/sandbox-engine.ts`, add pure `packages/rules/src/sandbox-diff.ts`, and verify focused runtime/rules tests pass.
- [x] 1.2 Write failing route/service tests for `POST /sandbox/batch-preview` with a stub `sandboxBatchResolver` (cluster and query-set sources, limit/top_k, source errors, cross-project rejection, consistency with single preview, response shape); extract the existing preview config resolution from `packages/rules/src/routes.ts` into a shared helper, add the batch endpoint + resolver dep + response assembly, and re-run `packages/rules/test/sandbox-batch.test.ts` plus existing `compiler-sandbox`, `sandbox-connector`, `ux-overhaul-apis` tests.
- [x] 1.3 Add additive provenance tests for single `POST /sandbox/preview` (`applied_rule_ids`, `applied_rules` with rule id/type/match and ruleset slug/version) and ensure existing fields remain unchanged; implement provenance map in the shared preview resolution and `packages/rules/src/sandbox.ts`, then verify rules sandbox tests pass.
- [x] 1.4 Export `loadQuerySetQueries(db, tenantId, querySetId, limit?)` from `packages/platform/src/query-sets.ts`, wire `sandboxBatchResolver` in `apps/api/src/app.ts` using `casesService.getCluster` representative queries + platform loader, add an apps/api integration test covering real cluster/query-set batch preview and project isolation, and verify `@verqua/platform`, `@verqua/api` tests and typecheck pass.
- [x] 1.5 Update `AGENTS.md` and `openspec/specs/verqua-architecture.md` sections describing sandbox preview with the batch endpoint, resolver boundary and provenance fields; verify `openspec validate rules-batch-sandbox-and-form-ux --strict` accepts the updated planning artifacts (main spec doc edits can follow archive sync).

## 2. Sandbox-to-Release Gate Handoff

- [x] 2.1 Write failing tests for `POST /sandbox/release` covering draft creation + gate event (`projectId`, `source_ref`, `ruleset_version`), query precedence (explicit > cluster > query set > rule patterns), returned context snapshot, audit entry, and response fields; implement `packages/rules/src/sandbox-release.ts`, extend `createReleaseDraft` with `previewSnapshot`, mount the route, and verify the new rules tests pass.
- [x] 2.2 Add failing tests for error/no-side-effect cases (empty ruleset, blocking conflict, cross-project ruleset/source, missing gate queries, missing resolver) and idempotent reuse of identical `draft`/`pending_gate` releases (no duplicate version or gate event); implement validation order, rule-content comparison reuse and audit/events; verify all rules release/event tests pass.
- [x] 2.3 Add platform/query-set resolver tests needed by handoff (query-set query loading order/limit) and apps/api wiring coverage where applicable; verify focused tests pass.
- [x] 2.4 Update `AGENTS.md` with the sandbox handoff endpoint, context snapshot/audit behavior and response; run `openspec validate rules-batch-sandbox-and-form-ux --strict`.

## 3. Project Approval Policy Storage, API and Enforcement

- [x] 3.1 Write failing platform tests for default `approval_policy: { mode: "dual_review" }`, admin update via `PATCH /projects/:id` with `project.approval_policy_updated` audit (before/after), invalid mode `400 invalid_request`, non-admin `403`, and per-project isolation; add `approval_policy_json` to all five schema/migration locations plus `ProjectRow`/`Project`/`PROJECT_COLUMNS`/serializers/project SELECT+INSERT lists, export normalize/read helpers, and verify `packages/platform/test` passes and `pnpm build:pg` passes.
- [x] 3.2 Write failing rules tests for policy enforcement: default `dual_review` still returns `409 dual_approval_required` for self-approval on ruleset releases and pipeline versions; `self_review` allows requester approval on both with published event + audit; token/non-user actor returns `403 human_approval_required` even under `self_review`; `gate_auto_admit` auto-publishes pass + zero conflicts with event (`projectId`, auto-admitted metadata) + audit + `auto_admitted` serialization, does not auto-publish with conflicts/fail/inconclusive, and keeps pipeline versions requiring approval. Implement `getProjectApprovalPolicy` use in `releases.ts`/`pipelines.ts`, route actor-type checks, shared publish helper for auto-admission, and verify new tests plus existing `releases-delivery`/`pipeline-governance`/`wave6d-flows` tests pass.
- [x] 3.3 Update `AGENTS.md` and `openspec/specs/verqua-architecture.md` for `projects.approval_policy_json`, policy modes, human-only approval, gate auto-admission and audit; run `pnpm build:pg` and `openspec validate rules-batch-sandbox-and-form-ux --strict`.

## 4. Ruleset Rule Editor De-JSON-ification

- [x] 4.1 Add failing unit tests in `apps/web/src/utils/ruleForm.test.ts` for condition row serialize/deserialize (merge/trim/validation), pin row serialize/deserialize/validation, ISO date-time normalization and time-range validation; implement `apps/web/src/utils/ruleForm.ts` and verify `pnpm --filter @verqua/web test` focused tests pass.
- [x] 4.2 Write failing web tests for the rule dialog structured controls and legacy fallback (`p2-governance.test.ts` conditions flow, `cases-rules-flow.test.ts` payload flow, new structured field tests for conditions/date pickers/pins/searchable cluster selector/hydration); update `RulesRulesetDetailPage.vue` with structured condition rows, `ElDatePicker`, pin rows, searchable `ElSelect` cluster loader and collapsed advanced fallback with dirty flags, add matching `zh-CN` and `en-US` keys for every new label, and verify existing + new web tests, `pnpm --filter @verqua/web typecheck` and build pass.
- [x] 4.3 Update `AGENTS.md` (`规则集与管线关系`/Web console bullet) and architecture docs as needed to describe the structured rule form and legacy fallback; verify terminology guard test passes with no hardcoded Chinese in pages.

## 5. Sandbox Web UI: Batch Replay, Structured Diff and Handoff CTA

- [x] 5.1 Add failing ui-kit tests for `SerpDiffPanel` rendering movement badges, rank/score deltas, rule provenance and `.diff-panel` root; implement `apps/web/src/ui-kit/SerpDiffPanel.vue`, export it from `ui-kit/index.ts`, keep `DiffPanel.vue` backwards compatible, and verify `ui-kit.test.ts` passes.
- [x] 5.2 Add failing client tests for `rulesApi.batchPreviewSandbox` and `rulesApi.sandboxRelease` endpoints/bodies + response types in `apps/web/src/api/{types,client}.ts`; implement calls/types and verify `client.test.ts` + typecheck pass.
- [x] 5.3 Add failing web tests for `/rules/sandbox` batch mode (cluster/query-set source, `?cluster_id=`/`?query_set_id=` prefill, summary bar/filter, expandable structured diff cards) and single replay structured diff preserving existing selectors/`.diff-panel`; implement replay mode controls, batch workspace + summary/filter/cards, single structured result, i18n keys, and verify new tests plus existing `cases-rules-flow`, `cases-rules-ux-overhaul`, `pages`, `pipeline-visibility`, `project-switcher`, `p2-governance` tests pass.
- [x] 5.4 Add failing web tests for the one-click handoff CTA states (visible after adopt+replay, disabled on no replay/blocking conflicts, payload carries project/ruleset/cluster/query-set/pipeline context, success link to `/rules/releases?ruleset_version=`, error display) and release-center query focus; implement CTA/result state and `RulesReleasesPage.vue` query focus behavior; verify web tests/typecheck/build pass.
- [x] 5.5 Update `AGENTS.md` sandbox/console bullet with batch modes, structured SERP diff, handoff CTA and deep links; verify no raw JSON remains in primary sandbox result path and terminology/i18n tests pass.

## 6. Release Center and Admin Project Policy UI

- [x] 6.1 Add failing web tests for `AdminProjectsPage.vue` approval-policy create default, edit hydration, payload submission, table column and failure state; update `api/types.ts`/`client.ts`/`stores/project.ts` as needed, add the policy control/column and `admin.projects` locale keys, and verify focused tests + typecheck pass.
- [x] 6.2 Add failing web tests for `RulesReleasesPage.vue`: default project keeps self-approve disabled with existing hint/selectors; `self_review` enables requester approval for ruleset and pipeline rows/detail dialogs; `gate_auto_admit` shows policy description and auto-admitted badge; `human_approval_required` error is localized; policy follows active project. Implement policy-aware disable/title logic, header badge and auto-admitted badge with locale keys, and verify existing release tests (`cases-rules-flow`, `cases-rules-ux-overhaul`, `overview-pending-approvals`) + new tests pass.
- [x] 6.3 Update `AGENTS.md` admin project/release center bullets; verify `pnpm --filter @verqua/web test`, `pnpm --filter @verqua/web typecheck` and `pnpm --filter @verqua/web build` pass.

## 7. Cross-Stack Verification and Consistency

- [x] 7.1 Add/adjust any cross-package tests needed for `apps/api` full-stack integration (batch preview resolver wiring + sandbox release route + policy approval flow); run `pnpm --filter @verqua/api test` and `pnpm test:e2e:fullstack` and confirm pass.
- [x] 7.2 Run full gates: `pnpm build:pg`, `pnpm --filter @verqua/platform test`, `pnpm --filter @verqua/runtime test`, `pnpm --filter @verqua/rules test`, `pnpm --filter @verqua/api test`, `pnpm --filter @verqua/web test`, `pnpm typecheck`, `pnpm build`, `pnpm --filter @verqua/web build`; fix regressions and record real outputs.
- [x] 7.3 Verify docs/spec consistency: `AGENTS.md` and `openspec/specs/verqua-architecture.md` match implemented endpoints/schema/UI, terminology/i18n guard passes, and run `openspec validate rules-batch-sandbox-and-form-ux --strict` + `openspec status --change rules-batch-sandbox-and-form-ux --json`.

## Workflow follow-up

- Present plan for review; implementation starts only on explicit apply request using TDD in this worktree branch.
- Archive the change after implementation, review and spec sync requirements are satisfied; sync main specs at archive time.
