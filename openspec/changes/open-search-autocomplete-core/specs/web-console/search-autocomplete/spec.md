# Spec Delta

## Purpose

Adds a zero-intrusion autocomplete management and live preview page under the existing Quality Governance navigation area so operators can enable, configure, test, and inspect built-in, external, or hybrid search autocomplete per project.

## ADDED Requirements

### Requirement: Quality Governance Navigation Placement and Naming
The web console SHALL add a single sidebar entry `搜索补全` (English: `Autocomplete`) pointing to `/rules/suggest` inside `质量治理 → 策略干预` (preserving the existing 4 top-level navigation areas and module-scoped visibility). The page eyebrow SHALL be `质量治理` (`Quality Governance`) and page title SHALL be `搜索补全` (`Autocomplete`). Proposed navigation labels, page titles, tabs, and action buttons MUST NOT use forbidden terms (`驾驶舱`, `工作台`, `中心`, `Cockpit`, `Workbench`, `Center`).

#### Scenario: User navigates to autocomplete page from governance sidebar
- **WHEN** an authenticated user expands `质量治理` in the web console
- **THEN** the `策略干预` group displays `搜索补全` linking to `/rules/suggest` and navigating there renders eyebrow `质量治理` and title `搜索补全`

### Requirement: Per-Project Autocomplete Configuration and Dictionary UI
The `/rules/suggest` page SHALL display the active project's enable toggle (`enabled`), mode badge (`builtin` / `external` / `hybrid`), and latest external health status/latency. Users SHALL be able to switch between two primary tabs/sections: **接入与词库配置** (mode selector, built-in lookback/weights/zero-result guard settings, manual dictionary table with centered `ElDialog` add/edit form and delete confirmation, one-click snapshot rebuild, external endpoint URL/preset/timeout/auth header with `has_auth_secret` indicator and connection test button) and **实时试跑** (prefix input showing live returned suggestions, source badge, score, latency, and `fail_open` indicator). All forms SHALL be centered `ElDialog` modals (no `ElDrawer`, no nested `.sl-card`).

#### Scenario: Enabling and saving built-in configuration updates state
- **WHEN** an editor enables autocomplete, selects `builtin` mode, adjusts the zero-result guard threshold, and saves
- **THEN** the configuration persists via the API and a confirmation message is displayed

#### Scenario: Adding a manual dictionary entry uses centered dialog
- **WHEN** an editor clicks the add dictionary entry button
- **THEN** a centered `ElDialog` opens with fields for term, optional pinyin override, manual boost, category, and enabled flag; submitting adds the entry to the table

#### Scenario: External mode connection test shows latency and status
- **WHEN** an editor configures an external endpoint and clicks test connection
- **THEN** the UI calls the test API and renders success/failure status alongside measured latency

#### Scenario: Live preview displays ranked suggestions and meta telemetry
- **WHEN** a user enters a prefix in the live preview panel and runs preview
- **THEN** the UI renders returned items with text, source badge, score, plus `took_ms`, `provider_mode`, and `fail_open` state (or a clean empty state when no items match)

### Requirement: Role-Gated Controls and Bilingual Compliance
For read-only roles (such as `viewer` or `annotator`), mutating controls (enable toggle, save config, rebuild snapshot, dictionary add/edit/delete) SHALL be disabled or hidden while allowing viewing and previewing if permitted. All UI strings MUST be maintained in mirrored `zh-CN.ts` and `en-US.ts` locale files with zero hardcoded Chinese in Vue/TS source files.

#### Scenario: Viewer sees read-only autocomplete configuration
- **WHEN** a `viewer` opens `/rules/suggest`
- **THEN** configuration save, dictionary mutation, and snapshot rebuild actions are disabled while current status remains viewable
