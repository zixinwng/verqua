# web-project-switcher Specification

## Purpose

TBD - created by archiving change p0-3-web-project-switcher. Update Purpose after archive.

## Requirements

### Requirement: Global Project Context and Top-Bar Switcher
`@verqua/web` SHALL maintain a global `activeProjectId` via `useProjectStore` (persisted in `localStorage` and supporting `?project=<slug>`) and render a top-bar Project Switcher in `AppLayout.vue` that allows switching projects across business modules while indicating org-level scope on `/admin/*`.

#### Scenario: Switching active project in top bar updates activeProjectId
- **WHEN** a user selects another project in `[data-test="project-switcher"]`
- **THEN** `projectStore.activeProjectId` updates and persists to `localStorage`

### Requirement: Admin Projects Management and Scoped Console Workflows
`@verqua/web` SHALL provide `/admin/projects` for Search Project CRUD and connector binding, `source_mode: "connector"` in `RoundCreateWizard`, connector metadata display in `RulesSandboxPage`, and two-tier scope switching (`project` vs `org`) in `RulesBlocklistPage`.

#### Scenario: Rules blocklist switches between project and org scope
- **WHEN** an admin toggles scope to `org` in `RulesBlocklistPage`
- **THEN** adding a blocklist entry sends `project_id: null`
