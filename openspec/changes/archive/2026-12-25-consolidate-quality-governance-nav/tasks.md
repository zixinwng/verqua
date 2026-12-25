# Tasks

## 1. OpenSpec Planning (`QG-01` ~ `QG-05`)

- [x] 1.1 Create the `consolidate-quality-governance-nav` change with proposal, delta spec (`web-console/quality-governance-navigation`), design, and tasks grounded in the baseline navigation, layout, locale, and test files.
- [x] 1.2 Validate the planning artifacts with `openspec validate consolidate-quality-governance-nav`.

## 2. Tests First (Red) — Navigation, Module Guard, Terminology, i18n

- [x] 2.1 Update `apps/web/src/navigation.test.ts` to assert the 4-item top nav (including `质量治理`), no sidebar on exact `/overview`, 4-group governance sidebar (8 expanded + 3 collapsed foundations with SVG icons and deep-link auto-expand), governance highlighting for `/overview/autopilot`, `/overview/workbench`, `/cases/*`, `/rules/*`, landing fallback, and dual-loop sidebar guidance; confirm the updated assertions fail against the old navigation.
- [x] 2.2 Update `apps/web/src/module-guard.test.ts` to cover only-`cases`, only-`rules`, and both-disabled governance landing/sidebar visibility, remove `topnav-cases`/`topnav-rules` assertions, and confirm failure against the old navigation.
- [x] 2.3 Update `apps/web/src/terminology.test.ts` (`nav.top.governance`, `nav.sidebar.governance` groups) and impacted assertions in `apps/web/src/pages.test.ts` and `apps/web/src/account-i18n.test.ts`; confirm failure before implementation.

## 3. Implementation — Navigation Model & Layout (`QG-01` ~ `QG-04`)

- [x] 3.1 Update `apps/web/src/navigation.ts`: `ModuleArea` (`overview | evaluation | governance | admin`), `SidebarItemDefinition.module`, 4-item `TOP_NAV`, `resolveTopNavTo` governance fallback (`rules → cases → workbench`), `SIDEBAR_NAV.overview` single fallback item, 4-group `SIDEBAR_NAV.governance` with `module: "rules"` on `AI 自动修复驾驶舱` and collapsed `gov-foundations`, item-level filtering in `buildSidebarSections`, updated `resolveArea`/`isTopNavActive`, and `getLoopGuidance` dual-loop entries.
- [x] 3.2 Update `apps/web/src/layout/AppLayout.vue`: refresh `TOP_NAV_ICONS` (`overview`, `evaluation`, `governance`, `admin`), add `isOverviewRoute`, and apply `hide-sidebar` and full content width on exact `/overview` while preserving `/inbox` behavior and all existing routes/guards.

## 4. Implementation — Locales & Eyebrows (`QG-04`, `QG-05`)

- [x] 4.1 Update `apps/web/src/locales/zh-CN.ts` and `apps/web/src/locales/en-US.ts`: add `nav.top.governance`, `nav.sidebar.governance.{heading,groups.*}`, update `loop.guidance.evalNext` and add `governanceStage` / `governanceNext`, and change `overview.autopilot.eyebrow` and `workbench.eyebrow` to `质量治理` / `Quality Governance`.
- [x] 4.2 Verify `i18n.test.ts` passes with mirrored keys/placeholders and zero CJK in `en-US`.

## 5. Verification & Archive (`QG-05`)

- [x] 5.1 Run `pnpm --filter @verqua/web test` (including `navigation.test.ts`, `module-guard.test.ts`, `terminology.test.ts`, `i18n.test.ts`, `global-ux-standards.test.ts`, `pages.test.ts`, `account-i18n.test.ts`), `pnpm --filter @verqua/web typecheck`, and `pnpm --filter @verqua/web build`.
- [x] 5.2 Verify zero changes under `apps/api`, `packages/*`, database schema/migrations; run `openspec validate` on the change and `openspec validate --specs`.
- [x] 5.3 Archive the change to sync the delta spec into `openspec/specs/` and re-validate specs.
