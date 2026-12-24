# Proposal: Walkthrough Polishing for Autopilot (`ux-walkthrough-autopilot`)

## Why

The local demo walkthrough (`docs/ux-walkthrough-issues-and-requirements.md`, Chapter 3) found two blocking UX defects in the Autopilot cockpit:

1. **Action feedback black hole (UX-AP-01)**: the main area only lists `awaiting_adoption`, `gate_passed` and `model_track_recommended` runs. After an operator adopts a proposal, submits approval or generates a model brief, the record immediately disappears into a collapsed history `<details>` section and the page shows a bare "no proposals" empty state. Operators cannot see what happened, whether the gate is running, or what the next step is.
2. **Information overload and duplicate entry points (UX-AP-02)**: a legacy `autopilot-suggestions-table` coexists with decision cards for the same AI proposals, two primary buttons compete in the header/patrol bar, three large automation-mode cards dominate the first screen, and decision cards expose five equal-weight buttons without communicating the outcome of the primary action.

The global UX standards foundation (`global-ux-standards-foundation`) already delivered centered dialogs, form primitives, the drawer allowlist and locale scaffolding (`ux.autopilot` catalogs). This change implements Chapter 3 on top of that foundation.

## What Changes

- **State tabs and action feedback continuity (UX-AP-01)**: replace the decision stream + collapsed history layout with `待你拍板 (N)` / `推进中 (M)` / `已完成 (K)` tabs carrying live counts. Runs and AI suggestions are classified into pending, in-progress and completed buckets. After a decision, show an immediate result banner with next-step links and keep the record visible in `推进中` or `已完成`. Adopted runs show a live `门禁验收中…` progress card; when gate polling observes `gate_passed`, automatically return to `待你拍板` with a highlighted card and `下一步：提交审批上线 / 发起线上 A/B 实验` callout. Submit-approval feedback links to `/rules/releases`; model-brief feedback links to the Cases cluster (`/cases/clusters/:id`). Empty pending tab becomes a next-step guide card (clickable in-flight gate/approval items, running experiments link, Cases scan link, re-patrol button).
- **Simplified layout and action hierarchy (UX-AP-02)**: remove the legacy `autopilot-suggestions-table` and integrate pending AI suggestions as decision-flow cards (accept/dismiss dialogs and selectors preserved; resolved suggestions appear in `已完成`). Header keeps one primary `一键全局巡检` button; manual single run becomes secondary; automation modes move into a centered `自动化设置` `ElDialog`. Decision cards converge to one primary outcome button, one secondary `暂不采纳 / 驳回`, and a `更多操作 ▾` menu containing low-frequency actions with short hint descriptions.
- **Localization and tests**: all new copy lives in `apps/web/src/locales/ux/autopilot.zh-CN.ts` and `.en-US.ts` under `ux.autopilot.*` with matching keys/placeholders and no CJK in `en-US`; update existing cockpit/review tests for intentional changes and add `autopilot-ux.test.ts` covering tabs, settings dialog, more menu, feedback banners, gate-pass auto-return and empty-state guide.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `autopilot-cockpit`: state tab layout with count badges, feedback continuity/banners, gate-pass auto-return and next-step callouts, next-step empty guide, action hierarchy and automation settings dialog.
- `web-console/telemetry-and-autopilot`: legacy suggestions table replaced by integrated suggestion cards in the decision flow; readable runs shown in state tabs with live progress; cockpit action hierarchy and settings dialog.

## Impact

- **Web pages/components**: `apps/web/src/pages/AutopilotPage.vue`, `apps/web/src/components/autopilot/AutopilotDecisionCard.vue`, `AutopilotRuleTuneDialog.vue`, new `AutopilotAutomationDialog.vue`, `AutopilotSuggestionCard.vue`, `AutopilotRunProgressCard.vue`, new `apps/web/src/utils/autopilot.ts`.
- **Locales**: `apps/web/src/locales/ux/autopilot.zh-CN.ts`, `apps/web/src/locales/ux/autopilot.en-US.ts` only (no main locale edits).
- **Tests**: updated `autopilot-cockpit.test.ts`, `autopilot-review.test.ts`, and `terminology.test.ts` (locale catalog check now includes the scaffolded `ux/` domain catalogs); new `autopilot-ux.test.ts`. During full-suite verification, `eval-streamlined-workflow.test.ts` was found to leak mounted wrappers across tests causing unrelated full-run failures; it now unmounts mounted wrappers after each test (`afterEach`) and calibration wrappers explicitly.
- **Backend/API/schema**: no changes required; existing `/api/rules/autopilot/*`, `/api/rules/ai/suggestions*` endpoints provide runs, settings and suggestions, grouped client-side.
