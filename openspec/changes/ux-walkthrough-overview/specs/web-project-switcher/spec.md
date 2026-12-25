# Spec Delta

## MODIFIED Requirements

### Requirement: Global Project Context and Top-Bar Switcher
`@verqua/web` SHALL keep a persisted global `activeProjectId` in `useProjectStore` (active projects only, supports `?project=<slug>`), a top-bar switcher in `AppLayout.vue`, org badge on `/admin/*`, and detail-route redirects on project switch. Tenant `owner`/`admin` roles MUST see a first option `全部项目（组织视角）` backed by persisted `allProjects` state; Overview MUST follow it with `scope=all` and no page-local switch. Non-admins MUST NOT see the option and all-projects state resets for them.

#### Scenario: Switching active project in top bar updates activeProjectId
- **WHEN** a user selects another project in `[data-test="project-switcher"]`
- **THEN** `projectStore.activeProjectId` updates and persists to `localStorage`, and all-projects mode is cleared

#### Scenario: Admin selects organization-wide all-projects view
- **WHEN** an owner/admin opens the global project switcher and selects the first option `全部项目（组织视角）`
- **THEN** `projectStore.isAllProjects` becomes true while `activeProjectId` remains concrete, and Overview requests `/api/overview?scope=all&days=...` without `project_id`; switching back restores `scope=project` with that `project_id`

#### Scenario: Non-admin cannot use organization-wide scope
- **WHEN** an editor opens the global project switcher or all-projects state is set for that session
- **THEN** the `全部项目（组织视角）` option is absent and the store resets to the concrete active project

#### Scenario: Switcher lists only active projects
- **WHEN** the console initializes `useProjectStore.load()`
- **THEN** it requests `GET /api/platform/projects?status=active` so archived projects do not appear in the top-bar switcher

#### Scenario: Switching active project on a detail route redirects to its list route
- **WHEN** a user switches the active project while viewing `/eval/rounds/:id`, `/cases/clusters/:id`, or `/experiments/:id`
- **THEN** the console navigates to `/eval/rounds`, `/cases/clusters`, or `/experiments/list` respectively instead of keeping a stale cross-project detail view open
