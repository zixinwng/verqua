# Tasks

## 1. OpenSpec Planning & Requirements Backfill

- [x] 1.1 Create change `add-governance-sidebar-badges` with proposal, delta spec under `web-console/quality-governance-navigation`, design, and tasks.
- [x] 1.2 Validate the change planning artifacts with `openspec validate add-governance-sidebar-badges --strict`.

## 2. Tests First (Red)

- [x] 2.1 Extend `apps/web/src/navigation.test.ts` with sidebar badge assertions: all four governance pending badges render from inbox summary (`counts.autopilot`, `counts.release`) and cluster list (`queue_counts.pending_attribution`, `pending_unclustered_badcases`), zero values hide, non-actionable items have no badges, module switches skip/filter counts, and all-projects scope omits `project_id`; confirm failure before implementation.
- [x] 2.2 Extend `apps/web/src/module-guard.test.ts` to assert governance badge module gating (`cases` disabled skips cluster count fetch; `rules` disabled hides badge sources even when inbox mock returns nonzero).

## 3. Implementation

- [x] 3.1 Add `badgeKey` definitions to `SIDEBAR_NAV.governance` items in `apps/web/src/navigation.ts` (`govAutopilot`, `govPendingAttribution`, `govPendingUnclustered`, `govPendingReleases`).
- [x] 3.2 Update `apps/web/src/layout/AppLayout.vue`: add governance cases badge refs + `refreshGovernanceCasesBadges()` using `uxCasesApi.listClusters` with project/all-projects scope and failure degradation; pass all four badges to `buildSidebarSections` from `inboxStore.counts` and refs; refresh on governance/route/project/all-projects changes and refresh inbox on entering governance.
- [x] 3.3 Backfill `docs/quality-governance-navigation-requirements.md` (QG-02 badge requirements/acceptance + confirmed decision) and sync OpenSpec capability docs.

## 4. Verification & Archive

- [x] 4.1 Run focused tests (`navigation.test.ts`, `module-guard.test.ts`, `cases-ux-walkthrough.test.ts`, then `pnpm --filter @verqua/web test`), `pnpm --filter @verqua/web typecheck`, and `pnpm --filter @verqua/web build`.
- [x] 4.2 Verify zero changes under `apps/api`, `packages/*`, schema/migrations; ensure `i18n.test.ts` and `global-ux-standards.test.ts` pass; run `openspec validate add-governance-sidebar-badges --strict` and `openspec validate --specs`.
- [x] 4.3 Archive `add-governance-sidebar-badges` to sync delta into main specs and re-validate specs.
