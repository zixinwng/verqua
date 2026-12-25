# Design: Align Governance Sidebar Badges with User-Participation Counts

## Context

`AppLayout.vue` currently loads sidebar governance counts via `/api/inbox/summary` (`autopilot`, `release`) and `/api/cases/clusters` (`pending_attribution`, `pending_unclustered_badcases`). Operators expect any sidebar entry with pending user participation to show its total pending count; specifically `AI 自动修复驾驶舱`, `版本与发布` (release approvals), and `待处理的 Badcase` (`Badcase 明细`). `pending_unclustered_badcases` only counts unclustered Badcases, not all pending Badcases.

## Goals / Non-Goals

**Goals:**
- Show total pending (non-closed) Badcase count on `Badcase 明细`, matching the Overview「待治理 Badcase」definition (`active_badcases` = case status != `closed`).
- Keep `AI 自动修复驾驶舱`, `问题簇`, and `版本与发布` pending badges.
- Keep module gating, project/all-projects scoping, refresh triggers, and silent failure degradation.

**Non-Goals:**
- No backend or schema changes.
- No new API endpoint; reuse `GET /api/cases/cases` with comma-separated non-closed statuses and `limit=1`.
- No badges for items without a pending user-work queue (`Query 诊断工作台`, `搜索管线`, `全局黑名单`, etc.).

## Decisions

- Rename Badcase badgeKey in `navigation.ts` from `govPendingUnclustered` to `govPendingBadcases`.
- In `AppLayout.vue` `refreshGovernanceCasesBadges()`, issue both `uxCasesApi.listClusters({ project_id?, limit: 1 })` and `uxCasesApi.listCases({ project_id?, status: "new,triaged,attributed,fixing,verified,reopened", limit: 1 })` via `Promise.allSettled`:
  - `govPendingAttribution` = clusters `queue_counts.pending_attribution`
  - `govPendingBadcases` = cases `total` (pending non-closed Badcases)
- Use `allProjects = projectStore.isAllProjects && canAccessAdmin(auth.role)`: omit `project_id` for all-projects; otherwise require `activeProjectId`.
- Skip both requests when `activeArea !== "governance"` or `cases` module disabled; reset badges to 0.
- Failed individual promises reset only their own badge to 0.

## Risks / Trade-offs

- Adds one lightweight `GET /api/cases/cases` request alongside clusters count on governance pages when `cases` is enabled; failure isolated and silent.
- Pending Badcases definition excludes `closed` and includes `new/triaged/attributed/fixing/verified/reopened`, aligned with Overview KPI `active_badcases`.

## Migration / Rollout

Frontend + docs only; safe rollback by reverting the affected files.
