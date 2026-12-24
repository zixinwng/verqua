# web-console/rules-ia Delta

## ADDED Requirements

### Requirement: Batch Sandbox Replay and Structured SERP Diff
The `/rules/sandbox` replay tab SHALL support single-query and batch replay from a Cluster or Query Set, prefill batch source from `cluster_id`/`query_set_id` route queries, show summary counts/filters and expandable per-query structured SERP diff cards with movement badges, score deltas, rule provenance and conflicts, and use the same structured diff for single replay while preserving existing selectors and `.diff-panel`.

#### Scenario: Run batch replay from a problem cluster
- **WHEN** a user selects cluster batch mode, chooses a project cluster, keeps the pipeline/ruleset configuration, and clicks batch replay
- **THEN** the page posts `cluster_id`, project and preview configuration to `/api/rules/sandbox/batch-preview`, then renders a summary bar with improved/unchanged/regressed/conflict counts and coverage stats plus per-query cards

#### Scenario: Filter and expand batch diff cards
- **WHEN** batch results contain queries in different outcome buckets and the user filters by `regressed` or expands one query card
- **THEN** only matching query cards remain, and the expanded card shows before/after items with `↑`/`↓` rank movement deltas, `NEW`/`BLOCKED`/`DROPPED` badges, score deltas, matched rule id/type/ruleset version, warnings and blocked item ids

#### Scenario: Deep links preselect batch context
- **WHEN** a user opens `/rules/sandbox?cluster_id=clu_1` or `/rules/sandbox?query_set_id=qset_1`
- **THEN** replay batch mode is preselected with that cluster or query set, and for `cluster_id` the AI suggestion tab still prefills the same source cluster

#### Scenario: Single replay renders structured SERP diff with legacy compatibility
- **WHEN** a user runs a single-query preview that rewrites the query, adds/raises/drops items, blocks an item, or reports conflicts/stage traces
- **THEN** the result area renders the structured before/after SERP diff and still shows applied rulesets, pipeline/stage traces, warnings and conflict labels inside the existing `data-test` regions with a `.diff-panel` element

### Requirement: Sandbox One-Click Release Draft and Gate CTA
After adopting an AI suggestion and replaying with the accepted ruleset without blocking conflicts, `/rules/sandbox` SHALL present a primary CTA that calls the sandbox release handoff with project, ruleset, cluster/query-set and pipeline context, showing loading, error and success state with the release version/status and a link to `/rules/releases` focused on that version.

#### Scenario: Adopt rules, replay and hand off to gate in one click
- **WHEN** a user accepts AI suggestion rules into ruleset `rs-1`, replays with `rs-1` successfully, and clicks the release handoff CTA
- **THEN** the page posts `project_id`, `ruleset_id: "rs-1"`, the cluster/query-set context and selected pipeline identifiers to `/api/rules/sandbox/release`, then displays the returned release version and `pending_gate` status with a link to `/rules/releases?ruleset_version=<version>`

#### Scenario: Handoff is unavailable before adoption or with blocking conflicts
- **WHEN** no AI suggestion has been adopted, or no replay has completed, or the latest replay reported blocking conflicts
- **THEN** the handoff CTA is hidden or disabled with a localized explanation and no release request is sent

#### Scenario: Handoff failure is shown without losing sandbox state
- **WHEN** the handoff endpoint returns an error such as `409 blocking_conflicts` or `422 gate_queries_required`
- **THEN** the page shows a localized error near the CTA and keeps the current preview and accepted ruleset context intact

#### Scenario: Release center focuses the handed-off version
- **WHEN** the user follows the success link to `/rules/releases?ruleset_version=<version>` or opens that URL directly
- **THEN** the release center switches/open the matching release detail or highlights that version, without breaking list/filter behavior when the version is absent

### Requirement: De-JSON-ified Ruleset Rule Editor
The rule create/edit dialog on `/rules/rulesets/:id` SHALL replace primary raw JSON/ISO/text inputs with structured condition rows, datetime pickers serializing ISO-8601, structured pin item/position rows, and a searchable project cluster selector, preserving type-specific payload fields and validation with round-trip serialization and a collapsed advanced fallback only.

#### Scenario: Edit and create conditions with structured rows
- **WHEN** a user adds a condition row selecting `device` with value `mobile` and saves a rule, or opens an existing rule whose conditions contain `{ device: ["mobile"] }`
- **THEN** the primary form shows/edits key-value rows, rejects empty values with a localized error, and submits `conditions: { device: ["mobile"] }` while reopening the rule restores the same row

#### Scenario: Date-time pickers serialize ISO timestamps
- **WHEN** a user selects start and expiry date-times in the rule dialog
- **THEN** the submitted `starts_at`/`expires_at` are valid ISO-8601 strings (or `null` when cleared), and an expiry not after the start is rejected with a localized error before submit

#### Scenario: Pin rows replace item_id:position textarea
- **WHEN** a user adds pin rows for `sku_1` at position 1 and `sku_2` at position 3, or edits an existing pin rule
- **THEN** the form serializes `payload.pins` as `[{ item_id: "sku_1", position: 1 }, { item_id: "sku_2", position: 3 }]`, rejects missing item ids or non-positive/non-integer positions, and hydrates existing pins back into rows

#### Scenario: Searchable cluster selector replaces raw cluster ID input
- **WHEN** a user opens the rule dialog in a project with clusters and types/searches a cluster name or id
- **THEN** the selector lists project clusters from the cases cluster API, filters by input, submits the chosen `source_cluster_id`, and still displays the current id when it is not in the loaded list

#### Scenario: Legacy raw inputs remain only as collapsed advanced fallback
- **WHEN** a user or existing flow test edits legacy `rule-form-conditions` JSON or `rule-payload-pins` text inside the collapsed advanced section
- **THEN** the dialog parses it as a fallback and submits the equivalent backend payload, while the primary expanded form contains no raw JSON, ISO text, or `item_id:position` placeholders

### Requirement: Policy-Aware Rules Release Center
`/rules/releases` SHALL display the active project's approval policy, keep self-approval disabled under default `dual_review`, enable requester self-approval only under `self_review`, mark `gate_auto_admit` auto-admitted releases readably, and surface human-only approval errors while preserving existing release detail/diff/action selectors.

#### Scenario: Default dual review keeps self-approval disabled
- **WHEN** a user opens `/rules/releases` for a project whose policy is `dual_review` (or omitted) and views a pending release they requested
- **THEN** the page shows the dual-review policy label, disables the approve button with the existing self-approval hint, and keeps the reject/detail flow intact

#### Scenario: Self review enables requester approval
- **WHEN** the active project policy is `self_review` and the requester views their own pending pipeline or ruleset release
- **THEN** the approve action is enabled, opens the confirmation dialog, and calls the existing approve endpoint; a `403 human_approval_required` response is displayed as a localized error

#### Scenario: Gate auto-admit policy is visible and explained
- **WHEN** the active project policy is `gate_auto_admit`
- **THEN** the release center shows the policy label/description (gate pass and zero conflicts auto-admit ruleset releases; pipeline versions still require approval) and renders auto-admitted releases with a readable badge instead of a missing approver

#### Scenario: Policy display follows the active project
- **WHEN** the user switches the top-bar active project or reloads after an admin changes its policy
- **THEN** the displayed policy and self-approval availability reflect the newly active project's `approval_policy.mode`

### Requirement: Rules UX Internationalization and Compatibility
All new rules console labels, badges, filters, hints, validation and error messages SHALL resolve through i18n keys without hardcoded Chinese in page code, adding matching `zh-CN` and `en-US` keys with identical placeholders; existing `data-test` selectors and flow behaviors SHALL be preserved.

#### Scenario: New copy resolves in the active locale
- **WHEN** the rules sandbox, ruleset editor, release center, and admin project form render in the configured locale
- **THEN** no raw i18n key or hardcoded Chinese appears in page source, and all new keys resolve to non-empty strings with matching placeholder names across available locales

#### Scenario: Existing rules tests keep working
- **WHEN** the existing web suite for sandbox preview, AI suggestion acceptance, ruleset rule editing, release approval, and blocklist runs
- **THEN** its selectors and flows still pass, with only intentionally changed raw-input field interactions covered by the structured controls or collapsed advanced fallback
