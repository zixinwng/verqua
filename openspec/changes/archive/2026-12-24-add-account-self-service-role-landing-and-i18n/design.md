# Design

## Context

See `proposal.md` for motivation. The platform already has session tokens (`vqsess.*` signed HS256 payloads with `userId`/`tenantId`/`role`), PBKDF2 password hashing (`hashPassword`/`verifyPassword`), tenant memberships, `project_memberships` and `resolveProjectRole` in `packages/platform/src/rbac.ts`. `/auth/me` currently returns `{ auth, user, tenant }` without project-level roles. The web console is a Vue 3 + Pinia + Vue I18n SPA with a single `zh-CN` locale; login currently always redirects to `/overview` unless a `redirect` query param is present. No database schema change is required; all state lives in existing tables (`users`, `projects`, `memberships`, `project_memberships`, `audit_logs`).

## Goals / Non-Goals

**Goals:**
- Safe self-service password change for user sessions with strength validation, audit and session rotation.
- `/auth/me` exposing effective project roles so the UI can show project permissions without admin-only endpoints.
- Personal-settings dialog accessible from the existing header username for every role.
- Role-aware default landing preserving explicit redirects.
- Clear, complete en-US locale with a hard key-parity safety net and a persistent, discoverable language toggle.

**Non-Goals:**
- No DB schema changes or migrations.
- No self-service profile editing (name/email), password reset/recovery, MFA, or server-side locale preference persistence.
- No change to existing tenant-role/admin permissions or project-member admin APIs.
- No automatic translation of arbitrary user content; only static UI message catalogs are localized.

## Decisions

1. **`POST /auth/change-password` contract** (`packages/platform/src/routes.ts`, `password.ts`):
   - Auth: `requireAuth`; actor must be `type === "user"` with a `userId`; API tokens receive `403 { error: "forbidden", reason: "user_session_required" }`.
   - Request JSON: `{ "current_password": string, "new_password": string }` (snake_case aligned with existing API fields). Missing/non-string/empty fields return `400 { error: "invalid_request", field }`.
   - Wrong current password returns `400 { error: "invalid_current_password" }` (not `401`, so the SPA's generic `401` token-clearing behavior does not log the user out on a typo).
   - Strength validation lives in `password.ts` as `validatePasswordStrength(password)` and requires 8–128 characters with at least one ASCII letter and one digit; failures return `400 { error: "weak_password", reason: "too_short" | "too_long" | "missing_letter" | "missing_number" }`. The same rules are shown in the UI hint.
   - On success, hash the new password with `hashPassword`, update `users.password_hash`, audit `user.password_changed`, and mint a fresh session token using the same `userId`/`tenantId`/`role`/TTL semantics as login. Response: `200 { ok: true, token, token_type: "bearer", expires_in }`.
   - Session tokens are stateless HMAC tokens, so previously issued tokens remain valid until their own expiry; rotation gives the client a fresh token and matches the "保留或轮换会话" requirement without adding session tables.

2. **`GET /auth/me` `project_roles`**:
   - For user sessions, list all tenant projects ordered consistently with `GET /projects` (`is_default DESC, created_at ASC, id ASC`), resolving each effective role using the existing precedence in `resolveProjectRole`: tenant `owner`/`admin` → `project_admin`; explicit `project_memberships.role` → that role; otherwise `editor`/`annotator`/`viewer` mapping from tenant role.
   - Shape: `project_roles: Array<{ project_id, project_slug, project_name, role }>`; include only projects with a non-null effective role. Token actors receive `project_roles: []` (no session user identity). Existing `/auth/me` fields stay unchanged.
   - Reuse `resolveProjectRole` rather than duplicating precedence; N+1 on a small tenant project list is acceptable and keeps one source of truth.

3. **Web auth client/store**:
   - Add `ProjectRoleAssignment` and `MeResponse.project_roles` to `api/types.ts`, `platformApi.changePassword(...)` to `api/client.ts`; `useAuthStore` stores `projectRoles`, populates it from `fetchMe()`, clears it on logout/login reset, and updates the stored token when `changePassword` returns a rotated token.
   - Components read roles from the store; opening the personal-settings dialog triggers `fetchMe()` to refresh project roles, gracefully falling back to the cached/empty list on failure.

4. **Role-aware landing**:
   - Add a pure helper in `router.ts`: `resolveLandingPath({ role, evalEnabled, redirect })`. It returns the explicit `redirect` only when it is an internal path (`startsWith("/")` and not `startsWith("//")`), preserving current redirect behavior while avoiding open redirects. Otherwise it returns `/eval/tasks` only when `role === "annotator"` and `evalEnabled` is true; every other case returns `/overview`.
   - `LoginPage.vue` computes `evalEnabled` from the login response tenant (`enabled_modules.includes("eval")`) and uses the helper with `route.query.redirect`. `LandingPage.vue` demo login uses the same helper (demo owner still lands on `/overview`).

5. **Personal-settings dialog**:
   - Replace the header username span with a button preserving `data-test="user-name"` and existing class/labels; clicking opens a centered `ElDialog` (`data-test="account-dialog"`, title `账号设置 / Account settings`).
   - Dialog content sections: identity (name/email), tenant role (`auth.role` mapped to localized label), project permissions list (`auth.projectRoles`, each project name/slug and localized project-role tag, empty hint when none), and password form (current/new/confirm; client checks required + confirm match; server errors mapped for `invalid_current_password` / `weak_password`).
   - New locale keys are added to both `zh-CN.ts` and `en-US.ts` under `account.*` (plus a `layout.switchLocale` key); all interactive elements get `data-test` attributes.

6. **Locale management and toggle**:
   - `i18n.ts` imports both `zh-CN` and `en-US`, exports `SUPPORTED_LOCALES`, `LOCALE_STORAGE_KEY = "verqua-locale"`, `getStoredLocale()` (safe against storage failures, falls back to `zh-CN`), `nextLocale()`, `setLocale(locale)` (sets reactive `i18n.global.locale`, writes `localStorage`, updates `document.documentElement.lang`), and creates the app i18n with `fallbackLocale: "zh-CN"`.
   - A small app component `LocaleToggle.vue` (`data-test="locale-toggle"`) uses the active i18n instance's `locale` + shared `setLocale` so both app and test-created i18n instances react; button label shows the target language (`EN` / `中文`) and `aria-label`/`title` use `layout.switchLocale`. It is placed in `AppLayout` header actions, `LoginPage` top bar, and `LandingPage` nav.
   - Default locale remains `zh-CN` so existing tests and users see no change until they toggle; persisted choice is restored at module init.

7. **Translation parity safety**:
   - `en-US.ts` mirrors every key and nesting of `zh-CN.ts`. A test flattens both objects and asserts identical key sets, identical interpolation placeholders (e.g. `{count}`, `{'@'}`-escaped literal `@`), non-empty string values, and no CJK characters in `en-US`.
   - Manual translation preserves product/brand nouns (`Verqua`, `Demo`, API field names) and keeps all parameters untouched.

## Risks / Trade-offs

- **Stateless session tokens are not revoked by password change** → Rotation returns a new token for the current client; other stateless tokens expire by existing TTL. Adding a token revocation store is out of scope (no schema change).
- **Parallel branches adding zh-CN keys** → Merge conflict/parity failure in `en-US.ts`; the parity unit test pinpoints missing keys, and `AGENTS.md` documents the need to add matching English keys when editing locales.
- **Translation drift/quality** → Placeholder parity + no-CJK tests guard completeness; human review still recommended for tone.
- **Tests relying on Chinese labels** → Default locale stays `zh-CN`; locale persistence tests clear `localStorage` in setup/teardown so locale does not leak across tests.
- **`/auth/me` N+1 project-role queries** → Acceptable for tenant project counts; can be optimized later while preserving `resolveProjectRole` semantics.

## Migration Plan

No database migration. Deploy API first (new endpoint + additive `/auth/me` field are backward compatible), then web console. Rollback is reverting the API/web changes; no stored data format changes. Audit entries produced by password changes are append-only.

## Open Questions

None blocking; password policy thresholds (8–128, letter+digit) and session rotation are decided above.
