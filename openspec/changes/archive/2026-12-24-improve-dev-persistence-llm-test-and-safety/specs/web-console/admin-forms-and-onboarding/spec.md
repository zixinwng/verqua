# Spec Delta

## MODIFIED Requirements

### Requirement: One command launches the full stack demo
A root `dev:fullstack` script MUST start `demo-search`, the API host and the Vite web console together, print access URLs and demo account information, and terminate child processes cleanly on exit signals. When no database environment (`VERQUA_SQLITE_PATH`, `VERQUA_DATABASE_URL`, `VERQUA_PG_URL`) is explicitly set, it MUST default to a persistent repository-local SQLite file at `.local/verqua-dev.sqlite` with its parent directory created and git-ignored.

#### Scenario: Full-stack launcher boots services
- **WHEN** a user runs `pnpm dev:fullstack`
- **THEN** `demo-search` (default 7801), API (default 8790) and web dev server become reachable, the terminal prints their URLs and demo credentials, and the admin account can log in through the web/API

#### Scenario: Launcher stops all processes cleanly
- **WHEN** the launcher receives SIGINT or SIGTERM
- **THEN** all spawned child processes are terminated and no helper server is left running

#### Scenario: Default launcher data survives restart
- **WHEN** a user creates data through the default launcher, stops it, and starts it again without explicit database environment variables
- **THEN** the API uses `.local/verqua-dev.sqlite`, the terminal prints the database path and reset hint, and previously created data remains present after restart

#### Scenario: Explicit reset recreates clean demo state
- **WHEN** the launcher is started with `--reset` or `VERQUA_RESET_DB=1`
- **THEN** the local SQLite database file is removed before startup, migrations and demo seed run fresh, and only clean demo state remains

## ADDED Requirements

### Requirement: LLM provider connectivity test API
`POST /llm-providers/:id/test` MUST require an authenticated admin session, resolve the tenant-scoped provider, perform one minimal provider probe under a bounded timeout, and return `{ ok, latency_ms, model, error?, status? }` without invoking the probe for missing providers.

#### Scenario: Probe succeeds
- **WHEN** an admin calls `POST /llm-providers/:id/test` for a provider whose configured upstream accepts the minimal probe
- **THEN** the response is `ok: true` with numeric `latency_ms`, the provider `model`, and the upstream status while the request uses the stored credential

#### Scenario: Non-admin or unauthenticated caller is rejected
- **WHEN** an editor, viewer or unauthenticated caller requests the provider test endpoint
- **THEN** the endpoint rejects the request with 403 or 401 and performs no upstream probe

#### Scenario: Probe reports auth, model and timeout failures
- **WHEN** the upstream returns 401/403, 404 or fails to respond before the probe timeout
- **THEN** the response is `ok: false` with `latency_ms`, `model`, `status` when available, and an explicit error code (invalid API key, model not found, timeout or connection failure)

### Requirement: LLM provider connectivity test UI
The `/admin/llm` page SHALL expose a 「测试连接」 action per provider consistent with the connector test interaction, showing a loading state and success latency or a clear localized error reason.

#### Scenario: Admin sees successful test feedback
- **WHEN** an admin clicks the provider test action and the API returns `ok: true` with `latency_ms`
- **THEN** the page calls `POST /api/platform/llm-providers/:id/test` and shows a success message containing the latency

#### Scenario: Admin sees actionable failure feedback
- **WHEN** an admin clicks the provider test action and the API returns `ok: false` with an error code and optional status
- **THEN** the page shows an error message naming the specific cause such as invalid API key (401), missing model (404) or timeout

### Requirement: LLM fallback guidance when no default provider is usable
LLM-dependent console entries SHALL detect when the tenant has no usable default LLM provider and render a non-blocking banner explaining that heuristic fallback is active. Only admin roles SHALL see a configuration button linking to `/admin/llm`.

#### Scenario: Missing default provider shows admin guidance
- **WHEN** an admin opens the overview or autopilot page and the tenant has no usable default LLM provider
- **THEN** a non-blocking banner explains heuristic fallback and shows a link to `/admin/llm`

#### Scenario: Non-admin sees guidance without configuration button
- **WHEN** a non-admin opens an LLM-dependent entry and no usable default LLM provider exists
- **THEN** the fallback guidance is visible but no `/admin/llm` configuration link is rendered

#### Scenario: Usable default provider hides guidance
- **WHEN** the tenant has a usable default LLM provider
- **THEN** no fallback guidance banner is shown

### Requirement: Member removal requires confirmation
Removing a tenant member or a project member SHALL require explicit confirmation naming the member name/email and explaining the impact scope. Cancelling the dialog MUST NOT call the delete endpoint; confirming MUST proceed with removal.

#### Scenario: Tenant member removal is cancelled
- **WHEN** an admin clicks remove for a tenant member and cancels the confirmation dialog
- **THEN** no delete request is sent and the member remains listed

#### Scenario: Tenant member removal is confirmed
- **WHEN** an admin confirms the tenant member removal dialog identifying the member name/email and tenant-wide access impact
- **THEN** the delete endpoint is called for that member and the list reloads

#### Scenario: Project member removal requires confirmation
- **WHEN** an admin clicks remove for a project member, cancels or confirms the dialog naming the member and project impact
- **THEN** cancellation sends no delete request and confirmation calls the project member removal endpoint
