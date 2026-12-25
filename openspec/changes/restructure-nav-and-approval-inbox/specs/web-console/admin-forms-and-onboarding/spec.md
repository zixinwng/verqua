# Spec Delta

## MODIFIED Requirements

### Requirement: Approval details present readable summary before raw debug JSON
The production change-request review panel inside `/inbox?category=change_request` (reached directly or via `/admin/approvals` redirect) SHALL prioritize a structured readable summary covering change kind, target resource, key field before/after changes and execution/decision status, and MUST place raw `diff`, `payload` and `apply_result` JSON into a collapsed `AdvancedJsonDisclosure` debug area by default.

#### Scenario: Expanded approval shows readable summary
- **WHEN** an admin selects or expands a change request in `/inbox?category=change_request`
- **THEN** the review panel shows the readable change kind, target resource, before/after field comparison and status summary before any raw JSON

#### Scenario: Raw JSON is collapsed for debugging
- **WHEN** the change-request review panel is rendered
- **THEN** raw `diff`, `payload` and `apply_result` JSON are contained in a default-collapsed debug disclosure and can be expanded on demand

### Requirement: Overview aggregates pending releases and change requests
The overview inbox SHALL include a "待审批发布与变更" item that combines pending approval counts from rule pipeline/ruleset releases and, for admin roles only, pending production change requests, with clear links to `/inbox?category=release` and (admin-only) `/inbox?category=change_request`.

#### Scenario: Admin sees combined pending approvals
- **WHEN** an admin views the overview with pending pipeline releases, ruleset releases and pending change requests
- **THEN** the inbox shows an aggregate pending-release/change row whose count equals the combined pending total and provides links to `/inbox?category=release` and `/inbox?category=change_request`

#### Scenario: Non-admin does not see change-request count or call its API
- **WHEN** a non-admin user views the overview
- **THEN** the aggregate row shows only rule release pending items, provides no change-request inbox link or change-request count, and the client does not request `/api/platform/change-requests`
