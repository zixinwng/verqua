# system-projects Specification

## Purpose

Defines the platform-level Search Project entity, lifecycle operations, default project resolution, and tenant connector bindings so one Verqua tenant can manage multiple isolated search scenarios (such as main search, item search, and shop search).

## Requirements

### Requirement: Tenant-scoped Search Project lifecycle
The platform SHALL provide CRUD endpoints under `/v1/platform/projects` (and `/api/platform/projects`) for managing Search Projects scoped to the authenticated tenant, enforcing unique `(tenant_id, slug)`, supporting `active` and `archived` statuses, and allowing single-project lookup by either project ID or slug.

#### Scenario: Create a Search Project with unique slug
- **WHEN** an authenticated `owner` or `admin` submits `POST /v1/platform/projects` with a valid `name` and unique `slug`
- **THEN** the platform creates the project under the current tenant, returns HTTP `201` with the serialized project record, and records an audit log entry

#### Scenario: Reject duplicate slug within the same tenant
- **WHEN** an authenticated `owner` or `admin` submits `POST /v1/platform/projects` with a `slug` that already exists in the current tenant
- **THEN** the platform rejects the request with HTTP `409` and error code `project_slug_conflict`

#### Scenario: List projects scoped to the current tenant
- **WHEN** any authenticated tenant member requests `GET /v1/platform/projects`
- **THEN** the platform returns only projects belonging to the authenticated tenant, ordered with the default project first

#### Scenario: Resolve a single project by ID or slug
- **WHEN** an authenticated tenant member requests `GET /v1/platform/projects/:idOrSlug`
- **THEN** the platform resolves the project by matching either its canonical `id` or its `slug` within the current tenant and returns HTTP `404` when no match exists

### Requirement: Single default project per tenant
The platform SHALL maintain at most one default project (`is_default = true`) per tenant and SHALL allow resolving the tenant's default project for callers that omit an explicit `project_id`.

#### Scenario: Marking a project as default clears previous default
- **WHEN** an `owner` or `admin` creates or updates a project with `is_default: true`
- **THEN** the platform atomically unsets `is_default` on any other project in the same tenant and marks the target project as default

#### Scenario: Reject archiving or deleting the only active default project
- **WHEN** an `owner` or `admin` attempts to archive or delete the tenant's default project while no other project is designated as default
- **THEN** the platform rejects the operation with HTTP `409` and error code `default_project_protected`

### Requirement: Project connector bindings and deletion guard
Each Search Project SHALL support binding a tenant-owned `primary_connector_id` and an optional `staging_connector_id`, and the platform SHALL block deletion of any connector currently referenced by an active or archived project.

#### Scenario: Bind tenant connectors to a project
- **WHEN** an `owner` or `admin` updates a project with `primary_connector_id` and/or `staging_connector_id` belonging to the same tenant
- **THEN** the platform validates connector ownership, persists the bindings, and returns the updated project

#### Scenario: Reject binding a connector from another tenant
- **WHEN** a project create or update references a connector ID that does not belong to the authenticated tenant
- **THEN** the platform rejects the request with HTTP `404` and error code `connector_not_found`

#### Scenario: Block deleting a connector referenced by a project
- **WHEN** an `owner` or `admin` requests `DELETE /v1/platform/connectors/:id` for a connector referenced as `primary_connector_id` or `staging_connector_id` by one or more projects
- **THEN** the platform rejects the request with HTTP `409`, error code `connector_in_use`, and the list of referencing project IDs

### Requirement: Multi-project idempotent demo seed
The API bootstrap seed SHALL idempotently initialize two distinct Search Projects (`main-search` as default and `shop-search`) and two tenant connectors (`demo-main-search` and `demo-staging-search`) without duplicating records across restarts.

#### Scenario: Repeated startup preserves exact seeded project set
- **WHEN** the API seed runs multiple times against the same database
- **THEN** the `demo` tenant contains `main-search` (default) and `shop-search` with their respective isolated module records and no duplicate rows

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
