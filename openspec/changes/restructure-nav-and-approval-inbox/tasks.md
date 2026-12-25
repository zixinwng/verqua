# Tasks

## 1. Phase 1 — Navigation Skeleton, Evaluation Merge & Admin Grouping (`IA-01`, partial `IA-05`)

- [x] 1.1 Update `apps/web/src/navigation.ts` to replace `eval`/`experiments` with `evaluation` (`modules: ["eval", "experiments"]`, `resolveTopNavTo`), build module-gated 4-group `SIDEBAR_NAV.evaluation` (preserving single `experiments-center` item with aliases and `expGuardrails` badgeKey), convert `SIDEBAR_NAV.admin` to 3 groups totaling 10 items (removing `admin-approvals`), update `getLoopGuidance` for `evaluation`, and verify `resolveArea`/`isTopNavActive`/`buildSidebarSections` behavior in unit tests.
- [x] 1.2 Add `hideSidebar?: boolean` prop to `apps/web/src/ui-kit/AppShell.vue` (omitting `<aside>` and mobile drawer toggle when true), update `apps/web/src/layout/AppLayout.vue` icons/active-area handling/`expGuardrails` badge loading, and verify existing shell layout and `global-ux-standards.test.ts` remain green.
- [x] 1.3 Add bilingual navigation/group/label keys in `apps/web/src/locales/zh-CN.ts` and `apps/web/src/locales/en-US.ts` (`nav.top.evaluation`, `nav.sidebar.evaluation.*`, `nav.sidebar.admin.groups.*`, rules `版本与发布` / `Versions & Releases`), and verify `apps/web/src/i18n.test.ts` passes with zero CJK in `en-US`.
- [x] 1.4 Add localized dual-defense guidance copy and module-gated reciprocal cross-links between `apps/web/src/pages/eval/EvalGatesPage.vue` and `apps/web/src/pages/experiments/ExperimentsGuardrailsPage.vue`, and verify links appear when both modules are enabled and hide when the counterpart module is disabled.
- [x] 1.5 Add the lightweight `/inbox?category=release` guidance banner on `apps/web/src/pages/rules/RulesReleasesPage.vue` while keeping release history, `?ruleset_version=` deep links, and rollback intact; verify existing rules release tests pass.
- [x] 1.6 Update `apps/web/src/navigation.test.ts` and `apps/web/src/module-guard.test.ts` to assert 5 top-level entries (4 for non-admins), merged `evaluation` highlighting, unexpanded `流量实验中心` single entry, `eval`-only/`experiments`-only gating, `annotator` `/eval/tasks` landing, and 3-group 10-item `SIDEBAR_NAV.admin`; verify both test files pass.

## 2. Phase 2 — High-Signal Approval Inbox BFF (`IA-03`)

- [x] 2.1 Implement read-only `apps/api/src/approval-inbox.ts` (`registerApprovalInboxRoutes` mounted on `/api/inbox/{summary,items}` and `/v1/inbox/{summary,items}`) aggregating strictly `guardrail` (P0), `release` (P1, covering `Main`/`Overlay`/absorb/rollback & pipeline versions), `change_request` (P1, tenant `owner`/`admin` or `project_admin` only), and `autopilot` (P2), with `state=pending|handled` (7-day handled window), `scope=project|all`, `dual_review` `can_act`/`cannot_act_reason`, disabled-module skipping, isolated `degraded_categories`, zero DB schema changes, zero cross-package Drizzle imports, and zero write endpoints; wire into `apps/api/src/app.ts` and verify TypeScript compilation succeeds.
- [x] 2.2 Add `apps/api/test/approval-inbox.test.ts` covering all 4 categories, exclusion of `cases`/`eval` items, `P0 > P1 > P2` + recency sorting, `dual_review` self-submit `can_act: false`, role isolation (`owner`/`admin`/`editor`/`annotator` with zero `403`), disabled module skipping, `handled` 7-day history, and single-source failure degradation; verify `pnpm --filter @verqua/api test` passes.

## 3. Phase 2 — Global Bell Entry, Pinia Store & `/inbox` Workspace (`IA-02`, `IA-04`)

- [x] 3.1 Create `apps/web/src/locales/ux/inbox.zh-CN.ts` and `apps/web/src/locales/ux/inbox.en-US.ts` (`ux.inbox.*`) and register them in `zh-CN.ts`/`en-US.ts`; verify `apps/web/src/i18n.test.ts` passes with matching keys/placeholders and zero CJK in `en-US`.
- [x] 3.2 Add typed API wrapper `apps/web/src/api/ux/inbox.ts` and Pinia store `apps/web/src/stores/inbox.ts` (`useInboxStore`), then mount the Bell icon button (`data-test="topnav-inbox-trigger"`) and tiered numeric badge (`data-test="topnav-inbox-badge"`) in `apps/web/src/layout/AppLayout.vue` `#header-actions` with refresh hooks on auth/mount, project switch, entering `/inbox`, and after actions; verify active state on `/inbox`, danger/accent/hidden tiers, and silent zero for `annotator`.
- [x] 3.3 Extract shared readable change-request formatting helpers from `apps/web/src/pages/admin/AdminApprovalsPage.vue` into `apps/web/src/utils/changeRequestFormat.ts` and build the 4 in-place review panels under `apps/web/src/components/inbox/` (`InboxReleasePanel.vue`, `InboxChangeRequestPanel.vue`, `InboxAutopilotPanel.vue`, `InboxGuardrailPanel.vue`) reusing `SerpDiffPanel`, `AdvancedJsonDisclosure`, `StatusBadge`, and centered `ElDialog` (zero `ElDrawer`, zero nested `.sl-card`, zero primary-view raw JSON), delegating all mutations strictly to existing business APIs.
- [x] 3.4 Add authenticated `/inbox` route in `apps/web/src/router.ts` and build `apps/web/src/pages/InboxPage.vue` with full-width `hideSidebar` mode, responsive Master-Detail layout (`340px–380px` left rail), permission/module-filtered category tabs, `待处理`/`最近已处理` toggle, `P0 > P1 > P2` sorting, all-projects name label, `↑`/`↓` keyboard navigation, URL deep-link sync (`category`, `item_id`), auto-advance on completion with Bell badge refresh, and cleared empty state.
- [x] 3.5 Add `apps/web/src/approval-inbox.test.ts` covering Bell badge tiers, `/inbox` category/state filters, deep links, keyboard navigation, all 4 in-place review actions (approve/reject/apply/adopt/dismiss/acknowledge/centered-dialog pause) with badge decrement and auto-advance, `dual_review` lock, empty state, and non-admin silence; verify `approval-inbox.test.ts` passes.

## 4. Phase 2 — Legacy Entry Consolidation & Overview CTA Upgrade (`IA-05`)

- [x] 4.1 Update `apps/web/src/router.ts` so `/admin/approvals` redirects backward-compatibly to `/inbox?category=change_request` (without raising `403` for non-admins), and update `apps/web/src/pages/admin/AdminTelemetryPage.vue` post-submit links to `/inbox?category=change_request`; update `apps/web/src/admin-approvals.test.ts`, `apps/web/src/admin-approvals-readable.test.ts`, and `apps/web/src/telemetry-admin.test.ts` and verify all three pass.
- [x] 4.2 Update `apps/api/src/overview-command-center.ts` and `apps/web/src/utils/nextAction.ts` so `alerts`, `pending_approvals`, and `autopilot` CTA/inbox links route to `/inbox?category=guardrail|release|change_request|autopilot` (carrying `item_id` when applicable) while preserving all breakdown counts, role filtering, and P3 routes (`attributions` → Cases, `eval_arbitration` → Eval); update `apps/api/test/overview-command-center.test.ts`, `apps/web/src/overview-command-center.test.ts`, `apps/web/src/overview-pending-approvals.test.ts`, and `apps/web/src/utils/nextAction.test.ts` and verify they pass.

## 5. Final Integration Verification (`IA-06`)

- [x] 5.1 Run `pnpm --filter @verqua/api test`, `pnpm --filter @verqua/web typecheck && pnpm --filter @verqua/web test && pnpm --filter @verqua/web build`, and `pnpm test`, confirming `global-ux-standards.test.ts`, `i18n.test.ts`, and all updated suites pass with zero regressions and zero database schema modifications.
- [x] 5.2 Run `openspec validate --specs` and verify `git status` confirms no unintended edits to database schema/migration files or `packages/*` modules.

## Workflow follow-up

- Archive the change (`openspec-archive-change`) after implementation and verification pass, syncing delta specs to `openspec/specs/`.
- Verify the archived result with `openspec validate --specs`.
