# Proposal: Rules Batch Sandbox, One-Click Handoff, Form UX and Approval Policy (`rules-batch-sandbox-and-form-ux`)

## Why

The「干预与规则」console still forces a fragile five-page round-trip from an AI rule suggestion to an online experiment: sandbox replay only accepts one query and renders a plain-text diff, the rule editor asks operators to hand-write JSON conditions, ISO timestamps, raw cluster IDs and `item_id:position` pin text, and every ruleset/pipeline release is locked behind unconditional dual approval even for single-person or test projects. This change closes those gaps without weakening the production default (`dual_review`) or human-only approval guarantees.

## What Changes

- Add `POST /v1/rules/sandbox/batch-preview` (`/api/rules/...`) that accepts `cluster_id` or `query_set_id` plus the existing preview selection fields (pipeline profile/version/mode, ruleset override(s), env, top_k), replays up to Top N representative queries through the same runtime kernel, and returns per-query structured SERP diffs (rank movement up/down, new, blocked, dropped, score delta, matched rule provenance) plus aggregate improved/unchanged/regressed/conflict counts and coverage/side-effect stats.
- Extend sandbox preview results with applied rule provenance (`applied_rule_ids` / `applied_rules` with rule id/type/match/ruleset version) without breaking the existing single-query preview contract.
- Add `POST /v1/rules/sandbox/release` one-click handoff: snapshot the adopted ruleset into an immutable release draft (reusing an identical `draft`/`pending_gate` release when safe), assemble offline gate queries from the carried cluster/query set/explicit queries/rule patterns, and request the offline gate with project/ruleset/pipeline/cluster/query-set context recorded in the release `preview_snapshot` and audited.
- Add project-level `approval_policy.mode` (`dual_review` default, `self_review`, `gate_auto_admit`) persisted on `projects.approval_policy_json` and editable through the existing project PATCH API by tenant admins with dedicated audit entries. Enforce it in ruleset release and pipeline version approval: keep `409 dual_approval_required` under `dual_review`, allow requester self-approval only under `self_review`, auto-publish a gate-passed zero-conflict ruleset release under `gate_auto_admit`, and always reject non-user actors (`403 human_approval_required`) for approvals.
- Rebuild `RulesSandboxPage.vue` replay workspace with single/batch modes, batch summary bar with outcome filters, expandable per-query structured SERP diff cards, deep-link prefill for `cluster_id` and `query_set_id`, and the one-click release/gate CTA after adopting AI rules and replaying.
- Add a structured `SerpDiffPanel` UI-kit component for single and batch replay (preserving existing `DiffPanel` for other pages and existing sandbox selectors/tests).
- De-JSON-ify `RulesRulesetDetailPage.vue` rule create/edit dialog: structured condition rows, `ElDatePicker` date-time pickers with ISO serialization, structured pin item/position rows, and a searchable cluster selector; legacy raw JSON/text controls move into a collapsed advanced fallback.
- Update `/rules/releases` to display/read the active project's approval policy, enable self-approval only under `self_review`, show auto-admitted state, and focus a release from `?ruleset_version=`.
- Update `/admin/projects` with approval-policy controls and a table column, including API types/client and localized copy.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `rules-pipeline-governance`: batch sandbox preview + structured diff classification/rule provenance, sandbox-to-release gate handoff, and policy-aware human-only release/pipeline approval lifecycle with gate auto-admission.
- `system-projects`: project-level `approval_policy` storage, serialization, validation, admin-only update API and audit trail.
- `web-console/rules-ia`: batch replay workspace and structured SERP diff, one-click sandbox release CTA, de-JSON-ified rule editor, policy-aware release center.
- `web-console/admin-forms-and-onboarding`: approval-policy controls in the admin Search Project form.

## Impact

- `packages/platform`: `projects.approval_policy_json` schema/migration sync across SQLite + PostgreSQL + Drizzle init SQL + inline migrations, project serialization/types, PATCH validation/audit, approval-policy read helper, query-set query loader export; tests and `pnpm build:pg`.
- `packages/runtime`: expose applied rule IDs from `executeRuleset` (`packages/runtime/src/sandbox-engine.ts`).
- `packages/rules`: refactor shared preview selection resolution, new batch preview/diff/release-handoff modules and routes, policy enforcement in `releases.ts`/`pipelines.ts`, audit/events, tests; `RulesRouteDeps` gains injected sandbox query source resolver (no cross-business-module imports).
- `apps/api`: wire the sandbox query source resolver from `CasesService` + platform query-set loader into `createRulesRoutes`; integration tests.
- `apps/web`: API types/client, `SerpDiffPanel.vue`, `RulesSandboxPage.vue`, `RulesRulesetDetailPage.vue`, `RulesReleasesPage.vue`, `AdminProjectsPage.vue`, `utils/ruleForm.ts`, bilingual locale keys (`zh-CN.ts` and `en-US.ts`), and web tests.
- Docs/specs: `AGENTS.md` and `openspec/specs/verqua-architecture.md`; do not archive the change in this phase.
