# demo-seed-data Specification

## Purpose

Defines the modular, deterministic 14-day demo seed for the demo tenant across platform governance, telemetry, eval, cases, rules and experiments, including idempotency and catalog SKU consistency.

## Requirements

### Requirement: Modular deterministic seed with relative 14-day timeline
`seedDemoData` MUST orchestrate modular seed builders under `apps/api/src/seed/` using an anchor time (`options.now`, default current time), Mulberry32 deterministic PRNG, and UTC day/hour helpers. It MUST generate 14 days (`T-13` to `T-0`) of daily query metrics for 28 queries (22 main + 6 shop) and 48 hours of hourly metrics for 10 core queries, with a T-6 rule-rollout improvement inflection and weekend traffic seasonality.

#### Scenario: Re-running reset yields identical ordering/statistics
- **WHEN** `seedDemoData` runs with the same fixed anchor twice against fresh databases
- **THEN** deterministic counts, timestamps, experiment statistics and series are reproducible without `Math.random()`.

### Requirement: Four demo accounts and project roles
The seed MUST create four accounts with password `verqua123`: `admin@verqua.dev` (owner), `reviewer@verqua.dev` (editor; main editor/shop viewer), `annotator@verqua.dev` (viewer; main annotator) and `ops@verqua.dev` (admin).

#### Scenario: Accounts can log in with expected roles
- **WHEN** each demo account logs in with tenant `demo` and password `verqua123`
- **THEN** roles are owner, editor, viewer and admin respectively and project memberships match the blueprint.

### Requirement: Platform governance data
The seed MUST populate both projects/connectors, two online gateway nodes plus one stale staging node, two API tokens (one revoked), one disabled alert webhook with three deliveries, three change requests (pending activation, applied sync, rejected blocklist disable), and 18 audit logs spanning 14 days; it MUST NOT seed fake LLM providers.

#### Scenario: Governance pages are populated
- **WHEN** the demo tenant is seeded
- **THEN** gateway nodes report `online`/`stale`, approvals list pending/applied/rejected requests, audit logs cover 14 distinct dates, and all admin tables have rows.

### Requirement: Telemetry data plane seed
The seed MUST insert three ingest keys (main: `web-search-sdk` active + `old-mobile-sdk` revoked; shop: `shop-web-sdk` active), two HTTP pull sources on main (one active with watermark/last sync, one draft), five recent sync runs (4 success + 1 failed timeout at T-3), ~1,900–2,400 raw events covering `search/impression/click/conversion/zero_result/feedback` with real catalog item ids across projects/experiments, and rollup rows whose hashes/queries match the events.

#### Scenario: Telemetry and overview queries find known data
- **WHEN** metrics are queried for `iphone16pro` daily and `无线降噪耳机` hourly
- **THEN** `known: true` rows exist with pre/post-improvement slopes, and source/sync/event lists are non-empty.

### Requirement: Eval dataset and gate history
The seed MUST provide 24 main + 6 shop eval queries, three query sets (12/6/6), three main rounds plus one shop round using real catalog SKUs, 40 consensus gold labels and 10 standard-bank labels covering grades 0–3, two completed calibration runs, qualifications for admin (5/5) and annotator (4/5) without reviewer, passed exam attempts and golden QC results, two pending/two submitted resample tasks, and three gate runs (`pass`, `fail` with two regressed queries, retry `pass`).

#### Scenario: Eval pages and gates are populated
- **WHEN** listing queries/queries sets/calibrations/gates and requesting tasks/arbitration
- **THEN** counts match seed blueprint, standard pool has 10 items, and active round exposes 8 unjudged/5 agreed/3 disagreements on `evr_demo_active`.

### Requirement: Cases clusters, cases, attributions and history
The seed MUST create nine clusters across main/shop covering statuses `open/attributed/fixing/verified/closed` with plan-specified ids/buckets/severities and 22 cases (18 main + 4 shop) with real catalog snapshots and sources including `queryjudge`, `online_signal`, `feedback`, `gateway_zero_result`; attributions for non-open clusters (proposed and confirmed), multi-day history events, one pending `ai_merge_suggestion`, and verification/closure events for verified/closed clusters.

#### Scenario: Cases overview and queues are populated
- **WHEN** `/api/cases/overview` and `/api/cases/clusters` are queried for main and shop
- **THEN** all five statuses appear, live metrics resolve for metric-covered queries, and queue counts show pending attribution, merge suggestion, handoff sent and to-verify items.

### Requirement: Rules, pipelines, blocklists and Autopilot
The seed MUST create `rs_demo_main` (10 rules across all 7 types with groups/conditions/timed pins), `rs_demo_shop` (3 rules), aligned org/main/shop blocklists, the existing pipeline profiles (`semantic-rerank`, `fast-lexical`, `ltr-gmv-rank`), a ready-to-use multi-way parallel recall + RRF fusion demo pipeline profile (`multi-recall-demo` /「多路召回 RRF 融合管线」with active `v1` using `parallel_group` across `adapter` + `adapter_broad` into `fusion (rrf)`, and a `v2` `pending_approval` version adjusting `fusion`/`rerank` for swimlane diff review), and Autopilot suggestions/runs.

#### Scenario: Rule sandbox and approvals show expected state
- **WHEN** sandbox preview runs rules for the badcase queries and releases are listed
- **THEN** `rp-main-search-main-v1` and `rp-shop-search-default-v1` are active, `rp-main-search-main-v2` and `pl-semantic-rerank-v2` are pending approval, `v3` versions are drafts with a draft blocked-pin warning, and Autopilot has two ready suggestions plus completed/waiting_gate/gate_failed runs

#### Scenario: Multi-recall RRF demo pipeline runs end-to-end in sandbox and releases
- **WHEN** an operator opens `/rules/pipelines`, `/rules/sandbox`, or `/rules/releases` on the seeded demo tenant
- **THEN** `multi-recall-demo` appears with active `pl-multi-recall-demo-v1` (parallel `adapter` + `adapter_broad` recall branches feeding an `rrf` `fusion` stage) and `pl-multi-recall-demo-v2` in `pending_approval`, sandbox replay executes both branches concurrently producing `parallel_group` traces and RRF fusion output, and the release review dialog renders a swimlane diff between `v1` and `v2`.

### Requirement: Multi-day experiments with statistically valid reports
The seed MUST create layers and five experiments (running significant positive, running zero-result guardrail breach, concluded rollout, paused not-significant, shop draft) with multi-day events carrying buckets, ranks, latency, rewrite flags and real catalog items.

#### Scenario: Experiment reports are valid
- **WHEN** reports are computed for seeded experiments
- **THEN** `exp_demo_search_rank` has `p_value < 0.05` and `daily_series.length >= 10`, `exp_demo_rerank_guardrail` zero-result rate is 14.7% against an 8% threshold with a critical open alert, `exp_demo_mobile_boost` is not significant, `exp_demo_synonym_v1` has a human-confirmed rollout conclusion linked to clusters, and `exp_demo_shop_flagship` is a draft.

### Requirement: Strict idempotency and SKU cross-consistency
Every seed module MUST check a marker row; calling `seedDemoData` a second time MUST return `{ seeded: false }` and leave all table counts unchanged. All seeded `item_id` references in eval items, gold labels, case snapshots, rule pins/blocks/fallback, experiment events and telemetry events MUST exist in `getDemoCatalog()`.

#### Scenario: Second seed is a no-op
- **WHEN** `seedDemoData` is called twice on the same database
- **THEN** the second call returns `seeded: false` and full row-count snapshots (including new tables) are identical.
