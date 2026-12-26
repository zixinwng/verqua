# Design

## Context

Verqua's online gateway and offline rules sandbox share `@verqua/runtime` and `@verqua/adapters`, which must stay pure TypeScript (Node 22, Cloudflare Workers, and browsers). Previously, ES/OpenSearch adapters assumed fixed field names, ignored rule pushdown, lacked deterministic deep pagination, and passed raw strings directly into upstream queries.

## Goals / Non-Goals

- **Goals**:
  - Decouple logical search fields from physical ES index mappings via bidirectional transforms and guided introspection.
  - Push compatible filter/block/boost/bury rules down to ES/OpenSearch while guaranteeing identical effective outcomes and preventing double boosting.
  - Provide deterministic tiered pagination (Tier 1 ranked `SessionCache`, Tier 2 `search_after` + optional PIT) with first-page-only `pin` and cross-page deduplication.
  - Provide built-in pure-TS Query Understanding (FMM dictionary + regex price filter) and optional HTTP QU provider with structured ES `bool` queries and single drop-term fallback.
  - Preserve full compatibility with parallel recall waves, `fusion`, `default` pipeline behavior, and non-ES adapters.
- **Non-Goals**:
  - Distributed Redis-backed session caching (kept behind the `SessionCache` interface; default is in-memory LRU+TTL).
  - Heavyweight NLP/ML model hosting inside `@verqua/runtime` (delegated to optional external HTTP QU providers).

## Decisions

### 1. Logical Field Schema Mapping & Transforms (`@verqua/shared`, `@verqua/adapters`)
- Define `ConnectorFieldMapping`, `LogicalFieldType`, and `FieldTransformConfig` (`scale`, `split`, `array_index`, `value_map`, `date_format`) in `@verqua/shared`.
- Implement forward read transforms (ES `_source` → normalized `SearchAdapterItem`) and reverse write transforms (rule filter values → ES DSL clause values) in `packages/adapters/src/schema.ts`.
- Introspect ES `_mapping` and sample `_search` hits in `packages/adapters/src/introspect.ts`, producing recommended mappings and warnings without mutating connector configs until saved.
- Expose `GET /platform/projects/:id/connector-schema` plus connector introspect and dry-run endpoints so rules conditions and ranking endpoint feature pickers reuse authoritative field metadata.

### 2. ES/OpenSearch Rule Pushdown & Anti-Double-Boost (`packages/adapters`, `packages/runtime`)
- Extend `AdapterCapabilities` with pushdown capability flags and compile eligible `block`/`filter` rules into `exclude_filters` and `boost`/`bury` rules into `score_boosts` inside `packages/runtime/src/pipeline/pushdown.ts`.
- Map `exclude_filters` to `bool.must_not`/`filter` (truncating `__blocklist__` ID lists beyond 500 with a warning, without suppressing unrelated dimensional `block` rules from `pushed_down_rule_ids`).
- Map `score_boosts` to `function_score` capped at `max_boost: 10.0`.
- Honor rule `apply_stage` (`auto | recall_pushdown | post_rank`). Track `pushed_down_rule_ids` on `HookState` so pushed-down rules are skipped during `post_recall`/`score_adjust`, eliminating double boosting. Non-ES adapters receive zero pushdown exclusions and evaluate all rules post-recall.

### 3. Tiered Production Pagination (`packages/runtime`, `packages/adapters`)
- Encode pagination state as opaque cursors (`CacheCursorPayload` for Tier 1, `SearchAfterCursorPayload` for Tier 2) in `packages/runtime/src/pagination/cursor.ts`.
- Tier 1 (`SessionCache`, `packages/runtime/src/pagination/session-cache.ts`): on page 1, expand `recall_top_k` using `budget.rank_window_size` (50–1000) and cache the finalized ranked candidate list with `budget.session_cache_ttl_sec` (default 180s). On TTL miss, degrade gracefully while preserving `decodedCursor.next_offset`.
- Tier 2 (`search_after` + optional PIT): beyond the cache window and up to `budget.max_deep_page_offset` (default 5000), skip `rank`, `rerank`, `ad_mix`, `score_adjust`, and `finalize` hooks, requesting sorted slices with deterministic tie-breakers from ES/OpenSearch.
- Restrict `pin` rules to first-page execution and deduplicate cross-page candidates via `seen_ids`.

### 4. Query Understanding & Dual-Dialect Persistence (`packages/platform`, `packages/runtime`, `apps/api`)
- Persist per-project QU settings and dictionary entries in `qu_configs` and `qu_dictionary_entries` across all 5 SQLite/PG sync locations (`schema.sqlite.ts`, `schema.pg.ts`, `drizzle/0001_init.sql`, `drizzle-pg/0001_init.sql`, `src/db/migrations.ts`).
- Execute `pre_recall` in three ordered steps: `Rewrite → QU → term-level Synonym` (preserving whole-phrase synonym compatibility). Support both an explicit `query_understanding` pipeline stage and automatic execution when `qu_config.enabled` is true.
- Assemble structured ES `bool` queries from `ParsedQuery` terms, synonyms, and extracted filters; on zero hits when removable optional/modifier terms exist, execute a single drop-term retry emitting `QU_DROP_TERM_FALLBACK`.
- Provide `/v1/qu/*` CRUD/preview routes, `/v1/delivery/qu/active` delivery endpoint, idempotent demo seed (`apps/api/src/seed/qu.ts`), `/rules/query-understanding` Web page, and `QueryUnderstandingTraceBar.vue` shared between Workbench and Sandbox.

## Risks / Trade-offs

- **Blocklist >500 IDs**: ES `terms` filters can bloat DSL payloads; capping pushed-down blocklist IDs at 500 with an explicit warning and keeping post-recall enforcement guarantees policy compliance while avoiding oversized queries.
- **Session cache memory bounds**: In-memory LRU+TTL bounds footprint per process; cache expiry degrades safely using `decodedCursor.next_offset` instead of resetting to page 1.
- **Parallel recall wave interaction**: Pushdown instructions compile once per wave from the immutable pre-wave state; branch metadata (max `upstream_total`, unioned `pushed_down_rule_ids`, warnings, first non-null DSL/cursor) merges deterministically after `Promise.all`.
