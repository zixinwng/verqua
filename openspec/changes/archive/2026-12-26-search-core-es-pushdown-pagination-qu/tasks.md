# Tasks

## Phase 1: Connector Logical Schema Mapping & Introspection (REQ-01)

- [x] 1.1 Add `LogicalFieldType`, `FieldTransformConfig`, and `ConnectorFieldMapping` contracts to `packages/shared/src/types.ts` and link `@verqua/shared` in `packages/adapters/{package,tsconfig}.json`.
- [x] 1.2 Implement bidirectional schema transforms in `packages/adapters/src/schema.ts` and ES `_mapping` + sample `_search` introspection in `packages/adapters/src/introspect.ts`.
- [x] 1.3 Wire connector introspect, dry-run, and project connector schema endpoints in `packages/platform/src/routes.ts`, `packages/platform/src/adapter-resolver.ts`, and `packages/platform/src/types.ts`.
- [x] 1.4 Build `apps/web/src/components/admin/ConnectorSchemaEditor.vue`, integrate into `AdminConnectorsPage.vue`, and link logical fields into `RulesRulesetDetailPage.vue` and `RankingEndpointOrOnnxDialog.vue`.
- [x] 1.5 Add unit tests in `packages/adapters/test/es-schema-introspect.test.ts`.

## Phase 2: ES/OpenSearch Rule Pushdown & Anti-Double-Boost (REQ-02)

- [x] 2.1 Extend `AdapterCapabilities` and implement ES DSL pushdown (`bool.must_not` with >500 blocklist ID truncation warning and `function_score` with `max_boost: 10.0`) in `packages/adapters/src/es-dsl.ts` and `packages/adapters/src/search-engine.ts`.
- [x] 2.2 Add rule `apply_stage` (`auto | recall_pushdown | post_rank`) across `packages/rules` and `packages/runtime`, and implement `packages/runtime/src/pipeline/pushdown.ts` with anti-double-boost tracking.
- [x] 2.3 Ensure unrelated dimensional `block` rules stay in `pushed_down_rule_ids` even when `__blocklist__` exceeds 500 IDs, and ensure non-ES adapters fall back cleanly.

## Phase 3: Tiered Production Pagination (REQ-03)

- [x] 3.1 Implement opaque cursor codec (`packages/runtime/src/pagination/cursor.ts`) and LRU+TTL `SessionCache` (`packages/runtime/src/pagination/session-cache.ts`) with graceful expiry degradation preserving `decodedCursor.next_offset`.
- [x] 3.2 Update `packages/runtime/src/runtime.ts`, `packages/runtime/src/pipeline/engine.ts`, `packages/runtime/src/pipeline/definition.ts`, and `packages/adapters/src/es-dsl.ts` for first-page-only `pin`, cross-page `seen_ids` dedup, Tier 2 `search_after` + optional PIT + tie-breaker sort, and budget controls (`rank_window_size`, `session_cache_ttl_sec`, `max_deep_page_offset`).
- [x] 3.3 Expose pagination budget inputs in `apps/web/src/pages/rules/RulesPipelineDetailPage.vue` and wire `apps/gateway/src/app.ts` pagination cursor responses.

## Phase 4: Query Understanding & Structured ES Query (REQ-04)

- [x] 4.1 Add `qu_configs` and `qu_dictionary_entries` across all 5 SQLite/PG sync files in `packages/platform` (`schema.sqlite.ts`, `schema.pg.ts`, `drizzle/0001_init.sql`, `drizzle-pg/0001_init.sql`, `src/db/migrations.ts`).
- [x] 4.2 Implement built-in FMM dictionary + regex price filter QU engine and optional external HTTP QU provider in `packages/runtime/src/qu/{engine,external,index}.ts`, plus 3-step `pre_recall` (`Rewrite → QU → term-level Synonym`) and `QU_DROP_TERM_FALLBACK` ES `bool` assembly.
- [x] 4.3 Add QU service, CRUD/preview routes, `/v1/delivery/qu/active`, and idempotent demo seed in `apps/api/src/qu/{service,routes}.ts`, `apps/api/src/seed/qu.ts`, and `apps/api/src/app.ts`.
- [x] 4.4 Add `apps/web/src/api/qu.ts`, `RulesQueryUnderstandingPage.vue` (`/rules/query-understanding`), `QueryUnderstandingTraceBar.vue` in Workbench and Sandbox, navigation/i18n/header updates, and unit tests.

## Verification

- [x] 5.1 Add and pass `packages/adapters/test/es-pushdown-pagination-qu.test.ts`, `packages/runtime/test/pushdown-pagination-qu.test.ts`, `apps/api/test/search-core-enhancements.test.ts`, and `apps/web/src/search-core-enhancements.test.ts`.
- [x] 5.2 Merge `feat/search-core-es-pushdown-pagination-qu` into `main` preserving `pipeline-swimlane-orchestration` (parallel recall fusion and structured editor).
- [x] 5.3 Verify `pnpm build:pg` (`66 tables validated`), `pnpm build`, and all 16/16 workspace test suites pass on `main`.
