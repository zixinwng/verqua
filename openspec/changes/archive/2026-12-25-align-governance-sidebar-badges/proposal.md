# Proposal: Align Governance Sidebar Badges with User-Participation Counts (`align-governance-sidebar-badges`)

## Why

The governance sidebar badge for `Badcase 明细` currently shows only `pending_unclustered_badcases` (unclustered Badcases), which does not match operators' expectation that any sidebar entry with pending work requiring user participation should show its actionable pending count. The user clarified that `AI 自动修复驾驶舱`, release approvals (`版本与发布` / 发布与审批), and pending Badcases (`待处理的 Badcase`) should surface their pending totals; the `Badcase 明细` badge must therefore reflect all pending (non-closed) Badcases, consistent with the Overview「待治理 Badcase」KPI, instead of only unclustered ones.

## What Changes

- **Pending Badcase badge semantics**:
  - Change `Badcase 明细` (`/cases/items`, `badgeKey: "govPendingBadcases"`) to display the count of pending (non-closed) Badcases from `GET /api/cases/cases?status=new,triaged,attributed,fixing,verified,reopened&limit=1` (`total`), matching the non-closed `active_badcases` definition used by the Overview KPI.
  - Keep `AI 自动修复驾驶舱` (`counts.autopilot`), `问题簇` (`queue_counts.pending_attribution`), and `版本与发布` (`counts.release`) badges.
  - Respect `cases` module gating and project scope for both cases badge requests (skip fetches when `cases` disabled; all-projects admin omits `project_id`); degrade failed requests silently to 0.
- **Documentation**: update `docs/quality-governance-navigation-requirements.md` and OpenSpec delta/main spec so `待处理的 Badcase` is the explicit mapping for the Badcase badge.
- **Zero backend/schema changes**: reuse existing `/api/cases/cases` and `/api/cases/clusters` endpoints.

## Capabilities

### New Capabilities
<!-- None -->

### Modified Capabilities
- `web-console/quality-governance-navigation`: Update the governance sidebar pending-count badge requirement so `Badcase 明细` reflects total pending (non-closed) Badcases and all case-side badge fetches share module/project gating and silent degradation.

## Impact

- **Web console (`apps/web`)**: `src/navigation.ts` (badgeKey rename `govPendingBadcases`), `src/layout/AppLayout.vue` (fetch pending Badcases total alongside clusters counts), tests `src/navigation.test.ts` and `src/module-guard.test.ts`.
- **Documentation**: `docs/quality-governance-navigation-requirements.md`, OpenSpec capability `web-console/quality-governance-navigation`.
- **Backend / database**: none.
