# Proposal: Pluggable Stage Search Pipeline (`add-pluggable-stage-pipeline`)

## Why

Search intervention is layered — query rewrite/recall, ranking models, reranking models and ad/business mixing — but Verqua's runtime hardcodes one 8-step flow around a single upstream adapter and duplicates that logic in the sandbox (`packages/runtime/src/runtime.ts` vs `packages/runtime/src/sandbox-engine.ts`, which already diverges on conditional rules and synonym-recall strategy). Adding a ranker, reranker or ad-mix layer today would fork the kernel, deepen online/sandbox drift, and force model/business behavior into the seven deterministic rule types.

We need a pluggable, versioned stage pipeline where deterministic rules remain a cross-cutting override layer, existing contracts stay compatible, and no database migration is required.

## What Changes

- Introduce a declarative, versioned pipeline definition: an ordered list of stages with kinds `recall`, `rank`, `rerank`, `ad_mix` and `rule_hook`, each with a unique `stage_id`, provider binding, candidate cap, timeout, failure policy (`required` | `fail_open`) and optional declared tunables. A built-in `default` profile reproduces today's behavior exactly.
- Refactor `@verqua/runtime` into one pipeline engine shared by online `search` and sandbox `executeRuleset`; extract today's 8 steps into the default pipeline's stages and rule hooks, and fix the existing online/sandbox divergence (rule `conditions` targeting and expanded-query recall handling).
- Keep rules as the deterministic control plane: the seven existing rule types bind to named hooks (`pre_recall`, `post_recall`, `score_adjust`, `finalize`) evaluated inside the engine with existing matching, priority and payload semantics. The global blocklist stays an unconditional invariant and always wins over fallback, pin and ad candidates.
- Add pure-TS provider contracts and gateway configuration for additional recall sources, rank/rerank providers and ad-mix providers. Stage failures honor per-stage policies with warnings, timeouts and candidate budgets; rerank/rank/ad failures fail open to the previous candidate state.
- Extend per-project gateway configuration with validated, secret-redacted `pipeline` profiles and provider bindings, and add additive response `meta` fields: `pipeline_id`, `pipeline_version` and compact `stage_traces`.
- Bind experiment variants to pipeline profiles and allowlisted tunable overrides through the existing `algorithm_params` JSON (no schema change). Unknown profiles or invalid overrides fail open to the project default with a warning.
- Expose the pipeline capabilities in the Web console: rule hook/condition badges in ruleset details, pipeline metadata and stage traces in sandbox previews, a read-only project "阶段管线" page backed by a new rules catalog endpoint, and structured pipeline profile/tunable editors in the experiment create form.
- Add characterization tests and golden vectors for the default pipeline and for new stage ordering, fail-open, multi-recall and ad-mix semantics; existing golden vectors (`query-hash`, `bucketing`, `pipeline`, `fail-open`) and the `SearchResultItem` wire shape remain unchanged.

## Capabilities

### New Capabilities

- `pluggable-stage-pipeline`: declarative pipeline definitions and versioning, stage/provider execution semantics, rule-hook override layer, gateway/experiment binding, online/sandbox parity and stage observability.

### Modified Capabilities

None. Existing requirement behavior for experiments (`algorithm_params`) and rules (`conditions`, lifecycle) is unchanged; this change makes the online runtime satisfy the existing rule-targeting contract and adds new behavior under the new capability only.

## Impact

- **Core runtime**: `packages/runtime` (pipeline engine, candidate model, default pipeline, rule hooks, provider contracts, sandbox migration). Core stays pure TypeScript with injected `fetch`, safe for Node 22 and Cloudflare Workers.
- **Gateway**: `apps/gateway` (config schema/validation/redaction, bootstrap wiring, response meta, stage tracing).
- **Adapters / providers**: `packages/adapters` (HTTP rank/rerank/ad-mix provider implementations reusing the existing JSON transport) and wiring for extra recall sources.
- **Governance modules**: `packages/rules` (sandbox preview exposes pipeline metadata/stage traces and a read-only `GET /rules/pipeline/catalog` endpoint), `packages/experiments` (pass-through/validation notes for `algorithm_params.pipeline`, reports untouched), `packages/shared` (additive pipeline/meta contract types if needed).
- **Web console**: `apps/web` (`/rules/pipeline` read-only stage pipeline page, ruleset hook/condition visibility, sandbox stage traces, structured experiment pipeline profile/tunable editor, navigation/locales/types/client/tests).
- **Contracts & docs**: `contracts/vectors` (new stage-pipeline vector file; README matrix), `AGENTS.md`, `openspec/specs/verqua-architecture.md`.
- **No database schema or migration changes** in either SQLite/D1 or PostgreSQL; ruleset/blocklist envelopes remain `schema_version: "2.0"`; tenant module switches and event bus contracts are untouched.
