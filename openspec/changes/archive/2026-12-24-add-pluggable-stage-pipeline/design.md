# Design: Pluggable Stage Pipeline

## Context

See `proposal.md` for motivation. Current implementation facts that shape this design:

- `packages/runtime/src/runtime.ts` implements online search as a fixed sequence: experiment assignment (`trafficlab`) → blocklist fetch + blocked-query short-circuit → ruleset resolve → `preSearch` (`rewrite`, `synonym`) → one `adapter.search` call with `extra.expanded_queries` → filter/dedupe (not deduped today)/`block`/`fallback` → `boost`/`bury` + score sort → `topK` slice → `pin` → rank assignment.
- `packages/runtime/src/sandbox-engine.ts` (`executeRuleset`) is a second implementation used by `packages/rules/src/sandbox.ts`. It already diverges: it evaluates `conditions`, fans out synonym calls and merges results (`slice(0, 3)`), rounds scores to 6 decimals, and applies pins before `topK`. The comment in `packages/rules/src/sandbox.ts` claims the same kernel is used online, which is false today.
- `packages/runtime/src/rules.ts` validates compiled ruleset/blocklist envelopes and requires `schema_version: "2.0"`; seven rule types are fixed. `CompiledRule.conditions` exists in `@verqua/shared` but `runtime.ts` never evaluates it.
- `apps/gateway/src/config.ts` already owns per-project YAML/env config for adapters, RulePilot, TrafficLab, CaseLoop and heartbeat, with validation and `redactConfig`. `apps/gateway/src/bootstrap.ts` builds one runtime per project.
- `packages/experiments` variants already carry free-form `algorithm_params` (`exp_variants.algorithm_params_json`) and propagate it via assignment config/resolve (`packages/experiments/src/assignment.ts`, `packages/runtime/src/clients/trafficlab.ts`). No new table or column is needed.
- Constraints: `packages/runtime` core must stay pure TypeScript with injected `fetch` (Node 22 + Cloudflare Workers); dual-database schema gate `pnpm build:pg`; golden vectors in `contracts/vectors/`; public `SearchResultItem`/`SearchResponse` shape.

## Goals / Non-Goals

**Goals:**

- One pipeline engine shared by online search and sandbox preview, driven by a declarative, validated, versioned pipeline definition.
- Rules stay the deterministic override layer at named hooks, with identical semantics online and in sandbox.
- First-class extension points for multi-recall, ranking/reranking providers and ad/business mixing, each with explicit budgets, timeout and failure policy.
- Per-project gateway configuration for pipeline profiles/providers, experiment-driven profile selection and allowlisted tunables, and additive execution traces in response metadata.
- Visible Web console surfaces for the new pipeline model in the rules/intervention and experiment-creation flows.
- Zero database migrations and backward-compatible ruleset/blocklist envelopes and golden vectors.

**Non-Goals:**

- Remote/control-plane pipeline authoring, CRUD API, or database storage for pipeline definitions; the console displays the built-in/read-only catalog and static gateway-configured topology, not per-tenant editable profiles.
- Ad auction/pacing/ecpm logic inside the kernel; the ad provider supplies selected candidates and the stage only applies deterministic placement policy.
- New rule types, rule schema v3, vector/embedding recall, personalized model features, or changes to tenant module switches/events.
- Reworking unrelated Web console pages outside rules/intervention visibility and experiment pipeline binding fields.

## Decisions

### D1. Declarative pipeline definition compiled from gateway config into runtime types

Profiles are plain data validated by a shared validator (`packages/runtime/src/pipeline/definition.ts`) and wired by gateway config. The built-in `default` definition is constructed in code so a runtime with zero pipeline config still reproduces today's behavior.

```ts
export type PipelineStageKind = "recall" | "rank" | "rerank" | "ad_mix" | "rule_hook";
export type RuleHookName = "pre_recall" | "post_recall" | "score_adjust" | "finalize";

export interface PipelineTunableSpec {
  type: "number" | "boolean" | "string";
  default: number | boolean | string;
  min?: number;
  max?: number;
  enum?: string[];
}

export interface PipelineStageDefinition {
  stage_id: string;                    // unique within profile
  kind: PipelineStageKind;
  provider?: string;                   // required for non-hook stages; resolved from provider registry
  hook?: RuleHookName;                 // required for kind === "rule_hook"
  max_candidates?: number;             // optional cap after this stage
  timeout_ms?: number;                 // optional per-stage timeout (budget-clamped)
  failure_policy?: "required" | "fail_open"; // default: required for recall, fail_open for rank/rerank/ad_mix
  tunables?: Record<string, PipelineTunableSpec>;
  config?: Record<string, unknown>;    // static provider parameters, defaults for tunables
}

export interface PipelineDefinition {
  schema_version: "1.0";
  pipeline_id: string;                 // kebab-case profile id
  pipeline_version: string;            // /^pl-[a-z0-9]+(?:-[a-z0-9]+)*-v[1-9]\d*$/
  stages: PipelineStageDefinition[];
  budget?: { max_candidates?: number; timeout_ms?: number };
}
```

Validation rejects duplicate `stage_id`, unknown `kind`, missing `provider`/`hook`, hook on non-hook stage, invalid `failure_policy`, invalid version/tunable bounds, and profile cycles are impossible because stages are a flat list. Runtime computes a canonical JSON serialization of a profile for an `override_hash`; when experiment overrides are applied, `meta.pipeline_version` is `${profile.pipeline_version}@${hash8}` (validated base pattern stays the same; suffix only on effective overrides).

Alternatives considered: a generic expression DSL (rejected: too much surface, conflicts with auditable deterministic rules); storing definitions in the database immediately (rejected for this change: adds migrations, delivery/auth/polling, and modules that are not needed to prove the kernel).

### D2. Single pipeline engine and candidate model

Add `packages/runtime/src/pipeline/`:

- `types.ts`: `PipelineContext`, `PolicyGate`, `Candidate`, `CandidateBatch`, `StageContext`, `StageResult`, `StageTrace`, provider interfaces.
- `definition.ts`: validation, canonicalization/hash, `DEFAULT_PIPELINE`.
- `engine.ts`: ordered execution, deadline/budget, per-stage timeout, failure policy, trace collection, normalization.
- `hooks.ts`: rule-hook evaluation shared by online and sandbox.
- `stages/recall.ts`, `stages/rank.ts`, `stages/rerank.ts`, `stages/ad-mix.ts`.

Internal candidate model (never leaks to the public response):

```ts
interface Candidate {
  item: SearchItem;                    // existing normalized wire item
  source: string;                      // recall/rank/ad provider binding
  source_order: number;                // deterministic insertion order
  score: number;                       // effective score used by rank/finalize
  origin: "organic" | "ad";
  demoted?: boolean;                   // bury mode demote_to_bottom
  stage_scores?: Record<string, number>; // optional per-stage scores for traces/debugging
}

interface StageContext {
  request: RuntimeSearchRequest;
  trace_id: string;
  query_hash: string;
  effective_query: string;
  normalized_query: string;
  expanded_queries: string[];
  assignment: LocalAssignment | null;
  ruleset: CompiledRuleset | null;
  blocklist: CompiledBlocklist | null;
  candidates: Candidate[];
  next_order: number;
  top_k: number;
  deadline_ms: number;                 // remaining request budget
  warnings: SearchWarning[];
  applied_rules: Set<string>;
  traces: StageTrace[];
  tunables: Record<string, Record<string, unknown>>; // per stage_id
  logger?: RuntimeLogger;
}

interface StageResult {
  candidates?: Candidate[];            // absent = keep current state
  effective_query?: string;
  expanded_queries?: string[];
  applied_rules?: string[];
  warnings?: SearchWarning[];
  blocked_item_ids?: string[];
}
```

Engine semantics:

1. **Prologue stays in runtime wrapper** (not user-removable): experiment assignment, blocklist fetch, blocked-query short-circuit, ruleset resolution, as today; preserves fail-open vectors and ensures global policy cannot be disabled by a profile.
2. Execute stages in declared order. Each stage receives a frozen-ish view of `StageContext`, a deadline-clamped timeout, and returns `StageResult`; engine merges it.
3. `recall` and `rank` may be `required`; `rank`/`rerank`/`ad_mix` default to `fail_open`, where timeout/exception/invalid provider response leaves `candidates` unchanged, pushes a warning (`STAGE_FAILED_OPEN` or existing adapter warning codes) and records `stage_traces[i].status = "failed_open"`.
4. Candidate merge/dedupe (`mergeCandidates`): keep highest score for duplicate `item_id` (stable lexicographic by `stage_id`/source on tie), preserve deterministic `source_order` (first-seen order), cap with `max_candidates`.
5. **Finalization invariant** applied by engine after the last stage: drop candidates blocked by global blocklist at every step (already enforced by hooks/provides), truncate to `top_k`, round scores to 6 decimals (`round6`, matching sandbox), assign `rank = 1..N`. Pins participate before truncation (D3), which resolves the current online/sandbox ordering difference in favor of sandbox semantics; characterization tests will pin down the affected edge case.
6. Empty/failed optional stages never fabricate results; required recall failure surfaces existing structured `SearchError` codes (`UPSTREAM_FAILED`, timeout, etc.).

Alternative considered: keep online runtime and add a separate staged path (rejected: guarantees permanent divergence). Also rejected: a class-inheritance stage hierarchy; plain data + registry functions is easier to test in Workers and keeps runtime dependency-free.

### D3. Default pipeline and rule hooks

Rule types keep their current semantics and priority ordering (`priority` desc, `rule_id` asc in `runtime.ts`; sandbox also uses this order). Hook mapping is fixed:

| Hook | Rule types | Behavior |
| --- | --- | --- |
| `pre_recall` | `rewrite`, `synonym` | rewrite effective query, expand synonyms (same matching as today) |
| `post_recall` | `block`, `fallback` | filter global blocklist/`exclude_item_ids`/rule blocks; fallback inject/query when below `min_results` |
| `score_adjust` | `boost`, `bury` | mutate `score` / set `demoted` per multiplier/add/demote semantics |
| `finalize` | `pin` | 1-based pin placement, metadata fetch, clamp, global blocklist wins |

Default definition (`DEFAULT_PIPELINE`, id `default`, version `pl-default-v1`):

```
rule_hook(pre_recall)
recall(provider = "adapter", max_candidates = min(max(top_k,1)*candidateMultiplier, candidateCap))
rule_hook(post_recall)
rule_hook(score_adjust)
rank(provider = "baseline")          // stable sort: score desc, demoted bottom, source_order asc
rule_hook(finalize)                  // pin placement
```

Engine finalization then truncates to `top_k`, rounds scores, assigns continuous ranks. This reproduces existing golden vectors (`pipe-01`..`pipe-08`) and fail-open behavior. Omitted hooks in custom profiles skip only that hook's rule types and emit a `RULE_HOOK_OMITTED` warning, except the global blocklist which is enforced by the engine prologue/filter step regardless of profile.

Hook evaluation is shared by online and sandbox via `hooks.ts`, fixing two known divergences:

- `conditions` (`device`, `category_l1`, `user_segment`) are evaluated from `filters` + `user_context` identically in both paths.
- Synonym recall uses adapter capability `capabilities.synonym_expansion`: when true, pass `expanded_queries` in `request.extra` (single upstream call, current online behavior); when false/absent, the recall stage performs deterministic fan-out per expansion (up to 3) and merges results using `mergeCandidates` (current sandbox behavior). `createFixtureAdapter` in runtime tests will advertise `synonym_expansion: true` for online vector tests; sandbox inline fakes keep absent → fan-out, so existing tests remain meaningful. Adapters (`demo`, ES/OpenSearch) already declare true; evaluate `rest_json` during implementation and document its capability.

Alternative considered: force one expansion strategy (rejected: breaks either golden vectors or sandbox tests and would regress adapters that cannot consume `extra.expanded_queries`).

### D4. Provider contracts

All provider contracts live in `packages/runtime/src/pipeline/types.ts` (pure types, no Node imports):

```ts
export interface RecallProvider {
  search(input: {
    query: string;
    expanded_queries: string[];
    top_k: number;
    offset: number;
    request: RuntimeSearchRequest;
  }): Promise<{ items: SearchAdapterItem[]; total: number; took_ms: number }>;
}

export interface RankProvider {
  rank(input: { query: string; candidates: CandidateView[]; top_n?: number; params: Record<string, unknown> }):
    Promise<{ order: Array<{ item_id: string; score: number }> }>;
}

export interface RerankProvider { /* same input/output shape as RankProvider, plus optional model version field */ }

export interface AdMixProvider {
  fetchAds(input: { query: string; user_context?: UserContext; slots: number; params: Record<string, unknown> }):
    Promise<{ items: SearchAdapterItem[] }>;
}
```

- `adapter` recall provider is built in (`createAdapterRecallProvider(adapter)`), preserving current adapter call shape (`top_k`, `offset`, `exclude_item_ids`, `extra.expanded_queries`).
- `baseline` rank provider is built in deterministic score sort.
- HTTP rank/rerank/ad providers live in `packages/adapters` (`providers.ts` or files under `packages/adapters/src/providers/`) using the existing `requestJson` transport with injected `fetch`, configurable `endpoint/headers/timeoutMs`, strict response parsing, and typed `AdapterError`. They accept a `CandidateView`/ad request JSON contract documented in code and tests.
- Rank/rerank stages validate every returned `item_id` exists in input; unknown ids are ignored, missing candidates keep their pre-stage relative order at the end; resulting scores are applied to `candidate.score` and `source_order` remains stable for ties. Non-finite scores are treated as invalid provider responses → failure policy applies.
- `ad_mix` stage policy is deterministic and parameterized:
  ```json
  { "slots": [2, 8], "max_ads": 2, "dedupe_against_organic": true }
  ```
  Ads are inserted only into permitted 1-based positions while preserving organic relative order; organic items keep priority when slots collide; ads cannot duplicate organic ids; ad items are emitted with additive `source: "ad"` field (organic items unchanged); global blocklist hook already removes blocked candidates and stage also filters globally blocked ads defensively. Failure policy `fail_open` returns organic-only with warning. Ad provider is responsible for auction/pacing; kernel only places.

Alternative considered: making rank models/ads new rule types (rejected: rules are deterministic JSON-compiled overrides; models/providers are IO-bound, versioned external dependencies with their own experiment/versioning needs).

### D5. Gateway configuration and bootstrap

Extend `GatewayProjectConfig` (and top-level `GatewayConfig`) with optional `pipeline`:

```ts
interface GatewayPipelineConfig {
  default: string; // profile id
  providers?: {
    recall?: Record<string, { type: "adapter" }>;
    rank?: Record<string, GatewayRemoteProviderConfig | { type: "baseline" }>;
    rerank?: Record<string, GatewayRemoteProviderConfig>;
    ad_mix?: Record<string, GatewayRemoteProviderConfig>;
  };
  profiles: Record<string, PipelineDefinitionConfig>;
}

interface GatewayRemoteProviderConfig {
  type: "rest_json";
  endpoint: string;
  token?: string;          // supports ${ENV} placeholders via existing expandEnvPlaceholders
  timeoutMs?: number;
  headers?: Record<string, string>;
}
```

- YAML/env loader validates at startup (reuse `ConfigIssue`/`ConfigError` style): unknown profile default, stage provider missing, invalid definition, unknown provider type. `redactConfig` redacts tokens in pipeline providers like other secrets.
- `bootstrap.ts` builds provider instances per project (passing injected `fetch`, `logger`, `now`) and registers profiles; passes `pipeline` option to `createSearchLabRuntime`.
- Default when omitted: built-in `default` profile and adapter recall only; no extra config required.
- New `meta` fields (additive, `SearchMeta` extended):
  ```ts
  pipeline_id: string;
  pipeline_version: string;
  stage_traces: Array<{
    stage_id: string;
    kind: PipelineStageKind;
    status: "ok" | "failed_open" | "skipped";
    duration_ms: number;
    input_count: number;
    output_count: number;
    warning_code?: string;
  }>;
  ```
  `stage_traces` includes only fixed-size fields per stage; no item payloads/scores to keep response size bounded. Existing meta fields unchanged.

### D6. Experiment binding via existing `algorithm_params`

`packages/experiments` propagates `algorithm_params` untouched today; document and validate only the generic object shape. Gateway runtime interprets:

```json
{
  "pipeline": {
    "profile": "rerank_v2",
    "tunables": { "rerank": { "top_n": 20 } }
  }
}
```

- `profile` must match a configured profile; otherwise warning `PIPELINE_PROFILE_UNKNOWN` and project default profile runs.
- `tunables` keys are `stage_id`s; each key must be declared in that stage's `tunables`; value type/bounds/enum validated. Invalid/unknown keys are ignored with `PIPELINE_TUNABLE_INVALID` warnings; valid overrides merge over defaults.
- Effective pipeline built without mutating shared profile objects (copy-on-read cache keyed by profile id + canonical override hash). `pipeline_version` reports `pl-...-vN@<hash8>` when overrides applied.
- No schema change: reuse `exp_variants.algorithm_params_json` (already present in both dialects); TTL/assignment caching in TrafficLab client passes `algorithm_params` through as today (verify client serialization includes full object).
- `trafficlab` exposure/telemetry events already carry experiment/variant/ruleset; add `pipeline_version` only to gateway response meta and logs (do not alter persisted `exp_events` schema).

### D7. Sandbox parity

- `executeRuleset` becomes a thin wrapper over the shared engine: builds a `PipelineContext` with the provided ruleset/blocklist/request/now, uses the default pipeline definition unless input includes an optional `pipeline` definition + provider overrides, and maps engine output back to `RuntimeResult` (`simulated_mode` remains computed as today: `'connector_query'` when effective query changed or expansions exist, else `'local_rerank'`).
- `packages/rules/src/sandbox.ts` keeps existing HTTP surface and passes optional `pipeline` through `SandboxPreviewInput`; connector resolution and `toSandboxAdapter` extended with `capabilities` so expansion strategy is deterministic.
- `verifyRuleset`/`prepare` flows keep using sandbox adapter with real connector when configured; default behavior unchanged for callers.

### D8. Web console visibility (intervention + experiments)

The backend already owns the pipeline contracts; the console adds thin read-only/editor surfaces without introducing a new persistence layer:

- **Ruleset details** (`RulesRulesetsPage.vue`): derive each rule's hook from its type (`rewrite/synonym → pre_recall`, `block/fallback → post_recall`, `boost/bury → score_adjust`, `pin → finalize`, `filter` alias maps to `post_recall`), display a hook badge column, and render `conditions` as readable badges instead of raw JSON.
- **Sandbox preview** (`RuntimeResult` + `RulesSandboxPage.vue`): `executeRuleset` returns `pipeline_id`, `pipeline_version`, `stage_traces`; the page renders a stage timeline with status (`ok`/`failed_open`), duration, input/output counts and warning code. Existing `RuntimeResult` fields and legacy warning mapping stay intact.
- **Read-only pipeline catalog**: add `GET /rules/pipeline/catalog` (tenant/project rules auth; module `rules`; no DB) returning the built-in `DEFAULT_PIPELINE`, hook-to-rule-type map, stage kinds and provider slot capabilities, with `source: "builtin"` and explicit note that custom profiles/providers live in gateway YAML. New page `/rules/pipeline` ("阶段管线", module `rules`) renders profile/stage topology, hook mapping, provider slots and the active project's rule count grouped by hook (fetched from existing rulesets/rules APIs).
- **Experiment create form** (`ExperimentsNewPage.vue`): each variant draft gets structured `pipeline.profile` input and dynamic `pipeline.tunables` rows (stage id / param key / value, values coerced to number/boolean/string). The serializer merges them into the existing `algorithm_params.pipeline` JSON while preserving any other raw `algorithm_params` keys entered in the advanced JSON textarea. Validation rejects incomplete tunable rows; runtime/gateway remain the source of truth for profile/tunable allowlists (fail-open warnings still apply).
- No DB schema changes; existing page `data-test` selectors remain valid.

### D9. Delivery phases and rollback

Ship incrementally behind the built-in default profile; every phase is independently rollback-able by reverting the phase commit (no persisted state changes):

1. **Characterization & parity inventory** — add tests encoding current online pipeline behavior, divergence cases (conditions, expansion fan-out, pin/topK) and `stage_traces` shape assumptions; no production behavior change.
2. **Engine extraction** — introduce pipeline module, default definition, shared hooks; migrate `runtime.ts` and `sandbox-engine.ts` to the engine; golden vectors + runtime/rules tests must pass; fix conditions/expansion/pin canonicalization with focused tests.
3. **Gateway config & profile selection** — config types/loader/validation/redaction, bootstrap wiring, `meta` fields, `algorithm_params.pipeline` handling; adapter/provider registry includes built-ins only.
4. **Model rank/rerank providers** — HTTP provider implementation in `@verqua/adapters`, gateway registration, fail-open/timeout/cap tests, vectors for provider behavior.
5. **Ad-mix stage** — provider contract implementation, deterministic placement policy, `source: "ad"` additive wire field, blocklist/dedupe/fail-open tests, vectors.
6. **Web console visibility** — publish sandbox pipeline metadata/traces, add rules pipeline catalog endpoint, new `/rules/pipeline` page/navigation, ruleset hook/condition badges, sandbox trace timeline and experiment structured pipeline bindings; verify web tests/typecheck/build.
7. **Docs & release gates** — update `AGENTS.md`, `openspec/specs/verqua-architecture.md`, `contracts/vectors/README.md`; run full gates (`pnpm test`, `pnpm typecheck`, `pnpm build`, `pnpm test:e2e`, `pnpm test:e2e:fullstack`). No `pnpm build:pg` required because no schema changes; if implementation discovers a necessary schema change, stop and revise the plan before adding migrations.

Rollback at deploy time: omit `pipeline` config / keep `default` profile -> exact old behavior; per-project profiles can be reverted by editing YAML without DB rollback. Experiment variant referencing a removed profile falls back to default with warning.

## Risks / Trade-offs

- **Latency and Worker CPU limits** — pipeline adds stages and provider calls; mitigate with per-stage timeouts bounded by request deadline (`upstreamTimeoutMs`), `max_candidates` caps, fail-open defaults for optional stages, and stage trace only fixed-size metadata. Add gateway tests asserting total timeout behavior with a slow provider.
- **Online/sandbox behavior change on divergence fixes** — conditions evaluation and fan-out/merge strategy differ today; mitigate by documenting capability semantics and adding parity tests with same fixture + adapter capabilities. Existing golden vectors must stay byte-identical; only sandbox/unit tests encoding old divergence may be updated with explicit justification.
- **Score semantics across model stages** — rank/rerank providers supply opaque scores; boost/bury applies deterministic arithmetic after model score replacement. Document that providers are responsible for score scale and that boost/bury weights are calibrated against that scale; future score fusion is out of scope.
- **Non-determinism from providers** — kernel cannot force model/ad determinism; it only guarantees deterministic handling of provider outputs, tie-breaking, budgets and traces. Tests inject deterministic fake providers; production providers must respond deterministically for identical input.
- **Ad policy completeness** — auction, pacing, budget and frequency capping are not in kernel; mitigate by keeping provider contract explicit and limiting kernel to deterministic placement/dedupe/blocklist invariants. If ad product needs stateful pacing, it belongs in the provider/service.
- **Config surface growth** — per-project YAML now includes providers/profiles; mitigate with strict validation at load, redaction tests, default built-in profile, and keeping remote/UI authoring out of scope.
- **Pin ordering change** — canonicalizing `top_k` truncation after finalize hook may alter an untested online edge case; mitigate with characterization tests in Phase 1 before refactoring and explicit spec scenario coverage.

## Migration Plan

No data or schema migration. Existing gateway configs remain valid; omitted `pipeline` uses `pl-default-v1`. Existing RulePilot deliveries (`schema_version: "2.0"`) and blocklist remain valid. Existing SDK/CLI/MCP clients ignore additive meta fields; TypeScript consumers regenerate types via workspace build. New vectors live alongside existing files; old vectors are not regenerated or edited.

## Open Questions

- Should a later change store pipeline definitions in the control plane (platform-owned versioned profile API) instead of gateway YAML? Deferred until provider stages are proven; current config + experiment `algorithm_params` binding covers rollout/A/B needs without migrations.
- Should rule hooks gain stage-scope targeting (e.g., `organic` vs `ads`) in a future rules envelope revision? Deferred; current ad-mix stage applies global blocklist and placement invariants, and organic rules remain unchanged.
