# web-console/quality-governance-navigation Specification

## Purpose

Defines the four-module top navigation and unified `质量治理` (`Quality Governance`) information architecture: its module-gated grouped sidebar, sidebar-less full-width Overview, dual-loop guidance, and aligned bilingual labels.

## Requirements

### Requirement: Four-module top navigation with governance landing fallback
The top navigation MUST expose 4 business entries for administrators (`总览`, `效果评估`, `质量治理`, `系统设置`) and 3 for non-administrators (omitting `系统设置`), with `质量治理` always visible to logged-in users and mapped to the `governance` area. The governance landing path MUST prefer `/overview/autopilot` when `rules` is enabled, then `/cases/overview` when `cases` is enabled, then `/overview/workbench`. Backend `enabled_modules`, `requireModule`, and `DomainEventBus` MUST remain unchanged.

#### Scenario: All-module admin sees four top-level entries
- **WHEN** an owner opens `/overview` in a tenant with all modules enabled
- **THEN** the top navigation renders exactly `总览`, `效果评估`, `质量治理`, and `系统设置`, retains the independent `/inbox` bell entry, and renders no `topnav-cases` or `topnav-rules` item

#### Scenario: Clicking governance lands on the cockpit when rules is enabled
- **WHEN** a user in a tenant with `rules` enabled clicks `质量治理`
- **THEN** the router navigates to `/overview/autopilot` and `topnav-governance` is active

#### Scenario: Governance landing degrades by module switches
- **WHEN** `rules` is disabled and `cases` is enabled and the user clicks `质量治理`
- **THEN** the router navigates to `/cases/overview`; when both `rules` and `cases` are disabled it navigates to `/overview/workbench` without entering `ModuleDisabledPage`

#### Scenario: Governance routes highlight the governance top nav item
- **WHEN** the user visits `/overview/autopilot`, `/overview/workbench`, `/cases/*`, or `/rules/*`
- **THEN** `topnav-governance` is marked active, while only exact `/overview` marks `topnav-overview` active and `/inbox` marks neither

### Requirement: Four-group module-gated governance sidebar
Inside `质量治理`, the sidebar MUST render 4 groups in order: `诊断与修复` (`AI 自动修复驾驶舱` gated by `rules`, then `Query 诊断工作台` always available), `问题管理` (`module: "cases"`: `问题概览`, `问题簇`, `Badcase 明细`), `策略干预` (`module: "rules"`: `规则集管理`, `沙箱测试`, `版本与发布`), and default-collapsed `底层配置` (`module: "rules"`: `策略生效总览`, `全局黑名单`, `搜索管线`). Item-level module filtering MUST hide gated items without their module, and every item MUST have an icon.

#### Scenario: All-module tenant sees eight expanded and three collapsed items
- **WHEN** a user opens `/overview/autopilot` in an all-module tenant
- **THEN** the sidebar shows the 3 expanded groups with 8 links and the `底层配置` group collapsed, expanding it reveals `策略生效总览`, `全局黑名单`, and `搜索管线` with SVG icons

#### Scenario: Deep link into a collapsed group expands and highlights it
- **WHEN** a user opens `/rules/overview`, `/rules/blocklist`, or `/rules/pipelines`
- **THEN** the `底层配置` group is expanded with the current item highlighted

#### Scenario: Disabling cases hides only the issue management group
- **WHEN** a tenant has `cases` disabled and opens `/overview/autopilot`
- **THEN** the `问题管理` group is hidden while `诊断与修复`, `策略干预`, and collapsed `底层配置` remain visible

#### Scenario: Disabling rules trims rule items while keeping workbench and cases
- **WHEN** a tenant has `rules` disabled and opens `/overview/workbench`
- **THEN** `AI 自动修复驾驶舱`, `策略干预`, and `底层配置` are hidden while `诊断与修复` keeps `Query 诊断工作台` and `问题管理` remains when `cases` is enabled

#### Scenario: AI cockpit is not exposed without the rules module
- **WHEN** a tenant has `rules` disabled and a user opens `/overview/workbench`
- **THEN** the sidebar does not render `AI 自动修复驾驶舱` and clicking `质量治理` lands on `/cases/overview` or `/overview/workbench`

### Requirement: Sidebar-less full-width Overview
On exact `/overview`, the console MUST hide the left sidebar and render the health dashboard full width, while `SIDEBAR_NAV.overview` retains only `健康度总览` as a structural fallback. Existing routes `/overview/workbench`, `/overview/autopilot`, `/cases/*`, and `/rules/*` MUST remain reachable with their existing guards and query parameters.

#### Scenario: Overview renders without a business sidebar
- **WHEN** a user opens `/overview`
- **THEN** the layout does not render the left sidebar or mobile drawer toggle, `topnav-overview` is active, and the health dashboard renders

#### Scenario: Overview CTA switches into governance context
- **WHEN** a user clicks an Overview link to `/overview/autopilot`, `/cases/clusters`, or `/rules/rulesets`
- **THEN** the route opens unchanged, `topnav-governance` becomes active, and the governance grouped sidebar appears

### Requirement: Dual-loop sidebar guidance and aligned eyebrows
Sidebar bottom guidance MUST express a two-stage loop: `效果评估` shows stage 1 and `下一步：质量治理` linking through the governance landing fallback, `质量治理` shows stage 2 and `下一步：效果评估` linking to `/eval/rounds` or `/experiments/list` only when `eval` or `experiments` is enabled, and `admin` shows `平台与组织管理` without a next link. The `AI 自动修复驾驶舱` and `Query 诊断工作台` page eyebrows MUST read `质量治理` / `Quality Governance`.

#### Scenario: Evaluation points to Quality Governance
- **WHEN** a user opens `/eval/rounds` or `/experiments/list`
- **THEN** the sidebar footer shows `阶段 1 · 效果评估` and `下一步：质量治理`, and the next link targets the module-appropriate governance landing route

#### Scenario: Quality Governance points back to Evaluation
- **WHEN** a user opens any governance page with `eval` or `experiments` enabled
- **THEN** the sidebar footer shows `阶段 2 · 质量治理` and `下一步：效果评估`; when both modules are disabled the next link is hidden

#### Scenario: Cockpit and workbench eyebrows no longer say Overview
- **WHEN** a user opens `/overview/autopilot` or `/overview/workbench`
- **THEN** the page header eyebrow reads `质量治理` (English: `Quality Governance`) rather than `总览` / `Overview`

### Requirement: Bilingual governance copy and guard compliance
New and updated navigation, group, guidance, and eyebrow strings SHALL be mirrored in `apps/web/src/locales/zh-CN.ts` and `apps/web/src/locales/en-US.ts` with identical key sets and interpolation placeholders, zero CJK characters in `en-US`, and no new `ElDrawer` or nested `.sl-card` usage.

#### Scenario: Locale parity and UX guards pass
- **WHEN** the web test suite runs `i18n.test.ts`, `terminology.test.ts`, and `global-ux-standards.test.ts`
- **THEN** all pass with matching locale keys/placeholders, zero Chinese in `en-US`, and allowed container primitives only

### Requirement: Governance sidebar pending-count badges
The `质量治理` sidebar SHALL show live numeric pending-count badges (hidden when 0) on items with pending user participation: `AI 自动修复驾驶舱` displays inbox `counts.autopilot`, `问题簇` displays cluster `queue_counts.pending_attribution`, `Badcase 明细` displays total pending (non-closed) Badcases from `/api/cases/cases` (`status=new,triaged,attributed,fixing,verified,reopened`), and `版本与发布` displays inbox `counts.release`. Other governance items MUST NOT show badges.

#### Scenario: Actionable governance items show pending counts
- **WHEN** an all-module user opens `/overview/autopilot` and inbox reports `autopilot: 3`, `release: 2`, clusters report `pending_attribution: 4` (with `pending_unclustered_badcases: 99`), and `/api/cases/cases` reports `total: 7`
- **THEN** the sidebar renders `nav-badge-overview-autopilot` = `3`, `nav-badge-cases-clusters` = `4`, `nav-badge-cases-items` = `7`, and `nav-badge-rules-releases` = `2`, with no badges on `Query 诊断工作台`, `问题概览`, `规则集管理`, `沙箱测试`, or `底层配置` items

#### Scenario: Zero pending counts are hidden
- **WHEN** every pending source returns 0 or is unavailable
- **THEN** the governance sidebar renders no pending badge elements

### Requirement: Governance badge module gating and project scope
Governance badge counts MUST respect enabled modules and project scope: `rules` gates `AI 自动修复驾驶舱` and `版本与发布`, `cases` gates `问题簇` and `Badcase 明细`, and disabled modules MUST neither render their badges nor fetch their counts. Counts MUST follow the active project selection, using organization-wide scope for admins in the all-projects view. Failed count requests MUST degrade to 0 without blocking navigation.

#### Scenario: Disabled modules hide badges and skip fetches
- **WHEN** a tenant has `cases` disabled and opens `/overview/autopilot`
- **THEN** no cluster queue or pending-Badcase request is sent for sidebar badges and no case-related badges render, while `AI 自动修复驾驶舱` and `版本与发布` badges remain available

#### Scenario: Project switch and all-projects scope refresh counts
- **WHEN** an admin switches between a specific project and the organization-wide all-projects view
- **THEN** inbox counts refresh with `scope=all` for all-projects and both cluster queue and pending-Badcase badge requests omit `project_id` for all-projects, or include the selected `project_id` in project scope

#### Scenario: Count load failure degrades silently
- **WHEN** the cluster queue or pending-Badcase count request fails while opening a governance page
- **THEN** the sidebar still renders, affected case badges show no value (degraded to 0), and no blocking error state appears
