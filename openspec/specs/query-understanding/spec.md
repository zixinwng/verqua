# query-understanding Specification

## Purpose

Provide pure-TypeScript Query Understanding (built-in dictionary segmentation and filter extraction plus optional external HTTP provider), dual-dialect configuration/dictionary persistence and delivery APIs, and console management and trace diagnostics for Verqua search pipelines.

## Requirements

### Requirement: Built-in Lightweight QU Engine and External HTTP Provider
`@verqua/runtime` SHALL provide a pure-TS built-in QU engine performing forward maximum matching (FMM) dictionary segmentation, entity typing (`product`, `category`, `brand`, `model`, `attribute`, `modifier`, `stopword`), term-level synonym attachment, and regex price range extraction. Pipelines MAY bind an external HTTP QU provider implementing the `QuProvider` interface with timeout protection and clean fallback to the built-in engine.

#### Scenario: Built-in QU segments terms and extracts price filters
- **WHEN** the built-in QU engine parses a query with configured dictionary entries and a price constraint such as `"无线耳机 500元以下"`
- **THEN** it outputs typed `terms` with attached synonyms and an `extracted_filters` range entry for `price`

#### Scenario: External HTTP QU provider honors timeout fallback
- **WHEN** a configured external HTTP QU provider fails or times out
- **THEN** the runtime preserves search availability without failing the request

### Requirement: Dual-Dialect QU Persistence and Delivery API
`@verqua/platform` SHALL persist project-scoped `qu_configs` and `qu_dictionary_entries` tables identically across SQLite/D1 and PostgreSQL (verified by `pnpm build:pg`). `apps/api` SHALL expose CRUD and preview endpoints for managing QU configuration and dictionary entries, plus `GET /v1/delivery/qu/active` returning the active delivered QU bundle for gateway and runtime consumers.

#### Scenario: Delivery endpoint returns active project QU configuration
- **WHEN** a gateway or mock delivery client requests `/v1/delivery/qu/active` for a project with an enabled QU config and active dictionary entries
- **THEN** the API returns the normalized `DeliveredQuConfig` payload containing entity settings and dictionary terms

### Requirement: QU Management Console and Diagnostic Trace Bar
The Web console SHALL expose `/rules/query-understanding` for configuring project QU mode, external HTTP provider settings, and dictionary entries. Both Workbench and Rules Sandbox SHALL render `QueryUnderstandingTraceBar` whenever `parsed_query` or `es_dsl_preview` is present to display effective query rewrites, segmented entity tags, extracted filters, and collapsible ES DSL preview.

#### Scenario: Sandbox renders QU trace bar when parsed query is returned
- **WHEN** a sandbox preview response includes `parsed_query` or `es_dsl_preview`
- **THEN** `RulesSandboxPage` displays `QueryUnderstandingTraceBar` with term entity badges, extracted filters, and the collapsible ES DSL payload
