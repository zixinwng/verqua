# Design: Five-Module Navigation & Global Approval Inbox

## Context

See `proposal.md` for motivation and scope. On baseline `main` (`dbbc912`):
- `apps/web/src/navigation.ts` defines 6 top-level areas (`overview`, `eval`, `cases`, `rules`, `experiments`, `admin`), with `SIDEBAR_NAV.experiments` holding a single item because `ExperimentsCenterTabs.vue` already hosts the 3 in-page tabs (`list`, `guardrails`, `layers`).
- `apps/web/src/layout/AppLayout.vue` mounts `#header-actions` inside `apps/web/src/ui-kit/AppShell.vue`, which always renders `<aside class="sl-aside">`.
- `apps/api/src/overview-command-center.ts` establishes the host-layer read-only BFF pattern (`registerOverviewRoutes(app, deps)` mounted on `/v1` and `/api`, using `requireAuth`, `parseEnabledModules`, `resolveProjectRole`, `resolveTenantProject`, and isolated `try/catch` sections).
- Hard constraints inherited from the repo:
  - `apps/web/src/global-ux-standards.test.ts` allowlists `ElDrawer` strictly to `pages/admin/AdminAuditPage.vue` and forbids outer `.sl-card` inside dialogs (plus CSS flattens nested `.sl-card .sl-card`).
  - `enabled_modules` (`eval | cases | rules | experiments`), `requireModule`, and `DomainEventBus` remain independent.
  - Zero database schema/migration changes and zero cross-package Drizzle imports.
  - Only human sessions may approve production changes or violate `dual_review` self-approval rules.

## Goals / Non-Goals

**Goals:**
- Reduce top navigation to 5 business modules (4 for non-admins) by merging `eval` and `experiments` under `evaluation` (`效果评估` / `Evaluation`) without touching backend module flags.
- Provide a high-signal, zero-schema, read-only aggregation BFF (`apps/api/src/approval-inbox.ts`) and an immersive Master-Detail `/inbox` workspace that clears all 4 production-impacting categories in place via existing write endpoints.
- Keep `useInboxStore` synchronized with the top-bar Bell badge and upgrade Overview/legacy links cleanly while preserving `/admin/approvals` and `/rules/releases` compatibility.
- Organize `SIDEBAR_NAV.admin` into 3 groups (10 items) and align dual-defense cross-links between offline gates and online guardrails.

**Non-Goals:**
- No persistent per-user read/mute state table (zero DB schema changes).
- No inclusion of `cases` attribution/merge/verification or `eval` annotation/arbitration tasks in `/inbox` or the Bell badge.
- No second write-side approval state machine or API endpoints.
- No `ElDrawer` notification/approval drawer.
- No expansion of `ExperimentsCenterTabs.vue` into 3 left-sidebar items.

## Decisions

### 1. Navigation Model (`apps/web/src/navigation.ts`)
- Change `ModuleArea` to `"overview" | "evaluation" | "cases" | "rules" | "admin"`.
- Extend `TopNavDefinition` with `modules?: readonly EnabledModule[]` and add `resolveTopNavTo(item, isModuleEnabled)` so `evaluation` routes to `/eval/rounds` when `eval` is enabled, else `/experiments/list`. Keep `isTopNavActive` checking `/eval/` and `/experiments/` for `evaluation` (and `resolveArea` returning `"evaluation"` for both).
- Extend `SidebarGroupDefinition` with optional `module?: EnabledModule` and pass `isModuleEnabled` into `buildSidebarSections` (defaulting to `() => true` for backwards compatibility with any callers/tests). Filter out empty groups after module/arbitration gating.
- Configure `SIDEBAR_NAV.evaluation` with 4 groups:
  - `eval-execution` (`module: "eval"`): `eval-rounds`, `eval-tasks` (`badgeKey: "evalTasks"`), `eval-arbitration` (`badgeKey: "evalArbitration"`, `requiresArbitration: true`).
  - `eval-online` (`module: "experiments"`): single item `experiments-center` (`/experiments/list`, `aliases: ["/experiments/guardrails", "/experiments/layers", "/experiments/new"]`, `badgeKey: "expGuardrails"`).
  - `eval-gates-group` (`module: "eval"`): `eval-gates`.
  - `eval-foundations` (`module: "eval"`, `collapsible: true`, `defaultCollapsed: true`): `eval-query-sets`, `eval-calibration`, `eval-settings`.
- Reorganize `SIDEBAR_NAV.admin` into 3 `groups` (`admin-org`: 3 items, `admin-infra`: 6 items, `admin-governance`: 1 item), removing `admin-approvals`.
- Rename `SIDEBAR_NAV.rules` 4th item label key to `版本与发布` / `Versions & Releases` while keeping all 6 items in their `RP-04` order.
- Update `LOOP_GUIDANCE_MAP` to key `evaluation` (stage label `效果评估`, next step `/cases/overview` or `/cases/items` gated by `cases` — keep existing `/cases/items` or align with `cases` module check).

*Alternative considered*: Keeping `eval` and `experiments` as separate `ModuleArea` values and visually grouping them in `AppLayout.vue`. Rejected because `resolveArea`, `SIDEBAR_NAV`, `getLoopGuidance`, and tests all share `navigation.ts` as the single source of truth.

### 2. Immersive Full-Width Shell Mode & Bell Entry (`AppShell.vue` + `AppLayout.vue`)
- Add optional `hideSidebar?: boolean` prop (default `false`) to `apps/web/src/ui-kit/AppShell.vue`. When `true`, omit `<aside class="sl-aside">` and the mobile drawer toggle, expanding `<main>` to full width.
- In `AppLayout.vue`, compute `hideSidebar = route.path === "/inbox" || route.path.startsWith("/inbox/")`. On `/inbox`, do not mark any of the 5 business `TOP_NAV` entries active; mark the Bell button active instead.
- Mount the Bell button (`@element-plus/icons-vue` `Bell`, `data-test="topnav-inbox-trigger"`) and numeric badge (`data-test="topnav-inbox-badge"`) in `#header-actions` ahead of the locale/theme toggles and separate from `#header-center`.
- Refresh `useInboxStore` on mount (when authenticated), when `projectStore.activeProjectId` or `projectStore.isAllProjects` changes, when entering `/inbox`, and after any disposition action inside `/inbox` or legacy pages.
- Also fetch the open guardrail alert count in `AppLayout.vue` when `activeArea === "evaluation"` and `experiments` is enabled so `expGuardrails` badge stays accurate on the sidebar entry.

*Alternative considered*: Opening an `ElDrawer` or floating popover queue from the Bell. Rejected because `global-ux-standards.test.ts` forbids new `ElDrawer` usage and the Master-Detail workspace needs room for SERP Diffs, release Diffs, and structured change-request comparisons.

### 3. Read-Only Approval Inbox BFF (`apps/api/src/approval-inbox.ts`)
- Follow `registerOverviewRoutes` exactly: create `registerApprovalInboxRoutes(app, deps)` and wire it in `apps/api/src/app.ts` on `/v1/inbox/summary`, `/api/inbox/summary`, `/v1/inbox/items`, `/api/inbox/items`.
- Dependencies: `{ db, sessionSecret, rulesService, changeRequests, now? }` (plus read queries on `exp_alerts` / `exp_experiments`, `rule_releases`, `rule_pipeline_versions`, `rule_autopilot_runs`, and `projects` via `deps.db` and existing exported service methods).
- Authorization & scope:
  - Authenticate with `requireAuth`.
  - Allow `scope=all` only for tenant `owner`/`admin`; otherwise restrict to the requested `project_id` (checking project role) or accessible projects.
  - Determine `isAdmin = actor.type === "user" && (actor.role === "owner" || actor.role === "admin")`; for non-admin users, check per-project `project_admin` role only when computing `change_request` eligibility. Non-eligible callers silently get 0 `change_request` items and never receive `403`.
- Isolated category collectors (each wrapped in `try/catch`, appending category name to `degraded_categories` on error):
  - `guardrail` (`P0`): `exp_alerts` joined with `exp_experiments` (`status = 'open'` for `pending`; `status IN ('acknowledged','resolved')` updated in last 7 days for `handled`).
  - `release` (`P1`): `rule_releases` (`pending_approval` for `pending`; decided in last 7 days for `handled`, naturally including `Main`, `Overlay`, absorb merges, and rollbacks) and `rule_pipeline_versions` (`pending_approval` for `pending`; decided in last 7 days for `handled`). Compute `can_act` / `cannot_act_reason` from project `approval_policy.mode` (`dual_review` blocks self-submitters with `dual_review_self_submitted`; `self_review` allows; non-user actors get `human_approval_required`).
  - `change_request` (`P1`): via `changeRequests.list(...)` filtered to eligible projects (`pending` for `pending`; terminal/decided in last 7 days for `handled`).
  - `autopilot` (`P2`): `rule_autopilot_runs` in decision states (`awaiting_adoption`, `model_track_recommended`, `gate_passed`) and pending AI suggestions (`status = 'pending'`) for `pending`; recently decided runs in last 7 days for `handled`.
- Stable composite IDs: `guardrail:<alert_id>`, `release:<ruleset_version>`, `pipeline_release:<pipeline_version>`, `cr:<id>`, `autopilot:<run_id>` (and `autopilot_suggestion:<id>` if suggestions are included).
- Sorting: `P0 (0) < P1 (1) < P2 (2)`, then `created_at` descending. Return paginated slice with total count and per-category counts.
- Zero write endpoints added.

### 4. `/inbox` Master-Detail UI & Shared Formatting Helpers
- Extract structured change-request formatting helpers (`fieldDiffRows`, `targetResource`, `displayValue`, `statusLabel`, `riskLabel`, `proposerLabel`, `kindLabel`) from `AdminApprovalsPage.vue` into `apps/web/src/utils/changeRequestFormat.ts` so `InboxChangeRequestPanel.vue` and any remaining tests share one source of truth.
- Build `apps/web/src/api/ux/inbox.ts` (typed wrapper for `/api/inbox/{summary,items}`) and `apps/web/src/stores/inbox.ts` (`useInboxStore`).
- Build `apps/web/src/pages/InboxPage.vue` with responsive Master-Detail layout (left `340px–380px` rail + right adaptive pane; mobile toggle between list and detail), keyboard `ArrowUp`/`ArrowDown` listener (ignoring focused input/textarea/select elements), URL query sync (`category`, `item_id`), and 4 focused review panels in `apps/web/src/components/inbox/`:
  - `InboxReleasePanel.vue`: loads release/pipeline diff on demand from `rulesApi`, shows conflict/gate metadata, active policy hint, `dual_review` lock, approve/reject controls, and link to `/rules/releases?ruleset_version=...`.
  - `InboxChangeRequestPanel.vue`: loads change request detail from `platformApi`, displays structured summary & before→after table, wraps raw `diff`/`payload`/`apply_result` JSON in `AdvancedJsonDisclosure`, provides approve+apply / approve / reject actions.
  - `InboxAutopilotPanel.vue`: loads Autopilot run details from `rulesApi`, shows source cluster, diagnosis summary, readable rules, and `SerpDiffPanel`, offers 1 primary action + 1 secondary dismiss/reject (centered `ElDialog` for reason), and links to sandbox/run details.
  - `InboxGuardrailPanel.vue`: displays experiment and breach details from `experimentsApi`, offers acknowledge + centered `ElDialog` one-click pause (required reason), and links to `/experiments/:id`.
- On disposition completion: toast feedback, refresh `useInboxStore`, remove item from pending list, select next item in order (or previous if at end), and render empty state with shortcuts when empty.

### 5. Legacy Entry Consolidation & Overview Upgrade
- `apps/web/src/router.ts`: change `/admin/approvals` to redirect to `{ path: "/inbox", query: { ...to.query, category: "change_request" } }` (without blocking non-admins with an admin guard so they land safely in `/inbox` with no `生产变更` tab and zero `403` errors — while keeping `AdminApprovalsPage.vue` or removing unused route wiring cleanly).
- `apps/web/src/pages/admin/AdminTelemetryPage.vue`: update the post-submit change-request link from `/admin/approvals` to `/inbox?category=change_request`.
- `apps/web/src/pages/rules/RulesReleasesPage.vue`: add a lightweight top banner linking to `/inbox?category=release`.
- `apps/api/src/overview-command-center.ts` and `apps/web/src/utils/nextAction.ts`: update `alerts` → `/inbox?category=guardrail`, `pending_approvals` → `/inbox?category=release` (or `/inbox?category=change_request` when only change requests exist), and `autopilot` → `/inbox?category=autopilot`, preserving all `breakdown` counts and P3 routes (`attributions` → `/cases/clusters?queue=pending_attribution`, `eval_arbitration` → `/eval/arbitration`).
- Dual-defense cross-links: add concise localized info banners/links in `EvalGatesPage.vue` (links to `/experiments/guardrails` when `experiments` enabled) and `ExperimentsGuardrailsPage.vue` (links to `/eval/gates` when `eval` enabled).

## Risks / Trade-offs

- **Existing test selectors break on nav merge** (`topnav-eval` / `topnav-experiments` → `topnav-evaluation`, admin sidebar flat list → 3 groups, `/admin/approvals` → redirect) → Update the explicitly affected test suites in lockstep (`navigation.test.ts`, `module-guard.test.ts`, `overview-command-center.test.ts`, `overview-pending-approvals.test.ts`, `admin-approvals.test.ts`, `admin-approvals-readable.test.ts`, `telemetry-admin.test.ts`, `utils/nextAction.test.ts`).
- **Two-phase rollout keeps PR/commit review manageable**:
  - Phase 1: `IA-01` navigation merge, dual-defense cross-links, `SIDEBAR_NAV.admin` 3-group structure, `版本与发布` rename.
  - Phase 2: `IA-03` BFF, `IA-02` Bell/store, `IA-04` `/inbox` workspace & panels, `IA-05` redirects & Overview CTA upgrade, `IA-06` i18n & tests.
- **Large tenant queues in `scope=all` mode** → Bound each category query with sensible caps (e.g., 100–200 items), defer full Diff/SERP payloads to right-pane on-demand detail fetches, and paginate `/api/inbox/items`.
- **Non-admin hitting `/admin/approvals` or `/inbox?category=change_request`** → Redirect succeeds without error; `useInboxStore` and `/api/inbox/items` silently return 0 change-request items and the UI falls back to `all` or hides the `生产变更` tab with zero `403` toasts.
- **Approval policy parity (`dual_review` vs `self_review` vs `gate_auto_admit`)** → Reuse project `approval_policy.mode` on BFF `can_act` calculation and delegate all writes strictly to existing endpoints so server-side enforcement remains authoritative.
