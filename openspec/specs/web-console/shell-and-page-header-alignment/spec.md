# web-console/shell-and-page-header-alignment Specification

## Purpose

Defines the unified page header, module eyebrow, sidebar/H1 parity, bilingual terminology, stable desktop header geometry, releases default tab, and sidebar cleanup standards for the Verqua web console.

## Requirements

### Requirement: Unified Module Eyebrows and PageHeader Stack
Every mounted business page SHALL render `PageHeader` with `:eyebrow` bound to its top-bar module key (`nav.top.overview`, `nav.top.evaluation`, `nav.top.governance`, `nav.top.admin`), except the whitelisted standalone/login/inbox/disabled/placeholder pages. `PageHeader` MUST render the eyebrow above breadcrumbs, and all detail pages plus the qualification exam page MUST provide breadcrumbs back to their parent list.

#### Scenario: Business page renders module eyebrow above breadcrumbs
- **WHEN** a user opens any mounted business list or detail page in zh-CN or en-US
- **THEN** the first header line is the owning top-level module label and detail pages show clickable breadcrumbs beneath it

### Requirement: Sidebar and Page Title Parity
For every one-to-one sidebar menu entry, the sidebar label MUST equal the page H1 in both locales. The experiment center entry is the sole structured exception: its sidebar label is `流量实验` / `Traffic Experiments`, while its three subpages' H1s MUST equal their corresponding in-page tab labels (`实验列表` / `Experiments`, `护栏告警与结题` / `Guardrails & Closure`, `实验层管理` / `Experiment Layers`).

#### Scenario: Sidebar label matches page H1
- **WHEN** a user switches between zh-CN and en-US on any sidebar-destined page
- **THEN** the page H1 text equals the active sidebar label (or the matching experiment sub-tab)

### Requirement: Retired Terminology and Title Case
User-facing locale catalogs MUST NOT contain `驾驶舱`, `工作台`, `中心`, `Cockpit`, `Workbench`, `Center`, or the retired page names `发现问题` / `发布与审批` (natural-language verb phrases in landing/login copy may retain 发现问题). English navigation, sidebar groups/items, eyebrows, page H1s, and tabs MUST use Title Case with `&` for coordination and plural nouns for entity lists.

#### Scenario: Locale catalog guard rejects retired copy
- **WHEN** any locale value contains retired terminology or a lowercase/incorrect English navigation title
- **THEN** the automated consistency test fails

### Requirement: Stable Desktop Header and Sidebar Cleanup
At desktop widths (`>= 960px`), `.sl-header` MUST use a symmetric three-column grid so the center top navigation stays horizontally fixed when the admin badge, project switcher, or right-side actions change. Top navigation links MUST keep `font-weight: 500` in both idle and active states. `AppLayout` MUST NOT render the sidebar loop-guidance footer.

#### Scenario: Switching to admin keeps top navigation fixed
- **WHEN** a desktop user switches from Overview/Evaluation/Governance to System Settings where the `组织级` badge appears
- **THEN** the top navigation left position and item widths do not shift, and no sidebar loop footer is rendered

### Requirement: Releases Page Defaults to Ruleset Releases
`/rules/releases` MUST order `规则集发布` / `Ruleset Releases` first and select it by default, while `?tab=pipelines` opens pipeline releases and `?ruleset_version=` deep links focus ruleset releases.

#### Scenario: Default visit shows ruleset releases
- **WHEN** a user opens `/rules/releases` without query parameters
- **THEN** the ruleset releases tab is active and the ruleset release table is rendered; `?tab=pipelines` still shows pipeline releases

### Requirement: Complete Sidebar Navigation Icon Registry
Every item declared in `SIDEBAR_NAV` (including `overview-assistant` using `ChatDotRound`) SHALL map to a registered icon component in the shared `NAV_ICONS` registry consumed by both the desktop sidebar and mobile navigation drawer in `AppShell`. An automated unit test SHALL assert that every sidebar item declares a valid icon present in `NAV_ICONS`.

#### Scenario: Overview AI Assistant renders its sidebar icon
- **WHEN** a user opens `/overview` or `/assistant` on desktop or opens the mobile navigation drawer
- **THEN** the AI Assistant navigation item renders an SVG icon aligned with the other sidebar items

#### Scenario: Automated guard catches missing sidebar icons
- **WHEN** a sidebar item in `SIDEBAR_NAV` references an unregistered or missing icon name
- **THEN** the navigation unit test fails identifying the offending item
