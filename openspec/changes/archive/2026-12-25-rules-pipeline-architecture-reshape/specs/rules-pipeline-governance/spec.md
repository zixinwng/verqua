## REMOVED Requirements

### Requirement: Pipeline-to-Ruleset Many-to-Many Bindings
**Reason**: Instance-level M:N bindings (`rule_pipeline_ruleset_bindings` and `ruleset_bindings`) tightly couple low-frequency search pipelines to high-frequency ruleset iterations and force reverse-lookup guessing.
**Migration**: Remove `rule_pipeline_ruleset_bindings` and `GET/PUT /pipeline/profiles/:id/rulesets`. Assemble pipelines and rulesets explicitly in the routing/caller layer (default online pipeline + `Main active` ruleset; experiment variants specify `Main` or `Main + Overlay`).

### Requirement: Deterministic Multi-Ruleset Merge and Experiment Override in Runtime
**Reason**: Flat multi-ruleset merging without an authoritative baseline creates silent cross-pack conflicts and obscures provenance.
**Migration**: Replace with Git-style `Main + Overlay` composition (`add`/`override`/`disable` patches) and atomic absorb/revert/split merge batches.

## ADDED Requirements

### Requirement: Git-Style Main and Overlay Ruleset Lifecycle
Each project SHALL maintain at most one `kind = "main"` ruleset (`rp-<project_slug>-main-v<n>`) as its live baseline. Additional rulesets SHALL be `kind = "overlay"` with `lifecycle_status` (`active` | `absorbed` | `archived`), `base_main_version`, optional ephemeral campaign flags (`is_ephemeral`, `expires_at`), and absorption backlinks.

#### Scenario: Creating a second main ruleset in the same project is rejected
- **WHEN** a user attempts to create another `kind = "main"` ruleset in a project that already has one
- **THEN** the API returns `409 main_ruleset_exists`

#### Scenario: Absorbed or archived overlays are strictly read-only
- **WHEN** a user attempts to add, update, delete, or release rules on an overlay whose `lifecycle_status` is `absorbed` or `archived`
- **THEN** the API returns `409 ruleset_readonly`

#### Scenario: Archiving an ephemeral campaign overlay without polluting Main
- **WHEN** a user invokes `POST /rulesets/:id/archive` on an active `is_ephemeral` overlay
- **THEN** the overlay becomes `lifecycle_status = "archived"` and `Main` remains unchanged

### Requirement: Overlay Patch Operations and Cross-Pack Conflict Precheck
`rule_items` in an `overlay` ruleset SHALL support `op` values `add`, `override`, and `disable` (requiring `target_main_rule_id` for `override` and `disable`). `main` rulesets MUST reject `op != "add"`. Diagnostics and absorb previews on an `overlay` SHALL run `detectConflicts` against the composed `Main active + Overlay` rule set.

#### Scenario: Cross-pack boost/bury stacking is warned before release
- **WHEN** an overlay adds a `boost` rule targeting the same item or category already boosted by `Main active`
- **THEN** overlay diagnostics and absorb preview report a `boost_bury_stacking` warning

### Requirement: Absorb Merge and Immutable Batch History
The rules control plane SHALL persist immutable `rule_merge_batches` (`absorb` | `revert_batch` | `split_edit`) and store pending merge plans in `rule_releases.merge_plan_json`. Approving or auto-admitting a merge candidate SHALL atomically update `Main` items, activate the new `Main` version, insert a batch record, and mark absorbed overlays read-only.

#### Scenario: Absorbing an overlay advances Main and locks the overlay read-only
- **WHEN** an absorb candidate for an active overlay is created via `POST /rulesets/:id/absorb` and approved under the project approval policy
- **THEN** a new active `Main v(N+1)` release is published, a `rule_merge_batches` record is created, affected `Main` items carry `source_batch_id`, and the overlay transitions to `lifecycle_status = "absorbed"` with `absorbed_into_version` set

### Requirement: Safe Historical Revert and Cherry-Pick Split
Reverting or splitting a historical merge batch SHALL always issue a new `Main` candidate release without mutating historical releases. Reverts MUST detect subsequent modifications on affected rules and require explicit `conflict_resolutions` (`keep_current` | `restore_before`).

#### Scenario: Revert detects subsequent conflicts instead of silently overwriting
- **WHEN** a later merge batch modified a rule introduced by an earlier batch and a user requests revert without supplying `conflict_resolutions` for that rule
- **THEN** the API returns `409 merge_conflict` listing the conflicted rule IDs

#### Scenario: Cherry-pick split drops selected rules into a new Main version
- **WHEN** a user submits `POST /rulesets/:id/merge-batches/:batchId/split` with `drop_rule_ids` and the resulting candidate is approved
- **THEN** a new `Main v(N+2)` version removes/restores only the selected rules while preserving other healthy rules from that batch and keeping historical release snapshots untouched

### Requirement: De-Versioned Blocklist Presentation Contract
The backend and Gateway delivery endpoint `GET /v1/rules/delivery/blocklist/active` SHALL continue computing `blocklist_version` (`gb-org<N>-p<M>`) for `ETag`/`304` caching and audit metadata, while console overview, blocklist, and workbench primary UI surfaces omit `gb-*` version KPIs.

#### Scenario: Gateway ETag updates automatically on blocklist change
- **WHEN** a blocklist entry is added or removed
- **THEN** `blocklist_version` and the delivery `ETag` advance immediately without any manual publish step

## MODIFIED Requirements

### Requirement: Experiment Admission Guard for Published Pipelines and Rulesets
`POST /experiments` SHALL reject variants referencing unpublished, pending, rolled-back, or nonexistent ruleset versions (`422 ruleset_not_published`), overlay versions passed via `algorithm_params.overlay_ruleset_version` whose parent ruleset is `absorbed` or `archived` (`422 ruleset_not_eligible`), or unpublished pipeline profile/version bindings (`422 pipeline_not_published`), while allowing `published_experiment`, `active`, and the system preset `default`.

#### Scenario: Reject draft ruleset or draft pipeline in experiment creation
- **WHEN** a user submits `POST /experiments` with a variant referencing a `draft` ruleset version or a `draft` pipeline version
- **THEN** the API returns `422` with `ruleset_not_published` or `pipeline_not_published` and does not create the experiment

#### Scenario: Allow system default preset and published versions
- **WHEN** a user submits `POST /experiments` with system preset `default` and a `published_experiment` ruleset version
- **THEN** validation passes and the experiment is created

#### Scenario: Absorbed overlay is rejected for new experiments
- **WHEN** `POST /experiments` references an `absorbed` or `archived` overlay version in `ruleset_version` or `algorithm_params.overlay_ruleset_version`
- **THEN** the request fails with HTTP `422` and error code `ruleset_not_eligible`

### Requirement: Sandbox Execution with Selected Pipeline Draft or Version
`POST /rules/sandbox/preview` SHALL accept `pipeline_profile_id`, `pipeline_mode` (`draft` or `active`), and `pipeline_version` independently of rule selection. When selecting `main_ruleset_version` with `overlay_ruleset_version`/`overlay_ruleset_id`, or an overlay ruleset by itself, the sandbox SHALL compose the overlay patch onto `Main` without pulling bindings from the pipeline, returning `applied_rulesets`, per-rule provenance, merged conflicts, and `stage_traces`.

#### Scenario: Preview pipeline draft with bound rulesets
- **WHEN** a user calls `POST /rules/sandbox/preview` with `{ pipeline_profile_id: "rpp_1", pipeline_mode: "draft", ruleset_id: "rs_main", query: "降噪耳机" }`
- **THEN** the preview executes the draft stages against the explicitly selected ruleset and returns `pipeline_id`, `pipeline_version`, `applied_rulesets`, merged conflicts, and `stage_traces`

#### Scenario: Preview with explicit temporary rules override
- **WHEN** a user calls `POST /rules/sandbox/preview` with a pipeline selection plus explicit `rules[]`
- **THEN** the preview runs the selected pipeline stages with the supplied temporary rules and returns `stage_traces` reflecting that pipeline's stage order

#### Scenario: Switching pipeline in sandbox never alters selected rules
- **WHEN** a caller previews `Main v2 + Overlay A` against pipeline `default` and then against pipeline `semantic-rerank`
- **THEN** both previews apply the exact same composed ruleset without appending rules bound to either pipeline
