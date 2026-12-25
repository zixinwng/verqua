# Tasks

## 1. OpenSpec Planning

- [x] 1.1 Create change `align-governance-sidebar-badges` with proposal, delta spec, design, and tasks.
- [x] 1.2 Validate the change with `openspec validate align-governance-sidebar-badges --strict`.

## 2. Tests First (Red)

- [x] 2.1 Update `apps/web/src/navigation.test.ts` expectations so `Badcase 明细` badge reads pending Badcases `total` from `/api/cases/cases?status=new,triaged,attributed,fixing,verified,reopened&limit=1` (ignoring `pending_unclustered_badcases`), including project/all-projects scope and failure degradation; confirm red before implementation.
- [x] 2.2 Update `apps/web/src/module-guard.test.ts` mocks/expectations for the pending Badcases count and verify `cases` disabled skips both `/api/cases/clusters` and `/api/cases/cases` sidebar requests; confirm red before implementation.

## 3. Implementation

- [x] 3.1 Rename `cases-items` badgeKey to `govPendingBadcases` in `apps/web/src/navigation.ts`.
- [x] 3.2 Update `apps/web/src/layout/AppLayout.vue` to load pending Badcases total via `uxCasesApi.listCases` with non-closed statuses, scope-aware project id, module gating, `Promise.allSettled` isolation, and pass `govPendingBadcases`.
- [x] 3.3 Update `docs/quality-governance-navigation-requirements.md` to document `待处理的 Badcase` badge source/definition.

## 4. Verification & Archive

- [x] 4.1 Run focused tests, full `pnpm --filter @verqua/web test`, `pnpm --filter @verqua/web typecheck`, and `pnpm --filter @verqua/web build`.
- [x] 4.2 Validate OpenSpec change/specs and confirm zero backend/schema changes.
- [x] 4.3 Archive `align-governance-sidebar-badges`, sync main spec, and re-validate specs.
