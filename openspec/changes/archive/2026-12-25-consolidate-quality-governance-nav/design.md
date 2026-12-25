# Design: Quality Governance Navigation Consolidation

## Context

Baseline `main` (`cdff374`, includes `e85880a`) has 5 top-level areas (`overview`, `evaluation`, `cases`, `rules`, `admin`) with `SIDEBAR_NAV.overview` holding 3 items and `SIDEBAR_NAV.cases` / `SIDEBAR_NAV.rules` split across two top-level tabs. `AppLayout.vue` already supports hiding the sidebar via `AppShell.vue`'s `hideSidebar` prop (used by `/inbox`), and `AppShell.vue` already auto-expands a collapsible section when it contains the active route (`sectionContainsActive` overrides `defaultCollapsed`). This change is a pure web-console navigation IA refactor: zero API, schema, migration, module-switch, or event-bus changes.

## Goals / Non-Goals

**Goals:**
- Collapse top navigation to 4 business modules (`overview`, `evaluation`, `governance`, `admin`) while preserving every existing route and module guard.
- Make `质量治理` the single workspace for diagnosis, issue management, rule intervention, and low-frequency foundations, with item-level module gating and default-collapsed `底层配置`.
- Hide the sidebar on exact `/overview` for a full-width health dashboard.
- Replace 3-stage linear guidance with the `效果评估 ↔ 质量治理` dual loop and align cockpit/workbench eyebrows.
- Keep `zh-CN` / `en-US` locale parity and all UX guards green.

**Non-Goals:**
- No changes to backend `enabled_modules` (`eval | cases | rules | experiments`), `requireModule`, `DomainEventBus`, APIs, or database schemas.
- No route path, query-parameter, or router meta changes (including `/overview/autopilot` staying gated by `meta: { module: "rules" }`).
- No redesign of `OverviewPage.vue` contents, `experiments` navigation, or `admin` grouping.
- No new sidebar collapse state persistence mechanism; reuse `AppShell.vue` existing auto-expand/highlight behavior.

## Decisions

### 1. Navigation model (`apps/web/src/navigation.ts`)
- Change `ModuleArea` to `"overview" | "evaluation" | "governance" | "admin"`.
- Add optional `module?: EnabledModule` to `SidebarItemDefinition`; in `buildSidebarSections`'s `mapItems`, filter `!item.module || isModuleEnabled(item.module)` alongside `requiresArbitration`. This lets `AI 自动修复驾驶舱` carry `module: "rules"` while `Query 诊断工作台` stays unrestricted.
- `TOP_NAV`:
  - `overview` → `/overview` (`nav.top.overview`)
  - `evaluation` → `/eval/rounds`, `modules: ["eval", "experiments"]` (`nav.top.evaluation`)
  - `governance` → `/overview/autopilot` (no `module`/`modules`, so always visible) (`nav.top.governance`)
  - `admin` → `/admin/modules`, `adminOnly: true` (`nav.top.admin`)
- `resolveTopNavTo`: keep evaluation's `eval ? /eval/rounds : /experiments/list`; for governance return `/overview/autopilot` if `rules` enabled, else `/cases/overview` if `cases` enabled, else `/overview/workbench`.
- `SIDEBAR_NAV.overview`: keep only `overview-health` (`/overview`, `Odometer`).
- Replace `SIDEBAR_NAV.cases` and `SIDEBAR_NAV.rules` with `SIDEBAR_NAV.governance` (`headingKey: nav.sidebar.governance.heading`) containing:
  1. `gov-diagnose` (`nav.sidebar.governance.groups.diagnose`, no module gate): `overview-autopilot` item → `/overview/autopilot`, icon `MagicStick`, `module: "rules"`, label `nav.sidebar.overview.autopilot`; `overview-workbench` → `/overview/workbench`, icon `Search`, label `nav.sidebar.overview.workbench`. (Reuse existing item ids so existing tests/selectors keep meaning.)
  2. `gov-cases` (`module: "cases"`): `cases-overview`, `cases-clusters`, `cases-items` (`aliases: ["/cases/badcases"]`) using existing label keys/icons.
  3. `gov-rules` (`module: "rules"`): `rules-rulesets`, `rules-sandbox`, `rules-releases` using existing label keys/icons.
  4. `gov-foundations` (`module: "rules"`, `collapsible: true`, `defaultCollapsed: true`): `rules-overview` (`aliases: ["/rules/pipeline"]`), `rules-blocklist`, `rules-pipelines` using existing label keys/icons.
- `resolveArea(path)`: `/eval*` or `/experiments*` → `evaluation`; `/cases*`, `/rules*`, `/overview/autopilot*`, `/overview/workbench*` → `governance`; `/admin*` → `admin`; exact `/overview` and fallback → `overview`.
- `isTopNavActive`: `/inbox*` remains inactive for every business entry; `overview` matches only exact `/overview`; `governance` matches `/overview/autopilot`, `/overview/workbench`, `/cases`, `/cases/*`, `/rules`, `/rules/*`; `evaluation` and `admin` keep existing prefix semantics.
- `getLoopGuidance`: replace `cases`/`rules` entries with `governance`:
  - `evaluation`: `evaluationStage` + `evalNext`, next target computed via governance landing logic (`/overview/autopilot` / `/cases/overview` / `/overview/workbench`) and always available since governance is visible to all logged-in users.
  - `governance`: `governanceStage` + `governanceNext`, next target = evaluation landing (`/eval/rounds` or `/experiments/list`), shown only when `eval` or `experiments` is enabled.
  - `overview`: entry retained for type completeness; never rendered because `/overview` hides the sidebar. `admin` unchanged.

### 2. Layout (`apps/web/src/layout/AppLayout.vue`)
- Update `TOP_NAV_ICONS` to `{ overview: Odometer, evaluation: Aim, governance: SetUp, admin: Setting }` (drop unused `Collection` import).
- Add `isOverviewRoute = computed(() => route.path === "/overview")`.
- Pass `:hide-sidebar="isInboxRoute || isOverviewRoute"` to `AppShell`; keep `content-width` at `"full"` for `/inbox` and `/overview` so the dashboard truly spans full width, otherwise `"wide"`.
- No new layout mode or component prop needed: `AppShell` already omits `<aside>` and the mobile drawer toggle when `hideSidebar` is true.

### 3. Locales (`zh-CN.ts`, `en-US.ts`)
- Add `nav.top.governance` (`质量治理` / `Quality Governance`).
- Add `nav.sidebar.governance`: `heading`, `groups.{diagnose,cases,rules,foundations}` with exact copy from the requirements.
- Keep existing `nav.sidebar.overview`, `nav.sidebar.cases`, and `nav.sidebar.rules` item-label keys (still referenced by sidebar definitions and rules pages); no orphan cleanup.
- Update `loop.guidance`: `evalNext` → `下一步：质量治理` / `Next: Quality Governance`; add `governanceStage` (`阶段 2 · 质量治理` / `Stage 2 · Quality Governance`) and `governanceNext` (`下一步：效果评估` / `Next: Evaluation`). Keep legacy unused loop keys to avoid unrelated churn.
- Update `overview.autopilot.eyebrow` and `workbench.eyebrow` to `质量治理` / `Quality Governance`.
- No new `ux.*` catalog file is needed; all keys live in the mirrored base catalogs so `i18n.test.ts` verifies parity/CJK rules automatically.

### 4. Tests
- Rewrite affected assertions in `apps/web/src/navigation.test.ts` for 4 top-nav entries, no sidebar on `/overview`, governance sidebar default/collapsed states, deep-link auto-expand, governance landing and highlighting, and dual-loop guidance.
- Update `apps/web/src/module-guard.test.ts` to cover only-`cases`, only-`rules`, and both-disabled governance landings, plus group/item visibility; replace `topnav-cases`/`topnav-rules` assertions with `topnav-governance` and sidebar item checks.
- Update `apps/web/src/terminology.test.ts` for `nav.top.governance` and `nav.sidebar.governance` groups.
- Update impacted assertions in `apps/web/src/pages.test.ts` (login nav check) and `apps/web/src/account-i18n.test.ts` (English nav labels no longer available via `/overview` sidebar).
- Add focused unit/integration coverage in `navigation.test.ts` for `resolveTopNavTo`, item-level module filtering, and loop-guidance visibility under all module combinations.

## Risks / Trade-offs

- **Selector/reference churn**: `ModuleArea` no longer includes `"cases"` / `"rules"`, so any external test importing `SIDEBAR_NAV.cases` or `SIDEBAR_NAV.rules` will fail to typecheck. Verified via grep that only `navigation.ts` and tests reference these keys directly; rules pages use i18n label keys rather than sidebar objects.
- **Overview localization test**: `account-i18n.test.ts` previously asserted English sidebar text while mounted at `/overview`; with the sidebar hidden there, it must assert an English top-nav label or navigate into a governance page instead.
- **Module-disabled handoff**: `resolveTopNavTo` ensures clicking `质量治理` never routes a rules-disabled tenant to `/overview/autopilot`; direct URL access to `/overview/autopilot` remains protected by the existing router `meta.module = "rules"` guard.
- **No persistence for sidebar collapse**: `AppShell`'s existing local overrides reset on layout remount; consistent with `效果评估 → 基础配置` today.

## Migration / Rollout

Pure frontend change; no data migration. All existing bookmarks/deep links remain valid. Rollback is a revert of the web navigation/AppLayout/locales/test files.
