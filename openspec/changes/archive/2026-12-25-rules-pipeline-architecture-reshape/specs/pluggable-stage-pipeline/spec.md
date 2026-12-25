## ADDED Requirements

### Requirement: Deterministic Main and Overlay Patch Composition
`@verqua/runtime` SHALL provide `composeMainWithOverlays(main, overlays)` to deterministically apply overlay patch operations (`disable`, `override`, `add`) against a `Main` compiled ruleset without relying on pipeline-level `ruleset_bindings`. Each surviving rule SHALL retain `source_ruleset_version`, and surviving rules SHALL be ordered by `priority DESC, overlayOrder ASC, rule_id ASC`. Responses SHALL expose optional `meta.main_ruleset_version` and `meta.overlay_ruleset_versions`.

#### Scenario: Overlay overrides and disables Main rules while adding a new rule
- **WHEN** `Main` contains rules `r1` and `r2`, and an `Overlay` contains `disable(r1)`, `override(r2)`, and `add(r3)`
- **THEN** the composed ruleset omits `r1`, uses the overlay's version of `r2` tagged with the overlay's `source_ruleset_version`, includes `r3`, and enforces global blocklist precedence above all rules

#### Scenario: Runtime ignores legacy ruleset_bindings on pipeline definitions
- **WHEN** a pipeline definition JSON contains a legacy `ruleset_bindings` field
- **THEN** `validatePipelineDefinition` ignores it cleanly and `resolveRuleset` never implicitly appends rules bound to the pipeline
