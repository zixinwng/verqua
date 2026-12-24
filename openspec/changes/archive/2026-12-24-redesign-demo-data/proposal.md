# Proposal: Demo Catalog v2 and 14-Day Deterministic Demo Data (`redesign-demo-data`)

## Why

The built-in demo tenant and `demo-search` catalog are disconnected and too thin to demonstrate the product loop: catalog SKUs do not match eval/case/rule/experiment references, telemetry exists for only one day and seven queries, experiments have four exposures per arm, and most console pages (calibration, exams, gateways, approvals, audit, tokens, webhooks, telemetry keys/sources/events, conclusions) render empty states. The demo experience must be rebuilt around one real, deterministic catalog and a 14-day business timeline so every module has credible, linked data upon `pnpm dev:fullstack --reset`.

## What Changes

- Upgrade `@verqua/demo-search` from `demo-v1` (214 items) to `demo-v2`: 396 catalog products across 13 categories, structured `shop_id`/`shop_name`/`shop_type` metadata (official flagship vs third-party vs violation test shop), and seven reproducible badcase families (`iphone16pro` accessory stuffing, `防晒冰袖男` zero result, missing noise-cancelling headphone synonyms, coffee machine brand alias zero results, ranking bias for keyboards/camping lights/kids sun protection, fake/duplicate earphone shop pollution, and org/project global blocklists).
- Export stable demo SKU constants and lookup helpers from `@verqua/demo-search` so `apps/api` seeds reference catalog items by construction rather than hard-coded nonexistent `sku_*` strings.
- Replace the monolithic `apps/api/src/seed.ts` with a thin compatibility entry and modular `apps/api/src/seed/{constants,prng,platform,telemetry,eval,cases,rules,experiments}.ts` files using a fixed-seed Mulberry32 PRNG and anchor-relative UTC timestamps.
- Seed the platform governance layer: four demo accounts (`admin`, `reviewer`, `annotator`, `ops`), project memberships, gateway nodes, API tokens, disabled outbound alert webhook + deliveries, three `change_requests` (one pending activation, one applied sync, one rejected blocklist disable), and 18 cross-14-day audit logs.
- Seed telemetry: 14-day daily query metrics for 22 main + 6 shop queries with a T-6 rule improvement inflection and weekend seasonality, 48 hour-level metrics for 10 core queries, ~1,900–2,400 raw funnel events across six event names, ingest keys, two HTTP pull sources and recent sync runs.
- Seed eval: 24 main + 6 shop queries, three query sets, four time-staged rounds (baseline/candidate done with 40 samples each, active rating with 16 samples/8 pending/5 agreed/3 disagreements, shop baseline), 40 consensus gold labels + 10 standard-bank labels, two LLM calibrations, historical exam attempts and golden QC results, resample tasks and three regression gate runs including one failed regression.
- Seed cases: nine clusters covering all five lifecycle states (including `policy_risk` bucket and `gateway_zero_result` source), 22 linked cases with real catalog snapshots, human/AI attributions, multi-day history with a pending merge suggestion, and verification history.
- Seed rules/pipelines/autopilot: ten grouped `rs_demo_main` rules covering all seven rule types (synonym/rewrite/fallback/boost/bury/pin/block), three shop rules, aligned org/project blocklists, release versions (v1 active, v2 pending approval by reviewer, v3 draft with pinned-blocked-item conflict warning, shop v1 active), `semantic-rerank` v1/v2/v3 and `fast-lexical` v1 pipelines, and Autopilot suggestions/runs.
- Seed experiments: layers and four main experiments (running positive significant `exp_demo_search_rank` with 10-day trend; running `exp_demo_rerank_guardrail` breaching 8% zero-result guardrail with critical alert; concluded `exp_demo_synonym_v1` with human-confirmed rollout conclusion; paused `exp_demo_mobile_boost`) plus a draft shop experiment, with deterministic multi-day `exp_events` carrying buckets, MRR ranks, latency and rewrite flags, plus lifecycle events.
- Update seed/catalog/eval/adapters tests, e2e compatibility, README demo accounts/catalog notes, and architecture documentation.

## Capabilities

### New Capabilities

- `demo-search-catalog`: deterministic `demo-v2` product catalog, shop metadata, featured SKU helpers, and reproducible seven-family badcase behavior.
- `demo-seed-data`: modular deterministic 14-day demo seed across platform, telemetry, eval, cases, rules and experiments, with idempotent markers, catalog SKU consistency and relative anchor timeline.

### Modified Capabilities

- `cases-governance`: support `policy_risk` cluster signal bucket and `gateway_zero_result` case source in validation/DTO/UI labels.

## Impact

- **Demo search**: `packages/demo-search/src/catalog.ts`, `src/index.ts`, README and tests; catalog version becomes `demo-v2` and total items 396.
- **API seed**: `apps/api/src/seed.ts` becomes a thin entry over new `apps/api/src/seed/*.ts` modules; `apps/api/package.json`/`tsconfig.json` add `@verqua/demo-search`.
- **Cases enums**: extend cluster signal buckets and case sources in `packages/cases`, web API types, locale labels and cases filter options.
- **Tests/docs**: update seed, eval, pipeline/experiment admission, demo-search/adapters tests, `README.md`, `openspec/specs/verqua-architecture.md` and `AGENTS.md`.
- **Out of scope**: no schema/migration DDL changes, no new mock LLM provider with fake API keys, no external service dependency.
