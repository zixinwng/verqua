# Spec Delta: Cases Governance (`cases-governance`)

## ADDED Requirements

### Requirement: Cluster signal bucket and source vocabulary for policy/zero-result events
`packages/cases` and the web client MUST accept `policy_risk` as a cluster signal bucket and `gateway_zero_result` as a case source alongside existing values, exposing them in filters, overview type distribution and zh-CN/en-US labels.

#### Scenario: Policy-risk cluster appears in overview and filters
- **WHEN** clusters include `signal_bucket=policy_risk` and cases include `source=gateway_zero_result`
- **THEN** `GET /api/cases/overview` reports the policy_risk bucket, `GET /api/cases/clusters?signal_bucket=policy_risk` returns matching clusters, and both locale dictionaries render readable labels.
