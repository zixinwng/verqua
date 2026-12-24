# Proposal: Global UX Standards Foundation (`global-ux-standards-foundation`)

## Why

The walkthrough in `docs/ux-walkthrough-issues-and-requirements.md` found four platform-wide UX defects that repeat across modules: bare metrics without a time window, tables that crush name columns, misused right-side drawers, and nested/flat forms. Fixing these inside seven page-domain changes would duplicate shared components, conflict in `ui-kit`, styles and locales, and leave module teams to invent different conventions. This change lands Chapter 0 (UX-GL-01..04) as a reusable foundation plus cleanup of the appendix-style offenders it names, so the remaining Overview, Workbench, Autopilot, Eval, Cases, Rules and Experiments changes can proceed by page domain without reworking global infrastructure.

## What Changes

- **Unified time window (UX-GL-01)**: add reusable `TimeRangeFilter`, `TimeWindowBadge`, UTC `timeWindow` utilities and `useTimeWindow` composable with 7/14/30/90/180-day presets, explicit current window labels and previous-window helpers. `MetricTile` accepts an explicit window label. Adopt the standard on the existing windowed surfaces in this foundation: Overview search health (request `days` from the selector instead of hard-coded 7), Cases overview (replace the ad-hoc select) and cluster verification (replace hard-coded `days: 7`) so the shared contract is exercised end to end; module changes wire remaining pages when their APIs gain window parameters. The standard forbids unlabelled aggregate numbers and snapshot/import metrics must be labelled as snapshots.
- **DataTable column-width standard (UX-GL-02)**: extend `DataTableColumn` with semantic presets (`name`, `query`, `status`, `metric`, `time`, `actions`, `tag`, `number`), explicit `width`/`minWidth`/`maxWidth`, `ellipsis` with full-value tooltip, `nowrap`, and sticky left/right cells. Wide tables (`>= 8` columns) automatically sticky-fix the first and last columns and scroll horizontally in a smooth, contained wrapper. Tokens and guidelines are documented in `DESIGN.md`, and `ExperimentsListPage` is migrated to semantic widths/ellipsis with no squeezed name column.
- **Container selection policy and drawer cleanup (UX-GL-03)**: codify centered `ElDialog` for focused creation/edit/confirm/wizard tasks, right-side `ElDrawer` only for lightweight read-only context previews (audit log detail), and full pages for heavy detail/multi-table workspaces. Migrate the five misused drawers:
  - experiment layer management becomes an independent `/experiments/layers` page with a centered create dialog (no list+form drawer);
  - member project-role assignment becomes a centered 560px dialog scoped to that member's assignments;
  - gate run detail becomes an independent `/eval/gates/:id` page (no drawer-on-dialog stacking);
  - Autopilot run detail becomes a wide centered detail dialog with the two-column SERP diff;
  - eval round judgment drilldown becomes a centered 820px dialog with lighter per-item surfaces.
  - `AdminAuditPage` keeps the single approved read-only drawer. A source guard rejects any new `ElDrawer` outside that allowlist.
- **Form hierarchy, de-nesting and integrated controls (UX-GL-04)**: add `FormSection`, `AdvancedJsonDisclosure` (default-collapsed low-emphasis JSON) and `PercentRangeControl` (single compound dual-range + inline percentage inputs + bucket summary) plus shared form/surface CSS (`sl-surface-muted`, form section headings, grid modifiers, no nested card borders). Refactor the named offenders: `ExperimentsNewPage` (sections, muted variant surfaces, composite traffic range, collapsed raw JSON), `EvalGatesPage` create dialog, `RulesRulesetDetailPage` rule dialog, `EvalSettingsPage` lock block, `AdminProjectsPage` dialog, and the migrated detail dialogs/pages. Forms with more than five fields are grouped into 2-4 semantic sections, card/surface nesting is at most one level (zero outer cards inside dialogs), and all JSON/raw engineer fields move into `AdvancedJsonDisclosure`.
- **Localization and guards**: add mirrored `zh-CN` and `en-US` keys for all new copy/selectors; add component and source-level tests for time window math/rendering, DataTable widths/sticky/ellipsis, drawer allowlist, form primitives,/nested-card regression and migrated page flows; update existing tests where drawer interactions become routes or dialogs.

## Capabilities

### New Capabilities

- `web-console/global-ux-standards`: reusable web-console primitives and enforceable behavior for unified time-window selection/metric time attribution, semantic DataTable column widths and sticky horizontal scrolling, container selection with drawer restrictions, and non-nested sectioned forms with integrated range/advanced-JSON controls.

### Modified Capabilities

- `web-console/workspace-pages`: experiment layer management moves from the list-page drawer to `/experiments/layers` plus a centered create dialog, while experiment list columns follow the semantic-width/sticky table contract; new-experiment form keeps its workspace context but adopts sectioned non-nested form surfaces.
- `web-console/eval-streamlined-workflow`: gate detail closure actions move from a right-side drawer to the independent `/eval/gates/:id` page; the create-gate dialog is grouped into semantic sections without nested cards, and the round judgment drilldown becomes a centered dialog.
- `web-console/telemetry-and-autopilot`: Autopilot run detail and its visual SERP diff move from the 760px right drawer to a wide centered dialog; the new-experiment traffic range uses the integrated percentage/bucket control.
- `web-console/admin-forms-and-onboarding`: member project-role assignment moves from a right-side drawer listing the whole project to a centered 560px dialog scoped to the selected member.
- `autopilot-cockpit`: run detail and visual SERP comparison are hosted in a centered wide dialog instead of a drawer, preserving readable source/preview/error sections, raw-debug disclosure and all actions/selectors.

## Impact

- **Web UI kit/styles**: new `TimeRangeFilter.vue`, `TimeWindowBadge.vue`, `FormSection.vue`, `AdvancedJsonDisclosure.vue`, `PercentRangeControl.vue`; updates to `DataTable.vue`, `MetricTile.vue`, `types.ts`, `index.ts`, `tokens.css`, `primitives.css`, `el-overrides.css`.
- **Web pages/components**: `OverviewPage.vue`, `CasesOverviewPage.vue`, `CasesClusterDetailPage.vue`, `ExperimentsListPage.vue`, new `ExperimentsLayersPage.vue`, `ExperimentsNewPage.vue`, `AdminMembersPage.vue`, `EvalGatesPage.vue`, new `EvalGateDetailPage.vue`, `EvalRoundDetailPage.vue`, `AutopilotPage.vue`, `RulesRulesetDetailPage.vue`, `EvalSettingsPage.vue`, `AdminProjectsPage.vue`, `router.ts`, `navigation.ts`.
- **Web utilities/composables/tests/locales**: `utils/timeWindow.ts`, `composables/useTimeWindow.ts`, `locales/zh-CN.ts`, `locales/en-US.ts`, updated experiment/eval/autopilot/admin tests plus new global UX standard tests.
- **Docs**: `DESIGN.md`, `AGENTS.md`, `openspec/specs/verqua-architecture.md` (foundation notes; archive sync applies the spec deltas above).
- **No backend/API/schema changes**: all time-window endpoints already accept `days` where adopted; 180-day support remains subject to backend validation in module changes.
