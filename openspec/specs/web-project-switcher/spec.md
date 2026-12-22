# web-project-switcher Specification

## Purpose

TBD - created by archiving change p0-3-web-project-switcher. Update Purpose after archive.

## Requirements

### Requirement: Global Project Context and Top-Bar Switcher
`@verqua/web` SHALL maintain a global `activeProjectId` via `useProjectStore` (loading only `status: "active"` projects, persisted in `localStorage`, and supporting `?project=<slug>`), render a top-bar Project Switcher in `AppLayout.vue` that allows switching projects across business modules while indicating org-level scope on `/admin/*`, and redirect single-record detail routes back to their parent list route when the active project changes.

#### Scenario: Switching active project in top bar updates activeProjectId
- **WHEN** a user selects another project in `[data-test="project-switcher"]`
- **THEN** `projectStore.activeProjectId` updates and persists to `localStorage`

#### Scenario: Switcher lists only active projects
- **WHEN** the console initializes `useProjectStore.load()`
- **THEN** it requests `GET /api/platform/projects?status=active` so archived projects do not appear in the top-bar switcher

#### Scenario: Switching active project on a detail route redirects to its list route
- **WHEN** a user switches the active project while viewing `/eval/rounds/:id`, `/cases/clusters/:id`, or `/experiments/:id`
- **THEN** the console navigates to `/eval/rounds`, `/cases/clusters`, or `/experiments/list` respectively instead of keeping a stale cross-project detail view open

### Requirement: Admin Projects Management and Scoped Console Workflows
`@verqua/web` SHALL provide `/admin/projects` for Search Project CRUD and connector binding, replace `/eval/projects` with a single-project Eval Settings page at `/eval/settings` placed last in the Eval sidebar (with top-nav Eval defaulting to `/eval/rounds`), remove redundant per-page project selectors/filters from Eval and Rules release flows, support `source_mode: "connector"` in `RoundCreateWizard`, display connector metadata in `RulesSandboxPage`, support two-tier scope switching (`project` vs `org`) in `RulesBlocklistPage`, and pass `activeProjectId` on reads and writes across Overview, Autopilot, Cases, Rules, and Experiments views.

#### Scenario: Rules blocklist switches between project and org scope
- **WHEN** an admin toggles scope to `org` in `RulesBlocklistPage`
- **THEN** adding a blocklist entry sends `project_id: null`

#### Scenario: Eval replaces project list and filters with single-project settings
- **WHEN** a user opens the Eval module from top navigation or inspects the Eval sidebar
- **THEN** top navigation lands on `/eval/rounds`, the Eval sidebar lists settings (`/eval/settings`) last without any `/eval/projects` entry, `EvalSettingsPage` edits only the active project's Eval config via `/api/eval/projects/:id/config`, and `EvalRoundsPage`, `RoundCreateWizard`, `EvalGatesPage`, `EvalCalibrationPage`, and `RulesReleasesPage` contain no project dropdown or project column

#### Scenario: Cross-module views scope reads and writes to activeProjectId
- **WHEN** a user loads or submits records in Overview, Autopilot, Cases (`CasesItemsPage`, `CasesImportPage`), Rules (`RulesRulesetsPage`, `RulesSandboxPage`, `RulesReleasesPage`), or Experiments (`ExperimentsListPage`, `ExperimentsNewPage`, `ExperimentsGuardrailsPage`)
- **THEN** list and write requests include the active `project_id`, `ExperimentsGuardrailsPage` fetches alerts via `GET /api/experiments/alerts?project_id=<id>` instead of looping per experiment, and views reload when `activeProjectId` changes
