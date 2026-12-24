# Design

## Context

`packages/mcp` is a thin JSON-RPC 2.0 stdio server that maps tool names to `client.request(method, path, { body, query })` on `@verqua/sdk` (default `/v1` prefix). `packages/cli` is a `parseArgs`-based command dispatcher using the same SDK client. Both already depend only on `@verqua/sdk`, so new capabilities can be added without new dependencies or schema changes. See `proposal.md` for motivation and the delta spec for observable behavior.

## Goals / Non-Goals

**Goals:**

- Cover the current closed loop with MCP tools and CLI commands while keeping all existing tool names, request bodies and response shapes backward compatible.
- Make project scoping explicit: MCP tools accept `project_id` and forward it; CLI resolves `--project` > `VERQUA_PROJECT_ID` and injects `project_id` only where the API route reads it.
- Provide a customer-facing agent guide (`packages/mcp/SKILL.md`) that matches the implemented tools and states the human-approval boundary.

**Non-Goals:**

- No new API endpoints, database schema or web console changes.
- No MCP resources/prompts transport or OAuth flow; stdio + bearer token env stays the supported transport.
- No CLI packaging/distribution changes.

## Decisions

### MCP: pass project_id through per route contract

- `list_clusters` appends `project_id` to the `GET /cases/clusters` query.
- `ingest_badcases`, `suggest_rules`, `preview_sandbox`, `create_experiment` pass `project_id` in the JSON body; their routes already accept `body.project_id` (cases ingest validation, rules AI suggestion, rules sandbox, experiments create).
- `project_id` remains optional in schemas so existing calls without it keep working; API routes apply their default-project resolution.

### MCP: new tools map 1:1 to existing endpoints

| Tool | Method & path | Arguments |
| --- | --- | --- |
| `list_projects` | `GET /platform/projects` | optional `status` |
| `auto_diagnose_query` | `POST /cases/auto-diagnose` | `query` required, optional `project_id`, `env` |
| `get_query_metrics` | `GET /telemetry/metrics/queries` | `project_id`, `from`, `to` required; optional `granularity`, `query`, `query_hash`, `env`, `source` |
| `get_eligible_options` | `GET /rules/eligible-options` | optional `project_id` |
| `start_autopilot_run` | `POST /rules/autopilot/runs` | route fields (`project_id`, `ruleset_id`, `suggestion_id`, `source_cluster_id`, `source_case_id`, `query`, `cluster_context`, `anomalies`, `idempotency_key`, `request_gate`) |
| `get_autopilot_run` | `GET /rules/autopilot/runs/:id` | `run_id` (fallbacks `runId`, `id`) |
| `list_change_requests` | `GET /platform/change-requests` | optional `project_id`, `status`, `kind`, `limit`, `offset` |

`get_query_metrics` validates `project_id`/`from`/`to` in the MCP layer with `McpToolError("invalid_request")` for clear agent feedback and also relies on route validation. `get_autopilot_run` follows `get_regression_gate`'s id fallback pattern.

### MCP: preview_sandbox pipeline parameters + server alias

`preview_sandbox` adds `pipeline_id` and `pipeline_version` to its schema and forwards the arguments body unchanged (no synthesized `pipeline_profile_id`, so callers see exactly what they sent). The rules sandbox preview route currently reads `pipeline_profile_id`; add a minimal alias: when `pipeline_profile_id` is absent and `pipeline_id` is a non-empty string, use it as the profile id. This keeps the route's existing cross-project checks and response contract intact, and no schema change is needed. `pipeline_version` already works in the route.

### MCP: create_experiment schema documentation

Expand the JSON-schema properties with descriptions for `project_id`, `description`, `status` (draft/running/paused/concluded/archived), `assignment_unit`, `range_start`/`range_end`, `guardrail_zero_result_max`, `query_set`, top-level `ruleset_version`, and variant objects containing `variant_key`, `name`, `weight`, `is_control`, `ruleset_version`, and `algorithm_params` with `pipeline: { profile, version?, tunables? }`. Required fields stay `["layer_id", "name", "variants"]`.

### CLI: global project resolution

All flags are global in the single `parseArgs` options table. Resolve once:

```ts
const projectId = stringFlag(values, "project") ?? env.VERQUA_PROJECT_ID ?? undefined;
```

Explicit `--project` wins over env. Inject `project_id` as query/body only for endpoints that accept it:
`cluster list` (query), `cluster ingest` (body; merge into `--file` object only if absent), `rule list` (query), `rule suggest` (body), `rule preview` (body), `rule gate` (body, including `--file`), `exp list` (query), `exp create` (body; merge into `--file` object only if absent). `gate create/list` already have explicit project flags/positionals and keep their current precedence (flag, positional) plus env fallback when used globally. `case diagnose` and `metrics queries` use the resolved project. Commands whose API routes ignore `project_id` (`cluster attribute/handoff`, `rule accept`, `exp report/conclude`) are unchanged.

### CLI: new commands

- `project list [--status <status>]` → `GET /platform/projects` with optional `status` query.
- `case diagnose <query> [--env primary|staging]` → `POST /cases/auto-diagnose` body `{ query, project_id?, env? }`; usage error if query missing.
- `metrics queries --from <iso> --to <iso>` (project from global flag/env) with optional `--granularity hour|day`, `--query`, `--query-hash`, `--env`, `--source` → `GET /telemetry/metrics/queries`. Missing project/from/to yields exit code 2 usage error.

### Agent guide

Place `SKILL.md` in `packages/mcp/SKILL.md` (shipped beside the MCP server package) with Chinese-first content: stdio client JSON config (`node packages/mcp/dist/index.js` or `verqua-mcp`, env `VERQUA_BASE_URL`/`VERQUA_API_URL` and `VERQUA_TOKEN`/`VERQUA_API_TOKEN`), tool inventory, ordered SOP using implemented tools, and an explicit safety boundary: production-impacting changes (telemetry source changes, pipeline/ruleset releases, experiments) must go through `change_requests`/human approval in the console; agents may only submit suggestions or pending requests, and API tokens/AI/automation cannot approve.

## Risks / Trade-offs

- [Rules route alias changes production code outside MCP/CLI] → Single fallback expression, preserving `pipeline_profile_id` precedence and all existing tests; covered by a focused rules test.
- [Extra `project_id` in `--file` request bodies could override caller payload expectations] → Only inject when resolved and not already present in the file body, letting explicit file content win.
- [MCP schema drift from API routes] → Keep tool dispatch thin pass-through; tests assert endpoints, query strings and forwarded fields against route contracts.
- [Agents may mistake `list_change_requests` for an approval tool] → MCP exposes only read-only change-request listing; approval remains console/session-human only and is documented in `SKILL.md`.

## Migration Plan

Additive changes only; no data migration. Deploy updated `@verqua/api` (rules route alias) together with `@verqua/mcp`/`@verqua/cli`. Rollback is reverting the commit; existing tool/CLI behavior remains compatible.
