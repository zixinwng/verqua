# Spec Delta

## MODIFIED Requirements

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
