# Proposal

## Why

Production Elasticsearch/OpenSearch integrations in Verqua required manual mapping alignment, executed all rules only in memory after recall, relied on naive offset slicing without cross-page deduplication or deep-page cursors, and lacked built-in Query Understanding (QU) to turn raw Chinese/English queries into structured ES `bool` queries. Closing these gaps makes the search core and ES adapter production-grade while keeping `@verqua/shared`, `@verqua/adapters`, and `@verqua/runtime` pure TypeScript with zero Node-only dependencies.

## What Changes

- **REQ-01 (Connector Schema Mapping & Introspection)**:
  - Add logical field schema definitions (`ConnectorFieldMapping`, `FieldTransformConfig`, `LogicalFieldType`) and bidirectional read/write transforms (scale, split, array index, value map, date format) in `@verqua/shared` and `@verqua/adapters`.
  - Add ES `_mapping` + sample `_search` introspection, recommended schema generation, and dry-run DSL/mapping preview endpoints in `@verqua/platform`.
  - Add `ConnectorSchemaEditor.vue` in `AdminConnectorsPage.vue` and link filterable/feature-eligible logical fields into rules conditions and ranking endpoint configuration.
- **REQ-02 (ES/OpenSearch Rule Pushdown & Anti-Double-Boost)**:
  - Extend `AdapterCapabilities` and push eligible `block`/`filter` rules (including global blocklist IDs with `>500` truncation warnings) into `bool.must_not`/`filter`, and eligible `boost`/`bury` rules into `function_score` (`max_boost: 10.0`).
  - Add `apply_stage` (`auto | recall_pushdown | post_rank`) and enforce anti-double-boost so rules pushed down to ES are never re-applied in memory, while non-ES adapters fall back cleanly to post-recall/score-adjust execution.
- **REQ-03 (Tiered Production Pagination)**:
  - Enforce `pin` rules on the first page only with cross-page deduplication via `seen_ids`, and expose `cursor`, `next_cursor`, `has_more`, and `pagination_mode`.
  - Implement Tier 1 `SessionCache` (in-memory LRU + TTL, with graceful expiry degradation that preserves `next_offset`) and Tier 2 ES `search_after` with deterministic tie-breaker sorting, optional PIT, and configurable `max_deep_page_offset`.
  - Add `budget` controls (`rank_window_size`, `session_cache_ttl_sec`, `max_deep_page_offset`) in pipeline validation and `RulesPipelineDetailPage.vue`.
- **REQ-04 (Query Understanding & Structured ES Query)**:
  - Add built-in lightweight pure-TS FMM dictionary + regex price filter QU engine and optional external HTTP QU provider in `@verqua/runtime`.
  - Support 3-step `pre_recall` execution (`Rewrite → QU → term-level Synonym` preserving whole-phrase compatibility) plus structured ES `bool` assembly and single drop-term fallback (`QU_DROP_TERM_FALLBACK`).
  - Add dual-dialect (SQLite + PostgreSQL, 5-place sync) `qu_configs` and `qu_dictionary_entries` tables in `@verqua/platform`, API/delivery/seed modules in `apps/api`, management page `/rules/query-understanding`, and diagnostic `QueryUnderstandingTraceBar.vue` in Workbench and Sandbox.

## Capabilities

### New Capabilities

- `query-understanding`: Built-in lightweight and external HTTP Query Understanding engines, dual-dialect persistence and delivery API, and the QU console management page and diagnostic trace bar.

### Modified Capabilities

- `connector-adapter-resolver`: Add logical field schema mapping with bidirectional transforms, ES `_mapping`/`_search` introspection and dry-run preview API, and schema editor UI with rules/ranking linkage.
- `pluggable-stage-pipeline`: Add ES/OpenSearch rule pushdown with anti-double-boost, tiered production pagination (SessionCache + `search_after`/PIT + first-page `pin`), and 3-step `pre_recall` Query Understanding with drop-term fallback.

## Impact

- **Pure-TS Core (`packages/shared`, `packages/adapters`, `packages/runtime`)**: New schema/transform, ES DSL builder, introspection, cursor codec, `SessionCache`, pushdown compiler, and built-in/HTTP QU engines with zero Node-only imports; `@verqua/adapters` adds workspace dependency `@verqua/shared`.
- **Database Schema (`packages/platform`)**: Adds `qu_configs` and `qu_dictionary_entries` in all 5 dual-dialect sync locations (SQLite/PG schemas, `0001_init.sql` files, and inline `migrations.ts`), validated by `pnpm build:pg` (66 tables across 6 packages).
- **Control Plane & Gateway (`packages/rules`, `apps/api`, `apps/gateway`)**: Adds connector introspect/dry-run/project-schema routes, QU CRUD/preview/delivery routes and demo seed, rule `apply_stage` support, and cursor/QU forwarding through gateway and sandbox.
- **Web Console (`apps/web`)**: Adds `ConnectorSchemaEditor.vue`, `RulesQueryUnderstandingPage.vue`, `QueryUnderstandingTraceBar.vue`, pagination budget inputs on `RulesPipelineDetailPage.vue`, navigation/i18n/header test updates, and rules/ranking schema field linkage.
