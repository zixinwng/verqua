# Spec Delta

## MODIFIED Requirements

### Requirement: Cases Workflow Stage Ordering
The Cases sidebar SHALL order navigation as `问题概览 → 问题簇 → Badcase 明细` with `/cases/badcases` aliasing `/cases/items`. The clusters page MUST expose an 「AI 聚类未处理 Badcase（当前有 N 条待归簇）」 action that triggers the existing organize endpoint and refreshes in place.

#### Scenario: Sidebar and stage guide follow the three stages
- **WHEN** an operator opens the Cases module
- **THEN** the sidebar lists 问题概览, 问题簇 and Badcase 明细 in that order, and `/cases/badcases` resolves to `/cases/items`

#### Scenario: Governance view focuses on treatment queues
- **WHEN** the operator opens `/cases/governance`
- **THEN** the router redirects to `/cases/clusters?queue=pending_attribution` and the clusters workspace loads the pending-attribution queue

#### Scenario: Pending AI organize triggers from clusters page
- **WHEN** the clusters page shows `pending_unclustered_badcases` greater than zero and the operator clicks the pending AI organize action
- **THEN** the page posts to the organize endpoint with the project and `use_ai: true`, stays on `/cases/clusters`, and refreshes clusters and suggestions

### Requirement: Readable Evidence Detail and Auto Mode UI
The Badcase detail dialog SHALL provide a 7/14/30/90-day selector refreshing list/detail metrics, show windowed online metrics and offline evaluation metrics with explicit window/source/unknown states, render four-tuple provenance, structured snapshot rows, and collapsed raw JSON debug content, while preserving smart-add from query only.

#### Scenario: Detail drawer renders structured snapshot rows
- **WHEN** a case with snapshot items is opened
- **THEN** the dialog shows readable snapshot rows and labels, with raw JSON only in the collapsed debug details

#### Scenario: Smart add creates a case from query only
- **WHEN** an operator enters a query in the smart-add dialog and submits
- **THEN** the page calls the auto-diagnose endpoint and refreshes the case list without requiring manual field entry

#### Scenario: Switching window refreshes list and open detail
- **WHEN** an operator changes the Badcase list or detail dialog window from 7 to 30 days
- **THEN** list and open detail request `days=30`, refresh online metrics and window labels, and keep offline metrics and provenance visible

#### Scenario: Detail shows provenance and unknown offline state
- **WHEN** a case has linked experiment/round/ruleset provenance but no offline evaluation data
- **THEN** the dialog shows experiment arm and links, pipeline/ruleset versions, attribution model/provider and an explicit unknown offline-evaluation message instead of zeros

## ADDED Requirements

### Requirement: AI Similar Badcase Discovery UI
The Badcase detail dialog and cluster detail page SHALL provide an 「AI 拓词发现同类 Badcase」 entry calling case-scoped or cluster-scoped discovery, displaying candidate origins, PV labels, risk flags, high-risk highlighting and Top3 previews, with multi-select batch import into the current cluster and optional regression QuerySet creation.

#### Scenario: Case dialog runs case-scoped discovery and imports into cluster
- **WHEN** an operator opens a Badcase in a cluster, runs discovery and imports selected candidates
- **THEN** the dialog calls the case-scoped discovery endpoint, renders candidate risk/Top3/PV details, and posts selected queries to the cluster's expanded-badcases endpoint

#### Scenario: Cluster page discovery previews and imports high-risk queries
- **WHEN** an operator runs discovery from a cluster detail page
- **THEN** the page shows expansion source/fallback summary, preselects high-risk non-existing candidates, shows Top3 previews and PV labels, and refreshes cluster detail after import with created/assigned and QuerySet status
