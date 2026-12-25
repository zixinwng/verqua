# Proposal: Five-Module Top Navigation and Global Approval Inbox (`restructure-nav-and-approval-inbox`)

## Why

On baseline `main` (`dbbc912`), three information-architecture pain points impede day-to-day search quality governance:

1. **Top navigation has 6 business entries and leaves `流量实验` as a 1-item sidebar island.** Because `R2-05` consolidated experiment listing, guardrails/conclusions, and layer management into in-page tabs inside `ExperimentsCenterTabs.vue`, selecting `流量实验` leaves a single lonely link on the left rail. Semantically, offline evaluation and online experiments are both search-quality evaluation, share query-set assets, and form a dual release-defense pair (pre-release offline gates + in-flight online guardrails).
2. **Production-impacting approvals and urgent escalations are scattered across four unrelated pages.** Operators must bounce between `/overview/autopilot`, `/rules/releases`, `/admin/approvals`, and `/experiments/guardrails`. Overview only acts as a signpost that kicks users into module pages with different review layouts instead of letting them clear high-signal decisions in one place.
3. **System Settings (`SIDEBAR_NAV.admin`) is an ungrouped 11-item flat list.** It mixes organization/permissions, infrastructure integrations, audit logs, and `审批队列` (which belongs in the global approval inbox).

## What Changes

- **IA-01 — Five-module top navigation and merged `效果评估` (`Evaluation`) area**:
  - Consolidate `TOP_NAV` from 6 business entries to **5** (**4** for non-admins): `总览` / `效果评估` / `问题治理` / `干预与规则` / `系统设置` (admin-only).
  - Merge `eval` and `experiments` into a single `evaluation` area while keeping backend `enabled_modules` (`eval`, `experiments`), `requireModule`, and `DomainEventBus` completely independent.
  - Display `效果评估` whenever either `eval` or `experiments` is enabled; land on `/eval/rounds` when `eval` is enabled, or `/experiments/list` when only `experiments` is enabled; preserve `annotator` login landing on `/eval/tasks`.
  - Structure `SIDEBAR_NAV.evaluation` into 4 module-gated groups:
    1. **离线评估** (`eval`): `评测轮次`, `标注台`, `仲裁台` (with existing `requiresArbitration` guard and badges).
    2. **在线实验** (`experiments`): single `流量实验中心` entry preserving `ExperimentsCenterTabs.vue` 3 in-page tabs unexpanded (aliases `/experiments/guardrails`, `/experiments/layers`, `/experiments/new`) with an open guardrail alert badge (`expGuardrails`).
    3. **回归门禁** (`eval`): `回归门禁`, plus dual-defense guidance copy and module-gated cross-links between `EvalGatesPage.vue` and `ExperimentsGuardrailsPage.vue`.
    4. **基础配置** (`eval`, default collapsed): `查询集`, `标准题库与校准`, `评测设置`.
- **IA-02 — Global top-bar Bell entry and badge**:
  - Add an independent Bell icon button (`data-test="topnav-inbox-trigger"`) with a compact numeric badge (`data-test="topnav-inbox-badge"`) in `AppLayout.vue` `#header-actions` (visually separate from the 5 business text tabs).
  - Tiered badge semantics: hidden at `total_pending === 0`; `danger` red when `urgent_count > 0` (P0 guardrail alerts); `accent` / high-contrast monochrome for P1/P2 only; active visual state when on `/inbox`.
  - Backed by a lightweight Pinia store `useInboxStore` (`apps/web/src/stores/inbox.ts`) refreshing on login/mount, project switch, entering `/inbox`, and after any approval/dismiss/pause action.
  - Clicking the Bell navigates directly to the standalone `/inbox` workspace (**never `ElDrawer`**). Roles with no approval permission (`annotator`, etc.) receive silent zero counts with zero `403` errors.
- **IA-03 — Zero-schema read-only approval inbox BFF (`apps/api/src/approval-inbox.ts`)**:
  - Mount `GET /inbox/summary` and `GET /inbox/items` on both `/api` and `/v1` prefixes with zero database schema/migration changes and zero cross-package Drizzle imports.
  - Strictly aggregate **4 high-signal production-impacting categories**:
    - `guardrail` (**P0**): open `exp_alerts` (when `experiments` enabled).
    - `release` (**P1**): `pending_approval` `rule_releases` (covering `Main`, `Overlay`, absorb merges, and rollbacks) and `rule_pipeline_versions` (when `rules` enabled).
    - `change_request` (**P1**): pending `change_requests` visible only to tenant `owner`/`admin` or matching `project_admin`; silently skipped without `403` otherwise.
    - `autopilot` (**P2**): `rule_autopilot_runs` awaiting human decision (`awaiting_adoption`, `model_track_recommended`, `gate_passed`) and pending AI rule suggestions (when `rules` enabled).
  - Explicitly exclude routine `cases` attribution/merge/verification queues and `eval` annotation/arbitration tasks from the inbox and bell badge.
  - **Zero-fork write delegation**: expose no second set of approve/reject/pause endpoints; all actions invoke existing module APIs directly, preserving `dual_review`, `self_review`, `gate_auto_admit`, human-only session checks, audit logs, domain events, and webhooks.
  - Isolate single-category failures via `degraded_categories`.
- **IA-04 — Immersive Master-Detail `/inbox` workspace**:
  - Add authenticated `/inbox` route (`apps/web/src/pages/InboxPage.vue`) rendered full-width with business sidebar hidden (`AppShell.vue` `hideSidebar`).
  - Left scrollable rail (`340px–380px` desktop, responsive single-pane toggle on narrow screens): permission/module-filtered category tabs (`全部`, `护栏告警`, `发布审批`, `生产变更`, `AI 策略拍板`), `待处理` / `最近已处理` (7-day) state toggle, `P0 > P1 > P2` then recency sorting, project name label in all-projects mode, keyboard `↑`/`↓` navigation, and URL deep links (`/inbox?category=<cat>&item_id=<id>`).
  - Right review pane with 4 in-place panels (reusing `SerpDiffPanel`, `AdvancedJsonDisclosure`, `StatusBadge`, and centered `ElDialog` — no `ElDrawer`, no nested `.sl-card`, no primary-view raw JSON):
    - Release review (Main/Overlay/absorb/rollback/pipeline Diff, conflict/gate info, policy notice, `dual_review` self-submit guard).
    - Production change request review (structured kind/resource/before→after summary, collapsed debug JSON, approve+apply/approve/reject).
    - AI Autopilot decision review (cluster context, readable rule summary, `SerpDiffPanel`, 1 primary CTA + 1 secondary reject/dismiss).
    - P0 guardrail alert review (metric breach detail, acknowledge, centered `ElDialog` one-click pause with required reason).
  - Continuous clearout: each completed action shows a toast, refreshes `useInboxStore` badge, removes the item from pending list, auto-selects the next item, and renders a clean empty state when zero remain.
- **IA-05 — Consolidate scattered legacy entry points and group System Settings**:
  - Remove `审批队列` from `SIDEBAR_NAV.admin` and organize the remaining 10 items into 3 groups: `组织与权限` (3 items), `接入与基础设施` (6 items), `审计与治理` (1 item).
  - **BREAKING (navigation target, redirect preserved)**: redirect `/admin/approvals` → `/inbox?category=change_request` for backward compatibility; update `AdminTelemetryPage.vue` post-submit links to `/inbox?category=change_request`.
  - Rename `SIDEBAR_NAV.rules` 4th item from `发布与审批` to `版本与发布` (`Versions & Releases`) and add a lightweight guidance banner to `/inbox?category=release` on `RulesReleasesPage.vue` while keeping all release history and rollback capabilities.
  - Upgrade Overview (`apps/api/src/overview-command-center.ts`, `apps/web/src/utils/nextAction.ts`) so `alerts`, `pending_approvals`, and `autopilot` CTAs route to `/inbox?category=guardrail|release|change_request|autopilot` (carrying `item_id` when applicable), while keeping P3 (`attributions`, `eval_arbitration`) on Cases/Eval.
  - Keep `AutopilotPage.vue` for global scan, automation level settings, run logs, and pending decisions backed by the same endpoints.
- **IA-06 — Bilingual copy, test updates, and UX guard compliance**:
  - Add `apps/web/src/locales/ux/inbox.{zh-CN,en-US}.ts` (`ux.inbox.*`) and update nav/admin/rules keys in `zh-CN.ts` / `en-US.ts` (matching keys/placeholders, zero CJK in `en-US`).
  - Update impacted tests (`navigation.test.ts`, `module-guard.test.ts`, `overview-command-center.test.ts`, `overview-pending-approvals.test.ts`, `admin-approvals.test.ts`, `admin-approvals-readable.test.ts`, `telemetry-admin.test.ts`, `utils/nextAction.test.ts`) and add `apps/api/test/approval-inbox.test.ts` + `apps/web/src/approval-inbox.test.ts`. Keep `global-ux-standards.test.ts` and `i18n.test.ts` green.

## Capabilities

### New Capabilities
- `approval-inbox`: High-signal cross-module approval and alert aggregation BFF, top-bar Bell entry with severity-tiered badge, Pinia state sync, immersive Master-Detail `/inbox` workspace with 4 in-place review panels, and zero-fork write delegation.
- `web-console/navigation-ia`: Five-module top navigation consolidating offline eval and online experiments under `效果评估` (`Evaluation`), module-gated grouped evaluation sidebar preserving in-page experiment tabs, dual-defense cross-links, and 3-group System Settings sidebar with legacy redirect compatibility.

### Modified Capabilities
- `overview-command-center`: Upgrade `alerts`, `pending_approvals`, and `autopilot` Action Inbox links and `recommendNextAction` target routes to `/inbox?category=...` while keeping P3 items on Cases/Eval and preserving existing breakdowns and role filtering.
- `web-console/closed-loop-guidance`: Adapt closed-loop sidebar guidance to the merged `evaluation` area and update P0/P1/P2 hero and action-queue routes to `/inbox?category=...`.
- `web-console/rules-ia`: Rename the rules release sidebar item from `发布与审批` to `版本与发布` and add a lightweight `/inbox?category=release` guidance banner on `RulesReleasesPage.vue` while keeping all release history and rollback behavior.
- `web-console/admin-forms-and-onboarding`: Present structured change-request readable summaries and collapsed debug JSON in the `/inbox?category=change_request` panel, and update Overview pending-approval links to `/inbox?category=release` and (admin-only) `/inbox?category=change_request`.
- `production-change-approval`: Redirect legacy `/admin/approvals` to `/inbox?category=change_request` where admins and project admins review and approve/reject/apply change requests in place via existing APIs while non-admins remain excluded without `403` errors.

## Impact

- **API host (`apps/api`)**: new `src/approval-inbox.ts` and `test/approval-inbox.test.ts`; updates to `src/app.ts` and `src/overview-command-center.ts` (and its test).
- **Web console (`apps/web`)**:
  - Navigation & shell: `src/navigation.ts`, `src/router.ts`, `src/layout/AppLayout.vue`, `src/ui-kit/AppShell.vue`.
  - State & API: new `src/api/ux/inbox.ts`, new `src/stores/inbox.ts`, new `src/utils/changeRequestFormat.ts`, update `src/utils/nextAction.ts`.
  - Pages & components: new `src/pages/InboxPage.vue`, new `src/components/inbox/{InboxReleasePanel,InboxChangeRequestPanel,InboxAutopilotPanel,InboxGuardrailPanel}.vue`; updates to `src/pages/eval/EvalGatesPage.vue`, `src/pages/experiments/ExperimentsGuardrailsPage.vue`, `src/pages/rules/RulesReleasesPage.vue`, `src/pages/admin/AdminTelemetryPage.vue`, `src/pages/admin/AdminApprovalsPage.vue` (re-export/shared logic or kept compatible).
  - Locales: new `src/locales/ux/inbox.{zh-CN,en-US}.ts`; updates to `src/locales/zh-CN.ts` and `src/locales/en-US.ts`.
  - Tests: new `src/approval-inbox.test.ts`; updates to `navigation.test.ts`, `module-guard.test.ts`, `overview-command-center.test.ts`, `overview-pending-approvals.test.ts`, `admin-approvals.test.ts`, `admin-approvals-readable.test.ts`, `telemetry-admin.test.ts`, `utils/nextAction.test.ts`, while keeping `i18n.test.ts` and `global-ux-standards.test.ts` passing.
- **Database / Packages**: **Zero** schema changes, **zero** migration changes (`pnpm build:pg` not required), **zero** changes to `enabled_modules`, and **zero** cross-package Drizzle imports.
