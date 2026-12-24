# Tasks

## 1. Experiment lifecycle and report backend

- [x] 1.1 Add failing route tests for `POST /experiments/:id/pause` and `/resume` covering legal `running ↔ paused` transitions, `409 invalid_state_transition` for illegal states, audit log entries, published `experiments.experiment.paused|resumed` events and exclusion from `/assignment/config`; implement guarded transitions plus audit/event publishing and verify `pnpm --filter @verqua/experiments test test/routes.test.ts`.
- [x] 1.2 Add failing report tests for `significance` classification (significant positive/negative, not significant, insufficient sample) and UTC `daily_series` (ordered dates, all variants, policy-blocked zero results excluded); implement in `packages/experiments/src/report.ts` and verify `pnpm --filter @verqua/experiments test`.

## 2. Web experiment detail experience

- [x] 2.1 Extend `apps/web/src/api/types.ts` and `client.ts` for pause/resume endpoints, `significance` and `daily_series`; add client tests for pause/resume and report fields and verify `pnpm --filter @verqua/web exec vitest run src/api/client.test.ts`.
- [x] 2.2 Add pause/resume controls with confirmation, relative CTR/CVR lift + p-value + significance badges in the variant table, and a lightweight SVG daily trend chart to `ExperimentsDetailPage.vue` with zh-CN locale keys; add web flow tests for pause/cancel/resume, badges and chart rendering, and verify the experiments flow tests pass.
- [x] 2.3 Redesign the conclusion dialog: project cluster multi-select (title + ID) with failure tolerance, structured key metrics/note inputs, default-collapsed raw evidence JSON; keep backward-compatible payloads and update web tests for the new interaction and payload, verifying experiments flow tests pass.
- [x] 2.4 Run `pnpm --filter @verqua/web typecheck`, `pnpm --filter @verqua/web test` and `pnpm --filter @verqua/web build`.

## 3. Self-hosted Docker and Compose

- [x] 3.1 Upgrade `Dockerfile` to multi-target `gateway` (default), `api`, `web` and `demo-search`; add nginx reverse-proxy template, `docker-compose.yml` (api volume, web, gateway, optional `demo-search` profile), `.env.example` and `.gitignore` exception; add `scripts/validate-selfhost.mjs` + `pnpm check:selfhost` and verify static validation passes (record that a real `docker build` cannot run without a Docker daemon).
- [x] 3.2 Add the self-hosting section, Compose commands, environment variables and static-validation notes to `README.md`; verify documented files/commands match the assets.

## 4. Architecture docs and verification gates

- [x] 4.1 Update `openspec/specs/verqua-architecture.md` and `AGENTS.md` for pause/resume endpoints/events, report lift/significance/daily series, conclusion dialog UX and self-hosted Docker assets; run `openspec validate enhance-experiments-decision-and-selfhost-docker --strict` and `pnpm check:selfhost`.
- [x] 4.2 Run the integration gates `pnpm --filter @verqua/experiments test`, `pnpm --filter @verqua/web typecheck`, `pnpm --filter @verqua/web test`, `pnpm --filter @verqua/web build` and `pnpm test:e2e:fullstack`; confirm workspace cleanliness.

## Workflow follow-up

- Archive the change after review and sync the delta specs into `openspec/specs/`.
