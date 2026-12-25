# Proposal: Align Sidebar, Page Titles, and Header Eyebrows

## Why

Baseline navigation consolidation left page headers and sidebar labels drifted: 15 business pages omit module eyebrows, 11 pages still show legacy module names in eyebrows, sidebar labels and page H1s disagree in both languages, several actionable buttons still reference retired page names, desktop header navigation shifts when left/right content width changes, `/rules/releases` defaults to the low-frequency pipeline tab, and the sidebar footer duplicates the top-level loop guidance.

## What Changes

- Make `PageHeader` render the module eyebrow above breadcrumbs; add breadcrumbs to all detail pages and the qualification exam page.
- Bind every mounted business page eyebrow to the four top-bar module keys (`nav.top.*`) and update legacy eyebrow values.
- Align sidebar/tab labels and page H1s in both locales; normalize English Title Case, `&`, terminology, and plural nouns; remove retired terminology (`驾驶舱`, `工作台`, `中心`, `发现问题`, `发布与审批`).
- Remove the sidebar footer loop-guidance card from `AppLayout.vue`.
- Lock desktop header geometry with a symmetric 3-column grid and remove top-nav active font-weight jitter.
- Default `/rules/releases` to the ruleset releases tab while preserving `?tab=pipelines` and version deep links.
- Add an automated page-header and terminology consistency guard test and update affected tests.

## Impact

- Web console only: `apps/web/src/ui-kit/{PageHeader.vue,shell.css,primitives.css}`, `apps/web/src/layout/AppLayout.vue`, `apps/web/src/pages/**`, `apps/web/src/locales/**`, `apps/web/src/navigation.ts`, and web tests.
- Zero backend API, database schema, migration, module-guard, or route-path changes.
