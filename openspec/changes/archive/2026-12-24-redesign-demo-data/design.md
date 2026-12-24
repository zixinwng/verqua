# Design: Demo Data Redesign (`redesign-demo-data`)

## Architecture

- **Catalog v2** lives in `packages/demo-search/src/catalog.ts`: deterministic builders expand each category to the target counts (total 396), enrich attributes with `shop_name`/`shop_type`, append flagship store aliases to searchable keywords, and export `DEMO_SKUS` + lookup helpers derived from the built catalog so invalid ids fail at module load.
- **Seed modules** under `apps/api/src/seed/`:
  - `constants.ts`: stable IDs (projects, accounts, rulesets/releases, pipelines, experiments, clusters, gates) and shared seed types.
  - `prng.ts`: Mulberry32 (fixed default seed) and UTC date helpers (`daysAgo`, `hoursAgo`, `utcDayBucket`, `utcHourBucket`, `isWeekendUtc`, `dayTimeWithinWindow`).
  - `platform.ts`: tenant bootstrap (users/memberships/project memberships/connectors/projects), gateways, tokens, webhooks/deliveries, change requests, audit logs.
  - `telemetry.ts`: daily/hourly metrics generators with query profiles/improvement step, raw funnel event generator, ingest keys, sources, sync runs.
  - `eval.ts`: queries/sets, four rounds (items/judgments using catalog snapshots), gold/standard labels, calibrations, exam/QC history, resample tasks, three gates.
  - `cases.ts`: clusters, 22 cases with raw demo-search snapshots, attributions, multi-day history/merge suggestion/verification.
  - `rules.ts`: rule items (10+3), compiled releases per version, approvals, blocklists, pipelines, autopilot runs/settings.
  - `experiments.ts`: layers, experiments/variants, deterministic event generator tuned to configured rates, guardrail alerts, conclusions, lifecycle events.
- **Seed entry** `apps/api/src/seed.ts` re-exports public constants/types/functions and orchestrates a single transaction: if tenant exists read ids and run marker-guarded submodules; each submodule checks its marker (`SELECT ... LIMIT 1`) before inserting.

## Key Decisions

- Anchor timestamps once per `seedDemoData` call (`anchor`) so `T-0` is consistent across modules; generated timestamps for today are clamped to `<= anchor` where chronology matters.
- T-6 improvement step: daily metrics for fixed queries switch from baseline to improved zero-result/CTR/CVR/rewrite rates for day offsets `<= 6`.
- Experiment report denominators come from `exp_events`; generator uses exact per-day bucketed counts with a deterministic distribution (e.g., 1,200 exposures/arm for rank experiment → CTR p≈0.002/CVR p≈0.04; 300/arm rerank → 44 zero-result events = 14.67%; 651/arm synonym → CTR +28% p≈0.015; 160/arm mobile → not significant). Latency arrays are constructed per arm so P95 lands near 46/49 ms.
- Seed row insertion uses parameterized single-row statements in one transaction (simple, dialect-safe); volumes ~8–9k rows and in-memory SQLite stays under the 1s target.
- Cases enums extended (`policy_risk`, `gateway_zero_result`) with web type/locale/filter updates; no DDL changes because columns are TEXT.

## Risks / Trade-offs

- Existing tests assert old seed counts/versions; updated in WP4 to new baseline. E2E fullstack creates its own tenant but reuses demo-search badcases, so existing `防晒冰袖男`/`冰袖 男士 防晒` behavior is preserved.
- Gateway online status uses a 90s heartbeat threshold; seeded online heartbeats use anchor minus 60–75s (not 2 minutes) so nodes actually render online.
