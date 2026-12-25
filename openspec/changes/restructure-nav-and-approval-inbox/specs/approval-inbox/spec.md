# Spec Delta

## Purpose

Aggregates production-impacting, high-signal approvals and urgent online alerts across modules into a single zero-schema read-only inbox backed by a global top-bar bell entry and an immersive Master-Detail workspace where operators review and clear items in place via existing business APIs.

## ADDED Requirements

### Requirement: Top-Bar Approval Inbox Bell Entry and Badge
The Web console SHALL render an independent Bell icon button and numeric badge in the top bar right utility area, visually separated from the 5 business nav tabs, navigating directly to `/inbox` without an `ElDrawer`. The badge MUST hide at `total_pending === 0`, use danger styling when `urgent_count > 0` (P0 guardrail alerts), use accent styling for P1/P2 only, and show an active state on `/inbox`.

#### Scenario: Zero pending shows neutral bell without badge
- **WHEN** `GET /api/inbox/summary` returns `total_pending: 0` and `urgent_count: 0`
- **THEN** the top-bar Bell trigger renders without a numeric badge or red dot

#### Scenario: P0 guardrail alert renders danger badge
- **WHEN** `GET /api/inbox/summary` returns `total_pending: 3` and `urgent_count: 1`
- **THEN** the Bell badge displays `3` with danger styling, and clicking the trigger navigates directly to `/inbox` without opening any `ElDrawer`

#### Scenario: P1 or P2 items only render accent badge
- **WHEN** `GET /api/inbox/summary` returns `total_pending: 2` and `urgent_count: 0`
- **THEN** the Bell badge displays `2` using accent styling rather than danger red

#### Scenario: Store refreshes on key lifecycle events and silences non-approvers
- **WHEN** a user logs in, switches projects (including all-projects mode), enters `/inbox`, or completes an approval action — or when an `annotator` loads any page
- **THEN** `useInboxStore` refreshes the summary automatically, and roles without approval permissions silently receive `total_pending: 0` with zero `403` errors

### Requirement: Cross-Module High-Signal Approval Inbox BFF API
The API host SHALL expose read-only `GET /api/inbox/summary` and `GET /api/inbox/items` (mirrored on `/v1/inbox/*`) honoring `project_id` and `scope=project|all` (admin-only). With zero DB schema changes or cross-package Drizzle imports, it MUST strictly aggregate `guardrail` (P0), `release` (P1), `change_request` (P1, admin/project_admin only), and `autopilot` (P2), excluding routine `cases` and `eval` tasks.

#### Scenario: Summary and items aggregate only the 4 high-signal categories
- **WHEN** an owner has open `exp_alerts`, pending `rule_releases`/`rule_pipeline_versions`, pending `change_requests`, pending Autopilot decisions (`awaiting_adoption`, `model_track_recommended`, `gate_passed`) or AI suggestions, plus pending case attributions and eval arbitrations
- **THEN** `/api/inbox/summary` and `/api/inbox/items` return counts and normalized items (`id`, `category`, `sub_type`, `priority`, `title`, `summary`, `project_id`, `project_name`, `submitted_by`, `created_at`, `status`, `can_act`, `cannot_act_reason?`, `target_route`, `meta`) sorted `P0 > P1 > P2` then newest first, excluding `cases` and `eval` queues

#### Scenario: Dual-review self-submission marks item non-actionable
- **WHEN** a project uses `dual_review` and the requesting user submitted a pending release
- **THEN** the returned inbox item sets `can_act: false` and `cannot_act_reason: "dual_review_self_submitted"`

#### Scenario: Handled filter returns last 7 days
- **WHEN** a caller requests `GET /api/inbox/items?state=handled&limit=50&offset=0`
- **THEN** the endpoint returns items decided, acknowledged, or resolved within the past 7 days scoped to eligible modules and roles

#### Scenario: Disabled modules and non-admin callers degrade cleanly
- **WHEN** `experiments` is disabled and an `editor` calls `/api/inbox/items`
- **THEN** `guardrail` and `change_request` categories are omitted silently with HTTP `200` and zero `403` responses

#### Scenario: Single source failure isolates degradation
- **WHEN** querying one category throws an unexpected error while other categories succeed
- **THEN** the endpoint returns HTTP `200` with healthy categories and lists the failed category in `degraded_categories`

### Requirement: Zero-Fork Approval Write Delegation
The inbox MUST NOT introduce a second set of approval, rejection, adoption, triage, acknowledge, or pause write endpoints. All mutations performed from `/inbox` MUST invoke existing business endpoints directly, preserving `dual_review` / `self_review` / `gate_auto_admit` policies, human-only session checks, audit logs, domain events, and webhooks.

#### Scenario: Release and pipeline mutations reuse rules endpoints
- **WHEN** an operator approves or rejects a release or pipeline version from `/inbox`
- **THEN** the client calls `/api/rules/releases/:version/{approve,reject}` or `/api/rules/pipeline/versions/:version/{approve,reject}` directly and enforces `dual_review`

#### Scenario: Change-request, Autopilot, and guardrail mutations reuse native endpoints
- **WHEN** an operator acts on a change request, Autopilot run, or guardrail alert from `/inbox`
- **THEN** the client calls `/api/platform/change-requests/:id/{approve,reject,apply}`, `/api/rules/autopilot/runs/:id/{adopt,dismiss,submit-approval,triage}`, `/api/experiments/alerts/:id`, or `/api/experiments/alerts/:id/pause-experiment` directly, preserving human session enforcement and audit trails

### Requirement: Immersive Master-Detail Inbox Workspace
The Web console SHALL provide an authenticated `/inbox` route rendered full-width without the left business navigation sidebar, structured as a responsive Master-Detail workspace (`340px–380px` scrollable left queue on desktop, list/detail toggle on narrow viewports). It MUST show only eligible category tabs, a `待处理` / `最近已处理` (7-day) switch, `P0 > P1 > P2` recency sorting, `↑`/`↓` keyboard navigation, and URL deep-link sync (`/inbox?category=<cat>&item_id=<id>`).

#### Scenario: Deep link selects matching category and item
- **WHEN** a user opens `/inbox?category=release&item_id=release:rp-main-v2`
- **THEN** the workspace activates the `发布审批` tab and automatically selects and loads `release:rp-main-v2` in the right review pane

#### Scenario: Keyboard arrows traverse queue items
- **WHEN** the operator presses `ArrowDown` or `ArrowUp` inside `/inbox`
- **THEN** the active selection moves to the next or previous item in the visible list and loads its review panel

#### Scenario: Non-admin hides production change tab and all-projects shows project name
- **WHEN** an `editor` opens `/inbox`, or an admin views `/inbox` in all-projects mode
- **THEN** non-admins do not see the `生产变更` tab or any `403` error, and all-projects cards clearly display each item's project name

### Requirement: In-Place Review Panels and Continuous Clearout
Each of the 4 categories SHALL render an in-place review panel in the right pane without nested `.sl-card` borders, without `ElDrawer`, and without primary-view raw JSON. Completing any disposition action MUST show toast feedback, refresh the global inbox store to decrement the top-bar badge, remove the handled item from pending, auto-select the next pending item, and show a cleared empty state when none remain.

#### Scenario: Release panel shows diff, policy hint, and self-approval lock
- **WHEN** an operator selects a ruleset release (including `Main`/`Overlay` absorb or rollback) or pipeline release
- **THEN** the panel shows the target vs. active Diff, conflicts/gate results, active approval policy hint, disabled approve button when `!can_act`, approve/reject controls, and a fallback detail link

#### Scenario: Change-request and Autopilot panels reuse structured components
- **WHEN** an operator selects a change request or an Autopilot decision item
- **THEN** change requests display readable kind/resource/before→after fields with raw JSON in a default-collapsed `AdvancedJsonDisclosure`; Autopilot items display cluster context, diagnosis, readable rule summary, and `SerpDiffPanel` with one primary action and one secondary reject/dismiss action

#### Scenario: Approving an item decrements badge and advances selection
- **WHEN** an operator approves the first of two pending releases in `/inbox`
- **THEN** the UI shows a success toast, updates the Bell badge from `2` to `1`, removes the handled item, and auto-selects the second release

#### Scenario: Clearing the final item shows empty state
- **WHEN** the operator resolves the last remaining pending item in `/inbox`
- **THEN** the Bell badge disappears and the workspace displays a localized cleared empty state with shortcut links to Overview and enabled modules

#### Scenario: One-click experiment pause uses centered ElDialog with required reason
- **WHEN** an operator clicks pause on a P0 guardrail alert in `/inbox`
- **THEN** a centered `ElDialog` requires a non-empty reason before calling `/api/experiments/alerts/:id/pause-experiment`, never using an `ElDrawer`
