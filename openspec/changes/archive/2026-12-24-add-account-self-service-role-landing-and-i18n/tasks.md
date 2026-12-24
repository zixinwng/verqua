# Tasks

## 1. Platform account self-service

- [x] 1.1 Add `validatePasswordStrength` in `packages/platform/src/password.ts` and `POST /auth/change-password` in `routes.ts` (user-session only, current password check, strength errors, hash update, rotated session token, audit); create `packages/platform/test/account-self-service.test.ts` with failing tests first covering success, wrong current password, weak-password reasons, missing auth and API-token rejection, then verify `pnpm --filter @verqua/platform test test/account-self-service.test.ts`.
- [x] 1.2 Extend `GET /auth/me` with effective `project_roles` (all tenant projects, owner/admin implicit `project_admin`, explicit membership override, token actor empty) and add tests in `packages/platform/test/account-self-service.test.ts`; verify `pnpm --filter @verqua/platform test`.

## 2. Web account, landing and locale

- [x] 2.1 Extend `apps/web/src/api/types.ts`, `client.ts` (`project_roles`, `changePassword`) and `stores/auth.ts` (`projectRoles`, token rotation on password change); update web test helpers/mocks and client tests; verify `pnpm --filter @verqua/web exec vitest run src/api/client.test.ts`.
- [x] 2.2 Add the centered personal-settings dialog in `AppLayout.vue` triggered by the header username (identity, tenant role, project roles, password form with validation/errors) using new `account.*` locale keys in both catalogs; add web tests for dialog data, successful token rotation and password errors, then verify those tests.
- [x] 2.3 Add `resolveLandingPath` in `router.ts` and wire role/module-aware default landing into `LoginPage.vue` and `LandingPage.vue` while preserving explicit internal redirects; add tests for annotator `/eval/tasks`, redirect precedence, non-annotator `/overview` and eval-disabled `/overview`; verify them.
- [x] 2.4 Add complete `apps/web/src/locales/en-US.ts` mirroring every `zh-CN.ts` key with English copy; add `apps/web/src/i18n.test.ts` asserting key-set parity, placeholder parity, non-empty values and no CJK text in `en-US`; verify `pnpm --filter @verqua/web exec vitest run src/i18n.test.ts`.
- [x] 2.5 Add locale registry/persistence in `apps/web/src/i18n.ts` (`verqua-locale`, `html lang`, fallback) and `LocaleToggle.vue` in `AppLayout.vue`, `LoginPage.vue` and `LandingPage.vue`; add tests for switching language, persistence, DOM lang and invalid-locale fallback; verify `pnpm --filter @verqua/web exec vitest run src/i18n.test.ts`.

## 3. Documentation and gates

- [x] 3.1 Sync `AGENTS.md`, `README.md` and `openspec/specs/verqua-architecture.md` with account self-service endpoints/UI, role-aware landing and bilingual locale conventions; verify `openspec validate add-account-self-service-role-landing-and-i18n --strict`.
- [x] 3.2 Run final gates: `pnpm --filter @verqua/platform test`, `pnpm --filter @verqua/platform typecheck`, `pnpm --filter @verqua/web typecheck`, `pnpm --filter @verqua/web test`, `pnpm --filter @verqua/web build`; confirm all pass.

## Workflow follow-up

- Archive the change after review; do not archive before review.
