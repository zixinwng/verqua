# Spec Delta

## Purpose

Defines the five-module top navigation architecture consolidating offline evaluation and online experiments under `效果评估` (`Evaluation`), its module-gated grouped sidebar preserving in-page experiment tabs, dual launch-defense cross-links, and the grouped System Settings sidebar with backward-compatible approval redirects.

## ADDED Requirements

### Requirement: Five-Module Top Navigation with Merged Evaluation Area
The top navigation bar SHALL expose exactly 5 business entries for administrators (`总览`, `效果评估` / `Evaluation`, `问题治理`, `干预与规则`, `系统设置`) and 4 for non-administrators (omitting `系统设置`). The `效果评估` entry MUST map to both `eval` and `experiments` without altering backend `enabled_modules`, `requireModule`, or `DomainEventBus`, and MUST preserve `annotator` post-login landing on `/eval/tasks`.

#### Scenario: All-module admin sees 5 top-level entries
- **WHEN** an owner opens `/overview` in a tenant with all modules enabled
- **THEN** the top navigation renders `总览`, `效果评估`, `问题治理`, `干预与规则`, and `系统设置`, and navigating to either `/eval/rounds` or `/experiments/list` highlights `效果评估`

#### Scenario: Experiments-only tenant lands on experiments list
- **WHEN** a tenant enables `experiments` and disables `eval`
- **THEN** the top navigation still renders `效果评估` and clicking it navigates to `/experiments/list` (whereas when `eval` is enabled, it lands on `/eval/rounds`)

#### Scenario: Non-admin sees 4 top-level entries and annotator lands on tasks
- **WHEN** an `editor` or `annotator` logs into an all-module tenant without an explicit redirect
- **THEN** the top navigation omits `系统设置`, and `annotator` still lands on `/eval/tasks`

### Requirement: Grouped Evaluation Sidebar Preserving In-Page Experiment Tabs
Inside `效果评估`, the left sidebar SHALL render 4 module-gated groups: `离线评估` (`eval`: rounds, tasks, arbitration), `在线实验` (`experiments`: single `流量实验中心` entry preserving `ExperimentsCenterTabs.vue` 3 in-page tabs unexpanded with aliases and open alert badge), `回归门禁` (`eval`: gates), and default-collapsed `基础配置` (`eval`: query sets, calibration, settings). Disabling either module MUST hide only its groups.

#### Scenario: Both eval and experiments enabled renders all 4 groups
- **WHEN** an admin opens `/eval/rounds` in an all-module tenant
- **THEN** the sidebar renders `离线评估`, `在线实验` (with only the single `流量实验中心` link), `回归门禁`, and collapsed `基础配置`, without splitting experiment tabs into 3 sidebar items

#### Scenario: Disabling eval keeps only online experiments group
- **WHEN** a tenant disables `eval` while keeping `experiments` enabled and opens `/experiments/list`
- **THEN** only the `在线实验` group appears in the sidebar and `流量实验中心` retains its 3 in-page tabs

### Requirement: Dual-Defense Cross-Links Between Offline Gates and Online Guardrails
`EvalGatesPage.vue` and `ExperimentsGuardrailsPage.vue` SHALL display localized guidance explaining the two-layer launch defense (pre-release offline regression gate and in-flight online experiment guardrail) and provide a one-click cross-link to the counterpart page rendered only when the counterpart module is enabled.

#### Scenario: Both modules enabled shows reciprocal cross-links
- **WHEN** a user opens `/eval/gates` or `/experiments/guardrails` in a tenant with both `eval` and `experiments` enabled
- **THEN** the page displays the dual-defense explanation and a link to the counterpart defense page

#### Scenario: Counterpart module disabled hides dead link
- **WHEN** a tenant disables `experiments` and a user opens `/eval/gates`
- **THEN** no link to `/experiments/guardrails` is rendered

### Requirement: Grouped System Settings Sidebar and Legacy Approval Redirect
`SIDEBAR_NAV.admin` SHALL remove `审批队列` (reducing 11 items to 10) and group the remaining items into 3 sections: `组织与权限` (modules, projects, members), `接入与基础设施` (connectors, gateways, llm, telemetry, tokens, webhooks), and `审计与治理` (audit). Legacy `/admin/approvals` SHALL redirect to `/inbox?category=change_request`, and `AdminTelemetryPage.vue` post-submit links SHALL target `/inbox?category=change_request`.

#### Scenario: System Settings renders 3 groups totaling 10 items
- **WHEN** an admin opens `/admin/modules`
- **THEN** the sidebar shows `组织与权限` (3 items), `接入与基础设施` (6 items), and `审计与治理` (1 item) with no `审批队列` menu item

#### Scenario: Legacy /admin/approvals redirects to inbox
- **WHEN** a user navigates to `/admin/approvals`
- **THEN** the router redirects to `/inbox?category=change_request`

### Requirement: Navigation and Inbox Localization and UX Guard Compliance
New inbox strings SHALL reside exclusively in `apps/web/src/locales/ux/inbox.zh-CN.ts` and `apps/web/src/locales/ux/inbox.en-US.ts` (`ux.inbox.*`), and updated navigation/group/label keys SHALL be mirrored in `zh-CN.ts` and `en-US.ts` with identical key sets and placeholders and zero CJK characters in `en-US`. All new UI MUST pass UX guards with zero new `ElDrawer` usages and zero nested `.sl-card` borders.

#### Scenario: Locale parity and UX source guards stay green
- **WHEN** the web test suite runs `i18n.test.ts` and `global-ux-standards.test.ts`
- **THEN** both pass with mirrored keys/placeholders, zero CJK in `en-US`, and `ElDrawer` restricted to the audit allowlist
