# Tasks

## 1. Telemetry API Client and Admin Telemetry Page

- [x] 1.1 Add failing component test `apps/web/src/telemetry-admin.test.ts` covering the three tabs, project filtering, one-time ingest key dialog with SDK snippet/copy, draft vs change-request source actions, sync runs view and `known: false` metrics; verify it fails against current code
- [x] 1.2 Add telemetry DTOs in `apps/web/src/api/types.ts` and `telemetryApi` wrappers in `apps/web/src/api/client.ts` for ingest keys, sources, sync runs, source lifecycle actions and query metrics; verify with focused API/client test or typecheck
- [x] 1.3 Create `apps/web/src/pages/admin/AdminTelemetryPage.vue` with three tabs, dialogs, approval notice link and readable zh-CN labels; wire route `/admin/telemetry` with `meta: { admin: true }` and sidebar entry; verify `telemetry-admin.test.ts` passes
- [x] 1.4 Add locale keys for telemetry management in `apps/web/src/locales/zh-CN.ts`; verify telemetry test and navigation expectations

## 2. Autopilot Review Loop

- [x] 2.1 Add failing component test `apps/web/src/autopilot-review.test.ts` covering readable suggestion rows, accept dialog with ruleset selection, dismiss confirm dialog, readable run list labels and structured detail cards with collapsed raw debug data; verify it fails against current code
- [x] 2.2 Upgrade `apps/web/src/pages/AutopilotPage.vue` suggestion table with cluster/query, ruleset name, rule types, payload summary and accept/dismiss dialogs; verify new test and existing autopilot flow assertions pass
- [x] 2.3 Upgrade run list and detail drawer with ruleset-name mapping, localized step/status labels, structured source/preview/error cards and collapsed raw debug JSON; verify `autopilot-review.test.ts` and `cases-rules-flow.test.ts` pass

## 3. Experiments New Page UX

- [x] 3.1 Add failing component test `apps/web/src/experiments-new-ux.test.ts` covering percentage input/slider conversion to `range_start`/`range_end`, bidirectional raw sync, apply-plan sync and no `路` separator mojibake; verify it fails against current code
- [x] 3.2 Add shared separator helper and update `apps/web/src/pages/experiments/ExperimentsNewPage.vue` separator usages; verify regression assertions pass
- [x] 3.3 Add percentage inputs/sliders with bidirectional conversion, keep raw bucket inputs in collapsible advanced settings and preserve existing `data-test` selectors; verify `experiments-new-ux.test.ts` and `experiments-flow.test.ts` pass

## 4. Verification Gates

- [x] 4.1 Run `pnpm --filter @verqua/web typecheck` and fix all type errors
- [x] 4.2 Run `pnpm --filter @verqua/web test` and ensure all tests pass
- [x] 4.3 Run `pnpm --filter @verqua/web build` and ensure the production build succeeds
