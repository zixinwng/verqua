# system-projects Delta

## ADDED Requirements

### Requirement: Project Approval Policy Configuration
Each Search Project SHALL expose an `approval_policy` object with `mode` in `dual_review`, `self_review`, or `gate_auto_admit` (default `dual_review`). Tenant owners/admins SHALL be able to update it via `PATCH /v1/platform/projects/:id` (and `/api`), with validation and an audit entry; project list/detail responses SHALL include the policy.

#### Scenario: New project defaults to dual review
- **WHEN** an owner or admin creates a search project without an `approval_policy`
- **THEN** the created and listed project includes `approval_policy: { mode: "dual_review" }`

#### Scenario: Admin updates a project approval policy with audit
- **WHEN** an authenticated tenant owner or admin patches a project with `approval_policy: { mode: "self_review" }`
- **THEN** the response and subsequent project list/detail reads return `approval_policy.mode: "self_review"`, and an audit log entry `project.approval_policy_updated` records the project id and previous/next modes without affecting other projects

#### Scenario: Invalid approval policy mode is rejected
- **WHEN** a caller patches a project with an unknown `approval_policy.mode` or a non-object/non-string value
- **THEN** the API rejects the request with HTTP `400` and error `invalid_request` identifying `approval_policy`, and the stored policy is unchanged

#### Scenario: Non-admin cannot change approval policy
- **WHEN** an authenticated editor, annotator, viewer, or API token without admin role patches `approval_policy` on a project
- **THEN** the API rejects the request with HTTP `403` and the stored policy is unchanged
