# production-change-approval Specification

## Purpose

Gate production-impacting changes behind an auditable, human-approved change request queue so AI and automation can only propose changes while an authorized person explicitly confirms them.

## Requirements

### Requirement: Change Request Lifecycle and Payload
The platform SHALL persist project- or tenant-scoped change requests with `id`, `kind`, `risk_level` (`low | medium | high`), `title`, `summary`, JSON `diff`, JSON `payload`, proposer (`user | ai | automation`), `status`, `expires_at`, decision metadata and apply result. Status MUST follow `pending -> approved | rejected | expired` and `approved -> applied | failed`; rejected, expired and applied requests are terminal and MUST NOT be applied.

#### Scenario: Pending request is approved and applied
- **WHEN** a pending request is approved by an authorized human and its apply handler succeeds
- **THEN** its status moves to `approved` then `applied` with `decided_by`, `decided_at`, `applied_at` and handler result recorded

#### Scenario: Rejected or expired request cannot be applied
- **WHEN** an apply is attempted for a rejected request or for a pending request past `expires_at`
- **THEN** the request transitions to rejected/expired as appropriate and apply returns 409 without invoking the handler

### Requirement: Single Human Approver Authorization
Only an authenticated human user with tenant `owner`/`admin` or the matching project admin role MAY approve or reject a change request; API tokens, system actors, AI and automation MUST be denied. A single approval is sufficient and no second reviewer or dual-control step is required. Every create, decision and apply action MUST write an audit log entry.

#### Scenario: API token cannot approve
- **WHEN** a request carrying an API token attempts to approve a pending change request
- **THEN** the API returns 403 and the request remains pending

#### Scenario: One admin approval is sufficient
- **WHEN** a tenant owner approves an AI-proposed pending request
- **THEN** the request becomes approved immediately with the approver recorded in the audit log

### Requirement: Idempotent Guarded Apply
Change kinds MUST be registered with apply handlers that validate their payload and side effects. Applying an unapproved request MUST return 409; applying an already-applied request MUST return the stored result without re-running the handler; handler failure MUST mark the request `failed` with the error and MUST NOT report success. Unknown change kinds MUST be rejected at creation with 4xx.

#### Scenario: Second apply returns stored result
- **WHEN** an approved request is applied successfully and an identical apply call is repeated
- **THEN** the handler executes only once and the second call returns the recorded result

#### Scenario: Handler failure marks request failed
- **WHEN** an approved request's handler throws an error
- **THEN** the request status becomes `failed` with the error message and no success result is stored

### Requirement: Production-Affecting Telemetry Changes Require Approval
Telemetry source activation, post-activation configuration changes and external pull syncs MUST be submitted as change requests and MUST NOT take effect until approved and applied. Automation/AI-originated source changes MUST be created as pending requests only. Embedded event ingestion, rollup computation and metrics reads remain ungated; ingest key creation/revocation stays restricted to human admin sessions.

#### Scenario: Source activation without approval is blocked
- **WHEN** a caller activates a telemetry source by submitting an activation request
- **THEN** the API creates a pending change request, makes no status mutation and the source remains inactive

#### Scenario: Approved source activation takes effect
- **WHEN** an authorized admin approves and applies the source activation request
- **THEN** the telemetry source becomes active, and direct edits to the active source are rejected with 409 `change_request_required`

#### Scenario: Pull sync requires approval
- **WHEN** a pull sync is requested for an active external source without an approved applied sync request
- **THEN** the API creates a pending sync change request, makes no external HTTP request and leaves existing rollups unchanged

### Requirement: Admin Approval Queue Console
The Web console SHALL provide `/admin/approvals` restricted to tenant `owner`/`admin` (existing admin route guard) listing pending and resolved change requests with kind, risk, proposer, summary, diff, expiry and status, and actions to approve or reject with an optional note and to apply approved requests. The page MUST reuse existing API contracts and locale labels without exposing raw status enums.

#### Scenario: Admin reviews and approves from the queue
- **WHEN** an admin opens `/admin/approvals` with a pending request and clicks approve with a note
- **THEN** the page calls the approve API, refreshes the request to approved and shows the recorded decision

#### Scenario: Non-admin cannot access the approval queue
- **WHEN** a viewer or editor navigates to `/admin/approvals`
- **THEN** access is denied by the existing admin route guard and no approval actions are rendered
