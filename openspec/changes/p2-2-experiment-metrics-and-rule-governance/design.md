# Design: Extended Search Experiment Metrics & Rule Lifecycle Governance

## 1. Dual-Dialect Schema Updates
- **`@verqua/experiments`** (`packages/experiments/src/db/{schema.sqlite.ts,schema.pg.ts,migrations.ts}` + `0001_init.sql`):
  - `exp_variants`: add `algorithm_params_json TEXT NOT NULL DEFAULT '{}'`.
  - `exp_events`: add `first_click_rank INTEGER`, `latency_ms REAL`, `rewritten INTEGER`, `query_bucket TEXT`.
- **`@verqua/rules`** (`packages/rules/src/db/{schema.sqlite.ts,schema.pg.ts,migrations.ts}` + `0001_init.sql`):
  - `rule_items`: add `group_name TEXT`, `conditions_json TEXT NOT NULL DEFAULT '{}'`.
- Validate with `pnpm build:pg`.

## 2. Experiments Report & SRM (`@verqua/experiments`)
- `computeSrm(variants, exposuresByVariant)`:
  - Computes Pearson's chi-square $\chi^2 = \sum \frac{(O_i - E_i)^2}{E_i}$ against normalized variant weights when total exposures $\ge 20$.
  - Approximates p-value for $df = k - 1$ and flags `breached = p_value < 0.01`.
- Per-variant extended metrics in `report.ts`:
  - `first_click_mrr`: mean of `1 / first_click_rank` across click events with `first_click_rank >= 1`.
  - `rewrite_rate`: fraction of exposure/search events with `rewritten = 1`.
  - `p95_latency_ms`: 95th percentile of `latency_ms` across events with numeric `latency_ms`.
  - `segments`: metrics grouped by `query_bucket` (`head | torso | tail`).
- Expose `algorithm_params` on `exp_variants` in `/assignment/config` and `/assignment/resolve`.

## 3. Rules Governance & Blocklist Impact (`@verqua/rules` & `@verqua/runtime`)
- **`@verqua/runtime`**:
  - Extend `RuleSource` / `CompiledRule` with optional `conditions?: { device?: string[]; category_l1?: string[]; user_segment?: string[] }`, evaluated against `request.user_context` / `request.filters` in `executeRuleset`.
- **`@verqua/rules`**:
  - `diagnoseRuleset(runtime, tenantId, rulesetId)`: returns `{ expired_rules, shadowed_rules, disabled_rules, summary }` by checking `expires_at < now`, identical `(match_mode, match_pattern, type)` overridden by higher-priority rules, and `enabled === false`.
  - `estimateBlocklistImpact(runtime, tenantId, { project_id, dimension, value, match_mode })`: queries `eval_queries` (`daily_pv`) and `case_items` (`affected_pv`) within `project_id` (or across tenant if `project_id === null`) matching the candidate blocklist entry, returning `{ matched_queries, estimated_daily_pv, sample_queries }`.

## 4. Web Console (`@verqua/web`)
- `ExperimentsDetailPage.vue`: render MRR, Rewrite Rate, P95 Latency KPIs, SRM warning banner when `report.srm?.breached`, and Head/Torso/Tail segment table.
- `ExperimentsNewPage.vue`: optional per-variant `algorithm_params` JSON/key-value editor.
- `RulesRulesetsPage.vue`: `group_name` & `conditions` inputs on rule creation, plus "规则体检" diagnostics drawer.
- `RulesBlocklistPage.vue`: "预估影响面" button in add-entry dialog calling `POST /v1/rules/blocklist/impact`.
