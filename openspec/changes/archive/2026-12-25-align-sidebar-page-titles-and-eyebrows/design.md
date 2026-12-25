# Design

- `PageHeader.vue` renders eyebrow, then breadcrumbs, then H1/subtitle; CSS spacing keeps the combined stack compact.
- All page component eyebrows use `t('nav.top.overview|evaluation|governance|admin')` as the single source of truth; historical `*.eyebrow` keys remain updated for compatibility.
- Sidebar and page H1 labels converge on shared target terminology in `zh-CN.ts`, `en-US.ts`, and `locales/ux/*.ts`.
- Desktop `.sl-header` uses `grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr)` at `min-width: 960px`; top-nav links keep `font-weight: 500` in default and active states.
- `AppLayout.vue` drops the `sidebar-footer` slot content; `AppShell.vue` keeps the slot contract.
- `RulesReleasesPage.vue` defaults to `rulesets` unless `?tab=pipelines`.
- `page-header-consistency.test.ts` scans mounted page components and locale catalogs to guard eyebrow presence/source, sidebar/H1 parity, forbidden terms, and English Title Case.
