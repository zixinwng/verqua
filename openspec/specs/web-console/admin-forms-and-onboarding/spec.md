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
A root `dev:fullstack` script MUST start `demo-search`, the API host and the Vite web console together, print access URLs and demo account information, and terminate child processes cleanly on exit signals.

#### Scenario: Full-stack launcher boots services
- **WHEN** a user runs `pnpm dev:fullstack`
- **THEN** `demo-search` (default 7801), API (default 8790) and web dev server become reachable, the terminal prints their URLs and demo credentials, and the admin account can log in through the web/API

#### Scenario: Launcher stops all processes cleanly
- **WHEN** the launcher receives SIGINT or SIGTERM
- **THEN** all spawned child processes are terminated and no helper server is left running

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
The built-in preset catalog SHALL include multiple commonly used vendors, including DeepSeek, Kimi (Moonshot), OpenCode, OpenAI, 通义千问 (DashScope), 智谱 GLM and 硅基流动 (SiliconFlow), with documented OpenAI-compatible base URLs and default model IDs, and user-facing preset labels/names MUST live in `locales/zh-CN.ts`.

#### Scenario: Preset catalog exposes required vendors
- **WHEN** the preset catalog is inspected
- **THEN** it contains distinct entries for DeepSeek, Kimi and OpenCode with their OpenAI-compatible base URLs and model IDs alongside other common providers

#### Scenario: Selecting OpenCode fills the create form
- **WHEN** an admin opens the create LLM provider dialog and selects the OpenCode preset
- **THEN** the dialog fills provider name `OpenCode`, kind `openai_compatible`, base URL `https://opencode.ai/inference/openai/v1` and model `deepseek-v4.1-flash`, while fields remain editable
