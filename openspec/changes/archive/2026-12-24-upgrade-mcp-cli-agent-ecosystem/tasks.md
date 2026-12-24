# Tasks

## 1. MCP Server Upgrade (TDD)

- [x] 1.1 Add failing tests in `packages/mcp/test/mcp.test.ts` covering `project_id` forwarding for existing tools, new tool list entries and endpoint/query/body dispatch, `preview_sandbox` pipeline parameters and `create_experiment` schema docs; run `pnpm --filter @verqua/mcp test` and confirm failures are for missing behavior.
- [x] 1.2 Implement the MCP tool list, definitions and dispatch in `packages/mcp/src/index.ts`; verify `pnpm --filter @verqua/mcp test` passes.
- [x] 1.3 Add a focused rules test for `POST /rules/sandbox/preview` accepting `pipeline_id` as `pipeline_profile_id` alias, implement the alias in `packages/rules/src/routes.ts`, and verify the focused rules test passes.

## 2. Agent Onboarding Guide

- [x] 2.1 Create `packages/mcp/SKILL.md` with MCP stdio configuration, standard SOP using the implemented tools, and explicit human-approval safety boundary; verify the file contains setup, SOP and boundary sections.

## 3. CLI Alignment (TDD)

- [x] 3.1 Add failing tests in `packages/cli/test/cli.test.ts` covering global `--project` / `VERQUA_PROJECT_ID` precedence and pass-through, `project list`, `case diagnose`, `metrics queries` and usage errors; run `pnpm --filter @verqua/cli test` and confirm failures are for missing behavior.
- [x] 3.2 Implement global project resolution, pass-through and the new commands/usage text in `packages/cli/src/index.ts`; verify `pnpm --filter @verqua/cli test` passes.

## 4. Docs Sync & Verification Gates

- [x] 4.1 Update `AGENTS.md` and `openspec/specs/verqua-architecture.md` with the MCP/CLI agent ecosystem surface and safety boundary; verify the sections describe all implemented tools, commands, env vars and `SKILL.md`.
- [x] 4.2 Run `pnpm typecheck`, `pnpm --filter @verqua/mcp test`, `pnpm --filter @verqua/cli test` and `pnpm test:e2e:fullstack`; confirm all pass.
- [x] 4.3 Run `openspec validate upgrade-mcp-cli-agent-ecosystem --type change --strict --no-interactive`; confirm zero errors/warnings.

## Workflow follow-up

- Archive `upgrade-mcp-cli-agent-ecosystem` and verify `openspec/specs/agent-ecosystem/spec.md` exists with the change moved under `openspec/changes/archive/`.
- Commit all changes on `feat/upgrade-mcp-cli-agent-ecosystem`.
