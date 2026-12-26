## ADDED Requirements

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
