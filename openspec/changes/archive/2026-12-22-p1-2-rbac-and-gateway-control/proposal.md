# Proposal: Member/Project RBAC & Gateway Control Plane (`p1-2-rbac-and-gateway-control`)

## Why
1. **Member & Project RBAC**: Currently `memberships` only has tenant-level roles (`owner | admin | editor`), with no Admin UI to invite/manage members and no per-project role assignments (`project_admin | editor | annotator | viewer`), making it impossible to isolate annotators, search ops, and project owners across multiple Search Projects.
2. **Gateway Control Plane**: While `@verqua/gateway` now supports multi-project data-plane routing (`p0-2`), the control plane cannot see running Gateway instances, their active ruleset/blocklist versions, or Fail-Open error rates, nor trigger cache invalidation across nodes from Admin UI.

## What Changes
1. **Member & Project-Level RBAC (`@verqua/platform`)**:
   - Add `project_memberships` table (`id`, `tenant_id`, `project_id`, `user_id`, `role`, `created_at`, `updated_at`) to `packages/platform` SQLite/PG schemas (`0001_init`).
   - Add `/v1/platform/members` (tenant member list, create/invite, role update, remove) and `/v1/platform/projects/:id/members` CRUD routes, plus `requireProjectRole` helper.
2. **Gateway Node Telemetry & Control Plane (`@verqua/platform` + `@verqua/gateway`)**:
   - Add `gateway_nodes` table (`id`, `tenant_id`, `node_id`, `host`, `admin_url`, `project_slugs_json`, `active_versions_json`, `blocklist_version`, `fail_open_count`, `total_requests`, `last_heartbeat_at`, `created_at`).
   - Add `POST /v1/platform/gateways/heartbeat` (API-token authenticated), `GET /v1/platform/gateways`, and `POST /v1/platform/gateways/:id/invalidate` (forwards cache invalidation + records audit log).
   - Add optional heartbeat reporting in `@verqua/gateway` (`controlPlane.heartbeatUrl`, `heartbeatIntervalMs`) and Fail-Open / total request counters on runtime metrics.
3. **Admin UI (`@verqua/web`)**:
   - Add `/admin/members` (`AdminMembersPage.vue`) and `/admin/gateways` (`AdminGatewaysPage.vue`) with sidebar/router registration and tests.
