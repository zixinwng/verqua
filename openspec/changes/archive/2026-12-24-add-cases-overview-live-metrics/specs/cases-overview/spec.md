# Cases Overview with Live Metrics

## Purpose

Provide a project-scoped problem posture homepage that quantifies online problems, Badcase/cluster coverage, PV-weighted severity and resolution progress using live telemetry metrics.

## ADDED Requirements

### Requirement: Cases Overview Aggregation API
`GET /v1/cases/overview?project_id=&days=` SHALL return project-scoped `kpis` (active/total clusters, active/total Badcases, clustered Badcases, average cases per cluster, total PV, resolved clusters and resolution rate), `type_distribution` grouped by signal bucket, `status_progress` across open/attributed/fixing/verified/closed, `top_clusters` sorted by PV, and `window` metadata, with cross-project isolation.

#### Scenario: Overview aggregates scale, type share and progress
- **WHEN** a project has two open clusters (one zero-result, one low-relevance) and one verified cluster
- **THEN** the overview reports `active_clusters: 2`, `total_clusters: 3`, `resolved_clusters: 1`, grouped distribution counts/shares and lifecycle stage counts consistent with the project data

### Requirement: Live PV Metrics and Severity Encoding
The overview SHALL read live query metrics via `MetricsReader` for cluster query hashes (batched, UTC `days` window, default 7) and return per-cluster `pv`, `pv_source` (`live|stored`), metric provenance (`known`, `coverage`, `clicks`, `conversions`, `ctr`, `cvr`, `zero_result_rate`, `sources`, `updated_at`) and member-case `severity`. Missing live metrics SHALL fall back to stored `affected_pv` with `pv_source: "stored"`.

#### Scenario: Live telemetry drives PV and shares
- **WHEN** telemetry returns known PV for a cluster's query hashes and another cluster has no telemetry
- **THEN** the first cluster reports `pv_source: "live"` with summed PV/CTR, the second reports `pv_source: "stored"` with stored PV, and PV shares use the resulting PV values

#### Scenario: Window selection uses requested days
- **WHEN** the request passes `days=30`
- **THEN** metrics are queried with a 30-day UTC day window and the response window metadata reports that range

### Requirement: Cases Overview Dashboard
The Web console SHALL provide independent homepage `/cases/overview` as the default 问题治理 landing page with KPI cards, a bubble map encoding bubble size by PV and color depth by severity, signal-bucket PV share bars, lifecycle progress stages linking to cluster status filters, a top online clusters table with PV share/source badges, window selector (7/14/30 days), refresh, and empty state. Top nav SHALL enter `/cases/overview`.

#### Scenario: Overview visualizes PV size and severity color
- **WHEN** the overview returns clusters with different PV and severity values
- **THEN** the bubble for a larger-PV cluster is larger and its severity class reflects darker color, with legend text explaining size=PV and color=severity

#### Scenario: Empty overview offers discovery actions
- **WHEN** the project has no clusters
- **THEN** the overview shows an empty state with actions to open discovery or multi-source import

### Requirement: Discovery Import Dialog and Merged Cluster Workspace
Multi-source import SHALL open as a dialog from `/cases/items` with offline-eval/file tabs; `/cases/import` SHALL redirect to `/cases/items?import=1`. 归纳与治理 SHALL be one `/cases/clusters` workspace with all queues, merge action and detail governance; `/cases/governance` SHALL redirect to `/cases/clusters?queue=pending_attribution`. Sidebar SHALL list only 问题概览、发现问题、问题簇.

#### Scenario: Items page opens import dialog
- **WHEN** the operator clicks 多源导入 on `/cases/items`
- **THEN** a dialog opens with 离线评测导入 and 文件导入 tabs and successful import refreshes the list/overview

#### Scenario: Governance deep link redirects to merged workspace
- **WHEN** navigating to `/cases/governance`
- **THEN** the router redirects to `/cases/clusters?queue=pending_attribution` in the single merged cluster workspace
