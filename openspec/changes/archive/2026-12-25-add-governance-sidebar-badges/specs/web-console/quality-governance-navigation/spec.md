# Spec Delta

## ADDED Requirements

### Requirement: Governance sidebar pending-count badges
The `质量治理` sidebar SHALL show live numeric pending-count badges (hidden when 0) on actionable items: `AI 自动修复驾驶舱` displays inbox `counts.autopilot`, `问题簇` displays cluster `queue_counts.pending_attribution`, `Badcase 明细` displays `pending_unclustered_badcases`, and `版本与发布` displays inbox `counts.release`. Other governance items MUST NOT show badges.

#### Scenario: Actionable governance items show pending counts
- **WHEN** an all-module user opens `/overview/autopilot` and inbox reports `autopilot: 3`, `release: 2` while clusters report `pending_attribution: 4` and `pending_unclustered_badcases: 6`
- **THEN** the sidebar renders `nav-badge-overview-autopilot` = `3`, `nav-badge-cases-clusters` = `4`, `nav-badge-cases-items` = `6`, and `nav-badge-rules-releases` = `2`, with no badges on `Query 诊断工作台`, `问题概览`, `规则集管理`, `沙箱测试`, or `底层配置` items

#### Scenario: Zero pending counts are hidden
- **WHEN** every pending source returns 0 or is unavailable
- **THEN** the governance sidebar renders no pending badge elements

### Requirement: Governance badge module gating and project scope
Governance badge counts MUST respect enabled modules and project scope: `rules` gates `AI 自动修复驾驶舱` and `版本与发布`, `cases` gates `问题簇` and `Badcase 明细`, and disabled modules MUST neither render their badges nor fetch their counts. Counts MUST follow the active project selection, using organization-wide scope for admins in the all-projects view. Failed count requests MUST degrade to 0 without blocking navigation.

#### Scenario: Disabled modules hide badges and skip fetches
- **WHEN** a tenant has `cases` disabled and opens `/overview/autopilot`
- **THEN** no cluster queue request is sent for sidebar badges and no case-related badges render, while `AI 自动修复驾驶舱` and `版本与发布` badges remain available

#### Scenario: Project switch and all-projects scope refresh counts
- **WHEN** an admin switches between a specific project and the organization-wide all-projects view
- **THEN** inbox counts refresh with `scope=all` for all-projects and cluster pending counts request without `project_id` for all-projects, or with the selected `project_id` in project scope

#### Scenario: Count load failure degrades silently
- **WHEN** the clusters count request fails while opening a governance page
- **THEN** the sidebar still renders, case badges show no value (degraded to 0), and no blocking error state appears
