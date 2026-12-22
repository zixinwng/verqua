# Design

## Context

See `proposal.md` for motivation and scope. Search Projects live in platform `projects` and are managed via `/admin/projects` and `useProjectStore`. Previously, Eval still exposed `/eval/projects` CRUD routes and UI, console pages fetched full project lists or rendered per-page project filters, several write flows omitted `project_id`, and a few backend paths accepted slug/ID mismatches or cross-project references.

## Goals / Non-Goals

**Goals:**
- Establish the global top-bar switcher (`useProjectStore`) as the single project selection context across all business modules.
- Eliminate legacy Eval-only project CRUD endpoints and redundant per-page project dropdowns/filters.
- Eliminate N+1 alert fetching on the guardrails page by adding a top-level `GET /experiments/alerts` endpoint.
- Close all cross-project isolation and slug-vs-ID consistency gaps in Eval, Rules, Experiments, and Platform.
- Keep existing platform project management (`/admin/projects`) and Eval per-project configuration (`/eval/projects/:id/config`) intact.

**Non-Goals:**
- Changing database schema/migrations (all required `project_id` columns and `eval_project_configs` already exist).
- Modifying unrelated pre-existing uncommitted edits in the working tree (`apps/web/package.json`, `pnpm-lock.yaml`, `apps/web/src/ui-kit/*`, `CasesClusterDetailPage.vue`, and pre-existing blind/QC removal in `EvalRoundDetailPage.vue`).

## Decisions

1. **Hard-remove legacy `/eval/projects` CRUD routes (Option 2)**
   - Removed `GET /projects`, `POST /projects`, `GET /projects/:id`, and `PATCH /projects/:id` from `@verqua/eval`, along with `name` from `UpdateProjectInput`/`validateFields` and `listProjects`/`slugifyProjectName`.
   - Kept `GET/PATCH /eval/projects/:id/config` and `/eval/projects/:id/{rounds,gates,gold-labels,calibrations}` so per-project Eval settings and existing scoped paths remain available without duplicating platform project lifecycle.
   - *Alternative considered*: Keep deprecated shims delegating to platform projects. Rejected to prevent drift between two project APIs and match explicit user confirmation.

2. **Add top-level list endpoints with optional `project_id`**
   - Added `GET /eval/rounds`, `GET /eval/gates`, and `GET /experiments/alerts`.
   - Each resolves `project_id` via `resolveTenantProject` when supplied and returns an empty list (`items: []`) for unknown projects instead of throwing or leaking other projects' records.
   - Allows `EvalRoundsPage`, `EvalGatesPage`, and `ExperimentsGuardrailsPage` to query directly using `projectStore.activeProjectId` without fetching project lists or issuing N+1 per-experiment alert requests.

3. **Canonical `project.id` normalization and strict ownership guards**
   - `createGateRun` resolves and stores `const projectId = project.id` (instead of raw slug `scope.projectId`) and returns `404 project_not_found` when missing.
   - `buildBlindPairs` verifies `round.project_id === baseline.project_id`, throwing `400 cross_project_operation_forbidden`.
   - Rules `requestGate` checks optional `options.projectId` matches `row.project_id` and publishes with `row.project_id`.
   - Rules `acceptSuggestion` validates explicit `ruleset_id` ownership and scopes fallback `slug = 'main'` lookup/creation to `AND project_id = ?`.
   - Rules `startAutopilot` infers project from `ruleset_id` when `project_id` is omitted and verifies reused `suggestionRow.project_id === project.id`.
   - Platform `GET /projects/:id` uses `resolveTenantProject` so both IDs and slugs resolve consistently.

4. **Single-project Eval Settings at the end of Eval sidebar + detail-page redirects**
   - Removed `EvalProjectsPage.vue` and `/eval/projects`; added `EvalSettingsPage.vue` at `/eval/settings` as the last item in `SIDEBAR_NAV.eval.items`, with `TOP_NAV` Eval targeting `/eval/rounds`.
   - `useProjectStore.load()` filters `status: "active"` so archived projects do not appear in the switcher.
   - `AppLayout.vue` watches `projectStore.activeProjectId` and redirects `eval-round-detail` → `/eval/rounds`, `cases-cluster-detail` → `/cases/clusters`, and `experiments-detail` → `/experiments/list` when switching projects so users cannot edit/view stale records from a previous project.

5. **Test hygiene & defensive UI guards**
   - Added `project_id?: string` to frontend `RuleRelease` DTO to match backend `serializeRelease`.
   - Guarded `(layerId.value ?? "").trim()` in `ExperimentsNewPage.vue` so unmatched `<select>` values cannot raise an unhandled `TypeError` in computed validation.
   - Removed hardcoded `{ now: new Date("2026-12-15T00:00:00.000Z") }` from `signSessionToken` in `packages/eval/test/helpers.ts` and `packages/experiments/test/helpers.ts` so test session tokens never expire after 7 days.

## Risks / Trade-offs

- **External callers still hitting legacy `/eval/projects` CRUD** → Intentional breaking change approved by user; platform `/api/platform/projects` is the canonical API and `/eval/projects/:id/config` remains for Eval settings.
- **Pre-existing dirty working tree files** → Two pre-existing issues (`ui-kit/index.ts:18` `TS2614` on root `tsc -b`, and `EvalRoundDetailPage.vue` missing `#tab-blind`/`#tab-qc` in `eval-calibration.test.ts:320`) remain isolated and documented rather than reverting user edits.
