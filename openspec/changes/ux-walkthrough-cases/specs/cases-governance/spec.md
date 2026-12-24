# Spec Delta

## ADDED Requirements

### Requirement: Unified Cluster Live PV Aggregation
`GET /api/cases/clusters` and `/api/cases/clusters/:id` SHALL accept `days` (1..90, default 7, invalid `422 invalid_params`) and enrich clusters with `pv`, `pv_source`, `stored_affected_pv`, `metrics`, `offline_metrics`, `metrics_window`, `stage`, `provenance` and `attribution_meta`. The cluster list MUST share the overview's `MetricsReader` window/aggregation/fallback basis and sort by resolved live PV descending.

#### Scenario: Cluster list and overview agree on live PV and order
- **WHEN** live PV order differs from stored PV order and both endpoints are requested with `days=14`
- **THEN** both return the same resolved PV values and descending order with identical window metadata

#### Scenario: Missing telemetry falls back explicitly
- **WHEN** no `MetricsReader` is configured or no query metrics are known
- **THEN** each cluster returns stored `affected_pv` as `pv` with `pv_source: "stored"` and `metrics.known: false` with null metrics

### Requirement: Cluster Pending Unclustered Count
The cluster page response SHALL include `pending_unclustered_badcases`, the exact count of active (`status != "closed"`) badcases in the project context whose `cluster_id` is null or empty, independent of cluster queue/filter clauses.

#### Scenario: Pending count reflects unclustered active cases
- **WHEN** a project has active badcases without a cluster assignment alongside clustered cases
- **THEN** `pending_unclustered_badcases` equals the active unclustered count for that project

### Requirement: Detailed Cluster Stage Machine
Cluster read models SHALL derive a `stage` with `key`, `track`, `main_status`, `sub_stage`, `links`, `reason`, `target_cluster_id/title` and `ticket_status`. It MUST distinguish AI vs human attribution waiting, rules/model/data disposition substates, offline vs online verification, and merged/ignored/closed convergence.

#### Scenario: AI attribution awaits human confirmation
- **WHEN** a cluster has an AI/rule attribution or root cause without a human attribution row
- **THEN** its stage is `pending_human_confirmation` until a human confirmation/override is recorded

#### Scenario: Rules track exposes draft, gate and approval stages
- **WHEN** a fixing rules-track cluster links a draft release, running gate, blocked gate or pending-approval release
- **THEN** the stage reports `rule_ai_draft`/`rule_human_tuning`, `rule_gate_running`, `rule_gate_blocked` or `rule_pending_approval` respectively

#### Scenario: Model and data tracks report ticket progress
- **WHEN** a fixing model/data-track cluster has no ticket, an open ticket or an in-progress ticket
- **THEN** the stage reports pending-ticket, ticket-pending or ticket-in-progress variants for that track

#### Scenario: Verification distinguishes offline and online experiment states
- **WHEN** a verified cluster links a running experiment, a concluded experiment or no experiment
- **THEN** its stage is `online_experiment_running`, `online_verified` or `offline_verified` respectively

#### Scenario: Merge and ignore convergence expose outcomes
- **WHEN** a source cluster was merged or a closed cluster recorded an ignore reason
- **THEN** its stage reports `merged` with target cluster id/title or `ignored` with the recorded reason

### Requirement: Cluster Stage Direct Links
Every derived cluster stage SHALL expose deduped clickable `links` to associated objects: ruleset version release, gate run, experiment, action ticket, evaluation round and merged target cluster, using their canonical web routes.

#### Scenario: Stage links target canonical pages
- **WHEN** a cluster links a ruleset version, gate run, experiment and action ticket
- **THEN** the stage links target `/rules/releases?ruleset_version=`, `/eval/gates/`, `/experiments/` and the cluster detail tickets anchor respectively

### Requirement: Windowed Case Online and Offline Metrics
`GET /api/cases/cases` and `/api/cases/cases/:id` SHALL accept `days` (1..90, default 7) and return `pv`, `pv_source`, `stored_affected_pv`, `metrics`, `metrics_window`, `offline_metrics` and `provenance`. Offline metrics MUST include round/gate identifiers, NDCG, TopK average score, low-score count/rate and average relevance with explicit `known: false` and nulls when unavailable.

#### Scenario: Case list and detail show windowed online and offline metrics
- **WHEN** a client requests the case list with `days=14` and detail with `days=7` for a case linked to an eval round and gate
- **THEN** responses report matching window metadata, online metrics for each window, and offline `ndcg`, `topk_avg_score`, `low_score_count`, `low_score_rate`, `round_id` and `gate_run_id`

#### Scenario: Unknown case metrics are explicit
- **WHEN** no telemetry or evaluation data exists for a case
- **THEN** `metrics.known` and `offline_metrics.known` are false with null values and stored PV is reported with `pv_source: "stored"`

### Requirement: Cluster Aggregate Metrics at Any Status
Cluster read models SHALL always expose member-aggregate online metrics (total PV, PV-weighted CTR/CVR/zero-result rate) and offline metrics (average NDCG, relevance, low-score rate/count, TopK average) regardless of cluster status, without zero-filling unknown metrics.

#### Scenario: Open cluster exposes combined member aggregates
- **WHEN** an open cluster has member badcases with live online metrics and offline round data
- **THEN** its read model returns known online and offline aggregate metrics before any fixing or verification state

### Requirement: Attribution Model Transparency
Attribution runs SHALL persist model and provider evidence in attribution rows/history, and cluster/case read models SHALL expose `attribution_meta` (`source`, `model`, `provider`, `attributed_at`, `confidence`) with heuristic fallback labels for legacy records.

#### Scenario: Attribution model and time are exposed
- **WHEN** a cluster is attributed via LLM or falls back to the heuristic rules engine
- **THEN** `attribution_meta` reports the model/provider (`heuristic-rules`/`heuristic` for fallback) and timestamp from the persisted evidence

### Requirement: End-to-End Provenance
Cluster and case read models SHALL expose four-tuple provenance: source type and experiment name/arm (or eval round) link, active pipeline profile+version, linked ruleset name/version/status, and linked disposition/verification objects. Auto-diagnosis MUST capture analysis model/provider and pipeline/ruleset context.

#### Scenario: Provenance answers source, experiment and versions
- **WHEN** a cluster/case links an experiment variant, evaluation round and ruleset release in a project with an active pipeline
- **THEN** provenance includes experiment name, arm (`treatment`/`control`/`unknown`) and href, round link, pipeline profile/version/href, ruleset name/version/status/href and disposition links

### Requirement: AI Similar Badcase Discovery
Project-scoped `POST /api/cases/clusters/:id/discover-similar` and `/api/cases/cases/:id/discover-similar` SHALL expand seed queries via LLM (heuristic fallback when unavailable) plus project query library and online-log recall, attach live or snapshot PV, and probe candidates through the active pipeline to flag `zero_result`, `low_relevance` and `same_false_positive_rule` with Top3 previews, high-risk candidates first.

#### Scenario: LLM unavailable still returns dual-source candidates
- **WHEN** discovery runs without a configured LLM for a cluster with similar library queries
- **THEN** the response reports heuristic fallback and includes heuristic variants plus library/online-log candidates with origin and PV source labels

#### Scenario: High-risk candidates carry probe evidence
- **WHEN** a candidate probe returns zero results, a low top score or a rule id matching cluster false-positive evidence
- **THEN** the candidate is marked `high_risk` with corresponding risk flags, suggested signal/severity and a Top3 preview

### Requirement: AI Similar Batch Import
`POST /api/cases/clusters/:id/expanded-badcases` SHALL validate cluster/project/ingest scope, batch ingest selected queries into the target cluster, record a `cluster.expanded_badcases` history event, and optionally create a regression QuerySet when `add_to_query_set` is true.

#### Scenario: Batch import attaches cases and creates regression QuerySet
- **WHEN** selected queries are submitted with `add_to_query_set: true`
- **THEN** cases are created/deduplicated and assigned to the target cluster, cluster aggregates recompute, history records created/assigned counts, and a regression QuerySet contains the selected queries

#### Scenario: Cross-project import is rejected
- **WHEN** a caller passes a `project_id` that differs from or does not resolve to the cluster's project
- **THEN** the request is rejected without creating cases or modifying the cluster
