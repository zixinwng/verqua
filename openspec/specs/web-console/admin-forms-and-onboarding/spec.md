# web-console/admin-forms-and-onboarding Specification

## Purpose

Define the admin configuration, approval review, onboarding documentation and local launch experience for the Verqua web console user. It covers structured connector editing, readable production-change approval details, overview pending release/change aggregation, onboarding documentation and a one-command full-stack demo launcher.

## Requirements

### Requirement: Connector form renders structured fields per connector type
The admin connector dialog SHALL render structured configuration inputs appropriate to the selected connector type (`demo`, `elasticsearch`, `opensearch`, `rest_json`), including endpoint/base URL, index or path where applicable, timeout and authentication controls (including header/API key inputs), and MUST submit the resulting valid connector config and secrets payload.

#### Scenario: Structured fields follow connector type
- **WHEN** an admin opens the create connector dialog and selects `elasticsearch`, `opensearch`, `rest_json` or `demo`
- **THEN** the dialog shows the structured fields relevant to that type (base URL, index/path, timeout, auth mode and conditional credential/header inputs) without requiring raw JSON entry

#### Scenario: Structured input submits valid config
- **WHEN** an admin fills the structured fields for a connector and saves
- **THEN** the web client sends a connector payload whose `type`, `config` and optional `secrets` match the configured fields and can be consumed by the platform adapter resolver

### Requirement: Create mode type switching applies default config templates
While creating a connector, changing the connector type MUST populate the matching default configuration template for that type.

#### Scenario: Switching type on create populates defaults
- **WHEN** an admin changes the connector type from `demo` to `elasticsearch` or `rest_json` while creating a new connector
- **THEN** the structured fields and raw config reset to the default template for the newly selected type

### Requirement: Advanced JSON mode remains backward compatible
The connector dialog SHALL keep an advanced JSON mode switch exposing editable raw config JSON and secrets JSON, and valid raw JSON MUST remain accepted even when structured inputs are bypassed, preserving unknown custom configuration keys.

#### Scenario: Advanced JSON edits are honored
- **WHEN** an admin toggles advanced JSON mode or edits the raw JSON configuration text with a valid custom object and saves
- **THEN** the submitted config matches the JSON object, including keys not represented by structured fields

#### Scenario: Existing structured config hydrates on edit
- **WHEN** an admin opens an existing connector for editing
- **THEN** structured fields are populated from the saved config and untouched custom keys are preserved on save

### Requirement: Approval details present readable summary before raw debug JSON
The admin approvals detail view SHALL prioritize a structured readable summary covering change kind, target resource, key field before/after changes and execution/decision status, and MUST place raw `diff`, `payload` and `apply_result` JSON into a collapsed debug area by default.

#### Scenario: Expanded approval shows readable summary
- **WHEN** an admin expands a change request row
- **THEN** the detail panel shows the readable change kind, target resource, before/after field comparison and status summary before any raw JSON

#### Scenario: Raw JSON is collapsed for debugging
- **WHEN** the approval detail panel is rendered
- **THEN** raw `diff`, `payload` and `apply_result` JSON are contained in a default-collapsed debug disclosure and can be expanded on demand

### Requirement: Overview aggregates pending releases and change requests
The overview inbox SHALL include a "待审批发布与变更" item that combines pending approval counts from rule pipeline/ruleset releases and, for admin roles only, pending production change requests, with clear links to `/rules/releases` and `/admin/approvals`.

#### Scenario: Admin sees combined pending approvals
- **WHEN** an admin views the overview with pending pipeline releases, ruleset releases and pending change requests
- **THEN** the inbox shows an aggregate pending-release/change row whose count equals the combined pending total and provides links to `/rules/releases` and `/admin/approvals`

#### Scenario: Non-admin does not see change-request count or call its API
- **WHEN** a non-admin user views the overview
- **THEN** the aggregate row shows only rule release pending items, provides no admin approvals link or change-request count, and the client does not request `/api/platform/change-requests`

### Requirement: User onboarding README exists
The repository root SHALL provide `README.md` documenting the product positioning, five-step closed-loop workflow, quick start, demo accounts and dual-approval walkthrough, connector and `@verqua/sdk` telemetry minimal examples, common environment variables and Docker deployment.

#### Scenario: New user follows README onboarding
- **WHEN** a new user reads the root README
- **THEN** they find the five loop stages, `pnpm install` and `pnpm dev:fullstack` quick-start steps, both demo accounts (`admin@verqua.dev` and `reviewer@verqua.dev`) with password and account-switching guidance for approval, connector/telemetry examples, environment variable reference and Docker instructions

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

### Requirement: LLM provider create dialog offers built-in common provider presets
The admin LLM provider create dialog SHALL provide a preset selector for commonly used OpenAI-compatible providers, including at least DeepSeek and Kimi (Moonshot), and selecting a preset MUST fill the provider name, provider kind (`openai_compatible`), base URL and recommended model while leaving all fields editable before submission.

#### Scenario: Selecting a preset fills the create form
- **WHEN** an admin opens the create LLM provider dialog and selects the DeepSeek or Kimi preset
- **THEN** the dialog fills the provider name, OpenAI-compatible kind, base URL and default model for that provider, and the fields remain editable

#### Scenario: Preset-created provider submits standard payload
- **WHEN** an admin selects a preset, enters an API key and saves
- **THEN** the web client submits a `POST /api/platform/llm-providers` payload containing the preset's name, `kind: "openai_compatible"`, `base_url`, `model` and the entered API key

#### Scenario: Manual creation remains available
- **WHEN** an admin does not select any preset
- **THEN** the dialog starts with blank provider fields and allows manual creation of OpenAI-compatible or Workers AI providers as before

### Requirement: Built-in LLM provider presets cover several common vendors
The built-in preset catalog SHALL include multiple commonly used vendors, including DeepSeek, Kimi (Moonshot), OpenCode, OpenCode Go, OpenAI, 通义千问 (DashScope), 智谱 GLM and 硅基流动 (SiliconFlow), with documented OpenAI-compatible base URLs and default model IDs, and user-facing preset labels/names MUST live in `locales/zh-CN.ts`.

#### Scenario: Preset catalog exposes required vendors
- **WHEN** the preset catalog is inspected
- **THEN** it contains distinct entries for DeepSeek, Kimi, OpenCode, OpenCode Go and the other common providers with their OpenAI-compatible base URLs and model IDs

#### Scenario: Selecting OpenCode fills the create form
- **WHEN** an admin opens the create LLM provider dialog and selects the OpenCode preset
- **THEN** the dialog fills provider name `OpenCode`, kind `openai_compatible`, base URL `https://opencode.ai/inference/openai/v1` and model `deepseek-v4.1-flash`, while fields remain editable

#### Scenario: Selecting OpenCode Go fills the create form
- **WHEN** an admin opens the create LLM provider dialog and selects the OpenCode Go preset
- **THEN** the dialog fills provider name `OpenCode Go`, kind `openai_compatible`, base URL `https://opencode.ai/inference/go/openai/v1` and model `deepseek-v4.1-flash`, while fields remain editable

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

### Requirement: Project Approval Policy Admin Controls
`/admin/projects` SHALL provide an approval-policy control in the Search Project create/edit dialog with localized options and descriptions for `dual_review`, `self_review`, and `gate_auto_admit`, hydrate the existing policy on edit, submit `approval_policy: { mode }` with the project update, and display the current policy in the project table.

#### Scenario: Edit project approval policy and save
- **WHEN** an admin opens an existing project, selects `self_review` in the approval-policy control, and saves
- **THEN** the web client sends `PATCH /api/platform/projects/:id` with `approval_policy: { mode: "self_review" }`, shows the success message, refreshes project data, and the table row displays the self-review policy label

#### Scenario: New project defaults to dual review
- **WHEN** an admin opens the create-project dialog
- **THEN** the approval-policy control defaults to `dual_review` with localized descriptions of all three modes, and the created project reflects `approval_policy.mode: "dual_review"`

#### Scenario: Approval-policy save failure is readable
- **WHEN** the project update request fails validation or server-side checks
- **THEN** the dialog remains open, displays a localized error, and does not close or discard the entered policy

#### Scenario: Existing project admin flows stay intact
- **WHEN** an admin creates, edits, or lists projects with existing connector/default/status fields
- **THEN** existing `data-test` selectors and behaviors remain unchanged and the new policy control is the only addition to the project form
