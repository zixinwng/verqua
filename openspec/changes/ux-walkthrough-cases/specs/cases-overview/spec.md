# Spec Delta

## MODIFIED Requirements

### Requirement: Live PV Metrics and Severity Encoding
The overview SHALL read live query metrics via `MetricsReader` using the same UTC `days` window and aggregation basis as the cluster list, returning per-cluster `pv`, `pv_source`, online/offline metrics, stage and attribution metadata. Missing live metrics SHALL fall back to stored PV with `pv_source: "stored"` and MUST NOT zero-fill unknown values.

#### Scenario: Live telemetry drives PV and shares
- **WHEN** telemetry returns known PV for a cluster's query hashes and another cluster has no telemetry
- **THEN** the first cluster reports `pv_source: "live"` with summed PV/CTR, the second reports `pv_source: "stored"` with stored PV, and PV shares use the resulting PV values

#### Scenario: Window selection uses requested days
- **WHEN** the request passes `days=30`
- **THEN** metrics are queried with a 30-day UTC day window and the response window metadata reports that range

#### Scenario: Same cluster has identical PV in overview and cluster list
- **WHEN** the overview and cluster list are requested with the same `days` window
- **THEN** both endpoints return the same resolved PV, `pv_source` and descending PV ordering for every cluster

### Requirement: Cases Overview Dashboard
The Web console SHALL provide `/cases/overview` with KPI cards, PV/severity bubble map, type bars, lifecycle progress stages, and a bottom priority table titled 「高优待治理问题簇（Top N）」 with a window-preserving 「查看全部问题簇 →」 link using the same columns, status/stage badges and PV source labels as the cluster list.

#### Scenario: Overview visualizes PV size and severity color
- **WHEN** the overview returns clusters with different PV and severity values
- **THEN** the bubble for a larger-PV cluster is larger and its severity class reflects darker color, with legend text explaining size=PV and color=severity

#### Scenario: Empty overview offers discovery actions
- **WHEN** the project has no clusters
- **THEN** the overview shows an empty state with actions to open discovery or multi-source import

#### Scenario: Priority cluster section matches cluster list semantics
- **WHEN** the overview returns top clusters with mixed live/stored PV and detailed stages
- **THEN** the bottom section title includes the count, its link opens `/cases/clusters?days=<selected>`, and rows show the same columns, PV source badges, status and stage text as the cluster list

#### Scenario: Window switch refreshes overview and link target
- **WHEN** an operator selects 14 days in the overview selector
- **THEN** the overview requests `days=14`, refreshes values, and the all-clusters link targets `/cases/clusters?days=14`
