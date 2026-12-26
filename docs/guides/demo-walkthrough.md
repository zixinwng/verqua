# Demo Walkthrough & Local Development Guide

This guide walks through the seeded `demo` tenant, role-based accounts, dual-review and production approval workflows, account self-service, internationalization, and local SQLite persistence.

## 1. Local Fullstack Startup & Persistence

Requirements: Node.js `>= 22.12` and `pnpm@10.30.3` (via `corepack enable`).

```bash
pnpm install
pnpm dev:fullstack
```

Starts three services together (automatically builds missing artifacts first):
- **Web Console**: `http://127.0.0.1:5173` (Vite proxy for `/api` and `/v1`)
- **API Server**: `http://127.0.0.1:8790` (runs migrations across all 6 packages and seeds `demo` idempotently)
- **Demo Search Engine**: `http://127.0.0.1:7801` (`demo-v2` catalog)

Override ports with `WEB_PORT`, `VERQUA_PORT`, and `DEMO_SEARCH_PORT`.

When no database URL env var is set, `dev:fullstack` persists state to `.local/verqua-dev.sqlite` (gitignored). To wipe local SQLite files (`-wal`/`-shm`/`-journal`) and re-seed from scratch:

```bash
pnpm dev:fullstack --reset
# or
VERQUA_RESET_DB=1 pnpm dev:fullstack
```

(If `VERQUA_PG_URL` or `VERQUA_DATABASE_URL` points to PostgreSQL, `--reset` safely skips file deletion.)

## 2. Seeded Demo Accounts

All demo accounts belong to tenant **`demo`** with password **`verqua123`**:

| Email | Tenant Role | Default Landing | Purpose |
| :--- | :--- | :--- | :--- |
| `admin@verqua.dev` | `owner` | `/assistant` | Full access including `/admin/*` (connectors, module switches, tokens, approvals). Implicit `project_admin` on seeded projects. |
| `reviewer@verqua.dev` | `editor` | `/assistant` | Business modules & `/rules/releases` dual-review; cannot access `/admin/*`. `editor` on main search, `viewer` on merchant search. |
| `annotator@verqua.dev` | `viewer` | `/eval/tasks` | Explicit `annotator` on main search — demonstrates human annotation workbench and qualification gates. |
| `ops@verqua.dev` | `admin` | `/assistant` | Secondary admin for multi-admin approval and audit demos. |

Use the **Demo Login** button on the login/landing page or enter credentials manually.

## 3. Seeded `demo-v2` Dataset (14-Day / 48-Hour Timeline)

Seeded data is anchored relative to the current time (`T-13 ~ T-0` daily + last 48 hours hourly) so charts, windows, and alerts always look live:

- **Catalog**: `packages/demo-search` (`demo-v2`) with **396 items**, **13 categories**, official flagship/third-party/violation test store metadata, and **7 reproducible planted badcase scenarios** (single source of truth for eval samples, badcase snapshots, rule targets, experiment events, and telemetry `item_id`s).
- **Experiments**: 4 main-search experiments (significant positive running / zero-result guardrail alert / concluded rollout / paused) plus 1 merchant-search draft.
- **Telemetry**: 3 `http_pull` source sync records and rolled-up query metrics.
- **Pending Approvals**: `rp-main-search-main-v2` and `pl-semantic-rerank-v2` awaiting dual review, plus pending production `change_requests`.
- **No pre-seeded LLM key**: Deliberately left unconfigured so you can inspect heuristic fallback banners out of the box. Add a real key in `/admin/llm` anytime.

## 4. Approval Workflows Walkthrough

### Ruleset / Pipeline Dual Review (`/rules/releases`)
By default (`approval_policy: dual_review`), the submitter cannot approve their own release (`409 dual_approval_required`):
1. In Browser A, sign in as `admin@verqua.dev` and submit a ruleset or pipeline version for approval.
2. In an incognito window (Browser B), sign in as `reviewer@verqua.dev` and approve it on `/rules/releases` (or reverse the roles).
3. Project admins can switch project policy between `dual_review`, `self_review`, and `gate_auto_admit` under **Admin → Projects** (`/admin/projects`).

### Production Change Approvals (`/admin/approvals`)
Production-impacting changes (e.g., activating, updating, disabling, or syncing external telemetry pull sources) enter `/admin/approvals`:
- Only human `owner`/`admin` (or `project_admin`) sessions can approve, reject, or apply.
- Single human admin review suffices. API tokens, AI agents, and automation are rejected.
- Applying an approved request is idempotent and records structured audit details.

## 5. Account Self-Service, Safety Prompts & i18n

- **Account Settings & Password Rotation**: Click your username in the top bar to inspect tenant/project roles and rotate your password (`POST /api/platform/auth/change-password`; requires 8–128 chars with both letters and digits; rotates session token; API tokens cannot call it).
- **Role-Aware Landing & Redirects**: Safe internal `?redirect=` paths are honored first and external redirects are ignored. Without a safe redirect, annotators land on `/eval/tasks` when `eval` is enabled (`/assistant` when disabled) — covering both tenant role `annotator` and tenant `viewer` accounts holding project-level `annotator` assignments (without higher `editor` / `project_admin` project roles, such as `annotator@verqua.dev`). All other roles land on `/assistant` (AI Assistant).
- **Member Removal Safety**: Removing tenant or project members in `/admin/members` opens a confirmation dialog displaying the member's identity and access impact.
- **Bilingual UI (`zh-CN` / `en-US`)**: Use the `LocaleToggle` control in the header, login page, or landing page. Preference persists in `localStorage` (`verqua-locale`) and updates `<html lang>` plus Element Plus built-in strings. Parity is enforced by `apps/web/src/i18n.test.ts`.
