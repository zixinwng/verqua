# Proposal

## Why

Verqua's current intervention control plane couples search pipelines to rulesets via `rule_pipeline_ruleset_bindings` and `ruleset_bindings`, merges multiple independent rulesets flatly without an authoritative baseline or merge history, places low-frequency pipeline management before high-frequency ruleset work in navigation, and surfaces an auto-incrementing internal `blocklist_version` ETag fingerprint as a misleading primary KPI. Separating guardrails, independent pipeline/ruleset assets, and explicit routing/assembly removes hidden side effects and gives strategy PMs a predictable Git-style `Main + Overlay` workflow with atomic absorb, revert, and cherry-pick split history.

## What Changes

- **RP-01 — Decouple pipelines from rulesets & add business template library** (**BREAKING** for binding-only APIs/tables):
  - Remove `rule_pipeline_ruleset_bindings` across all 5 dual-dialect schema/migration files in `packages/rules` and remove `ruleset_bindings` from `PipelineDefinition`.
  - Add project-level default pipeline selection (`rule_pipeline_profiles.is_default`, falling back to `slug = "default"` active version or system preset `pl-default-v1`).
  - Add 4 built-in read-only business pipeline templates in `packages/rules/src/pipeline-catalog.ts`: `ecommerce-standard`, `content-retrieval`, `multi-recall-fusion`, and `ad-mix-search`.
  - Remove binding-based rule loading and reverse lookups from `packages/runtime/src/runtime.ts`, `packages/rules/src/sandbox-context.ts`, `packages/rules/src/autopilot/pipeline.ts`, `apps/api/src/eval-comparison-replay.ts`, `apps/api/src/pipeline-overview.ts`, and `RulesPipelineDetailPage.vue`.
  - Remove `GET/PUT /pipeline/profiles/:id/rulesets` and add `POST /pipeline/profiles/:id/set-default`.

- **RP-02 — Git-style ruleset model (`Main` + `Overlay`)**:
  - Extend `rule_sets` with `kind` (`main` | `overlay`), `lifecycle_status` (`active` | `absorbed` | `archived`), `base_main_version`, `absorbed_into_version`, `absorbed_batch_id`, `absorbed_at`, `is_ephemeral`, and `expires_at`. Enforce exactly one `main` ruleset per project; `main` cannot be archived/absorbed, and `absorbed`/`archived` overlays are strictly read-only.
  - Extend `rule_items` with full patch semantics (`op`: `add` | `override` | `disable`, `target_main_rule_id`) plus merge provenance (`source_batch_id`, `source_overlay_ruleset_id`).
  - Keep dual entrypoints: small urgent changes can still edit `Main` directly through standard approval; parallel optimizations, experiments, and ephemeral campaigns (`is_ephemeral = true`, optional `expires_at`) use `Overlay`.
  - Add deterministic runtime composition `composeMainWithOverlays(main, overlays)` applying `disable` / `override` / `add` patches with full `source_ruleset_version` provenance, cross-pack conflict detection, and global blocklist precedence.

- **RP-03 — Absorb/Merge workflow & immutable batch history (Revert / Cherry-pick Split)**:
  - Add `rule_merge_batches` table (5 dialect files) and `rule_releases.{merge_plan_json, merge_batch_id}` to snapshot atomic absorb, revert-batch, and split-edit operations.
  - Add absorb preview/submit endpoints (`POST /rulesets/:id/absorb/preview`, `POST /rulesets/:id/absorb`), archive endpoint (`POST /rulesets/:id/archive`), release approval submit endpoint (`POST /releases/:version/submit-approval`), and merge-batch history/revert/split endpoints (`GET /rulesets/:id/merge-batches`, `.../revert/preview`, `.../revert`, `.../split`).
  - Approval/auto-admit atomically applies `merge_plan_json` to `Main` items, advances `Main` to `v(N+1)`, writes an immutable `rule_merge_batches` row, and marks the source `Overlay` as `absorbed` (read-only).
  - Non-ephemeral overlay experiment rollout (`experiments.concluded` with `decision = "rollout"`) automatically drafts an absorb candidate without bypassing approval; ephemeral packs stay ready for archival without polluting `Main`.
  - Historical reverts detect subsequent-batch rule modifications and require explicit conflict resolution (`keep_current` | `restore_before`), always producing a new `Main` version without mutating historical releases.

- **RP-04 — Rules information architecture & Strategy Overview**:
  - Reorder `SIDEBAR_NAV.rules` to: `策略生效总览 (/rules/overview)` → `规则集管理 (/rules/rulesets)` → `沙箱测试 (/rules/sandbox)` → `发布与审批 (/rules/releases)` → `全局黑名单 (/rules/blocklist)` → `搜索管线 (/rules/pipelines)`.
  - Preserve `/rules/pipeline` as a redirect to `/rules/overview` and update `cases` loop guidance `nextTo` to `/rules/overview`.
  - Focus `/rules/overview` (`RulesStrategyOverviewPage.vue`) on live baseline (default pipeline + active `Main` + blocklist entry count), running experiments (traffic share, rule strategy, 「复用线上管线」 vs highlighted pipeline difference), and a centered Hook breakdown modal.
  - Move pipeline directory & template cloning to `/rules/pipelines` (`RulesPipelinesPage.vue`).

- **RP-05 — Downstream alignment (Round 2 compatible)**:
  - Decouple `RulesSandboxPage.vue` into independent Pipeline × Rule Strategy (`Main` or `Main active + Overlay`) selectors.
  - Update `apps/web/src/components/experiments/ExperimentCreateDialog.vue` (retaining Round 2 `R2-05` embedded dialog & `/experiments/new` redirect) to default each variant to 「复用线上管线」 and support `Main` or `Main active + Overlay` via `algorithm_params.overlay_ruleset_version`.
  - Enforce experiment admission checking that referenced `Main`/`Overlay` releases are `published_experiment`/`active` and their parent ruleset has `lifecycle_status = "active"` (rejecting `absorbed`/`archived`).
  - Extend `apps/api/src/workbench.ts` and `OverviewWorkbenchPage.vue` (retaining Round 2 `R2-03` dual-version and `bare` contract) with optional `overlay_ruleset_version` per side.

- **RP-06 — Remove misleading `blocklist_version` KPI from UI**:
  - Keep backend/Gateway `blocklist_version` (`gb-org<N>-p<M>`) and `ETag`/`304` protocol intact.
  - Remove the primary `blocklist_version` KPI tile from `RulesBlocklistPage.vue` (replace with active entry count broken down by org/project + latest update time + instant-effect hint + audit link; tuck ETag fingerprint inside a collapsed `<details>` disclosure).
  - Omit `gb-*` version strings from `/rules/overview` and remove prominent `workbench-blocklist-version` from the summary bar in `OverviewWorkbenchPage.vue`.

## Capabilities

### New Capabilities
- *(none — extends existing domain and web-console capabilities)*

### Modified Capabilities
- `rules-pipeline-governance`: Replace M:N pipeline-ruleset bindings with decoupled assets, Git-style `Main + Overlay` patch semantics, absorb/revert/split merge batches, lifecycle read-only guards, and overlay-aware experiment admission.
- `pipeline-profile-control-plane`: Remove binding management, add project default pipeline flag (`is_default`), and expose 4 built-in business pipeline templates.
- `pluggable-stage-pipeline`: Remove `ruleset_bindings` from `PipelineDefinition` and specify deterministic `composeMainWithOverlays` patch composition with provenance.
- `experiment-lifecycle`: Support `algorithm_params.overlay_ruleset_version` in variant admission/conclusion and distinguish Main vs Overlay vs ephemeral rollout handling.
- `query-workbench`: Support optional `overlay_ruleset_version` on `baseline`/`candidate` selections and remove prominent `blocklist_version` display from the summary bar.
- `web-console/rules-ia`: Reorder rules navigation with `/rules/overview` default entry, `/rules/pipelines` template page, Main+Overlay UI, merge batch dialogs, Round 2-aligned sandbox/experiment/workbench updates, and de-versioned blocklist UI.

## Impact

- **Contracts & Runtime**: `packages/shared/src/types.ts`, `packages/runtime/src/{types,rules,runtime}.ts`, `packages/runtime/src/pipeline/{types,definition}.ts`, `packages/runtime/src/clients/trafficlab.ts`.
- **Rules Domain & DB (5 dialect files)**: `packages/rules/src/db/{schema.sqlite,schema.pg,schema.shared,migrations}.ts`, `packages/rules/drizzle/0001_init.sql`, `packages/rules/drizzle-pg/0001_init.sql`, `packages/rules/src/{pipeline-catalog,pipelines,rulesets,releases,merge,delivery,routes,service,model,sandbox-context,pipeline-overview}.ts`, `packages/rules/src/rules/{schemas,compiler}.ts`, `packages/rules/src/autopilot/pipeline.ts`.
- **Experiments & API**: `packages/experiments/src/conclusions.ts`, `apps/api/src/{app,pipeline-overview,eval-comparison-replay,workbench}.ts`, `apps/api/src/seed/{constants,rules,experiments}.ts`.
- **Web Console & i18n**: `apps/web/src/{navigation,router}.ts`, `apps/web/src/api/{types,client}.ts`, `apps/web/src/api/ux/workbench.ts`, `apps/web/src/locales/ux/*.{zh-CN,en-US}.ts`, `apps/web/src/pages/rules/*`, `apps/web/src/components/experiments/ExperimentCreateDialog.vue`, `apps/web/src/pages/experiments/{ExperimentsListPage,ExperimentsDetailPage}.vue`, `apps/web/src/pages/OverviewWorkbenchPage.vue`.
- **Tests**: Unit, API integration, seed, PG schema parity (`pnpm build:pg`), and web component/guard/i18n tests.
