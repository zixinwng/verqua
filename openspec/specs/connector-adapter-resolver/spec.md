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

### Requirement: Logical Field Schema Mapping and Bidirectional Transforms
Connectors SHALL support declarative `ConnectorFieldMapping` entries mapping logical search fields to physical `source_path` / `query_field` paths with `es_type`, optional `nested_path`, capability flags (`searchable`, `filterable`, `feature_eligible`), and bidirectional `transform` rules (`scale`, `split`, `array_index`, `value_map`, `date_format`).

#### Scenario: Read and write transforms convert field values consistently
- **WHEN** a connector maps logical `price` with `transform: { scale: 100 }` to a physical cent field
- **THEN** read mapping divides stored values by 100 into normalized items and write mapping multiplies filter thresholds by 100 in ES DSL clauses

#### Scenario: Nested and array paths resolve safely
- **WHEN** a connector maps a field using `nested_path` or `array_index`
- **THEN** ES DSL generation wraps clauses in the declared nested context and read mapping extracts the indexed element without throwing on missing values

### Requirement: Elasticsearch Introspection and Dry-Run API
`@verqua/platform` SHALL expose Elasticsearch/OpenSearch introspection and dry-run endpoints that fetch `_mapping` and sample `_search` documents, infer recommended logical mappings with warnings, and preview generated DSL plus mapped items without mutating the saved connector configuration.

#### Scenario: Introspect recommends schema from mapping and samples
- **WHEN** an administrator runs connector introspection against an ES/OpenSearch index
- **THEN** the response returns `raw_fields`, `sample_docs`, `recommended_schema`, and any compatibility `warnings` without overwriting the active schema

#### Scenario: Dry-run previews DSL and mapped results
- **WHEN** an administrator runs connector dry-run with a test query and draft schema
- **THEN** the response returns the compiled `dsl`, `raw_hits`, `mapped_items`, `pushed_down_rule_ids`, and `warnings`

### Requirement: Connector Schema Editor and Rules-Ranking Field Linkage
The Web console SHALL provide `ConnectorSchemaEditor` inside `AdminConnectorsPage` for editing logical mappings, running introspection, and executing dry-run previews. `GET /platform/projects/:id/connector-schema` SHALL supply `filterable_fields` and `feature_eligible_fields` to rules condition editors and ranking endpoint configuration dialogs.

#### Scenario: Rules and ranking dialogs consume project logical fields
- **WHEN** a user opens rule condition editing or ranking endpoint configuration for a project with a mapped connector
- **THEN** field selectors offer the connector's `filterable_fields` or `feature_eligible_fields` from the project schema endpoint
