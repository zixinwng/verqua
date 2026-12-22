# Proposal: Extended Search Experiment Metrics & Rule Lifecycle Governance (`p2-2-experiment-metrics-and-rule-governance`)

## Why
1. **Experiment Statistical Credibility**: Currently `@verqua/experiments` reports only CTR, conversion rate, and zero-result rate, lacking search-specific metrics (First-Click MRR, Query Rewrite Rate, Upstream P95 Latency), Head/Torso/Tail query-segment slicing, real Sample Ratio Mismatch (SRM chi-square) detection, and structured algorithm experiment parameters.
2. **Rule Lifecycle & Blocklist Safety**: Currently `@verqua/rules` treats all rules in a ruleset as a flat list without grouping, contextual targeting (`device`, `category_l1`, `user_segment`), zombie/shadowed rule diagnostics, or pre-commit historical PV impact estimation for blocklist entries.

## What Changes
1. **Extended Experiment Metrics, SRM & Algorithm Params (`@verqua/experiments` + `@verqua/runtime`)**:
   - Extend `exp_variants` with `algorithm_params_json TEXT NOT NULL DEFAULT '{}'` and `exp_events` with optional `first_click_rank INTEGER`, `latency_ms REAL`, `rewritten INTEGER`, `query_bucket TEXT` (`head | torso | tail`).
   - Update `GET /experiments/:id/report` to compute `first_click_mrr`, `rewrite_rate`, `p95_latency_ms` per variant, `segment_breakdown` (`head | torso | tail`), and chi-square SRM (`srm.chi2`, `srm.p_value`, `srm.breached`).
   - Propagate `algorithm_params` in `/assignment/config` and `/assignment/resolve`.
2. **Rule Lifecycle Governance & Blocklist Impact (`@verqua/rules` + `@verqua/runtime`)**:
   - Extend `rule_items` with `group_name TEXT` and `conditions_json TEXT NOT NULL DEFAULT '{}'`, and support conditional matching in `@verqua/runtime` (`executeRuleset`).
   - Add `GET /v1/rules/rulesets/:id/diagnostics` detecting expired rules, shadowed/duplicate rules, and disabled/zombie rules.
   - Add `POST /v1/rules/blocklist/impact` estimating affected queries and historical PV from `case_items` / `eval_queries` / `exp_events` before adding a blocklist entry.
3. **Web Console (`@verqua/web`)**:
   - Update `ExperimentsDetailPage.vue` (MRR, Rewrite Rate, P95 Latency KPIs, Head/Torso/Tail breakdown table, SRM alert banner) and `ExperimentsNewPage.vue` (structured `algorithm_params` editor).
   - Update `RulesRulesetsPage.vue` (rule `group_name`, `conditions`, diagnostics drawer) and `RulesBlocklistPage.vue` (pre-submit PV impact preview).
