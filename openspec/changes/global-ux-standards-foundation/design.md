# Design

## Context

- The web console has a Vercel-aligned `ui-kit` (`tokens.css`, `primitives.css`, `el-overrides.css`) and a small set of pure Vue primitives. `DataTable` currently exposes only `width` and is consumed only by `ExperimentsListPage.vue` (11 columns, no widths). `.sl-card .sl-card` currently keeps a visible nested border, and several high-traffic forms put cards inside cards or dump 10+ fields into one `.sl-form-grid`.
- Global source scan finds exactly six `ElDrawer` usages: `AutopilotPage.vue` (760px), `AdminAuditPage.vue` (520px, read-only), `AdminMembersPage.vue` (480px), `EvalGatesPage.vue` (660px and it also opens a centered SERP dialog), `EvalRoundDetailPage.vue` (560px), and `ExperimentsListPage.vue` (460px). Only `AdminAuditPage.vue` fits the read-only peek use case.
- Existing window state is inconsistent: `OverviewPage.vue` hard-codes `days: 7`; `CasesOverviewPage.vue` uses an ad-hoc native select with `[7, 14, 30]`; `CasesClusterDetailPage.vue` calls cluster verification with a fixed `{ days: 7 }`. Backend endpoints for Overview, Cases overview and cluster verification validate `days` up to 90 today, so 180-day rendering must be supported by the component while pages only expose presets their API accepts.
- Web tests mount routed pages under jsdom (`apps/web/src/test/helpers.ts`) and already include static source guards (`terminology.test.ts`, `experiments-new-ux.test.ts`). Locale parity is enforced by `i18n.test.ts` (same keys, same placeholders, no CJK in `en-US`). `ui-kit` components are written as pure props/slots/emits.
- Existing specs mention the old drawer-based flows (experiments layer drawer, gate detail drawer, Autopilot detail drawer, new-experiment split controls); this change updates those capability deltas in the same change.

## Goals / Non-Goals

**Goals:**

- Introduce pure, reusable UI primitives and utilities for time windows, semantic DataTable columns, container tokens and sectioned/non-nested forms.
- Migrate the five misused drawers and the named form/table offenders from Chapter 0 of `docs/ux-walkthrough-issues-and-requirements.md` without breaking existing routes, API payloads or functional `data-test` selectors.
- Add source and component guards that prevent reintroducing drawers or unlabelled window primitives in shared UI.
- Keep every new user-visible string localized in `zh-CN` and `en-US`.

**Non-Goals:**

- No backend, API contract or database schema changes. Remaining pages gain time-window controls in their module changes when the backing endpoint supports `days`.
- No implementation of the module-specific Chapters 1-7 features (Overview scope removal/health redesign, Workbench AI diagnostics and version switching, Autopilot status tabs/decision stream simplification, Eval query-set portrait/arbitration split/settings tabs, Cases PV unification and AI query expansion, Rules business-intent buckets/shop/category hierarchy, Experiments wizard dialog conversion and column convergence). Where those chapters also touch a page migrated here, their future changes will build on these primitives.
- No removal of `AdminAuditPage`'s read-only audit detail drawer and no change to Element Plus as the dialog/drawer library.

## Decisions

### 1. Time-window contract and adoption

- **Pure utilities** (`apps/web/src/utils/timeWindow.ts`):
  - `TIME_RANGE_PRESETS = [7, 14, 30, 90, 180] as const` (7 is default), with `resolveUtcTimeWindow(days, now = new Date())` returning the current UTC day window `[today - (days - 1) days, today]` plus `previous_from`/`previous_to` for the equal-length prior window. Formatting dates as `YYYY-MM-DD` for labels prevents timezone drift vs backend UTC day boundaries.
  - `clampTimeWindowDays(days, presets)` or equivalent helper validates integer presets and falls back to the default; `windowRangeText`/`windowDaysText` are pure formatting helpers.
- **Localized composable** (`apps/web/src/composables/useTimeWindow.ts`): wraps `ref(initialDays)` with `window`, localized `presetLabel(days)` and `windowLabel(from?, to?, days?)` using `vue-i18n`, so `ui-kit` can remain i18n-free.
- **`TimeRangeFilter.vue`** (ui-kit, pure): renders a segmented radio group of preset buttons and a visible window range line (`data-test="time-range-window"`), supports `modelValue`, `presets`, `from`/`to` override, `formatPreset`, `formatWindow`, `disabled`, `size`, `testId`, emits `update:modelValue` + `change`. Each option gets `data-test="time-range-option-<days>"`. Uses `role="radiogroup"`/`aria-checked`, keyboard focus via native buttons. Defaults are engine-level; pages pass localized labels. Clicking the active option does not re-emit.
- **`TimeWindowBadge.vue`** (ui-kit, pure): compact badge for card subheaders, table headers and detail panels (`label`, optional `tone: "window" | "snapshot"`). Snapshot labels use the snapshot tone and wording from locales.
- **`MetricTile.vue`**: add optional `windowLabel?: string`; when present render it as `.metric-tile__window` with `data-test="metric-window"`. Existing callers remain valid; migrated metric surfaces pass the label, and snapshot-based counts pass a snapshot label.
- **Adoption in this foundation**:
  - `OverviewPage.vue`: replace the fixed `days: 7` in the overview request with a reactive `days` ref controlled by `TimeRangeFilter` (`data-test="overview-time-range"`), using backend-supported presets `[7, 14, 30, 90]`; keep `data.window` display and provenance.
  - `CasesOverviewPage.vue`: replace the native select with `TimeRangeFilter` inside a wrapper preserving `data-test="overview-window"` and existing 7-day default; pass `days.value` to `getCasesOverview`.
  - `CasesClusterDetailPage.vue` verification panel: add the shared compact selector (`data-test="cluster-verification-window"`), keep default 7, pass selected days to `getClusterVerification`, and show window attribution on verification metrics; do not change verification backend shape.
  - i18n keys live under `common.timeRange` (`preset`, `window`, `windowWithDays`, `ariaLabel`) and `common.metricWindow` (`snapshot`, `snapshotAt`, `windowHint`), mirrored in both locales.

### 2. DataTable widths, ellipsis and sticky scrolling

- **Column type extensions** in `ui-kit/types.ts`:
  - `DataTableColumnSemantic = "name" | "query" | "status" | "metric" | "time" | "actions" | "tag" | "number"`;
  - `semantic?: DataTableColumnSemantic`, `width?: string | number`, `minWidth?: string | number`, `maxWidth?: string | number`, `ellipsis?: boolean`, `nowrap?: boolean` (defaults to `true` for body cells), `sticky?: "left" | "right"`;
  - Export `DATA_TABLE_COLUMN_WIDTHS` semantic presets: name `260px` (min `240px`), query `240px`, status `112px`, metric `136px`, time `172px`, actions `148px`, tag `180px`, number `96px`. Explicit `width`/`minWidth` override semantic values. `name`/`query` columns imply `ellipsis: true`.
- **Rendering**: compute resolved column style (width/minWidth/maxWidth) applied to both `th` and `td`; resolved ellipsis/nowrap/sticky classes applied to `th`/`td`. For ellipsis cells (including custom slots), wrap content in `<span class="sl-table__ellipsis" :title="displayValue(row[column.key])">` so the full value is accessible via native tooltip; keep custom slot semantics intact. For non-ellipsis slots, preserve raw markup.
- **Wide-table behavior**: prop `autoStickyWide?: boolean` default `true`. When `columns.length >= 8` (threshold > 7), add `sl-table-wrap--wide` and auto-pin the first column left and last column right unless a column declares explicit `sticky` (`"none"` is not needed; explicit sticky on any column still works, explicit override applies to that column only). `DataTable` emits root classes/data attributes (`data-sticky`) for testing.
- **CSS** (`primitives.css`): `.sl-table-wrap { max-width: 100%; overflow-x: auto; overscroll-behavior-x: contain; scroll-behavior: smooth; -webkit-overflow-scrolling: touch; }`; body cell `white-space: nowrap`; `.sl-table__ellipsis` single-line ellipsis; sticky left/right cells `position: sticky`, z-index with header above body, opaque `var(--surface)` / `var(--surface-raised)` backgrounds, hover row background applied to sticky cells, subtle edge shadow. Ensure table/cell styles do not force page-level horizontal overflow.
- **`ExperimentsListPage.vue`** migration: switch every column to a semantic preset and explicit widths (`name` semantic name at 260px with ellipsis + RouterLink title, status/time/actions fixed no-wrap, policy/lift/traffic columns assigned appropriate widths); because it has 11 columns, the wrapper scrolls horizontally with first/last pinned. Column convergence to 7-8 columns remains UX-EX-02 in the Experiments module.
- Add guideline section to root `DESIGN.md` and note semantic presets in ui-kit docs/tests.

### 3. Container selection and drawer migrations

- **Tokens** (`tokens.css`): `--dialog-sm: 480px`, `--dialog-md: 560px`, `--dialog-lg: 680px`, `--dialog-xl: 820px`, `--dialog-2xl: 960px`, `--drawer-peek: 520px`. Dialog widths in migrated flows use these values directly or via CSS variables; no new drawer widths beyond `--drawer-peek`.
- **Guard**: new static test scans `apps/web/src/pages/**/*.vue` and `apps/web/src/components/**/*.vue` for `ElDrawer` imports/rendering and allowlists only `pages/admin/AdminAuditPage.vue`. Source files in ui-kit must not mention `ElDrawer`. This is a mechanical guard rather than an eslint rule because the project has no custom lint setup.
- **Experiments layers → page + dialog**:
  - New route `/experiments/layers` (`name: "experiments-layers"`, `meta.module: "experiments"`), new `pages/experiments/ExperimentsLayersPage.vue`; sidebar item under experiments with `data-test` nav coverage (existing `nav.sidebar.experiments.layers` key added to both locales). `ExperimentsListPage` header button becomes a `RouterLink` preserving `data-test="experiment-layers-open"`.
  - Layer page loads `listLayers` and per-layer `getLayerOccupancy(layer.id, { project_id })` in parallel (tolerate occupancy failure per row), renders name/description/salt/running count/occupancy bar; create action opens centered `ElDialog width="480px"` with name/description/salt form; preserves `experiment-layer-name`, `experiment-layer-description`, `experiment-layer-salt`, `experiment-layer-submit`, `experiment-layer-error` and success/error messages. Existing drawer `experiment-layers-panel` data-test moves to new page container for compatibility.
- **AdminMembers project roles → centered dialog**:
  - Replace `ElDrawer` with `ElDialog width="560px"` (`data-test="member-project-dialog"`, keep `member-project-drawer` class? No—rename tests; `openProjects` resets dialog state and loads current member's project role rows).
  - Dialog focused on selected member: project select (`project-member-project`), role select (`project-member-role`), assign button (`project-member-assign`), and `project-member-list` filtered to rows whose `user_id === activeMember.user_id` with remove action. No listing of unrelated project members. Keep remove confirmation text/behavior and `project-member-remove-<userId>` selectors. Update `adminMembers.projectDrawerTitle` key text to dialog semantics or add `projectDialogTitle` and keep key parity.
- **Eval gate detail → independent page**:
  - New route `/eval/gates/:id` (`name: "eval-gate-detail"`, `meta.module: "eval"`) and `pages/eval/EvalGateDetailPage.vue`; list row action (`gate-detail-<id>`) navigates via router instead of opening drawer. Page loads `evalApi.getGate(id)`, preserves polling for running statuses, metric tiles, threshold check table, regressed query table, pass CTA panel, SERP diff dialog, raw debug disclosure, push-to-cases and sandbox links. Move relevant state/logic out of `EvalGatesPage` (or extract shared helpers) so list page remains create + filter only; close/polling cleanup on unmount. Preserve `data-test="gate-detail-page"` and page-level selectors; update eval tests to mount route `/eval/gates/gate-1` (helpers support direct mount).
  - Create-gate dialog uses `FormSection`s (target/method/thresholds) with existing data-test fields and payload.
- **Autopilot run detail → wide centered dialog**:
  - Replace `ElDrawer size="760px"` with `ElDialog width="960px" top="5vh"` and a scrollable `.autopilot-detail` body; preserve `data-test="autopilot-detail-drawer"`? Rename to `data-test="autopilot-detail-dialog"` and update tests if needed; preserve all inner selectors (`autopilot-preview`, raw debug `<details>`, triage/brief, steps, actions). Full-width `SerpDiffPanel` instead of cramped narrow layout; use muted flat sections (no `.sl-card` borders inside dialog) and `AdvancedJsonDisclosure` for raw debug.
- **Eval round judgment drilldown → 820px centered dialog**:
  - Replace `ElDrawer size="560px"` with `ElDialog width="820px"` (scrollable body). Item cards inside dialog become muted flat sections (`sl-surface-muted`), manual judgment sub-block flat without `.sl-card`; preserve `judgment-drawer` selector as an alias? To minimize test churn keep `data-test="judgment-drawer"` on dialog body and add `data-test="judgment-dialog"` on dialog; tests can still query the body. Keep `manual-grade-*`, `manual-reason-*`, `manual-submit-*`, `promote-item-standard-*` and actions.
- **Audit detail stays**: `AdminAuditPage.vue` keeps `ElDrawer size="520px"` as the sole allowlisted read-only peek; optionally swap its nested cards to muted sections if needed without changing behavior.

### 4. Form primitives and de-nesting

- **Shared components**:
  - `FormSection.vue`: props `title`, `description?`, `step?`, `testId?`; slots default/actions; renders header with optional numbered step badge and title/description, body slot; `.sl-form-section` spacing/divider CSS.
  - `AdvancedJsonDisclosure.vue`: props `title`, `testId?`, `open?: boolean = false`, `value?: unknown`, default slot; renders `<details class="sl-advanced-json">` (not open by default), summary with low-emphasis label, slot or pretty-printed `<pre class="sl-textarea">`; keeps native `<details>` semantics for tests (`attributes("open")` undefined).
  - `PercentRangeControl.vue`: props `startPct`, `endPct`, `min=0`, `max=100`, `step=1`, `bucketSummary?`, `startLabel`, `endLabel`, test id props; emits `update:startPct`/`update:endPct`/`change`. Renders one `.percent-range-control` block with: dual native range inputs (or a single semantic dual-thumb track) carrying `startSliderTestId`/`endSliderTestId`, two inline percentage number inputs carrying `startInputTestId`/`endInputTestId`, and a one-line live bucket summary. Clamps to bounds and keeps `start <= end`; raw bucket inputs are not part of this component (they live in `AdvancedJsonDisclosure` in the page). Existing native range input selectors remain operable for jsdom tests.
  - CSS in `tokens.css`: `--surface-muted` light `#f5f5f5` / dark `#111111` (or alias to `--surface-raised`/inset as visually appropriate).
  - CSS in `primitives.css`: `.sl-surface-muted` (no border/shadow, muted background, radius md, padding); `.sl-form-section` + heading styles; `.sl-form-grid--compact`, `--two`, `--three`, `.sl-form-field--full`; `.sl-advanced-json`; `.sl-segmented`; flatten `.sl-card .sl-card` (and `.sl-card .sl-surface-muted` stays muted) to border 0/box-shadow none/muted surface so untouched nested cards stop showing box-in-box; `.sl-window-badge`, `.metric-tile__window`.
- **Page refactors**:
  - `ExperimentsNewPage.vue`: wrap form regions in `FormSection`s (basic info, traffic allocation, variants/pipelines, guardrails/query set); remove nested `.sl-card` inside variants/pipeline blocks in favor of `.sl-surface-muted` and flat sub-sections (no nested surfaces); replace split percentage inputs/sliders with `PercentRangeControl` preserving `experiment-range-percentage`, `experiment-range-start-pct`, `experiment-range-end-pct`, `experiment-range-start-slider`, `experiment-range-end-slider`, `experiment-range-conversion`; raw bucket inputs remain in `AdvancedJsonDisclosure` (`data-test="experiment-range-advanced"`, `experiment-range-start`, `experiment-range-end`); query-set raw/algorithmParams JSON move into `AdvancedJsonDisclosure` (preserve existing data-test on disclosure wrappers: `experiment-query-set-raw`, `experiment-query-set-preview-advanced`, `experiment-query-set-advanced`, `experiment-variant-advanced-*`, `experiment-variant-algorithm-params-*`); preserve workspace + summary rail and all create/prefill/plan flows.
  - `EvalGatesPage.vue` create dialog: group fields into 3 `FormSection`s (target, method/baseline, thresholds); no nested cards; preserve all form selectors.
  - `RulesRulesetDetailPage.vue` rule dialog: group into 3 `FormSection`s (trigger, intervention payload, advanced settings); raw JSON fallback inside `AdvancedJsonDisclosure` (`rule-advanced-fallback` preserved); no nested cards; keep every payload field/serializer/data-test.
  - `EvalSettingsPage.vue`: lock status nested `.sl-card` becomes `.sl-surface-muted`; remaining page cards stay sibling page sections (no nested cards). Add no new tab behavior (EV-08 later).
  - `AdminProjectsPage.vue` dialog: 3 `FormSection`s (basic identity, connectors, approval policy); no nested cards; preserve selectors and payload.
  - Migrated dialogs (`AutopilotPage`, `EvalRoundDetailPage`, `AdminMembersPage`, `ExperimentsLayersPage` create dialog) contain no `.sl-card` outer card frames; use flat sections/muted surfaces.
- **Compatibility**: all existing `data-test` selectors and submit payload fields retained or moved to the new page/dialog element with the same selector. Where a test must change (drawer → route/dialog), update it minimally to assert the new container and preserved behavior.

### 5. Localization and source guards

- Add locale keys in both `zh-CN.ts` and `en-US.ts` with matching placeholders and no CJK in `en-US`: `common.timeRange.*`, `common.metricWindow.*`, `nav.sidebar.experiments.layers`, experiments layer page copy, gate detail page copy, member dialog title tweaks, new form section titles/descriptions/advanced JSON labels and window/selector aria labels. Reuse existing keys where already present to minimize churn.
- New tests:
  - `apps/web/src/global-ux-standards.test.ts` (or split): UTC window math (7/30/180, previous window, UTC day boundary), `TimeRangeFilter` emits/rendering/window label, `TimeWindowBadge`, `MetricTile` windowLabel, `DataTable` semantic widths/ellipsis title/no-wrap/8-col auto sticky/7-col no auto sticky/explicit override/sticky backgrounds, `FormSection`, `AdvancedJsonDisclosure` collapsed default, `PercentRangeControl` bidirectional updates and clamping.
  - Source guard (in same file or `ux-standards-guard.test.ts`): `ElDrawer` allowlist only `pages/admin/AdminAuditPage.vue`; `ui-kit` has no Element Plus drawer import; migrated dialog files do not contain nested `.sl-card` markup (bounded source pattern); `TimeRangeFilter`/`DataTable` exported from ui-kit index; locale parity covered by existing `i18n.test.ts`.
  - Update `experiments-flow.test.ts` (layer management route + dialog + column attributes), `admin-members-confirm.test.ts`/`admin-rbac-gateways.test.ts` (dialog), `eval-flow.test.ts` and `eval-streamlined-workflow.test.ts` (gate detail route page), `autopilot-cockpit.test.ts` (detail dialog still contains preview/raw debug), `cases-workflow.test.ts` (Cases overview window filter control preserving test ID), `cases-governance.test.ts` (cluster verification window request), `experiments-new-ux.test.ts` / `experiments-flow.test.ts` (integrated range + advanced disclosure still work), `overview-command-center.test.ts` (days from selector).

## Risks / Trade-offs

- **Backend `days` cap**: Overview/Cases/verification APIs validate up to 90, so exposing 180 there would 422. Mitigation: `TimeRangeFilter` supports 180 but these three pages pass supported presets `[7, 14, 30, 90]`; the standard documents 180 as conditional on API support and module changes enable it when backend allows.
- **Sticky columns in `<table>`**: `position: sticky` on `th`/`td` works inside overflow wrapper but needs opaque backgrounds and z-index; ellipsis in auto-layout tables can require `max-width`/fixed width. Mitigation: apply resolved width/minWidth/maxWidth to cells, wrap ellipsis in inner span, test via unit tests and verify in browser at 1280–1440px; if a custom slot needs different overflow it can opt out with `ellipsis: false`.
- **Drawer migration breaks existing flows/tests/habits**: gate detail becomes a route (needs direct URL/module guard/polling cleanup), Autopilot/EvalRound become dialogs (state/scroll/close semantics). Mitigation: preserve data-test selectors and API calls, add direct-route tests, keep dialog state bound to existing refs, and update tests in the same change.
- **CSS flattening of `.sl-card .sl-card` affects untouched pages**: this is intentional visual de-nesting; pages relying on nested card dividers may look flatter. Mitigation: nested blocks use `--surface-muted` and spacing; run widescreen/narrow responsive checks and existing web tests; module changes can adopt `FormSection` incrementally.
- **`PercentRangeControl` with two native range inputs**: overlapping range thumbs need careful pointer/keyboard handling in real browsers. Mitigation: preserve accessible labels/keyboard support on each input, keep inputs operable in jsdom tests, and visually verify dual-handle behavior; if pointer handling is unreliable, use Element Plus range slider semantics while keeping test-visible inputs. (Implementation will implement and test both input events and rendering.)
- **Locale key growth**: new keys must be mirrored exactly. Mitigation: add both locales in the same task and rely on `i18n.test.ts` + `terminology.test.ts`.

## Migration Plan

1. Land shared primitives/styles/utilities and their tests first (no page behavior change except `MetricTile` optional prop and `.sl-card` flattening CSS).
2. Migrate time-window adoption on Overview/Cases surfaces and add tests.
3. Migrate DataTable and ExperimentsList columns; add source guard.
4. Migrate the five drawers to pages/dialogs, update router/navigation/locales and flow tests.
5. Refactor named forms to sectioned non-nested layouts with integrated range/advanced JSON; update tests.
6. Run `pnpm --filter @verqua/web test`, `pnpm --filter @verqua/web typecheck`, `pnpm --filter @verqua/web build`; run `openspec validate global-ux-standards-foundation --strict` and update docs (`DESIGN.md`, `AGENTS.md`, `openspec/specs/verqua-architecture.md`).
7. Rollback: UI-only change; revert this branch/commit set. No database or API compatibility concerns.

## Open Questions

- None blocking. Whether module-specific pages expose a 180-day preset depends on their backend API validation at the time of that module change.
