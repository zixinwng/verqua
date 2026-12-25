# Spec Delta

## ADDED Requirements

### Requirement: Stable SERP Diff Hover and Click-to-Pin Rule Details
In `SerpDiffPanel`, hovering a product row SHALL only apply cross-column item and rule-chip highlighting without changing layout height. The item rule-detail panel (`data-test="serp-item-rule-detail"`) SHALL render solely for a clicked/pinned item directly below `.serp-diff-panel__grid`, with a close button, Escape dismissal, and a click-to-pin hint.

#### Scenario: Hovering a row highlights without shifting the grid
- **WHEN** a user hovers any before, after, or blocked product row with no item pinned
- **THEN** matching `item_id` rows across columns and matching rule chips receive highlight classes, and `serp-item-rule-detail` is NOT rendered

#### Scenario: Clicking a row pins rule details below the grid
- **WHEN** a user clicks a product row or presses Enter on it
- **THEN** `serp-item-rule-detail` renders directly below `.serp-diff-panel__grid` showing that item's matched rules and ranks

#### Scenario: Dismissing the pinned detail panel
- **WHEN** the user clicks the same row again, clicks the detail panel close button, or presses Escape
- **THEN** the pinned item resets and `serp-item-rule-detail` disappears
