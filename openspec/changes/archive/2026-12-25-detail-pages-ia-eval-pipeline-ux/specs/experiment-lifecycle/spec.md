# Spec Delta

## ADDED Requirements

### Requirement: Experiment Detail Top ElTabs Information Architecture
`ExperimentsDetailPage` SHALL render `PageHeader` and compact conditional status banners (SRM breach, conclusion/closure) above four standard `ElTabs` (`report` default, `config`, `alerts`, `interpret`) synchronized with `?tab=` via `router.replace`, placing lifecycle event logs inside the `config` tab.

#### Scenario: First viewport exposes standard tabs and report
- **WHEN** a user opens `/experiments/:id` without a `tab` query parameter
- **THEN** the page displays `ElTabs` directly under the header/conditional banners with `report` active by default showing KPIs and variant comparison

#### Scenario: Deep link and refresh preserve active tab
- **WHEN** a user opens `/experiments/:id?tab=config` or switches to the `config` tab
- **THEN** the URL query updates to `?tab=config`, and the `config` tab renders the configuration panel, variant pipeline bindings, lifecycle event log, and collapsed raw JSON
