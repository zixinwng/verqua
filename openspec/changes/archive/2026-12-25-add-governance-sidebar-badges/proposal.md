# Proposal: Governance Sidebar Pending-Count Badges (`add-governance-sidebar-badges`)

## Why

After consolidating `问题治理` and `干预与规则` into `质量治理`, the new governance sidebar lists actionable workbenches (`AI 自动修复驾驶舱`, `问题簇`, `Badcase 明细`, `版本与发布`) without any pending-count badges, unlike the existing `效果评估` sidebar (`标注台`, `仲裁台`, `流量实验中心` badges). Operators cannot see where pending work is waiting without entering each page or checking the `/inbox` bell, and the product requirements document did not yet capture this sidebar capability.

## What Changes

- **Governance sidebar pending badges (QG-02 backfill)**:
  - Add `badgeKey` values to governance sidebar items and populate them in `AppLayout.vue` using existing `buildSidebarSections`/`AppShell` `.sl-nav__badge` rendering (`data-test="nav-badge-<item-id>"`, hidden at 0).
  - Count sources:
    - `AI 自动修复驾驶舱` (`/overview/autopilot`): `/api/inbox/summary` `counts.autopilot` (pending Autopilot decisions + AI suggestions).
    - `问题簇` (`/cases/clusters`): `GET /api/cases/clusters` `queue_counts.pending_attribution` (clusters awaiting attribution).
    - `Badcase 明细` (`/cases/items`): same clusters response `pending_unclustered_badcases` (unclustered active Badcases).
    - `版本与发布` (`/rules/releases`): `/api/inbox/summary` `counts.release` (pending ruleset + pipeline approvals).
  - No badges on `问题概览`, `Query 诊断工作台`, `规则集管理`, `沙箱测试`, or `底层配置` items.
  - Respect tenant module switches (`rules` / `cases`), project scope (specific project vs admin all-projects organization view), and refresh on entering governance / route / project changes; failed requests degrade silently to 0.
- **Requirements & OpenSpec documentation**:
  - Backfill the requirement into `docs/quality-governance-navigation-requirements.md` (QG-02 + acceptance checklist).
  - Add an OpenSpec delta requirement under existing capability `web-console/quality-governance-navigation` describing badge mapping, module/scope gating, refresh and failure behavior.
- **Zero backend/schema changes**: reuse existing `/api/inbox/summary` and `/api/cases/clusters` read endpoints.

## Capabilities

### New Capabilities
<!-- None -->

### Modified Capabilities
- `web-console/quality-governance-navigation`: Add pending-count badge behavior for the `质量治理` sidebar items (sources, zero hiding, module/project scoping, refresh and failure degradation).

## Impact

- **Web console (`apps/web`)**: `src/navigation.ts` (governance `badgeKey`s), `src/layout/AppLayout.vue` (governance badge loading and scope-aware refresh), and affected tests (`src/navigation.test.ts`, `src/module-guard.test.ts`).
- **Documentation**: `docs/quality-governance-navigation-requirements.md`, OpenSpec delta/main spec under `web-console/quality-governance-navigation`.
- **Backend / database**: none.
