## ADDED Requirements

### Requirement: ES and OpenSearch Rule Pushdown with Anti-Double-Boost
`@verqua/runtime` and `@verqua/adapters` SHALL compile eligible `block`/`filter` rules (including global blocklist IDs capped at 500 with a warning) into ES `bool.must_not`/`filter` clauses and eligible `boost`/`bury` rules into `function_score` (`max_boost: 10.0`). Each rule SHALL honor `apply_stage` (`auto | recall_pushdown | post_rank`), skip in-memory re-application once recorded in `pushed_down_rule_ids`, and fall back to post-recall evaluation on non-ES adapters.

#### Scenario: Pushed-down boost rule is not applied twice
- **WHEN** an ES/OpenSearch adapter reports a boost rule ID in `pushed_down_rule_ids`
- **THEN** the pipeline marks the rule applied, omits it from in-memory `score_adjust`, and prevents double boosting

#### Scenario: Blocklist truncation preserves dimensional block pushdown
- **WHEN** the global blocklist exceeds 500 item IDs alongside a dimensional `block` rule
- **THEN** the adapter truncates `__blocklist__` IDs to 500 with a warning while keeping the dimensional `block` rule ID in `pushed_down_rule_ids`

#### Scenario: Non-ES adapters fall back cleanly
- **WHEN** a pipeline runs against an adapter without pushdown capabilities
- **THEN** all compatible rules execute in `post_recall` and `score_adjust` hooks with unchanged semantics

### Requirement: Tiered Production Pagination with Session Cache and Search-After
The runtime SHALL enforce `pin` rules on the first page only, deduplicate cross-page results via `seen_ids`, and return `cursor`, `next_cursor`, `has_more`, and `pagination_mode`. Tier 1 SHALL cache finalized ranked candidates up to `budget.rank_window_size` (50–1000) for `budget.session_cache_ttl_sec` seconds, degrading gracefully on cache miss by preserving `decodedCursor.next_offset`. Tier 2 SHALL use ES `search_after` with deterministic tie-breaker sorting, optional PIT, and `budget.max_deep_page_offset`, skipping rank/rerank/ad-mix/score-adjust/finalize stages.

#### Scenario: Tier 1 cache miss preserves cursor offset
- **WHEN** a Tier 1 cursor expires from the in-memory `SessionCache`
- **THEN** the runtime re-executes recall and slices using `decodedCursor.next_offset` instead of resetting to page 1

#### Scenario: Tier 2 deep page skips rerank and pin hooks
- **WHEN** a request advances past the Tier 1 window using a `search_after` cursor within `max_deep_page_offset`
- **THEN** the engine requests the next sorted slice from ES/OpenSearch and marks `rank`, `rerank`, `ad_mix`, `score_adjust`, and `finalize` stages as `skipped`

### Requirement: Three-Step Pre-Recall Query Understanding and Drop-Term Fallback
The pipeline SHALL support a `query_understanding` stage kind and execute `pre_recall` in three steps (`Rewrite → QU → term-level Synonym`), preserving whole-phrase synonym compatibility. ES/OpenSearch DSL assembly SHALL build structured `bool` queries from `ParsedQuery` and perform a single drop-term retry emitting `QU_DROP_TERM_FALLBACK` when an initial strict query returns zero hits.

#### Scenario: Drop-term fallback recovers zero-hit structured queries
- **WHEN** a structured ES query derived from `ParsedQuery` returns zero hits and contains droppable optional terms
- **THEN** the adapter retries once without the lowest-weight optional term and records the `QU_DROP_TERM_FALLBACK` warning
