# Proposal

## Why

Search Projects have already been extracted to the platform layer (`/admin/projects` and the global top-bar switcher via `useProjectStore`), but the Eval module and several console workflows still carry leftover Eval project lists, per-page project filters, legacy `/eval/projects` CRUD endpoints, missing `project_id` query/body parameters, and cross-project isolation gaps across Eval, Rules, Experiments, and Platform. Cleaning these up removes duplicate project management UX and closes tenant/project boundary leaks across the entire closed loop.

## What Changes

- **BREAKING** Remove legacy Eval project CRUD endpoints (`GET /eval/projects`, `POST /eval/projects`, `GET /eval/projects/:id`, `PATCH /eval/projects/:id`) and drop the `name` field from Eval project config updates while preserving `/eval/projects/:id/config` (and existing `/eval/projects/:id/{rounds,gates,gold-labels,calibrations}` routes).
- Add top-level project-filterable list endpoints: `GET /eval/rounds`, `GET /eval/gates`, and `GET /experiments/alerts` (each accepting optional `project_id` resolved via `resolveTenantProject`, returning an empty list for unknown projects).
- Fix backend project scoping and cross-project isolation gaps:
  - Normalize project slug to canonical `project.id` in `createGateRun` (returning `404 project_not_found` when missing) and standardize `GET /eval/projects/:id/gates` 404 to `project_not_found`.
  - Reject cross-project blind-pair comparisons in `buildBlindPairs` with `400 cross_project_operation_forbidden`.
  - Validate `project_id` ownership against the target release/suggestion/ruleset in Rules `requestGate`, `acceptSuggestion` (scoping the `slug = 'main'` fallback to the suggestion's project), and `startAutopilot` (inferring project from `ruleset_id` when omitted and rejecting cross-project `suggestion_id`).
  - Update Platform `GET /projects/:id` to resolve by either project ID or slug via `resolveTenantProject`.
- Replace the Eval projects list page (`/eval/projects`) with a single-project **Eval Settings** page (`/eval/settings`) placed last in the Eval sidebar, and default the top-nav Eval entry to `/eval/rounds`.
- Remove per-page project lists, selectors, and filters from `EvalRoundsPage`, `RoundCreateWizard`, `EvalGatesPage`, `EvalCalibrationPage`, and `RulesReleasesPage`.
- Filter `useProjectStore.load()` to `status: "active"` projects, auto-redirect detail routes (`eval-round-detail`, `cases-cluster-detail`, `experiments-detail`) to their list routes when the active project changes in `AppLayout.vue`, and scope reads/writes across `OverviewPage`, `AutopilotPage`, `CasesItemsPage`, `CasesImportPage`, `RulesRulesetsPage`, `RulesSandboxPage`, `RulesReleasesPage`, `ExperimentsListPage`, `ExperimentsNewPage`, and `ExperimentsGuardrailsPage` (replacing the N+1 alerts loop with `GET /api/experiments/alerts`).

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `project-scoped-isolation`: Document removal of legacy `/eval/projects` CRUD routes, addition of top-level `GET /eval/rounds`, `GET /eval/gates`, and `GET /experiments/alerts`, canonical `project.id` normalization in `createGateRun`, cross-project blind-pair rejection, and Rules isolation checks in `requestGate`, `acceptSuggestion`, and `startAutopilot`.
- `system-projects`: Document `GET /v1/platform/projects/:id` resolving by either project ID or slug via `resolveTenantProject`.
- `web-project-switcher`: Document loading only `active` projects into the switcher, detail-route redirection on project switch, removal of `/eval/projects` and per-page project selectors/filters, single-project `/eval/settings` placed last in the Eval sidebar, and cross-module `activeProjectId` scoping across Overview, Autopilot, Cases, Rules, and Experiments.
- `web-console/closed-loop-guidance`: Update Eval closed-loop guidance scenarios from `/eval/projects` to `/eval/rounds` to match the removed page and new Eval default landing route.

## Impact

- Backend packages: `packages/eval`, `packages/rules`, `packages/experiments`, `packages/platform`, plus tests in `packages/sdk/test` and `apps/api/test`.
- Frontend app: `apps/web` (store, layout, navigation, router, API client/types, i18n, Eval/Cases/Rules/Experiments/Overview/Autopilot pages, unit/flow tests).
- Docs: `openspec/specs/verqua-architecture.md`.
