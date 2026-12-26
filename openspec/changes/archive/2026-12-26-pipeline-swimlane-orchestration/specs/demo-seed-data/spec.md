# Spec Delta

## MODIFIED Requirements

### Requirement: Rules, pipelines, blocklists and Autopilot
The seed MUST create `rs_demo_main` (10 rules across all 7 types with groups/conditions/timed pins), `rs_demo_shop` (3 rules), aligned org/main/shop blocklists, the existing pipeline profiles (`semantic-rerank`, `fast-lexical`, `ltr-gmv-rank`), a ready-to-use multi-way parallel recall + RRF fusion demo pipeline profile (`multi-recall-demo` /「多路召回 RRF 融合管线」with active `v1` using `parallel_group` across `adapter` + `adapter_broad` into `fusion (rrf)`, and a `v2` `pending_approval` version adjusting `fusion`/`rerank` for swimlane diff review), and Autopilot suggestions/runs.

#### Scenario: Rule sandbox and approvals show expected state
- **WHEN** sandbox preview runs rules for the badcase queries and releases are listed
- **THEN** `rp-main-search-main-v1` and `rp-shop-search-default-v1` are active, `rp-main-search-main-v2` and `pl-semantic-rerank-v2` are pending approval, `v3` versions are drafts with a draft blocked-pin warning, and Autopilot has two ready suggestions plus completed/waiting_gate/gate_failed runs

#### Scenario: Multi-recall RRF demo pipeline runs end-to-end in sandbox and releases
- **WHEN** an operator opens `/rules/pipelines`, `/rules/sandbox`, or `/rules/releases` on the seeded demo tenant
- **THEN** `multi-recall-demo` appears with active `pl-multi-recall-demo-v1` (parallel `adapter` + `adapter_broad` recall branches feeding an `rrf` `fusion` stage) and `pl-multi-recall-demo-v2` in `pending_approval`, sandbox replay executes both branches concurrently producing `parallel_group` traces and RRF fusion output, and the release review dialog renders a swimlane diff between `v1` and `v2`
