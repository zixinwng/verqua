# Tasks

## 1. Utilities and localized catalog

- [x] 1.1 Create `apps/web/src/utils/autopilot.ts` with run state classification (`pending` / `progress` / `done`), approval-submitted detection, readable run title/cluster helpers, status/step label and tone helpers, and pipeline stage derivation for progress/done cards.
- [x] 1.2 Populate `apps/web/src/locales/ux/autopilot.zh-CN.ts` and `.en-US.ts` with all new cockpit copy under `ux.autopilot.*` (tabs, settings dialog, guide, decision action hierarchy/menu hints, feedback banners, progress/done labels, suggestion cards) with matching keys/placeholders and no CJK in `en-US`.

## 2. Simplified page header, settings dialog and suggestions integration

- [x] 2.1 Create centered `AutopilotAutomationDialog.vue` (`ElDialog width="560px"`, mode options `autopilot-mode-*`, `aria-pressed`, no drawer, no `.sl-card`); move automation mode selection out of the patrol bar and into this dialog while keeping the persisted mode badge, last patrol time and one-line hint.
- [x] 2.2 Update `AutopilotPage.vue` header to a single primary `一键全局巡检` (`autopilot-scan-all`), secondary manual `启动单条运行` (`autopilot-start`), and `自动化设置` opener; remove legacy `autopilot-suggestions-table` `ElTable` and integrate suggestions via new `AutopilotSuggestionCard.vue` (readable context, accept/dismiss selectors/dialogs preserved, resolved suggestions read-only in completed tab).

## 3. State tabs, next-step guide and action feedback continuity

- [x] 3.1 Create `AutopilotRunProgressCard.vue` showing live progress (`门禁验收中…`, `等待人工审批…`, `算法优化单已同步`, etc.), progressbar, direct links (release approvals / Cases brief / experiment), step tracker and existing detail/resume/cancel actions.
- [x] 3.2 Replace the decision stream + collapsed history in `AutopilotPage.vue` with count-badged `待你拍板 (N)` / `推进中 (M)` / `已完成 (K)` tabs; group runs and suggestions into pending/progress/done; remove `autopilot-history` details.
- [x] 3.3 Add result feedback banner (`autopilot-feedback-banner`) and immediate state transitions for adopt, submit approval, model brief, temporary rule, dismiss and suggestion accept/dismiss; show adopt preview in progress, auto-return to pending with highlighted next-step card when polling observes `gate_passed`, and link banners to release approvals / Cases cluster.
- [x] 3.4 Replace pending empty state with next-step guide card (clickable gate/approval progress items, running experiments link `/experiments/list`, Cases scan link `/cases/items`, re-patrol button).
- [x] 3.5 Convert `AutopilotDecisionCard.vue` actions to 1 primary outcome button + 1 `暂不采纳 / 驳回` secondary + `更多操作 ▾` menu with hint text per item; preserve all existing `data-test` selectors/payloads and add `下一步` callout on gate-passed cards; replace per-rule `.sl-card` in `AutopilotRuleTuneDialog.vue` with `.sl-surface-muted`.

## 4. Tests and OpenSpec verification

- [x] 4.1 Update `autopilot-cockpit.test.ts` and `autopilot-review.test.ts` for intentional UI changes (settings dialog mode controls, state tabs/no collapsed history, integrated suggestion cards/no legacy table, done tab resolved suggestions).
- [x] 4.2 Add `autopilot-ux.test.ts` covering state tabs/counts, centered settings dialog, header single primary action, decision card action hierarchy/menu hints, empty-pending guide card, adopt feedback/live gate progress/gate-pass auto-return/approval feedback, and model brief feedback/Cases links.
- [x] 4.3 Run `pnpm --filter @verqua/web test`, `pnpm --filter @verqua/web typecheck`, and `pnpm --filter @verqua/web build`; run `openspec validate ux-walkthrough-autopilot --strict`.
- [x] 4.4 Fix pre-existing full-suite test leakage in `eval-streamlined-workflow.test.ts` by unmounting mounted wrappers in `afterEach` and unmounting the calibration test wrappers, so the full web suite passes cleanly alongside the new autopilot tests.

## Workflow follow-up

- Archive `ux-walkthrough-autopilot` after review and merge, syncing deltas into `openspec/specs/`; do not archive directly from the apply step.
