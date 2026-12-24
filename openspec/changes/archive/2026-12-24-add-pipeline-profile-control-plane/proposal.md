# Proposal: Pipeline Profile Control Plane (`add-pipeline-profile-control-plane`)

## Why

`add-pluggable-stage-pipeline` delivered the runtime pipeline engine and a read-only catalog, but pipeline profiles still live only in gateway YAML. Operators cannot edit stages, publish versions, roll back, or see how a project's ruleset executes on a real profile. Choosing option A moves pipeline profiles into the control plane with dual-dialect persistence, delivery to the gateway and an editing UI linked to rulesets.

## What Changes

- Add dual-dialect `rules` module tables `rule_pipeline_profiles` (tenant/project-scoped draft, active version pointer, sequence) and `rule_pipeline_versions` (immutable compiled `PipelineDefinition` snapshots with active/superseded status), including SQLite/D1 + PostgreSQL schemas, baseline `0001_init` SQL and inline migration SQL.
- Add authenticated `rules` module APIs to list/create/update-draft/delete pipeline profiles, publish the draft as a new immutable `pl-<slug>-v<n>` version, list versions and activate an older version (rollback). Definitions are validated with the runtime pipeline validator before persistence.
- Add `GET /rules/delivery/pipelines/active` (existing `delivery:read` token scope, optional `project_id` selector, ETag/304) returning active compiled pipeline definitions for gateway consumption.
- Extend `@verqua/runtime` `RulePilotClient` to fetch and cache delivered pipeline profiles with TTL/ETag and fail-open to previous/static profiles; runtime merges delivered profiles over YAML/static profiles before resolving the effective profile for a request. Gateway passes its project id to the RulePilot client.
- Upgrade `/rules/pipeline` from read-only catalog to an editor: profile list/create/edit draft, stage add/remove/reorder with kind/provider/hook/failure policy/timeout/caps/tunables, publish, version history and activate/rollback; keep catalog provider slots as hints.
- Add a composed read-only pipeline overview (`GET /rules/pipeline/overview?project_id=...`) that joins control-plane profiles/versions, running experiment ranges/variant weights, variant `algorithm_params.pipeline`, active ruleset versions and released rules into traffic branches, resolved effective pipelines and per-hook rule distribution; inject the provider from `apps/api` so module boundaries stay intact.
- Render the overview at the top of `/rules/pipeline` as a visual flow board: per-layer 100% traffic distribution bar, branch cards (experiment/variant/group/share/ruleset) connected to pipeline stage chains, hook stages annotated with the actual rules penetrating each hook, skipped-hook warnings, fallback warnings and a system-preset vs custom vs draft-only pipeline status strip.
- Show the ruleset-pipeline relationship: pipeline page hook rows list the active ruleset's matched rules per hook and link back to rulesets; ruleset detail links to the pipeline page and states that rule types execute on pipeline hook positions.
- Keep no breaking changes to existing ruleset/blocklist envelopes or the `pipeline` engine contract; existing and new tests remain green.

## Capabilities

### New Capabilities

- `pipeline-profile-control-plane`: persistent pipeline profiles and immutable versions, editing/publish/rollback API, gateway delivery and fail-open runtime consumption, console editor and ruleset relationship visibility.

### Modified Capabilities

None. Existing pipeline execution semantics, rulesets and experiment bindings are unchanged; delivered profiles are additive over the static/default profiles.

## Impact

- **Database**: `packages/rules` schema/migrations + `pnpm build:pg`; baseline `0001_init` only, no `0002`.
- **Rules module**: new service/routes/delivery handlers and tests; exports in `packages/rules/src/index.ts`.
- **Runtime**: `RulePilotClient` pipeline delivery cache, `runtime.ts` merge before profile resolution, tests/helper mock route.
- **Gateway**: optional `rulepilot.projectId`, bootstrap wiring and delivery test.
- **Web**: `RulesPipelinePage.vue` editor/version UI, API types/client, ruleset drawer relationship hint/link, locales and tests.
- **Docs**: architecture spec, AGENTS.md, OpenSpec change artifacts.
