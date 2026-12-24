# Proposal: Experiment Decision Controls and Self-Hosted Docker (`enhance-experiments-decision-and-selfhost-docker`)

## Why

Online experiment operators cannot pause or resume a running experiment from the console, the report lacks control-relative lift, significance badges and a per-day trend view, and the conclusion dialog still requires raw JSON and comma-separated cluster ids. At the same time, the root `Dockerfile` only runs the Gateway, so a self-hosted deployment has no containerized API, Web console, persistent database volume or one-command Compose stack.

## What Changes

- Add `POST /v1/experiments/experiments/:id/pause` and `POST /v1/experiments/experiments/:id/resume` enforcing `running ↔ paused` transitions, recording audit logs and publishing `experiments.experiment.paused` / `experiments.experiment.resumed` events; paused experiments stay out of assignment configs and gateway routing.
- Extend experiment reports with per-variant significance classification (`control`, `significant_positive`, `significant_negative`, `not_significant`, `insufficient_sample`) alongside `relative_lift` and `p_value`, and add UTC-day `daily_series` with per-variant exposures, clicks, conversions, zero results, CTR, CVR and zero-result rate.
- Update `/experiments/:id`: pause/resume buttons with confirmation, relative CTR/CVR lift + p-value + significance badges in the comparison table, a lightweight SVG daily trend chart, and a redesigned conclusion dialog using project cluster multi-select, structured key-metric/note inputs and a default-collapsed raw evidence JSON area.
- Upgrade the root `Dockerfile` to multi-target builds (`gateway` default, `api`, `web`, plus `demo-search` for the optional profile), add a reverse-proxy nginx template, root `docker-compose.yml` (api with persistent volume, web, gateway, optional `demo-search` profile), `.env.example` and a dependency-free static asset validator (`pnpm check:selfhost`).
- Document the self-hosted stack in `README.md`, and update `AGENTS.md` / `openspec/specs/verqua-architecture.md` for the new endpoints, report fields and deployment flow.

## Capabilities

### New Capabilities

- `selfhost-deployment`: multi-target container images, Compose stack with persistent API storage and reverse-proxied Web console, environment template and static asset validation.

### Modified Capabilities

- `experiment-metrics-and-rule-governance`: run-state pause/resume lifecycle and audit/event trail, metric significance classification and UTC daily trend series.
- `web-console/workspace-pages`: experiment detail pause/resume controls, lift/significance comparison table, daily trend chart and de-developerized conclusion dialog.

## Impact

- `packages/experiments`: pause/resume status transitions, audit/event publishing, report `significance` and `daily_series`, tests.
- `apps/web`: API types/client, `ExperimentsDetailPage.vue` controls/table/chart/conclusion dialog, zh-CN locale keys, tests.
- Deployment assets: `Dockerfile`, `docker-compose.yml`, `docker/nginx/default.conf.template`, `.env.example`, `.gitignore`, `scripts/validate-selfhost.mjs`, root `package.json` script, `README.md`.
- No database schema changes and no new runtime dependencies.
