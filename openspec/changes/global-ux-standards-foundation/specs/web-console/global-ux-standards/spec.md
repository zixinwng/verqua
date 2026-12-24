# web-console/global-ux-standards Specification

## Purpose

Define shared, enforceable web-console UX standards for time-windowed metrics, semantic data-table widths, container selection and non-nested form composition so every module delivers a consistent, legible and accessible operator experience.

## ADDED Requirements

### Requirement: Unified Time-Window Selector
Surfaces showing window-based aggregate metrics SHALL provide a consistent selector with 7/14/30/90/180-day presets where the backing API supports the range. The selector MUST visibly show the selected period and its UTC from/to dates, and changing the window MUST refresh all metrics on the surface.

#### Scenario: Selecting a window refreshes metrics and labels
- **WHEN** an operator changes a surface's time-window selector from 7 to 30 days
- **THEN** the surface requests metrics with `days=30`, refreshes the displayed values, and shows both the 30-day label and the corresponding from/to dates

#### Scenario: Unsupported presets are not offered
- **WHEN** a surface's backing API validates `days` up to 90
- **THEN** its selector offers 7/14/30/90 days and omits the 180-day option instead of sending an invalid request

### Requirement: Metric Time Attribution and Snapshot Labeling
Every windowed metric card, table column or detail panel MUST carry an explicit time attribution. Non-windowed snapshot or import metrics MUST be visibly labelled as snapshots or run-scoped values and MUST NOT reuse a live window label.

#### Scenario: Snapshot metrics are not mistaken for live windows
- **WHEN** a table or detail panel renders an imported snapshot or single-run count that has no live window parameter
- **THEN** its value is visibly labelled as a snapshot or run-scoped metric instead of reusing a live 7-day label

### Requirement: Foundation Time-Window Adoption
Overview search health, Cases overview and cluster verification SHALL use the shared selector and attribution in this foundation. Each surface MUST default to 7 days, keep its existing API contract, and pass the selected window to its metrics request.

#### Scenario: Overview health follows the selected window
- **WHEN** an operator selects 14 days on the Overview health section
- **THEN** the overview request includes `days=14` and the health header displays the 14-day window returned for that request

#### Scenario: Cases overview and verification follow the selected window
- **WHEN** an operator selects 30 days on Cases overview or cluster verification
- **THEN** the corresponding cases request includes `days=30` and the displayed metrics and window label reflect that selected period

### Requirement: Semantic DataTable Column Widths
The shared DataTable SHALL support semantic presets for names, queries, statuses, metrics, time values, tags, numbers and actions. Primary name/query columns MUST receive at least 220–280px and truncate to one line with a full-value tooltip; status, metric, time and action columns MUST use contextual fixed widths and no-wrap cells.

#### Scenario: Name column preserves breathing room and exposes full value
- **WHEN** a DataTable renders a long experiment or rule name in a semantic name column at 1280px width
- **THEN** the name cell keeps its configured minimum width, renders one ellipsized line, and exposes the complete text through a title tooltip

#### Scenario: Status, metric, time and action cells remain no-wrap
- **WHEN** a row renders status badges, metric values, timestamps and action buttons
- **THEN** those cells keep their contextual widths and single-line layout without vertical character stacking

#### Scenario: Explicit widths override semantic defaults
- **WHEN** a column declares both a semantic preset and an explicit `width` or `minWidth`
- **THEN** the explicit value is applied to the header and body cells

### Requirement: Wide DataTable Horizontal Scroll and Sticky Columns
A DataTable with eight or more columns SHALL automatically enable contained smooth horizontal scrolling and sticky-fix its first column left and last column right. Sticky cells MUST use opaque theme-aware backgrounds, preserve hover appearance and never cause page-level overflow; explicit column sticky settings MAY override the automatic choice.

#### Scenario: Eight-column table pins first and last columns
- **WHEN** a DataTable receives eight columns and more width than the viewport offers
- **THEN** its wrapper scrolls horizontally while the first column stays pinned left and the last column stays pinned right with visible cell backgrounds

#### Scenario: Narrow table does not auto-pin columns
- **WHEN** a DataTable receives seven or fewer columns without explicit sticky settings
- **THEN** no column is automatically pinned and the table renders without forced sticky offsets

### Requirement: Container Selection Policy
The console SHALL use centered dialogs for creation, editing, confirmation and wizard tasks; independent full pages for heavy detail, multi-tab, wide-table or two-column SERP-diff workspaces; and right-side drawers only for lightweight read-only context previews within a list.

#### Scenario: Focused task uses a centered dialog
- **WHEN** an operator creates or edits a resource from a list page
- **THEN** the task opens in a centered dialog and returns to the list context after completion

#### Scenario: Heavy detail uses a dedicated page
- **WHEN** an operator opens a workspace containing multiple KPIs, threshold tables and regressed-query tables
- **THEN** it renders as an independent route instead of a narrow drawer layered with another dialog

### Requirement: Drawer Allowlist and Prohibited Drawer Content
Drawers MUST NOT host a resource list plus creation form, multi-column wide tables, two-column SERP diffs, or open a second-level dialog. Only the read-only audit-log detail drawer is allowlisted by the foundation, and a source guard MUST reject any other drawer usage.

#### Scenario: Source guard rejects new drawer usage
- **WHEN** the web source guard scans Vue files for `ElDrawer` usage
- **THEN** only `AdminAuditPage.vue` is allowlisted and any other component importing or rendering `ElDrawer` fails the guard

#### Scenario: Audit log keeps the approved read-only drawer
- **WHEN** an operator opens an audit log row
- **THEN** the read-only detail drawer renders actor metadata and formatted detail without exposing edit or creation forms

### Requirement: Semantic Form Sections
Forms with more than five fields SHALL be divided into two to four semantic sections with a title and short subtitle. Primary fields such as name and description MUST appear first with full-row or compact-column widths, and low-frequency engineering parameters MUST be visually secondary.

#### Scenario: Large form is presented in semantic sections
- **WHEN** an operator opens a form containing more than five fields
- **THEN** the fields are grouped into semantic sections with headings and helper copy instead of one flat grid of inputs

### Requirement: Non-Nested Form Surfaces
Forms MUST use at most one visual outer border: nested card borders are forbidden, dialog bodies use zero outer card frames, and repeated groups or sub-blocks use muted surface fills instead of bordered cards.

#### Scenario: Nested cards are flattened
- **WHEN** a page, dialog or migrated detail panel renders repeated items or sub-blocks inside a form
- **THEN** child blocks use muted surfaces without nested card borders and dialog content introduces no outer card frame

### Requirement: Integrated Percentage Range Control
Wherever a slider and numeric inputs control the same range, they SHALL be one compound control with a dual-handle range slider, inline start/end percentage inputs and a live bucket-conversion summary. Raw bucket inputs MUST remain only inside a default-collapsed advanced disclosure, and existing test selectors MUST remain operable.

#### Scenario: Slider and percentage inputs stay synchronized
- **WHEN** an operator drags either range handle or edits a start/end percentage input in the compound control
- **THEN** the other representation and the live bucket summary update together, and submitting the form sends the converted raw bucket range

#### Scenario: Raw bucket edits stay in advanced disclosure
- **WHEN** an operator expands the advanced disclosure and edits raw bucket bounds
- **THEN** the percentage inputs, slider handles and summary update to the converted values while the advanced section remains collapsed by default

### Requirement: Low-Emphasis Advanced JSON Disclosure
When structured controls exist for a field, paired raw JSON or developer input SHALL live in a consistently styled advanced disclosure collapsed by default. Primary forms MUST keep the structured control in the main path, while the disclosure preserves round-trip editing and fallback selectors.

#### Scenario: Raw JSON is collapsed by default
- **WHEN** an operator opens a migrated rule, experiment or query-set form that has structured controls and a raw JSON fallback
- **THEN** the raw JSON block is rendered inside a closed disclosure and the structured control remains visible and editable

#### Scenario: Expanded fallback still round-trips
- **WHEN** an operator expands the advanced JSON disclosure and edits a supported fallback value
- **THEN** saving still parses the fallback and submits the equivalent structured payload
