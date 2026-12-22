# Design: Member/Project RBAC & Gateway Control Plane

## 1. Dual-Dialect Schema (`@verqua/platform`)
Add to `packages/platform/src/db/{schema.sqlite.ts,schema.pg.ts,migrations.ts}` and `0001_init.sql`:
- `project_memberships`:
  - `id TEXT PK` (`pmem_*`), `tenant_id TEXT NOT NULL`, `project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE`, `user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE`, `role TEXT NOT NULL` (`project_admin | editor | annotator | viewer`), `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`.
  - Unique `(project_id, user_id)`.
- `gateway_nodes`:
  - `id TEXT PK` (`gwn_*`), `tenant_id TEXT NOT NULL`, `node_id TEXT NOT NULL`, `host TEXT NOT NULL`, `admin_url TEXT`, `project_slugs_json TEXT NOT NULL DEFAULT '[]'`, `active_versions_json TEXT NOT NULL DEFAULT '{}'`, `blocklist_version TEXT`, `fail_open_count INTEGER NOT NULL DEFAULT 0`, `total_requests INTEGER NOT NULL DEFAULT 0`, `last_heartbeat_at TEXT NOT NULL`, `created_at TEXT NOT NULL`.
  - Unique `(tenant_id, node_id)`.
- Validate with `pnpm build:pg`.

## 2. RBAC Routes & Enforcement (`@verqua/platform`)
- `/v1/platform/members`:
  - `GET /members` (`admin` role): lists joined `memberships` + `users` (`id, user_id, email, name, role, created_at`).
  - `POST /members` (`admin` role): creates user if email does not exist (with hashed password) and inserts `memberships` (`owner | admin | editor | annotator | viewer`); `409 member_exists` if already in tenant.
  - `PATCH /members/:userId` (`owner` for promoting to `owner`/`admin`, `admin` otherwise): updates tenant role; prevents demoting the last `owner` (`409 last_owner_protected`).
  - `DELETE /members/:userId` (`admin`): removes membership; prevents removing the last `owner`.
- `/v1/platform/projects/:id/members`:
  - `GET`, `POST` (upsert `(project_id, user_id, role)`), `DELETE /:userId`.
- Export `resolveProjectRole(db, tenantId, projectId, userId, tenantRole)` (tenant `owner`/`admin` implicitly have `project_admin`; otherwise checks `project_memberships` with fallback to tenant role).

## 3. Gateway Heartbeat & Observation (`@verqua/gateway` + `@verqua/platform`)
- In `@verqua/gateway`:
  - Track `totalRequests` and `failOpenCount` per `Gateway` instance.
  - Optional `heartbeat: { url: string; token: string; nodeId?: string; adminUrl?: string; intervalMs?: number }` config + `reportGatewayHeartbeat()` helper posting `{ node_id, host, admin_url, project_slugs, active_versions, blocklist_version, fail_open_count, total_requests }`.
- In `@verqua/platform`:
  - `POST /v1/platform/gateways/heartbeat`: upserts `gateway_nodes` row (authenticated via API token or session).
  - `GET /v1/platform/gateways`: lists nodes with computed `status` (`online` if `last_heartbeat_at` within 90s, else `stale`) and `fail_open_rate`.
  - `POST /v1/platform/gateways/:id/invalidate`: calls `${admin_url}/internal/cache/invalidate` (when `admin_url` is set) using internal token or returns `422 admin_url_not_configured`, and writes an audit log entry.

## 4. Web Console (`@verqua/web`)
- `AdminMembersPage.vue` (`/admin/members`): tenant members table + invite dialog + per-project role assignment drawer.
- `AdminGatewaysPage.vue` (`/admin/gateways`): Gateway nodes table (status badge, project slugs, active versions, fail-open rate, last heartbeat, invalidate action).
