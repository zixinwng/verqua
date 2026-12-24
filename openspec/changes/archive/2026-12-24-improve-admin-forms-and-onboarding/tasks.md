# Tasks

## 1. Connector structured form

- [x] 1.1 Add failing web component tests for structured connector fields, create-mode type-switch defaults, auth/secret mapping, edit hydration preserving custom keys, and advanced JSON compatibility; run them and confirm failure
- [x] 1.2 Implement structured connector form with per-type fields, default templates, advanced JSON mode, config/secrets sync and i18n labels; verify new and existing connector tests pass

## 2. Readable approvals and overview aggregate

- [x] 2.1 Add failing tests for readable approval summary, collapsed raw debug JSON, and admin/non-admin overview pending release/change aggregation; confirm failure
- [x] 2.2 Implement approval readable summary/debug disclosure and overview pending aggregate row with admin-only change-request fetching and i18n labels; verify tests pass

## 3. README and full-stack launcher

- [x] 3.1 Write root README.md covering positioning, five-step loop, quick start, demo accounts and dual approval switching, connector and `@verqua/sdk` telemetry examples, env vars and Docker
- [x] 3.2 Add `dev:fullstack` script and `scripts/dev-fullstack.mjs` launching demo-search, API and web with health waits, printed URLs/accounts and clean shutdown

## 4. Verification and archive

- [x] 4.1 Run `pnpm --filter @verqua/web typecheck`, `pnpm --filter @verqua/web test`, and `pnpm --filter @verqua/web build`; fix all failures
- [x] 4.2 Run `pnpm dev:fullstack`, verify demo-search/API/web availability, admin login via API and web root response, then stop cleanly and confirm no leftover processes
- [x] 4.3 Validate change with `openspec validate improve-admin-forms-and-onboarding --type change --strict --no-interactive`, archive it, confirm spec archived paths, and commit all changes

## Workflow follow-up

- Orchestrator syncs AGENTS.md / architecture spec after merge if needed.
