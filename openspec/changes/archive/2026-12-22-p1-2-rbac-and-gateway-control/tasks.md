# Tasks

## 1. RBAC & Gateway Nodes Schema (`@verqua/platform`)

- [x] 1.1 Add `project_memberships` and `gateway_nodes` tables to `packages/platform/src/db/{schema.sqlite.ts,schema.pg.ts,migrations.ts}` and `0001_init.sql` (SQLite & PG); verify `pnpm build:pg` passes
- [x] 1.2 Implement `/v1/platform/members`, `/v1/platform/projects/:id/members`, and `resolveProjectRole` helper with last-owner protection; add unit tests in `packages/platform/test/rbac.test.ts`

## 2. Gateway Heartbeat & Observation (`@verqua/platform` & `@verqua/gateway`)

- [x] 2.1 Implement `/v1/platform/gateways/heartbeat`, `GET /v1/platform/gateways`, and `POST /v1/platform/gateways/:id/invalidate` in `packages/platform/src/routes.ts` and add tests in `packages/platform/test/gateways.test.ts`
- [x] 2.2 Add request/fail-open counters and optional heartbeat reporter in `apps/gateway/src/{config,bootstrap,app}.ts`; add tests in `apps/gateway/test/heartbeat.test.ts`

## 3. Admin UI (`@verqua/web`)

- [x] 3.1 Add types/client methods in `apps/web/src/api/{types,client}.ts`, `zh-CN.ts` copy, and routes/nav entries for `/admin/members` and `/admin/gateways`
- [x] 3.2 Implement `AdminMembersPage.vue` and `AdminGatewaysPage.vue` and add tests in `apps/web/src/admin-rbac-gateways.test.ts`; verify `pnpm --filter @verqua/web test`, `typecheck`, `build`, and `pnpm test`
