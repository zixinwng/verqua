# web-console/telemetry-and-autopilot Specification

## Purpose

Give search operators an admin console for the telemetry data plane and a complete, readable review workflow for AI-generated rules in Autopilot, while keeping experiment traffic configuration approachable and free of encoding artifacts.

## Requirements

### Requirement: Telemetry Admin Navigation and Project Scope
The Web console SHALL expose an admin-only route `/admin/telemetry` (with `meta: { admin: true }`) and a sidebar entry under 系统设置. The page MUST present three tabs — ingest keys, HTTP pull sources and query metrics — scoped to the active search project and MUST reload lists when the active project changes. Non-admin roles MUST be redirected by the existing admin guard.

#### Scenario: Admin opens telemetry management
- **WHEN** an owner or admin navigates to `/admin/telemetry`
- **THEN** the sidebar entry is active and the page renders the ingest keys, HTTP pull sources and query metrics tabs for the active project

#### Scenario: Non-admin is blocked
- **WHEN** an editor navigates to `/admin/telemetry`
- **THEN** the existing admin guard redirects to `/overview` and the telemetry page is not rendered

#### Scenario: Project switch refreshes telemetry data
- **WHEN** the active project changes while the telemetry page is open
- **THEN** ingest keys and sources are requested with the new `project_id` and metrics explorer follows the new project

### Requirement: Ingest Key Management with One-Time Secret
The ingest key tab SHALL list project-filtered keys via `GET /api/telemetry/ingest-keys?project_id=`, create keys via `POST /api/telemetry/ingest-keys` with `{ project_id, name }` and revoke keys via `DELETE /api/telemetry/ingest-keys/:id`. After creation, the console MUST show the plaintext `vtk_` key once in a dialog with a copy button and a minimal `@verqua/sdk` `createTelemetryClient` snippet, and MUST NOT display full keys for existing rows.

#### Scenario: Create key shows one-time plaintext and SDK snippet
- **WHEN** an admin submits a new key name and the API returns `{ key: "vtk_...", item }`
- **THEN** a dialog displays the full `vtk_` key, a copy action writes it to the clipboard, and the dialog includes a `createTelemetryClient` integration snippet

#### Scenario: Existing keys expose only prefix
- **WHEN** the ingest key list is rendered from `GET /api/telemetry/ingest-keys`
- **THEN** each row shows only `key_prefix` and name, and revoking calls `DELETE /api/telemetry/ingest-keys/:id`

### Requirement: HTTP Pull Source Lifecycle via Change Requests
The sources tab SHALL manage project-scoped sources via `GET/POST/PATCH/DELETE /api/telemetry/sources` and submit production-affecting actions through `POST /api/telemetry/sources/:id/{activate,update,disable,sync}`. Each returned `{ change_request }` MUST show a submitted-approval notice linking to `/admin/approvals`, and sync runs MUST be viewable with watermark, status and result/error.

#### Scenario: Draft source can be edited and deleted directly
- **WHEN** a source is in `draft` status
- **THEN** the operator can save changes through `PATCH /api/telemetry/sources/:id` and delete it through `DELETE /api/telemetry/sources/:id` without a change request

#### Scenario: Activating a source submits a change request
- **WHEN** an admin clicks activate on a draft or disabled source
- **THEN** the console posts to `/api/telemetry/sources/:id/activate`, shows a success notice referencing the submitted approval request and renders a link to `/admin/approvals`

#### Scenario: Active source change, disable and sync go through approval
- **WHEN** an operator edits, disables or triggers a sync for an active source (sync includes `from`, `to` and `granularity`)
- **THEN** the console calls the corresponding `/update`, `/disable` or `/sync` endpoint and shows the change-request submitted notice instead of mutating the source directly

#### Scenario: Inspect sync runs
- **WHEN** an operator opens sync runs for a source
- **THEN** the console loads `GET /api/telemetry/sources/:id/sync-runs` and displays status, window, watermark, rows upserted and error for each run

### Requirement: Query Metrics Explorer with Provenance
The metrics tab SHALL query `GET /api/telemetry/metrics/queries` with `project_id`, optional `query` and/or `query_hash`, `from`, `to` and `granularity` (`hour` or `day`). Results MUST display PV, CTR, CVR and zero-result rate together with `source`, `known` and `updated_at` provenance, and entries with `known: false` MUST be shown as “无数据” with no fabricated zero metrics.

#### Scenario: Known query shows metrics and provenance
- **WHEN** the operator submits a query window and the API returns an item with `known: true` and buckets
- **THEN** the console lists each bucket's PV, CTR, CVR, zero-result rate, source and update time, plus the item's provenance sources and `updated_at`

#### Scenario: Unknown query renders no data
- **WHEN** the API returns an item with `known: false` and an empty `buckets` array
- **THEN** the console displays an explicit “无数据” state without rendering zero-valued metric rows

### Requirement: Autopilot Readable Suggestions and Review Actions
The Autopilot page SHALL render each suggestion with human-readable context: target cluster title or query, target ruleset name, suggested rule types and readable payload summaries, instead of raw IDs alone. Pending suggestions MUST provide accept and dismiss actions that call `POST /api/rules/ai/suggestions/:id/accept` and `/dismiss`, with a centered confirmation dialog allowing the operator to select or confirm the target ruleset before accepting.

#### Scenario: Suggestion row resolves readable context
- **WHEN** suggestions reference a known cluster and ruleset
- **THEN** the row shows the cluster title or source query, the ruleset name, rule type labels and formatted payload summaries

#### Scenario: Accept pending suggestion with ruleset selection
- **WHEN** an operator clicks accept on a pending suggestion, confirms the target ruleset and submits
- **THEN** the console posts `{ ruleset_id, accepted_indexes }` to `/api/rules/ai/suggestions/:id/accept`, closes the dialog, shows a success message and refreshes suggestions

#### Scenario: Dismiss pending suggestion with confirmation
- **WHEN** an operator clicks dismiss and confirms in the dialog
- **THEN** the console posts to `/api/rules/ai/suggestions/:id/dismiss` and refreshes the suggestion list

### Requirement: Autopilot Readable Runs and Structured Detail
The run list SHALL map `ruleset_id` to the ruleset name and display current step and status using readable Chinese labels. The run detail drawer MUST present `source`, `preview_snapshot` and `error` as structured readable cards and MUST place raw JSON under a default-collapsed “原始调试数据” section.

#### Scenario: Run list shows localized labels
- **WHEN** runs reference a known ruleset and a step/status code
- **THEN** the list displays the ruleset name and localized Chinese step and status labels rather than raw codes

#### Scenario: Detail drawer separates readable cards from raw JSON
- **WHEN** an operator opens a run with source, preview snapshot and error data
- **THEN** the drawer shows structured source, preview and error cards, and raw JSON is only inside a collapsed debug section

### Requirement: Experiment Traffic Range Percentage Controls
The new-experiment page SHALL let operators configure the traffic range as percentages (`0%–100%`) via inputs/sliders that convert bidirectionally to the submitted bucket range `range_start`/`range_end` (`0–10000`). Raw bucket inputs MUST remain available in a collapsible advanced section, applying an AI plan MUST keep both representations in sync, and validation MUST continue to enforce raw bucket bounds (`0 ≤ start < end ≤ 10000`).

#### Scenario: Percentage input converts to bucket range
- **WHEN** the operator enters 0% start and 25% end (or moves the sliders to those values)
- **THEN** the raw inputs show `0` and `2500`, and the created experiment payload submits `range_start: 0`, `range_end: 2500`

#### Scenario: Applying AI plan syncs both representations
- **WHEN** the AI plan has `traffic_share: 20` and the operator applies it
- **THEN** the raw range is `0`–`2000` and the percentage controls show `0%`–`20%`

#### Scenario: Raw advanced input updates percentages
- **WHEN** the operator edits the raw bucket range inputs in advanced settings
- **THEN** the percentage inputs and sliders reflect the converted percentage values

### Requirement: Experiment Separator Regression Fix
All user-visible separators on the new-experiment page — plan source, assignment unit, plan variants and query set dropdown options — MUST render the middle dot `·` consistently and MUST NOT render the mojibake character `路`.

#### Scenario: Rendered plan and dropdown use middle dot
- **WHEN** the AI plan result, assignment unit label, variant badges and query set dropdown render
- **THEN** their separator positions contain `·` and the rendered output contains no `路`
