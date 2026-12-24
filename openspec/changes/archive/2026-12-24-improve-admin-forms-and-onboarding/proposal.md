# Proposal

## Why

Admin connector configuration currently requires hand-written JSON, production change-request approvals display raw JSON without a clear summary, and rule release approvals live in a separate queue with no consolidated pending entry on the overview. New users also lack a user-facing README and a one-command way to boot the full stack, raising the cost of going from clone to a working closed-loop demo.

## What Changes

- Replace the connector dialog's JSON-only primary UX with a structured form whose fields adapt to the selected connector type (`demo`, `elasticsearch`, `opensearch`, `rest_json`), including endpoint, index/path, timeout and auth/header/API key inputs.
- On create, switching connector type fills the matching default configuration template. Editing hydrates structured fields from existing config while unknown custom keys are preserved.
- Keep an "advanced JSON mode" switch for raw config and secrets editing so existing custom configurations remain fully compatible.
- In the admin approvals page, expand details into a readable summary (change kind, target resource, key before/after fields, execution status, decision info) and move raw `diff`/`payload`/`apply_result` JSON into a collapsed debug section.
- Add a "pending releases and changes" aggregate row to the overview inbox combining pending items from `/rules/releases` (pipeline + ruleset releases) with pending `/admin/approvals` change requests, where the change-request count and link are visible/fetched only for admin roles.
- Add a root `README.md` covering product positioning, the five-step closed loop, quick start, demo accounts and dual-approval walkthrough, connector and telemetry SDK examples, common environment variables and Docker deployment.
- Add a `dev:fullstack` script that boots `demo-search`, `api` and `web` together, waits for health, prints URLs and demo accounts, and shuts all child processes down cleanly.

## Capabilities

### New Capabilities

- `web-console/admin-forms-and-onboarding`: structured connector configuration with advanced JSON compatibility, readable production-change approval details, overview pending release/change aggregation with admin scoping, user onboarding documentation and one-command full-stack local launch.

### Modified Capabilities

## Impact

- `apps/web/src/pages/admin/AdminConnectorsPage.vue`, `apps/web/src/pages/admin/AdminApprovalsPage.vue`, `apps/web/src/pages/OverviewPage.vue`, `apps/web/src/locales/zh-CN.ts`
- New web component tests alongside the existing admin CRUD, approvals and overview tests
- Root `README.md`, `package.json` (`dev:fullstack` script), `scripts/dev-fullstack.mjs`
- No database schema, API contract or backend behavior changes.
