# gateway-multi-project Specification

## Purpose

TBD - created by archiving change p0-2-connector-and-gateway. Update Purpose after archive.

## Requirements

### Requirement: Multi-Project Gateway Configuration and Routing
`@verqua/gateway` SHALL support configuring multiple projects under `projects: Record<string, GatewayProjectConfig>` and routing requests via `/v1/projects/:projectSlug/search`, `/v1/projects/:projectSlug/events`, and `/internal/projects/:projectSlug/blocklist/invalidate`, while preserving `/v1/search` and single-project top-level configuration for the default project.

#### Scenario: Multi-project gateway routes to isolated project runtimes
- **WHEN** a Gateway is configured with `projects.main-search` and `projects.shop-search`
- **THEN** `POST /v1/projects/shop-search/search` uses `shop-search`'s adapter and runtime, `POST /v1/search` uses the default project, and unknown slugs return `404`
