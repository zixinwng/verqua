# Design: Governance Sidebar Pending-Count Badges

## Context

`apps/web/src/navigation.ts` already supports `SidebarItemDefinition.badgeKey` and `buildSidebarSections(...)` injects `badge` onto `NavItem`; `AppShell.vue` renders `.sl-nav__badge` with `data-test="nav-badge-<item-id>"` and hides falsy/0 values. `AppLayout.vue` already loads eval workbench badges and experiment guardrail badges, and mounts `useInboxStore` (`/api/inbox/summary`) for the top-bar bell. Governance sidebar items currently have no `badgeKey`. The product requirements doc `docs/quality-governance-navigation-requirements.md` omitted sidebar badge requirements.

## Goals / Non-Goals

**Goals:**
- Show actionable pending counts on governance sidebar items using existing badge rendering, no new UI primitives.
- Reuse existing read APIs (`/api/inbox/summary` and `/api/cases/clusters`) with zero backend/schema changes.
- Respect `rules`/`cases` module switches, project scope (including admin all-projects), and degrade silently on failures.
- Backfill requirements doc and OpenSpec capability spec.

**Non-Goals:**
- No new backend aggregate endpoint or schema column.
- No badges on items without a pending-work concept.
- No rework of existing evaluation sidebar badge loading or inbox bell tiers.
- No new drawer/dialog interactions.

## Decisions

### 1. Badge mapping (`apps/web/src/navigation.ts`)
- Add `badgeKey` to four `SIDEBAR_NAV.governance` items:
  - `overview-autopilot` → `govAutopilot`
  - `cases-clusters` → `govPendingAttribution`
  - `cases-items` → `govPendingUnclustered`
  - `rules-releases` → `govPendingReleases`
- Keep existing item ids and icon/label keys unchanged.

### 2. Count sources and state (`apps/web/src/layout/AppLayout.vue`)
- `govAutopilot` = `tenant.isModuleEnabled("rules") ? inboxStore.counts.autopilot : 0`
- `govPendingReleases` = `tenant.isModuleEnabled("rules") ? inboxStore.counts.release : 0`
- Add refs `govPendingAttribution` and `govPendingUnclustered`, loaded by `refreshGovernanceCasesBadges()` from `uxCasesApi.listClusters({ ...(projectId ? { project_id: projectId } : {}), limit: 1 })`:
  - `govPendingAttribution = Number(page.queue_counts?.pending_attribution ?? 0)`
  - `govPendingUnclustered = Number(page.pending_unclustered_badcases ?? 0)`
- Skip cluster fetch when `activeArea !== "governance"` or `cases` disabled; reset refs to 0. For admin all-projects view omit `project_id` (tenant-wide aggregate); otherwise require active project id.
- On failure reset both refs to 0 silently.
- `navSections` computed passes all four badge keys into `buildSidebarSections`. Zero values are hidden by `AppShell`.

### 3. Refresh triggers
- Extend existing governance/route watcher to call `refreshGovernanceCasesBadges()` on `activeArea`, `activeProjectId`, `isAllProjects`, and `route.fullPath` changes.
- Reuse `useInboxStore` refresh triggers (mount, token, project switch, all-projects toggle, entering `/inbox`); when entering the governance area also call `refreshInboxBadge()` so autopilot/release badges reflect current server counts on navigation. After `/inbox` actions the store already refreshes and sidebar updates reactively.

### 4. Requirement docs
- Backfill `docs/quality-governance-navigation-requirements.md` QG-02 with badge source mapping, zero hiding, scoping/failure behavior, and add QG-02 acceptance checklist wording + a confirmed product decision entry.
- Add OpenSpec delta; archive syncs the requirement into `openspec/specs/web-console/quality-governance-navigation/spec.md`.

## Risks / Trade-offs

- **Extra read request on governance pages**: one lightweight `GET /api/cases/clusters?project_id=...&limit=1` when cases is enabled; failures degrade to 0. Same-origin read, no mutation.
- **Count consistency with pages**: inbox `counts.autopilot`/`counts.release` share the canonical inbox aggregation; cases counts share the clusters queue counts used by `CasesClustersPage`.
- **All-projects scope**: admin all-projects uses tenant-wide cluster counts and inbox `scope=all`; non-admin roles cannot enter all-projects (existing switcher guard).

## Migration / Rollout

Pure frontend + docs change; no data migration. Rollback reverts `navigation.ts`, `AppLayout.vue`, tests, and docs.
