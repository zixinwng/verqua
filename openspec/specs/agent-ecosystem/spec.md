# agent-ecosystem Specification

## Purpose

Define the external AI agent integration surface over Verqua: MCP tools with project scoping and full closed-loop coverage, the agent onboarding guide and its human-approval safety boundary, and CLI global project context with high-frequency commands.

## Requirements

### Requirement: MCP project-scoped tools accept and forward project_id

MCP tools `list_clusters`, `ingest_badcases`, `suggest_rules`, `preview_sandbox` and `create_experiment` SHALL declare an optional `project_id` input property and forward it to the matching Verqua API request without breaking calls that omit it.

#### Scenario: list_clusters forwards project_id as query parameter
- **WHEN** an agent calls `list_clusters` with `project_id` plus filter arguments
- **THEN** the server requests `GET /v1/cases/clusters` with `project_id` in the query string alongside the filters

#### Scenario: body-based tools forward project_id unchanged
- **WHEN** an agent calls `ingest_badcases`, `suggest_rules`, `preview_sandbox` or `create_experiment` with `project_id`
- **THEN** the server sends `project_id` in the JSON request body to the matching `/v1/cases`, `/v1/rules` or `/v1/experiments` endpoint

#### Scenario: omitted project_id stays backward compatible
- **WHEN** an agent calls a project-scoped tool without `project_id`
- **THEN** the request succeeds and no synthetic `project_id` is added by the MCP server

### Requirement: MCP exposes the full closed-loop tool set

The MCP server SHALL advertise and dispatch tools covering projects, auto-diagnosis, telemetry query metrics, eligible options, Autopilot runs and production change requests, using their existing Verqua API endpoints.

#### Scenario: Tools list includes new closed-loop tools
- **WHEN** an MCP client sends `tools/list`
- **THEN** the returned tool definitions include `list_projects`, `auto_diagnose_query`, `get_query_metrics`, `get_eligible_options`, `start_autopilot_run`, `get_autopilot_run` and `list_change_requests` alongside existing tools

#### Scenario: Read-only loop tools call matching GET endpoints
- **WHEN** an agent calls `list_projects`, `get_query_metrics`, `get_eligible_options`, `get_autopilot_run` or `list_change_requests`
- **THEN** the server calls `GET /v1/platform/projects`, `GET /v1/telemetry/metrics/queries`, `GET /v1/rules/eligible-options`, `GET /v1/rules/autopilot/runs/:id` or `GET /v1/platform/change-requests` respectively with the provided query/id arguments

#### Scenario: Write loop tools call matching POST endpoints
- **WHEN** an agent calls `auto_diagnose_query` with a `query` or `start_autopilot_run` with run inputs
- **THEN** the server posts the arguments to `POST /v1/cases/auto-diagnose` or `POST /v1/rules/autopilot/runs` respectively

### Requirement: MCP preview_sandbox supports pipeline selection parameters

`preview_sandbox` SHALL accept optional `pipeline_id` and `pipeline_version` inputs, forward them in the preview request body, and the sandbox preview API SHALL treat `pipeline_id` as an alias for `pipeline_profile_id` when no explicit profile id is supplied.

#### Scenario: preview_sandbox forwards pipeline parameters
- **WHEN** an agent calls `preview_sandbox` with `query`, `pipeline_id` and/or `pipeline_version`
- **THEN** the server posts those parameters to `POST /v1/rules/sandbox/preview`

#### Scenario: Sandbox preview resolves pipeline_id alias
- **WHEN** a preview request supplies `pipeline_id` without `pipeline_profile_id`
- **THEN** the rules route resolves the pipeline profile using `pipeline_id`

### Requirement: MCP create_experiment schema documents pipeline binding

The `create_experiment` tool input schema SHALL describe experiment fields including top-level `ruleset_version` and variant `algorithm_params.pipeline` with `profile`, optional `version` and `tunables`, and keep existing required fields.

#### Scenario: Agent discovers pipeline binding structure from schema
- **WHEN** an MCP client inspects the `create_experiment` tool definition
- **THEN** its `inputSchema` properties document `project_id`, `ruleset_version`, `query_set`, `guardrail_zero_result_max`, and variant `ruleset_version` / `algorithm_params.pipeline` shapes

### Requirement: Agent onboarding guide defines SOP and safety boundary

`packages/mcp/SKILL.md` SHALL document MCP stdio configuration, the standard search-quality optimization SOP (metrics → auto-diagnose → clusters → rule suggestions → sandbox preview → experiment/change request), and the safety boundary that production-impacting changes require human confirmation and agents only submit suggestions or requests.

#### Scenario: Guide is present and states safety boundary
- **WHEN** a customer or agent reads `packages/mcp/SKILL.md`
- **THEN** it contains MCP stdio setup, the ordered SOP steps naming the implemented tools, and an explicit statement that human approval is required for production changes and agents cannot approve them

### Requirement: CLI global project context pass-through

The CLI SHALL resolve project scope from global `--project <id>` first and `VERQUA_PROJECT_ID` second, and automatically pass the resolved `project_id` to subcommands whose API endpoints support project scoping.

#### Scenario: Flag and env fallback resolve project scope
- **WHEN** a user runs a project-scoped subcommand with `--project` or only `VERQUA_PROJECT_ID`
- **THEN** the CLI sends that value as `project_id` in the API query or body, with the flag taking precedence over the environment variable

#### Scenario: Project-scoped subcommands forward resolved project_id
- **WHEN** the user runs `cluster list`, `cluster ingest`, `rule list`, `rule suggest`, `rule preview`, `rule gate`, `exp list` or `exp create` with a resolved project
- **THEN** the CLI includes `project_id` in the request query or body sent to the corresponding API endpoint

### Requirement: CLI high-frequency agent commands

The CLI SHALL provide `project list`, `case diagnose <query>` and `metrics queries --project <id> --from <iso> --to <iso>` commands backed by the project, auto-diagnosis and telemetry metrics APIs, with usage text documenting global `--project` and `VERQUA_PROJECT_ID`.

#### Scenario: project list
- **WHEN** the user runs `verqua project list [--status <status>]`
- **THEN** the CLI requests `GET /v1/platform/projects` with optional `status` query

#### Scenario: case diagnose
- **WHEN** the user runs `verqua case diagnose <query>` with a resolved project and optional `--env`
- **THEN** the CLI posts `{ query, project_id?, env? }` to `POST /v1/cases/auto-diagnose`

#### Scenario: metrics queries
- **WHEN** the user runs `verqua metrics queries --project <id> --from <iso> --to <iso>` with optional granularity/query/query_hash/env/source filters
- **THEN** the CLI requests `GET /v1/telemetry/metrics/queries` with those query parameters and reports a usage error when `project_id`, `from` or `to` is missing
