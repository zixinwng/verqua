## ADDED Requirements

### Requirement: Project Default Pipeline Selection
Each project SHALL designate one default online pipeline profile via `rule_pipeline_profiles.is_default` managed through `POST /pipeline/profiles/:id/set-default`. When no explicit default profile is active, resolution falls back to an active `slug = "default"` profile and then the built-in system preset `pl-default-v1`.

#### Scenario: Setting a custom profile as project default updates overview baseline
- **WHEN** an operator sets profile `ecommerce-v2` as default via `POST /pipeline/profiles/:id/set-default`
- **THEN** sibling profiles in the same project have `is_default = false` and `GET /rules/pipeline/overview` reports `ecommerce-v2` as `default_pipeline`

### Requirement: Built-In Business Pipeline Templates
`GET /rules/pipeline/catalog` SHALL expose 4 read-only built-in business templates (`ecommerce-standard`, `content-retrieval`, `multi-recall-fusion`, and `ad-mix-search`). `POST /pipeline/profiles` SHALL accept an optional `template_id` to clone a template's stages and budget without attaching any ruleset bindings.

#### Scenario: Creating a pipeline from the ad-mix template
- **WHEN** a user creates a pipeline profile with `template_id: "ad-mix-search"`
- **THEN** the new profile draft contains an `ad_mix` stage between ranking and `finalize` and carries no `ruleset_bindings`

## MODIFIED Requirements

### Requirement: Pipeline Traffic Overview Read Model
`GET /rules/pipeline/overview` SHALL return `default_pipeline`, `main_ruleset`, `blocklist_summary` (org/project/total entry counts and latest update timestamp), and per-layer running experiment branches showing `reuses_default_pipeline`, `main_ruleset_version`, `overlay_ruleset_version`, `overlay_ruleset_name`, and per-hook `stage_rule_counts` grouped by source (`main` vs `overlay`).

#### Scenario: Branch maps experiment variant and traffic share to a custom pipeline
- **WHEN** a running experiment has a treatment variant with 50% sub-range and `algorithm_params.pipeline.profile` targeting a published control-plane profile
- **THEN** the overview returns a 50% treatment branch pointing at that profile/version with its variant ruleset and hook rule distribution

#### Scenario: Unknown requested profile falls back to default
- **WHEN** a running variant requests a profile slug with no active control-plane version
- **THEN** the branch effective pipeline is the default profile/version and `fallback_reason` records the requested profile and fallback

#### Scenario: Remaining layer traffic enters the default pipeline
- **WHEN** running experiments in a layer cover 60% of bucket ranges
- **THEN** the layer includes a default-source branch with 40% share using the active ruleset version

#### Scenario: Overview flags experiments reusing vs diverging from the default pipeline
- **WHEN** variant A uses the project default pipeline and variant B overrides `algorithm_params.pipeline` to `semantic-rerank`
- **THEN** variant A has `reuses_default_pipeline: true` and variant B has `reuses_default_pipeline: false` with its effective pipeline version
