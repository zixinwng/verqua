# Proposal: Quality Governance Navigation Consolidation (`consolidate-quality-governance-nav`)

## Why

On baseline `main` (`>= e85880a`), the console top navigation still exposes 5 business entries and distributes the diagnosis-to-fix workflow across three of them: `Query 诊断工作台` and `AI 自动修复驾驶舱` live under `总览`, issue management lives under `问题治理`, and rules/sandbox/releases live under `干预与规则`. A 1–2 person AI-driven quality team must hop between three top-level areas to complete one diagnose → attribute → fix → release workflow, while `总览` mixes a global health dashboard with high-frequency diagnostic tools and `问题治理` looks light next to the already-grouped `效果评估` area.

## What Changes

- **QG-01 — Four-module top navigation with a unified `质量治理` (`Quality Governance`) area**:
  - Reduce `TOP_NAV` from 5 to 4 entries (3 for non-admins): `总览` / `效果评估` / `质量治理` / `系统设置` (admin-only), while keeping the independent approval inbox Bell.
  - Replace the `cases` and `rules` top-nav ids with `governance`; always show `质量治理` to logged-in users because `Query 诊断工作台` has no `enabled_modules` restriction.
  - Clicking `质量治理` lands on `/overview/autopilot` when `rules` is enabled, otherwise `/cases/overview` when `cases` is enabled, otherwise `/overview/workbench`; all of `/overview/autopilot`, `/overview/workbench`, `/cases/*`, `/rules/*` highlight `topnav-governance`.
- **QG-02 — Four-group `质量治理` sidebar with item-level module gating**:
  - Add optional item-level `module?: EnabledModule` filtering to sidebar section building so `AI 自动修复驾驶舱` (`module: "rules"`) is hidden without `rules`, while `Query 诊断工作台` stays available.
  - Structure `SIDEBAR_NAV.governance` into 4 groups in order: `诊断与修复` (2 items), `问题管理` (`module: "cases"`, 3 items), `策略干预` (`module: "rules"`, 3 items), and default-collapsed `底层配置` (`module: "rules"`, 3 items). All 11 items retain SVG icons; direct deep links into collapsed-group pages expand the group and highlight the item.
- **QG-03 — Sidebar-less full-width Overview**:
  - Reuse `AppShell`/`AppLayout` `hide-sidebar` on exact `/overview` so the health dashboard renders full width; reduce `SIDEBAR_NAV.overview` to a structural fallback with only `健康度总览`.
  - Preserve every existing route (`/overview/workbench`, `/overview/autopilot`, `/cases/*`, `/rules/*`, `/inbox`) and its module guard; links from Overview naturally switch into the `质量治理` context.
- **QG-04 — Dual-loop guidance and eyebrow alignment**:
  - Collapse sidebar loop guidance into a two-stage loop: `效果评估` → next `质量治理` (resolved through the governance landing fallback), and `质量治理` → next `效果评估` (hidden when neither `eval` nor `experiments` is enabled); `admin` shows platform/organization management with no next link.
  - Change `AutopilotPage` and `OverviewWorkbenchPage` eyebrows from `总览`/`Overview` to `质量治理`/`Quality Governance`; keep `cases/*` and `rules/*` eyebrow semantics.
- **QG-05 — Bilingual copy and affected tests**:
  - Add `nav.top.governance`, `nav.sidebar.governance.*`, and updated `loop.guidance.*` / eyebrow copy in `zh-CN.ts` and `en-US.ts` with identical keys/placeholders and zero CJK in `en-US`.
  - Update navigation, module-guard, terminology, i18n/nav assertions and add coverage for governance landing fallbacks, collapsed foundations, and item-level module filtering.
- **Explicitly unchanged**: zero backend API changes, zero database schema/migration changes, zero changes to `enabled_modules` / `requireModule` / `DomainEventBus`, and no new `ElDrawer` or nested `.sl-card` usage.

## Capabilities

### New Capabilities
- `web-console/quality-governance-navigation`: Four-module top navigation with the unified `质量治理` area, module-gated grouped governance sidebar with default-collapsed foundations, sidebar-less full-width Overview, dual-loop sidebar guidance, and aligned bilingual eyebrows.

### Modified Capabilities
<!-- None: the governance navigation IA is captured as a new capability; existing module flags and routes remain unchanged. -->

## Impact

- **Web console (`apps/web`)**:
  - Navigation and shell: `src/navigation.ts`, `src/layout/AppLayout.vue`.
  - Locales: `src/locales/zh-CN.ts`, `src/locales/en-US.ts`.
  - Tests: `src/navigation.test.ts`, `src/module-guard.test.ts`, `src/terminology.test.ts`, plus affected assertions in `src/pages.test.ts` and `src/account-i18n.test.ts`.
- **Backend / database**: none. No API, schema, migration, module-switch, or event-bus changes.
