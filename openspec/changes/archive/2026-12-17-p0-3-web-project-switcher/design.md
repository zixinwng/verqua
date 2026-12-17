# Design: Web Global Project Switcher

## 1. Store & API Client
- `useProjectStore` loads `GET /v1/platform/projects`, selects `?project=<slug>` > `localStorage.getItem("verqua-active-project")` > `is_default` > first project, and exposes `activeProject`, `activeProjectId`, `projects`, `setActiveProject(idOrSlug)`, `createProject(...)`, `updateProject(...)`.
- `defaultMockHandler` in `apps/web/src/test/helpers.ts` returns a default project list for `/api/platform/projects` so all existing tests seamlessly initialize `useProjectStore`.

## 2. Top-Bar Project Switcher & Admin Projects
- `AppLayout.vue` renders `<select data-test="project-switcher">` next to the brand mark when `projectStore.projects.length > 0`, and shows an org-level indicator when `activeArea === "admin"`.
- `AdminProjectsPage.vue` (`/admin/projects`) provides a table + dialog to create/edit projects and bind `primary_connector_id` / `staging_connector_id` / `is_default`.

## 3. Module Scoping & Connector / Blocklist Controls
- `OverviewPage.vue`: adds `[data-test="overview-scope-toggle"]` (`project` | `all`), reloads on `activeProjectId` or scope change.
- `RoundCreateWizard.vue`: adds `source_mode` (`connector` | `manual`), `env` (`primary` | `staging`), and `top_k`, defaulting to `activeProjectId` when available.
- `RulesSandboxPage.vue`: passes `project_id` + `env`, displays `[data-test="sandbox-connector-badge"]` from response `connector`.
- `RulesBlocklistPage.vue`: adds scope toggle (`project` | `org`) and passes `project_id: scope === "org" ? null : projectStore.activeProjectId`.
- `CasesClustersPage.vue`, `CasesItemsPage.vue`, `RulesRulesetsPage.vue`, `ExperimentsListPage.vue`, `ExperimentsNewPage.vue`, `AutopilotPage.vue`: pass `project_id: projectStore.activeProjectId` when set and watch `activeProjectId` to reload.
