# Proposal: Upgrade MCP & CLI Agent Ecosystem (`upgrade-mcp-cli-agent-ecosystem`)

## Why

`packages/mcp` and `packages/cli` still expose an early prototype surface: most project-scoped tools omit `project_id`, and neither covers auto-diagnosis, telemetry query metrics, eligible pipeline/ruleset options, Autopilot runs, project listing or production change-request visibility. External AI agents therefore cannot complete the current search-quality loop end-to-end, and there is no customer-facing onboarding guide that states the human-approval safety boundary.

## What Changes

- Extend MCP project-scoped tools (`list_clusters`, `ingest_badcases`, `suggest_rules`, `preview_sandbox`, `create_experiment`) with `project_id` and forward it to the matching API routes.
- Add MCP tools: `list_projects` (`GET /v1/platform/projects`), `auto_diagnose_query` (`POST /v1/cases/auto-diagnose`), `get_query_metrics` (`GET /v1/telemetry/metrics/queries`), `get_eligible_options` (`GET /v1/rules/eligible-options`), `start_autopilot_run` / `get_autopilot_run` (`/v1/rules/autopilot/runs`), and `list_change_requests` (`GET /v1/platform/change-requests`).
- Upgrade `preview_sandbox` with `pipeline_id` / `pipeline_version` parameters (rules preview route accepts `pipeline_id` as an alias of `pipeline_profile_id`), and document `ruleset_version` / `algorithm_params.pipeline` in `create_experiment`'s `inputSchema`.
- Add `packages/mcp/SKILL.md`: MCP stdio configuration, standard search-quality optimization SOP and explicit safety boundary (production-impacting changes require human confirmation; agents only submit suggestions/requests).
- Align CLI: global `--project <id>` with `VERQUA_PROJECT_ID` fallback automatically forwarded to project-scoped subcommands, plus `project list`, `case diagnose <query>`, and `metrics queries --project <id> --from <iso> --to <iso>`.
- Sync `AGENTS.md` and `openspec/specs/verqua-architecture.md`.

## Capabilities

### New Capabilities

- `agent-ecosystem`: External AI agent access surface over Verqua — MCP tool coverage and project scoping, agent onboarding SOP and safety boundary, and CLI global project/context commands.

### Modified Capabilities

None.

## Impact

- **MCP**: `packages/mcp/src/index.ts` (tool list, schemas, dispatch), new `packages/mcp/SKILL.md`, tests in `packages/mcp/test/`.
- **CLI**: `packages/cli/src/index.ts` (global project resolution, new commands, usage text), tests in `packages/cli/test/`.
- **Rules route**: `packages/rules/src/routes.ts` treats `body.pipeline_id` as fallback alias for `body.pipeline_profile_id` in `POST /rules/sandbox/preview` so MCP `preview_sandbox` pipeline parameters work end-to-end.
- **Docs**: `AGENTS.md`, `openspec/specs/verqua-architecture.md`; no schema, database or web console changes.
