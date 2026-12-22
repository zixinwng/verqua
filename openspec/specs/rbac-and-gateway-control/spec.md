# rbac-and-gateway-control Specification

## Purpose

Define tenant member and project-level RBAC management plus Gateway node heartbeat telemetry and control-plane observation, including cache invalidation and Fail-Open metrics.

## Requirements

### Requirement: Tenant Member and Project-Level RBAC Management
The platform SHALL support managing tenant members (`/v1/platform/members`) and per-project role assignments (`/v1/platform/projects/:id/members`) while protecting the last tenant `owner` from demotion or removal.

#### Scenario: Assign project-level annotator role
- **WHEN** an admin assigns user `usr_2` as `annotator` on `proj_main` via `POST /v1/platform/projects/proj_main/members`
- **THEN** `resolveProjectRole` returns `annotator` for `usr_2` on `proj_main` while tenant `owner`/`admin` retain full project admin access

### Requirement: Gateway Node Heartbeat and Control-Plane Observation
The platform SHALL record Gateway node heartbeats (`/v1/platform/gateways/heartbeat`) and expose node status, active versions, Fail-Open rate, and cache invalidation controls via `/v1/platform/gateways`.

#### Scenario: Gateway reports heartbeat and appears online in Admin
- **WHEN** a Gateway node posts a heartbeat to `/v1/platform/gateways/heartbeat`
- **THEN** `GET /v1/platform/gateways` lists the node with `status: "online"`, active ruleset/blocklist versions, and computed `fail_open_rate`
