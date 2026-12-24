# Case Workflow Improvements (`improve-cases-workflow`)

## Purpose

Close the offline-eval → badcase → cluster → evidence loop with automatic evidence collection, AI cluster synthesis and readable case details.

## ADDED Requirements

### Requirement: Offline Eval Quick Import
`POST /v1/cases/import/eval` SHALL accept a project, eval round id and selected low-score query candidates, map eval metadata (`avg_score`, `zero_result`, `symptom_tags`, `reasons`, `daily_pv`, `top_k_items`) into badcase fields, ingest them under `round_id`, and return ingest counts plus cluster organization results.

#### Scenario: Selected low-score queries import with snapshot and PV
- **WHEN** a caller imports two low-score queries with `top_k_items` and `daily_pv` for a round
- **THEN** cases are stored with the eval snapshot, affected PV from `daily_pv`, `source_round_id` set, and an organization result is returned

### Requirement: AI Cluster Organization
Cases import/organize SHALL ask the configured LLM to semantically group target cases into one or more existing or new clusters, validate the returned assignment, persist cluster membership and history, and recompute cluster aggregates. Without a configured LLM or on invalid LLM output it SHALL fall back to deterministic clustering without failing the import.

#### Scenario: LLM groups queries into semantic clusters
- **WHEN** an LLM returns two groups for four imported cases, one reusing an existing open cluster and one with a new title
- **THEN** cases are reassigned to those clusters, a new cluster is created, and affected clusters are recomputed

#### Scenario: LLM unavailable falls back deterministically
- **WHEN** no LLM client is configured during eval import
- **THEN** import succeeds with deterministic cluster assignment and `organization.source` indicates fallback

### Requirement: Auto Badcase Diagnosis
`POST /v1/cases/auto-diagnose` SHALL fetch a live search snapshot (with active rules when available), telemetry query metrics (PV/CTR/CVR/zero-result rate with source provenance and `known` semantics), and produce an AI analysis draft (title, description, signal, severity, tags, reasons) with deterministic fallback, then ingest the badcase with snapshot and diagnosis metadata.

#### Scenario: Auto diagnosis enriches badcase with snapshot, metrics and AI content
- **WHEN** a query has live results and telemetry PV/CTR data and auto-diagnosis is requested
- **THEN** the ingested case contains graded snapshot items, `affected_pv` from telemetry, metadata with metric provenance/known flags and diagnosis context, and an AI or fallback title/tags

#### Scenario: Missing telemetry is explicit unknown
- **WHEN** telemetry has no rows for the query during auto diagnosis
- **THEN** metadata records `known: false` with no fabricated metrics and affected PV stays 0

### Requirement: Readable Evidence Detail and Auto Mode UI
The cases detail drawer SHALL render snapshot items as labeled rows (rank/title/item/score/tags), show metric provenance/diagnosis metadata and explicit empty evidence copy instead of raw JSON as the primary view; raw JSON SHALL remain available in a collapsible debug area. The New Badcase dialog SHALL offer an automatic diagnosis mode requiring only the query while keeping manual mode.

#### Scenario: Detail drawer renders structured snapshot rows
- **WHEN** a case with snapshot items is opened
- **THEN** the drawer shows readable rows and labels, and raw JSON is only in debug details

#### Scenario: Smart add creates a case from query only
- **WHEN** an operator enters a query in the smart-add dialog and submits
- **THEN** the page calls the auto-diagnose endpoint and refreshes the case list without requiring manual field entry

### Requirement: Eval Import UI
`/cases/import` SHALL provide an offline-eval import panel listing project eval rounds, candidate low-score queries with filters, selection, and an import action showing created/deduplicated counts and resulting AI/fallback clusters.

#### Scenario: Operator selects eval candidates and imports
- **WHEN** the operator chooses a round, selects low-score queries and clicks import
- **THEN** the page posts to `/v1/cases/import/eval` and shows the imported counts and cluster groups

### Requirement: Cases Workflow Stage Ordering
The cases console SHALL present its workflow in `发现问题 -> 归纳问题 -> 治理问题` order: discovery tools (`/cases/items`, `/cases/import`) first, induction (`/cases/clusters`, merge/semantic organization) second, and governance (`/cases/governance`, attribution/handoff/verification queues linking to cluster detail) third; top nav enters discovery and each page shows the current stage in a shared stage guide.

#### Scenario: Sidebar and stage guide follow the three stages
- **WHEN** an operator opens the cases module
- **THEN** the sidebar lists 发现问题, 多源导入, 归纳问题, 治理问题 in order, and the page stage guide highlights 发现问题 with links forward to 归纳问题 and 治理问题

#### Scenario: Governance view focuses on treatment queues
- **WHEN** the operator opens `/cases/governance`
- **THEN** the cluster list loads with the `pending_attribution` governance queue by default, hides induction-only merge actions, and links each row into cluster treatment detail
