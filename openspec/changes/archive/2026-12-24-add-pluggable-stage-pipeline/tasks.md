# Tasks

## 1. Characterization and Parity Baseline

- [x] 1.1 Add characterization tests in `packages/runtime/test/characterization.test.ts` encoding current online default flow (rewrite/synonym, block, fallback, boost/bury, pin, fail-open) and the known divergence cases (rule `conditions`, synonym expansion strategy, pin vs `top_k`); verify `pnpm --filter @verqua/runtime test test/characterization.test.ts` passes on the current implementation as the baseline.
- [x] 1.2 Add shared online-vs-sandbox parity tests covering conditional rules, synonym recall with/without `capabilities.synonym_expansion`, and global blocklist precedence; verify the new tests fail only on the documented divergence cases before any behavior change.

## 2. Shared Pipeline Engine and Default Profile

- [x] 2.1 Add `packages/runtime/src/pipeline/types.ts` and `definition.ts` (pipeline/stage/tunable types, validation, `DEFAULT_PIPELINE`, canonical override hash) and unit tests `definition.test.ts` covering duplicate stage ids, unknown kinds, missing provider/hook, invalid versions and tunables; verify `pnpm --filter @verqua/runtime test test/definition.test.ts` passes.
- [x] 2.2 Add the candidate model and engine (`candidate.ts`, `engine.ts`) with ordered execution, deadline-bounded per-stage timeout, `required`/`fail_open` handling, deterministic merge/dedupe/tie-break, candidate caps, final truncation, 6-decimal rounding and continuous ranks; verify `engine.test.ts` covers multi-recall merge order, fail-open retention, required-stage `SearchError` and cap behavior.
- [x] 2.3 Implement shared rule hooks (`hooks.ts`) for `pre_recall` (rewrite/synonym), `post_recall` (global blocklist/exclude/block/fallback), `score_adjust` (boost/bury) and `finalize` (pin) with priority ordering and `conditions` targeting; verify `hooks.test.ts` covers omitted-hook `RULE_HOOK_OMITTED`, `conditions` matching, and global blocklist winning over fallback/pin.
- [x] 2.4 Refactor `packages/runtime/src/runtime.ts` to execute the shared engine with `DEFAULT_PIPELINE` while keeping the policy/assignment/ruleset prologue and telemetry/caseloop behavior, and add additive `meta.pipeline_id`, `meta.pipeline_version`, `meta.stage_traces`; verify `pnpm --filter @verqua/runtime test` passes including `pipeline.test.ts`, `vectors.test.ts`, `fail-open.test.ts`, `contracts.test.ts` with existing golden vectors unchanged.
- [x] 2.5 Migrate `packages/runtime/src/sandbox-engine.ts` `executeRuleset` and `packages/rules/src/sandbox.ts` to the shared engine/default pipeline with optional pipeline/providers input and adapter capability propagation; verify `pnpm --filter @verqua/runtime test test/sandbox-runtime.test.ts`, the parity tests from 1.2, and `pnpm --filter @verqua/rules test` pass with `RuntimeResult` fields preserved.
- [x] 2.6 Document the shared engine, default pipeline and rule-hook contract in `openspec/specs/verqua-architecture.md`; verify the described files/commands exist and `openspec validate add-pluggable-stage-pipeline --strict` reports no spec errors.

## 3. Gateway Pipeline Configuration, Observability and Experiment Binding

- [x] 3.1 Extend `apps/gateway/src/config.ts` with `pipeline` profile/provider config parsing, env placeholder resolution, validation and secret redaction; verify `apps/gateway/test/config.test.ts` covers defaults, unknown provider/profile rejection and redacted tokens.
- [x] 3.2 Wire pipeline profiles/providers into `apps/gateway/src/bootstrap.ts` and expose `pipeline_id`, `pipeline_version`, `stage_traces` through `apps/gateway/src/app.ts`; verify `apps/gateway/test/search-route.test.ts` and `multi-project.test.ts` (extended cases) assert meta fields and per-project isolation.
- [x] 3.3 Implement experiment variant binding via `algorithm_params.pipeline` (`profile`, allowlisted `tunables`) with fail-open warnings `PIPELINE_PROFILE_UNKNOWN`/`PIPELINE_TUNABLE_INVALID` and effective `pipeline_version` hash; verify new runtime/gateway tests cover valid override, unknown profile fallback and invalid tunable fallback, and `pnpm --filter @verqua/experiments test` still passes unchanged.
- [x] 3.4 Document gateway `pipeline` YAML schema, meta fields and `algorithm_params.pipeline` shape in `openspec/specs/verqua-architecture.md`; verify YAML example in the doc matches config test fixtures.

## 4. Rank and Rerank Model Provider Stages

- [x] 4.1 Implement pure-TS HTTP rank/rerank providers in `packages/adapters` using injected `fetch`, existing JSON transport, strict response validation and typed errors; verify `packages/adapters/test/providers.test.ts` covers success, timeout, malformed payload and unknown `item_id`/non-finite score rejection.
- [x] 4.2 Register rank/rerank providers in gateway bootstrap/config and wire built-in `baseline` rank; verify gateway tests cover a deterministic candidate order change, `rank`/`rerank` fail-open retaining prior order with `STAGE_FAILED_OPEN`, and `required` failure returning structured error.
- [x] 4.3 Add `contracts/vectors/stage-pipeline.json` with deterministic cases for stage ordering, rerank fail-open, required recall failure, multi-recall merge and condition parity; update `packages/runtime/test/vectors.test.ts` loader/metadata assertions and `contracts/vectors/README.md` matrix; verify `pnpm --filter @verqua/runtime test test/vectors.test.ts` passes while existing vector files stay untouched.
- [x] 4.4 Update `openspec/specs/verqua-architecture.md` data-plane/provider boundary notes for rank/rerank stages and provider contracts; verify the documented module boundaries match package imports (runtime has no adapters dependency).

## 5. Ad-Mix Business Stage

- [x] 5.1 Implement the deterministic `ad_mix` stage (slot/quota/dedup placement, `source: "ad"` additive field, organic order preservation, global blocklist enforcement, fail-open organic-only) and extend shared/runtime types; verify unit tests cover duplicate-organic skip, slot collision, `top_k`/rank continuity, blocked ad exclusion and provider failure.
- [x] 5.2 Implement the HTTP ad-mix provider in `packages/adapters` and gateway wiring; verify `packages/adapters/test/providers.test.ts` and gateway tests cover timeout fail-open, config validation/redaction for ad provider tokens.
- [x] 5.3 Add ad-mix placement/block/fail-open cases to `contracts/vectors/stage-pipeline.json` and update docs (`contracts/vectors/README.md`, `openspec/specs/verqua-architecture.md` ad invariants); verify `pnpm --filter @verqua/runtime test test/vectors.test.ts` and `pnpm --filter @verqua/gateway test` pass.

## 6. Integration, Contracts and Release Gates

- [x] 6.1 Update `AGENTS.md` with the pipeline module boundaries/commands and confirm `openspec/specs/verqua-architecture.md` reflects config, providers, experiment binding and sandbox parity; verify `openspec validate add-pluggable-stage-pipeline --strict` passes.
- [x] 6.2 Run end-to-end gates after `pnpm build`: verify `pnpm test:e2e` and `pnpm test:e2e:fullstack` pass with no gateway config changes required for existing examples.
- [x] 6.3 Run full workspace verification: `pnpm test`, `pnpm typecheck`, `pnpm build` (and `pnpm --filter @verqua/web typecheck`/`build` only if web types were touched); confirm `git diff --stat` shows no files under `*/db/schema*.ts`, `*/drizzle*`, or `*/migrations.ts` (no `pnpm build:pg` needed), otherwise stop and revise the plan before adding migrations.

## 7. Web Console Pipeline Visibility

- [x] 7.1 Add `pipeline_id`, `pipeline_version` and `stage_traces` to sandbox `RuntimeResult` (including blocked-query responses) and add tests verifying default pipeline metadata and stage trace preservation; verify `pnpm --filter @verqua/runtime test test/sandbox-runtime.test.ts` and `pnpm --filter @verqua/rules test` pass.
- [x] 7.2 Add read-only `GET /rules/pipeline/catalog` in `packages/rules` returning built-in default pipeline, hook-to-rule-type mapping, stage kinds and provider slots, guarded by existing auth + `rules` module middleware; add route tests and verify `pnpm --filter @verqua/rules test` passes.
- [x] 7.3 Add API types/client method, zh-CN copy, sidebar entry and `/rules/pipeline` route plus `RulesPipelinePage.vue` rendering catalog topology, hook mapping, provider slots and active-project rule counts by hook; update navigation/terminology tests and add page test; verify `pnpm --filter @verqua/web test`.
- [x] 7.4 Add hook badge column and readable condition badges to `RulesRulesetsPage.vue` with tests covering `rewrite`→`pre_recall` and `conditions` display.
- [x] 7.5 Render pipeline identity and ordered stage traces (status, duration, candidate counts, warning code) in `RulesSandboxPage.vue`; add page test with a `failed_open` trace.
- [x] 7.6 Add structured variant pipeline profile + tunable rows to `ExperimentsNewPage.vue`, serialize into `algorithm_params.pipeline`, preserve other JSON keys and validate incomplete rows; add web tests and verify `pnpm --filter @verqua/web test`, `pnpm --filter @verqua/web typecheck` and `pnpm --filter @verqua/web build`.
- [x] 7.7 Document the console surfaces and catalog endpoint in `openspec/specs/verqua-architecture.md` and `AGENTS.md`; verify `openspec validate add-pluggable-stage-pipeline --strict`.

## Workflow follow-up

- Archive the change after review and production verification, then run `openspec validate --specs`.
