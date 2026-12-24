# Proposal

## Why

The backend telemetry data plane (`packages/telemetry`) is complete, but the Web console has no management entry for ingest keys, HTTP pull sources or query metrics. Operators also land on `AutopilotPage.vue` from the overview inbox and see only raw IDs without readable summaries or accept/dismiss actions, and the new-experiment page shows separator mojibake plus low-level bucket range inputs.

## What Changes

- Add an admin-only **Telemetry & Ingest** page at `/admin/telemetry` (sidebar entry under 系统设置) with three tabs:
  - **Ingest Keys**: list/create/revoke project-scoped `vtk_` keys, one-time plaintext dialog with copy action and a minimal `@verqua/sdk` `createTelemetryClient` snippet.
  - **HTTP Pull Sources**: list/create/edit/delete draft sources, submit activate/update/disable/sync actions through production change requests with a shortcut to `/admin/approvals`, and inspect per-source sync runs (watermark, status, result/error).
  - **Query Metrics Explorer**: query metrics for the active project by query text or `query_hash`, time window and granularity (`hour`/`day`), showing PV, CTR, CVR, zero-result rate and provenance (`source`, `known`, `updated_at`), rendering `known: false` as “无数据” without zero-filling.
- Add typed `telemetryApi` wrappers and DTOs in `apps/web/src/api/client.ts` and `types.ts` matching `packages/telemetry/src/routes.ts`.
- Upgrade `AutopilotPage.vue`: readable suggestion rows (cluster title/query, ruleset name, rule type and payload summary), accept/dismiss dialogs for pending suggestions with target ruleset confirmation, readable run list (ruleset name mapping, localized step/status labels) and structured detail cards with raw JSON collapsed under a debug section.
- Fix separator rendering on `ExperimentsNewPage.vue` using a single safe middle-dot constant, and add percentage traffic inputs/sliders (`0%–100%`) that convert bidirectionally to submitted bucket ranges (`0–10000`) while keeping raw bucket inputs in a collapsible advanced section.

## Capabilities

### New Capabilities

- `web-console/telemetry-and-autopilot`: Admin console operations for telemetry ingest keys, HTTP pull sources and metrics provenance, plus readable Autopilot suggestion review and experiment range UX.

### Modified Capabilities

(none)

## Impact

- Affected code: `apps/web` only (`navigation.ts`, `router.ts`, `api/client.ts`, `api/types.ts`, new `pages/admin/AdminTelemetryPage.vue`, `pages/AutopilotPage.vue`, `pages/experiments/ExperimentsNewPage.vue`, locale files, shared separator helper and tests).
- APIs reused as-is: `/api/telemetry/{ingest-keys,sources,sources/:id/activate|update|disable|sync,sources/:id/sync-runs,metrics/queries}` and existing rules suggestion/autopilot endpoints.
- No database schema, backend or gateway changes.
