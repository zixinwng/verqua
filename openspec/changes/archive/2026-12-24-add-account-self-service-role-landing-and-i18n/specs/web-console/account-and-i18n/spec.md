# web-console/account-and-i18n Specification

## Purpose

Provide every console user with accessible personal settings, role-appropriate default navigation after login, and a complete persistent Chinese/English interface.

## ADDED Requirements

### Requirement: Personal Settings and Password Self-Service UI
The web console header SHALL expose the signed-in user's identity as an interactive control that opens a centered account-settings dialog showing the user's name, email, tenant role, per-project effective roles, and a self-service password-change form.

#### Scenario: Opening personal settings shows identity and project roles
- **WHEN** a user clicks the header username control
- **THEN** the account dialog opens, requests fresh profile data, and lists the email, tenant role, and each project name with its localized project role, or an explicit empty state when no projects exist

#### Scenario: Successful password change updates stored token
- **WHEN** the user submits matching new passwords and the API returns a rotated token
- **THEN** the client posts `current_password` and `new_password` to `/api/platform/auth/change-password`, stores the rotated token, clears the password fields, and shows a success message

#### Scenario: Password mismatch or API rejection is explained
- **WHEN** the new password and confirmation differ, or the API rejects with `invalid_current_password` or `weak_password`
- **THEN** the dialog shows a localized inline error and does not store a token or close

### Requirement: Role-Aware Post-Login Landing
After login without an explicit internal `redirect` query parameter, the web console SHALL send `annotator` users of tenants with the `eval` module enabled to `/eval/tasks`; all other roles and configurations SHALL land on `/overview`.

#### Scenario: Annotator with eval enabled lands on rating workbench
- **WHEN** a user with tenant role `annotator` logs in or uses the demo login on a tenant whose enabled modules include `eval` and no internal `redirect` is present
- **THEN** the router navigates to `/eval/tasks`

#### Scenario: Explicit internal redirect takes precedence
- **WHEN** an `annotator` opens a protected route and is redirected to login with `redirect=/cases/items`, or any redirect query parameter is present
- **THEN** successful login navigates to that internal redirect path

#### Scenario: Other roles or disabled eval keep overview landing
- **WHEN** an `owner`, `admin`, `editor`, or `viewer` logs in, or an `annotator` logs in to a tenant without `eval` enabled, with no redirect
- **THEN** the router navigates to `/overview`

### Requirement: Persistent Locale Switching
The web console SHALL support `zh-CN` and `en-US` locales, restore the persisted choice from `localStorage` under `verqua-locale`, update `document.documentElement.lang`, and provide a language toggle on the login page, landing page, and authenticated header.

#### Scenario: Toggle switches UI language and persists it
- **WHEN** a user clicks the locale toggle on the login page, landing page, or console header
- **THEN** visible messages switch between Chinese and English, `localStorage.getItem("verqua-locale")` stores the selected locale, `<html lang>` updates, and the toggle shows the target language

#### Scenario: Invalid or unavailable stored locale falls back to Chinese
- **WHEN** `localStorage` contains an unsupported locale or access throws
- **THEN** the console initializes with `zh-CN` without throwing

### Requirement: Complete English Locale Coverage
The `en-US` message catalog SHALL cover every key and nested path present in `zh-CN`, preserve all interpolation placeholders, and contain readable English rather than untranslated Chinese text.

#### Scenario: Key sets and placeholders match
- **WHEN** the locale parity test flattens `zh-CN` and `en-US`
- **THEN** the key sets are identical, every value is non-empty, interpolation placeholders match per key, and no `en-US` value contains CJK characters
