# account-self-service Specification

## Purpose

Enable signed-in users to change their own password safely and discover their effective project-level permissions from the platform auth API.

## ADDED Requirements

### Requirement: Self-Service Password Change
`POST /auth/change-password` SHALL authenticate a user session, verify `current_password` against the stored hash, enforce a new-password strength policy (8–128 characters containing at least one letter and one digit), update the stored password hash, record an audit log entry, and return a rotated session token.

#### Scenario: Valid password change rotates session and updates credentials
- **WHEN** an authenticated user submits the correct `current_password` and a strong `new_password`
- **THEN** the response is `200` with `{ ok: true, token, token_type: "bearer", expires_in }`, the old password no longer logs in, the new password logs in successfully, and the returned token authenticates `/auth/me`

#### Scenario: Wrong current password is rejected without logout
- **WHEN** an authenticated user submits an incorrect `current_password`
- **THEN** the API returns `400 { error: "invalid_current_password" }`, leaves the password hash unchanged, and does not return `401`

#### Scenario: Weak new password is rejected with a reason
- **WHEN** the new password is shorter than 8 characters, longer than 128 characters, missing a letter, or missing a digit
- **THEN** the API returns `400` with `error: "weak_password"` and a machine-readable `reason` and the stored password hash is unchanged

#### Scenario: Unauthenticated or API token callers cannot change passwords
- **WHEN** the request has no bearer token or uses an API token instead of a user session
- **THEN** the API responds `401` for missing/invalid auth and `403 { error: "forbidden", reason: "user_session_required" }` for API tokens

### Requirement: Effective Project Roles on Current User Profile
`GET /auth/me` SHALL include `project_roles`, listing each tenant project with the signed-in user's effective project role using the same precedence as project RBAC authorization.

#### Scenario: Owner and admin see implicit project admin role
- **WHEN** a tenant `owner` or `admin` calls `/auth/me`
- **THEN** `project_roles` contains every tenant project with `project_id`, `project_slug`, `project_name`, and `role: "project_admin"`

#### Scenario: Explicit project membership overrides tenant role mapping
- **WHEN** a tenant `editor` has an explicit `project_memberships` row with role `annotator` on one project and no explicit row on another
- **THEN** `/auth/me` reports `annotator` for the explicit project and `editor` for the other project

#### Scenario: Token actor receives no project roles
- **WHEN** `/auth/me` is called with an API token instead of a user session
- **THEN** the response keeps existing auth fields and returns `project_roles: []`
