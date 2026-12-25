## ADDED Requirements

### Requirement: Overlay-Aware Experiment Conclusion and Rollout
`confirmConclusion` SHALL extract optional `algorithm_params.overlay_ruleset_version` from the winning variant and emit it in `experiments.concluded` and the `closure` summary. On `rollout`, `Main` releases activate directly, non-ephemeral `Overlay` rulesets generate a `Main` absorb candidate (preserving approval), and `is_ephemeral` overlays remain ready for archival.

#### Scenario: Non-ephemeral overlay rollout creates an absorb candidate without bypassing approval
- **WHEN** an experiment targeting a non-ephemeral active `Overlay` concludes with `decision = "rollout"` and `human_confirmed = true`
- **THEN** the rules control plane creates a `Main` absorb candidate release referencing that experiment and leaves the overlay active until human approval completes

#### Scenario: Ephemeral campaign overlay rollout does not pollute Main
- **WHEN** an experiment targeting an `is_ephemeral` overlay concludes with `decision = "rollout"`
- **THEN** no absorb release is automatically created and the overlay remains ready for archival
