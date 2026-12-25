# Design

## Architecture Overview

The reshaped intervention layer separates three concerns:

1. **Pre-execution Safety Guardrail (`blocklist`)**: Org compliance + project business entries take effect immediately with zero draft/publish mental model. Internally `blocklist_version` (`gb-org<N>-p<M>`) continues driving Gateway `ETag`/`304` sync and audit metadata, while the console displays only active entry counts and last updated time.
2. **Independent Assets (`pipeline` & `rulesets`)**:
   - **Search Pipelines** own pure stage orchestration (`recall`, `rank`, `rerank`, `ad_mix`, `rule_hook`) plus 4 read-only business templates (`ecommerce-standard`, `content-retrieval`, `multi-recall-fusion`, `ad-mix-search`). They store zero ruleset bindings. Each project designates one default online pipeline via `rule_pipeline_profiles.is_default` (falling back to active `slug = "default"` or system preset `pl-default-v1`).
   - **Rulesets** follow a Git-style `Main + Overlay` model. Each project has at most one `kind = "main"` ruleset (`rp-<project>-main-v<n>`). Parallel `kind = "overlay"` rulesets support full patch ops (`add`, `override`, `disable` targeting `target_main_rule_id`), optional ephemeral campaign flags (`is_ephemeral`, `expires_at`), and read-only terminal states (`absorbed`, `archived`).
3. **Explicit Assembly & Routing**:
   - Live baseline = project default pipeline × `Main active`.
   - Experiment variant = default pipeline (or explicit override) × (`Main` version OR `Main` + `Overlay` version via `algorithm_params.overlay_ruleset_version`).
   - Sandbox, Eval comparison replay, and Query Workbench accept independent pipeline and rule strategy (`Main` / `Main + Overlay`) selections.

## Dual-Dialect Database Schema Changes (`packages/rules`)

Per repository rules, all 5 files (`src/db/schema.sqlite.ts`, `src/db/schema.pg.ts`, `drizzle/0001_init.sql`, `drizzle-pg/0001_init.sql`, `src/db/migrations.ts`) reset `0001_init` together and are validated with `pnpm build:pg`:

- **Drop** `rule_pipeline_ruleset_bindings` and its indexes.
- **`rule_pipeline_profiles`**: add `is_default` (`boolean` / `integer` default `false`).
- **`rule_sets`**: add `kind` (`'overlay'`), `lifecycle_status` (`'active'`), `base_main_version`, `absorbed_into_version`, `absorbed_batch_id`, `absorbed_at`, `is_ephemeral` (`false`), `expires_at`.
- **`rule_items`**: add `op` (`'add'`), `target_main_rule_id`, `source_batch_id`, `source_overlay_ruleset_id`.
- **`rule_releases`**: add `merge_plan_json`, `merge_batch_id`.
- **Add `rule_merge_batches`**: `id` (PK), `tenant_id`, `project_id`, `main_ruleset_id`, `target_main_version`, `base_main_version`, `source_overlay_ruleset_id`, `source_overlay_version`, `linked_experiment_id`, `action_type` (`absorb` | `revert_batch` | `split_edit`), `diff_summary_json`, `merged_by`, `approved_by`, `created_at`, indexed by `(tenant_id, project_id)` and `(tenant_id, main_ruleset_id, created_at)`.

## Deterministic Runtime Composition (`composeMainWithOverlays`)

1. Seed an active map from `main.rules` with `overlayOrder = 0` and `source_ruleset_version = rule.source_ruleset_version ?? main.ruleset_version`.
2. For each overlay at `idx` (`overlayOrder = idx + 1`):
   - `op === "disable"` with `target_main_rule_id`: delete that key from the active map.
   - `op === "override"` with `target_main_rule_id`: replace that key with `{ ...rule, rule_id: target_main_rule_id, source_ruleset_version: overlay.ruleset_version }` (keeping `overlayOrder`).
   - `op === "add"` (or omitted): insert keyed by `${overlay.ruleset_version}\0${rule.rule_id}` with `source_ruleset_version = overlay.ruleset_version`.
3. Sort surviving rules by `priority DESC, overlayOrder ASC, rule_id ASC`.
4. Return a `CompiledRulesetEnvelope` carrying combined `ruleset_version`, `main_version`, and `overlay_versions`.
5. If a single resolved release carries `ruleset_kind === "overlay"` and no explicit overlay list was supplied, runtime auto-fetches active `Main` and composes `composeMainWithOverlays(activeMain, [overlay])`.

## Atomic Merge Plan Execution

Creating an absorb (`POST /rulesets/:id/absorb`), revert-batch (`POST /rulesets/:id/merge-batches/:batchId/revert`), or cherry-pick split (`POST /rulesets/:id/merge-batches/:batchId/split`) never mutates historical `rule_releases` or `Main` live items prematurely:

1. Compute `next_main_items` and `diff_summary` (`added`, `overridden`, `disabled` with before/after snapshots).
2. Run `detectConflicts` against the full resulting `Main` rule set; reject blocking conflicts with `409 blocking_conflicts`.
3. For revert-batch, compare each target rule against current `Main` items. If a later batch modified the same rule and no explicit `conflict_resolutions[rule_id]` (`keep_current` | `restore_before`) is supplied, reject with `409 merge_conflict`.
4. Insert a candidate `Main v(N+1)` release containing `compiled_payload_json` and `merge_plan_json` (optionally creating a pending approval row immediately when `submit_approval` is true).
5. When the release is approved (`approveRelease`), auto-admitted (`autoAdmitRelease`), or activated with an unexecuted `merge_plan_json`, execute inside a single DB transaction:
   - Replace `Main` `rule_items` with `next_main_items` (tagging affected rows with `source_batch_id` and `source_overlay_ruleset_id`).
   - Mark the previous active `Main` release `superseded`, activate the candidate release, set `merge_batch_id`, and update `rule_sets.active_ruleset_version`.
   - Insert the immutable `rule_merge_batches` record.
   - For `action_type === "absorb"`, mark the source `Overlay` `lifecycle_status = "absorbed"`, `absorbed_into_version`, `absorbed_batch_id`, `absorbed_at`.

## Confirmed Decisions

1. **Full Overlay Patch mode**: `add` + `override` + `disable`.
2. **Dual entrypoints**: Small urgent edits can still modify `Main` directly under standard approval; parallel optimization/experiments use `Overlay → experiment → absorb`.
3. **Ephemeral campaign packs**: `is_ephemeral = true` (with optional `expires_at`) defaults to direct archival (`archived`) rather than auto-absorbing into `Main` on experiment rollout.

## Round 2 Alignment

- **R2-03 (`OverviewWorkbenchPage.vue`, `apps/api/src/workbench.ts`)**: Keep `baseline`/`candidate` selection structure and `bare: true` intact; add optional `overlay_ruleset_id`/`overlay_ruleset_version`/`overlay_ruleset_mode`. Remove prominent `workbench-blocklist-version` from the summary bar while keeping the hit/clear `StatusBadge`.
- **R2-05 (`ExperimentCreateDialog.vue`, `router.ts`, `ExperimentsListPage.vue`)**: Modify `ExperimentCreateDialog.vue` directly (do not resurrect `ExperimentsNewPage.vue`). Keep `/experiments/new → /experiments/list?create=1` query forwarding and consume `overlay_ruleset_version` and `main_ruleset_version`.
- **Global UX rules**: Single-screen dedup, nearest common container, centered `ElDialog` (no `sl-card` inside `ElDialog`), no `ElDrawer` outside audit page, `#actions` contains only action buttons.
