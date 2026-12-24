# Proposal: Account Self-Service, Role-Aware Landing and Bilingual Console (`add-account-self-service-role-landing-and-i18n`)

## Why

多成员团队使用 Verqua 时，普通成员无法自助修改登录密码或查看自己在各搜索项目中的实际权限；标注员（`annotator`）登录后会落到偏管理视角的总览页，而不是人工标注工作台；控制台目前只有简体中文语言包，英文用户无法切换界面语言。补齐账号自助能力、按角色默认落地和完整中英文切换，降低多人协作与海外/英文团队的使用门槛。

## What Changes

- Add `POST /auth/change-password` on `packages/platform`: authenticated user sessions verify `current_password`, enforce new-password strength (8–128 chars, at least one letter and one digit), update the password hash, rotate the session token, and record an audit entry. API token actors are rejected.
- Extend `GET /auth/me` with `project_roles: Array<{ project_id, project_slug, project_name, role }>` listing the signed-in user's effective project-level role for each tenant project (owner/admin implicitly `project_admin`; explicit `project_memberships` override; otherwise tenant role mapping).
- Extend the web API client/types and auth store with `projectRoles` and `changePassword` (persisting the rotated token).
- Add a personal-settings dialog opened from the top-bar username in `AppLayout.vue`, showing account identity, tenant role, per-project permissions, and a self-service password-change form.
- Make post-login default landing role-aware: without an explicit internal `redirect`, `annotator` users of tenants with `eval` enabled land on `/eval/tasks`; all other roles and configurations keep `/overview`.
- Add `apps/web/src/locales/en-US.ts` covering every key in `zh-CN.ts`, plus a unit test enforcing key-set, interpolation-placeholder parity and no untranslated CJK text.
- Add locale state/persistence (`localStorage` key `verqua-locale`) in `i18n.ts` and language toggle controls in the console header, login page and landing page.

## Capabilities

### New Capabilities

- `account-self-service`: authenticated self-service password change, effective project-role listing on `/auth/me`, session rotation and audit behavior in the platform API.
- `web-console/account-and-i18n`: personal-settings UI, role-aware post-login landing, persisted zh-CN/en-US locale switching and translation-key parity in the web console.

### Modified Capabilities

None.

## Impact

- `packages/platform/src/routes.ts`, `password.ts` (validation helper) and new account self-service tests; no database schema change.
- `apps/web/src/api/types.ts`, `client.ts`, `stores/auth.ts`, `router.ts`, `pages/LoginPage.vue`, `pages/LandingPage.vue`, `layout/AppLayout.vue`, a new locale toggle component, `i18n.ts`, new `locales/en-US.ts`, and tests.
- Docs: `AGENTS.md`, `README.md`; `openspec/specs/verqua-architecture.md` if API/UI surface summary needs syncing.
- Merge coordination: parallel branches that add `zh-CN.ts` keys must add matching `en-US.ts` keys (the parity test guards this).
