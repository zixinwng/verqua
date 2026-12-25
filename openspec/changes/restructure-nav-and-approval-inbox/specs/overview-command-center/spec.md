# Spec Delta

## MODIFIED Requirements

### Requirement: Role-Aware Action Inbox
The Overview Action Inbox SHALL aggregate pending ruleset/pipeline releases, admin-only change requests, Autopilot decisions, critical guardrail alerts, eval arbitration, and manual review counts with priority treatment and role filtering. High-signal items (`alerts`, `pending_approvals`, `autopilot`) MUST link to `/inbox?category=<cat>` (optionally with `item_id`), while `attributions` and `eval_arbitration` remain routed to Cases and Eval. Disabled modules MUST not render dead links.

#### Scenario: Approval counts and links
- **WHEN** there are pending ruleset/pipeline releases and pending change requests
- **THEN** the inbox preserves the combined total and breakdown counts while linking releases to `/inbox?category=release` and (admin only) change requests to `/inbox?category=change_request`

#### Scenario: Alert item carries experiment context
- **WHEN** an open critical guardrail alert exists (with or without a specific experiment reference)
- **THEN** its inbox action links to `/inbox?category=guardrail` (optionally carrying the matching `item_id` context)

#### Scenario: Role filtering
- **WHEN** an editor views the inbox
- **THEN** admin-only change-request items and links are hidden

### Requirement: Internationalized Next-Action Recommender
`recommendNextAction` MUST return translation keys and params (no hardcoded Chinese copy) rendered via vue-i18n, prioritizing guardrail alerts > pending approvals > Autopilot pending adoption > high-PV unattributed cluster > eval arbitration > routine eval. P0/P1/P2 targets MUST route to `/inbox?category=guardrail|release|change_request|autopilot`, while P3 targets continue targeting Cases and Eval deterministically.

#### Scenario: Strict priority order
- **WHEN** alerts, approvals, Autopilot decisions, unattributed clusters and eval arbitration are all non-zero
- **THEN** alerts win; removing alerts selects approvals; then Autopilot decisions; then high-PV unattributed clusters; then eval arbitration; and finally the routine-eval fallback when all counts are zero

#### Scenario: Suggestion routes unified
- **WHEN** the recommended action is alerts, pending approvals, or Autopilot pending adoption
- **THEN** its CTA target is `/inbox?category=guardrail`, `/inbox?category=release` (or `/inbox?category=change_request` when only change requests exist), or `/inbox?category=autopilot` respectively, never `/rules/sandbox`

#### Scenario: Copy is localized without hardcoding
- **WHEN** the next action is rendered under `zh-CN` and `en-US`
- **THEN** title, description, CTA and count interpolation come from locale dictionaries and the utility file contains no hardcoded Chinese text
