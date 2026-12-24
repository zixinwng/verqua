# Design

## Context

- `packages/experiments/src/report.ts` already computes `relative_lift`, `z`, `p_value`, `significant` and `direction` per metric variant, and `assignment.ts` already knows the `paused` status.
- `compileAssignmentConfig` only selects experiments with `status = 'running'`; the runtime TrafficLab client and local assignment resolver also skip non-running experiments. Pause/resume therefore only needs guarded status transitions plus audit/event emission.
- `apps/api` already wires the `DomainEventBus` and `experiments` routes share platform auth/DB/audit primitives.
- The Web detail page is a single Vue SFC using Element Plus dialogs; no chart library is installed, so the trend view will be a small inline SVG.
- Docker is unavailable in this environment; deployment assets must be statically validated.

## Goals / Non-Goals

**Goals:**

- Enforce legal `running ↔ paused` transitions with audit and domain events, and prove paused experiments are excluded from assignment delivery.
- Provide classification-ready significance output and daily series in the existing report payload without breaking existing response fields.
- Give operators a clear experiment decision UI with lift/significance, trend visualization and a human-friendly conclusion form that preserves existing evidence contracts.
- Provide a runnable self-hosted Compose stack with persistent API data and a reverse-proxied Web console, plus repeatable static validation.

**Non-Goals:**

- No schema or migration changes; `exp_experiments.status` and `exp_events.occurred_at` already exist.
- No statistical library, chart library or Docker daemon requirement.
- No automated gateway cache push for pause/resume; the gateway picks up the next config poll/refresh and local resolution filters non-running experiments (fail-open, existing behavior).
- No archive or main-spec sync in this change.

## Decisions

1. **Pause/resume as explicit transition helpers**: Add `pauseExperiment` / `resumeExperiment` (or a guarded transition helper) in `assignment.ts` that checks current status and throws `ExperimentError(409, "invalid_state_transition")` on illegal states, then routes append `appendAudit` (`experiment.paused` / `experiment.resumed`, actor + project + from/to) and publish `experiments.experiment.paused` / `experiments.experiment.resumed` (with `projectId`, experiment id/name, actor, timestamp). Reusing unrestricted `updateExperimentStatus` would allow illegal jumps, so guarded helpers are preferred while keeping `updateExperimentStatus` unchanged for existing `/start` behavior.
2. **Significance classification with minimum arm sample**: Keep `significant`/`p_value`/`direction` and add `significance`. Define `MIN_SAMPLE_PER_ARM = 20`: control -> `control`; arms with `< 20` exposures (including zero control exposures) -> `insufficient_sample` with null `z`/`p_value` and `significant: false`; otherwise run the existing pooled two-proportion z-test and classify `significant_positive` / `significant_negative` when `p < 0.05` (direction up/down), else `not_significant`. This threshold keeps existing 20-per-arm telemetry tests significant while giving the UI an honest small-sample bucket.
3. **Daily series shape**: Return `daily_series: Array<{ date: "YYYY-MM-DD", variants: Array<{ variant_key, is_control, exposures, clicks, conversions, zero_results, ctr, cvr, zero_result_rate }> }>` sorted ascending by UTC date, with every report variant present per date (zeros when no events). Aggregate in JS from `exp_events` rows (`occurred_at`, `event_name`, `variant_key`, `props`) to stay dialect-neutral across SQLite/PostgreSQL; exclude `zero_result` events with `props.policy_blocked === true` consistently with the guardrail.
4. **Web conclusion dialog**: Fetch project clusters via `casesApi.listClusters({ project_id, limit: 100 })` when opening the dialog and tolerate failures (e.g. cases module disabled) with an empty option list and hint. Replace the comma text input with an Element Plus multi-select carrying `data-test="conclusion-cluster-ids"`. Provide structured optional fields `关键指标` (`evidence.key_metrics`) and `结论备注` (`evidence.note`); keep the raw `补充证据 JSON` textarea (`data-test="conclusion-evidence"`) inside a default-collapsed `<details>` advanced section. Submission still sends `human_confirmed: true`, `cluster_ids` top-level and inline in `evidence.cluster_ids`, merged with structured fields and parsed raw JSON (raw JSON keys preserved, structured fields applied when non-empty).
5. **Trend chart**: A dependency-free inline SVG chart in the detail page plots daily CTR (and CVR selectable? keep it simple: metric toggle CTR/CVR) per variant with stable color classes, legend, date axis labels and an empty state. Distinguish control vs treatment via stroke style/color and label. Data-test hooks (`experiment-daily-trend`, `experiment-trend-points`) make it testable in jsdom.
6. **Docker multi-stage design**: A shared dependency/build stage compiles the workspace once; `web-build` runs `pnpm --filter @verqua/web build`. Final stages: `gateway` (placed last so the default `docker build .` keeps gateway behavior and port 8787), `api` (runs `node apps/api/dist/node.js`, binds `0.0.0.0`, defaults `VERQUA_SQLITE_PATH=/app/data/verqua.sqlite` with `/app/data` volume writable by `node`), `web` (`nginx:1.27-alpine`, copies static `apps/web/dist` and an envsubst template proxying `/api` and `/v1` to `${API_UPSTREAM}` with SPA fallback), and `demo-search` (runs `node packages/demo-search/dist/cli.js`, port 7801) for the optional Compose profile.
7. **Compose + static validator**: Compose uses named volume `verqua-data`, `api`/`web`/`gateway` services, `demo-search` under `profiles: ["demo"]`, healthless startup with `depends_on`. Gateway configures clients through existing env overrides (`SEARCH_ADAPTER=demo`, `DEMO_SEARCH_URL`, `*_BASE_URL`, `*_TOKEN`) instead of adding a Compose-only YAML. `.env.example` documents ports, secrets, SQLite/PG URLs and gateway tokens; `.gitignore` adds `!.env.example`. A dependency-free Node script parses the YAML with the gateway's existing `yaml` package and asserts Dockerfile stages/targets, Compose services/targets/volume/profile/env references, and `.env.example` keys.

## Risks / Trade-offs

- [Existing small-sample fixtures change significance output] -> Keep legacy fields intact and derive a safe fallback in the Web UI when `significance` is absent; tests cover small-sample classification explicitly.
- [Gateway holds cached assignment config until next poll/refresh] -> Document eventual propagation; existing config contains `status` and runtime filters non-running experiments, and route tests prove paused experiments disappear from freshly compiled delivery configs.
- [Cases module disabled blocks cluster list fetch] -> Catch the error in the dialog and keep manual selection optional; `cluster_ids` remain optional and backward compatible.
- [Compose gateway tokens require a real API token] -> Provide placeholder defaults so the stack starts, and document creating a scoped API token then updating `.env`/restarting gateway; gateway remains fail-open when tokens are rejected.
- [Docker daemon unavailable] -> Validate Dockerfile/Compose structurally with `pnpm check:selfhost` and record the limitation instead of claiming a real image build.

## Migration Plan

No data migration is needed. Deploying the new API/report fields is additive; existing clients can ignore `significance` and `daily_series`. Self-hosting is opt-in via the new Docker targets and Compose file. Rollback is reverting the change commit; stored experiment statuses remain valid.
