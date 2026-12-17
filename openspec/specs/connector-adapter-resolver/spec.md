# connector-adapter-resolver Specification

## Purpose

TBD - created by archiving change p0-2-connector-and-gateway. Update Purpose after archive.

## Requirements

### Requirement: Unified Project Adapter Resolver
The platform SHALL resolve a project's bound search connector (`primary_connector_id`, `staging_connector_id`, or explicit `connectorId`) into a live `SearchAdapter` instance and connector metadata, decrypting stored credentials and returning `422 project_connector_not_configured` if the project has no bound connector for the requested environment.

#### Scenario: Resolve primary and staging connectors for a project
- **WHEN** `adapterResolver.resolve({ tenantId, projectId, env: "staging" })` is called for a project with `staging_connector_id`
- **THEN** it returns the `SearchAdapter` built from the staging connector config and `{ id, name, type }`

#### Scenario: Missing connector fails explicitly
- **WHEN** `adapterResolver.resolve({ tenantId, projectId })` is called for a project without `primary_connector_id`
- **THEN** it throws `ProjectAdapterError` with status `422` and code `project_connector_not_configured`

### Requirement: Rules Sandbox Uses Project Engine and Two-Tier Blocklist
`POST /v1/rules/sandbox/preview` SHALL resolve the project's connector adapter and merged two-tier blocklist (`project_id IS NULL` + `project_id`), returning the resolved `connector` metadata in the preview response.

#### Scenario: Sandbox preview executes against project connector and merged blocklist
- **WHEN** `POST /v1/rules/sandbox/preview` is called with `project_id` and `query`
- **THEN** the response includes `connector: { id, name, type }` and `blocklist` reflects both org-level and project-level entries

### Requirement: Eval Rounds Support Connector SERP Fetch
`POST /v1/eval/projects/:id/rounds` SHALL support `source_mode: "connector"` to fetch Top-K SERPs from the project's bound connector with bounded concurrency, recording `source_mode` and `connector_id` on the created round and reporting any failed queries.

#### Scenario: Create Eval round in connector mode
- **WHEN** `POST /v1/eval/projects/:id/rounds` is called with `source_mode: "connector"` and `queries: ["耳机"]`
- **THEN** the round is created with `source_mode = "connector"`, `connector_id` set, and `eval_items` populated from the connector's search results
