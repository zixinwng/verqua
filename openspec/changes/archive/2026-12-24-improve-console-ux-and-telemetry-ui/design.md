# Design

## Context

See proposal.md — Why. The telemetry backend routes are already mounted under `/api/telemetry` and `/v1/telemetry`:
- `GET/POST/DELETE /ingest-keys` (admin), create returns `{ key, item }`.
- `GET/POST/PATCH/DELETE /sources` (admin), `GET /sources/:id/sync-runs` (admin); `POST /sources/:id/{activate,update,disable,sync}` returns `{ change_request }` and accepts non-user actors with proposal scopes, so the UI treats them as approval submissions.
- `GET /metrics/queries` requires `project_id`, `from`, `to`, optional `query_hash` (64 lowercase hex), `query`, `granularity` (`hour|day`) and returns `QueryMetricsResult` with per-item `known`, `buckets` and `provenance`.

The web app uses hand-written DTOs in `apps/web/src/api/types.ts`, fetch helpers in `client.ts`, `useAsyncData`, `useProjectStore().activeProjectId`, Element Plus + `ui-kit`, and hand-written zh-CN locale keys in `apps/web/src/locales/zh-CN.ts`.

## Goals / Non-Goals

**Goals:**
- Add typed `telemetryApi` + DTOs mirroring backend contracts.
- Build `/admin/telemetry` with three interactive tabs, project switch reload and admin-only routing.
- Close Autopilot suggestion review (readable context, accept/dismiss dialogs) and make runs/details readable.
- Add percentage traffic controls synchronized with raw bucket inputs; remove separator mojibake risk via a shared constant.

**Non-Goals:**
- No backend, telemetry package, schema, gateway or database changes.
- No new global CSS; reuse existing tokens/classes and scoped styles where needed.
- No change to existing `data-test` selectors or flow-test behavior.

## Decisions

- **API client shape**: add `telemetryApi` to `client.ts` using `apiRequest`/`unwrapItems`; source lifecycle calls return `ChangeRequest`. Metrics query accepts optional `query`, `query_hash`, `from`, `to`, `granularity` as a query object. Types (`IngestKeyDto`, `CreatedIngestKeyResult`, `TelemetrySourceDto`, `TelemetrySyncRunDto`, `QueryMetricsResult`, `TelemetryChangeRequestResult`) live in `types.ts`.
- **Telemetry page composition**: single `AdminTelemetryPage.vue` with `ElTabs` (`data-test="telemetry-tabs"`) and three panes. Each tab has visible `data-test` ids for testability. Load keys/sources/metrics on mount and watch `projectStore.activeProjectId`. Ingest key create & sources use centered `ElDialog`. Source form uses a structured form (name, kind fixed `http_pull`, URL, method, query params JSON, headers JSON, response parsing JSON, secrets JSON) serialized to the backend `config`/`secrets` schema rather than raw config JSON only, keeping config editable. Draft sources use PATCH/DELETE directly; non-draft edits/actions use the change-request endpoints and show an inline success banner with a `RouterLink` to `/admin/approvals`. Sync dialog collects `from`/`to`/`granularity` before calling `/sync`. Sync runs expandable per source via drawer/dialog.
- **Metrics explorer**: form with query text, optional `query_hash`, date-time range inputs defaulting to last 7 days (ISO strings), granularity select. Render items as cards/tables; when `known: false` display “无数据” explicitly; rates (0–1 ratios) format as percentages; provenance line shows `provenance.sources` and `provenance.updated_at`; buckets show per-bucket `source` and `updated_at`.
- **Autopilot**: computed maps `clusterTitleMap` and `rulesetNameMap` from existing `clustersState`/`rulesetsState`. Rule type labels from `rules.ruleTypes`, payload summary from existing `formatRulePayload`. Pending = status not in `accepted|dismissed|failed`. Accept dialog defaults target ruleset to suggestion `ruleset_id` or first ruleset; submits `ruleset_id` and all `accepted_indexes`. Dismiss uses confirm dialog. Run list maps `ruleset_id` to name and localizes `current_step` via new locale keys; detail drawer structured cards plus `<details data-test="autopilot-detail-raw-debug">` containing raw JSON via `prettyJson`.
- **Experiment range UX**: raw `rangeStart`/`rangeEnd` remain source of truth strings for compatibility. Computed percentage getters/setters convert `pct * 100` rounded and clamped to `0–100`. Add percentage `AppInput`s (`experiment-range-start-pct`, `experiment-range-end-pct`) and native `<input type="range" min="0" max="100">` sliders (`experiment-range-start-slider`, `experiment-range-end-slider`). Keep existing raw inputs with identical `data-test` ids inside a `<details data-test="experiment-range-advanced">` advanced section so existing tests still find and set them. `applyPlan` keeps writing raw values; percentages derive automatically.
- **Separator constant**: export `SEPARATOR = "·"` and a `joinSeparator` helper from `apps/web/src/utils/separator.ts`; use it for plan source badge, assignment unit, plan variant badges and query set dropdown option. Regression test asserts rendered text includes `·` in those positions and contains no `路`.

## Risks / Trade-offs

- [Element Plus dialogs teleport to body in tests] → Use `data-test` attributes on dialog content and query `document.body` when needed, consistent with existing tests.
- [Source config validation] → Backend validates `http_pull` config on create/update/propose; UI surfaces API error messages and keeps user input on failure.
- [Existing experiments-flow test expects raw range inputs to be readable/settable] → Keep raw inputs rendered in DOM inside `<details>` (collapsed visually but queryable in tests) and preserve ids/behavior.
- [Suggestion accept with empty rules in legacy fixture] → Review action only calls API on click; existing flow test does not click accept for the empty-rule fixture. New tests use rules with payloads; accept sends indexes only when rules exist.
