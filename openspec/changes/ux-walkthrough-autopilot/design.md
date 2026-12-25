# Design: Walkthrough Polishing for Autopilot

## Context

- `apps/web/src/pages/AutopilotPage.vue` currently renders:
  - a header primary `启动自动修复` button and a second primary `全局巡检活跃簇` button in the patrol bar;
  - three large mode cards (`suggest` / `semi_auto` / `guarded_auto`) in the patrol bar;
  - a pending decision stream filtered to three statuses, then a legacy `ElTable` (`autopilot-suggestions-table`) for AI rule suggestions, then a collapsed `<details data-test="autopilot-history">` history section;
  - decision cards with up to five same-weight buttons (`adopt`, `tune`, `dismiss`, `sandbox`, `detail`).
- The rules backend returns all project runs from `GET /api/rules/autopilot/runs` (with enriched `cluster_context`, `suggestion`, `decision_context`, `triage`) and all AI rule suggestions from `GET /api/rules/ai/suggestions`. No new endpoint is required: counts and state buckets can be derived client-side from these already-enriched payloads.
- Run statuses: in-flight generation/validation/preview (`queued`, `generating`, `validating`, `previewing`), adopted/gate lifecycle (`version_created`, `waiting_gate`, `gate_passed`), triage (`model_track_recommended`, `model_brief_created`), terminal outcomes (`completed`, `experiment_created`, `dismissed`, `cancelled`, `*_failed`). `submit-approval` keeps `status: "gate_passed"` and records `triage.approval_submitted_at`, so the UI must treat a submitted gate-passed run as in-progress unless the release is approved/eligible for an experiment.
- Existing tests rely on selectors such as `autopilot-decision-<run>`, `autopilot-adopt-<run>`, `autopilot-tune-<run>`, `autopilot-dismiss-<run>`, `autopilot-submit-approval-<run>`, `autopilot-triage-brief-<run>`, `autopilot-triage-temporary-<run>`, `autopilot-create-experiment-<run>`, `autopilot-view-releases-<run>`, `autopilot-sandbox-<run>`, `autopilot-detail-<run>`, `autopilot-suggestion-accept-<id>`, `autopilot-suggestion-dismiss-<id>`, `autopilot-run-<run>`, and form/dialog selectors. All must remain usable.
- The global UX foundation already enforces centered `ElDialog` (drawer allowlist covers only `AdminAuditPage`), and per-domain `ux.autopilot` locale catalogs are scaffolded and merged under `ux.autopilot`.

## Goals / Non-Goals

**Goals:**

- Make every decision outcome visible and recoverable: tabs with live counts, result banners with direct links, live gate/approval progress, automatic return to pending after gate pass, and a next-step guide when pending is empty.
- Simplify the first screen to one primary path: `一键全局巡检` → compare cards → one primary outcome button → follow the next step.
- Keep every existing API call, dialogs, and `data-test` selectors compatible; remove duplicate legacy suggestion table.
- Localize all new copy in the per-domain `ux.autopilot` catalogs with key/placeholder parity.

**Non-Goals:**

- No backend routes, service logic, database schema or DTO shape changes.
- No changes to rules gate/release semantics or approval policies.
- No changes to the experiment prefill flow.
- No migration of unrelated pages.

## Decisions

### 1. State classification and tabs

- Add pure helper `apps/web/src/utils/autopilot.ts`:
  - `classifyAutopilotRun(run, submittedIds?)` → `"pending" | "progress" | "done"`:
    - `pending`: `awaiting_adoption`, `model_track_recommended`, `gate_passed` not yet submitted for approval, and `gate_passed` whose `decision_context.experiment.eligible === true` or approval status is `approved` (next step: start experiment).
    - `progress`: `queued`, `generating`, `validating`, `previewing`, `version_created`, `waiting_gate`, `model_brief_created`, and `gate_passed` with `triage.approval_submitted_at` (or locally recorded submit-approval id).
    - `done`: everything else (`completed`, `experiment_created`, `dismissed`, `cancelled`, `*_failed`).
  - `autopilotPipelineStages`, status/step label and tone helpers reused by the progress card and detail dialog.
- `AutopilotPage.vue` renders three `role="tab"` buttons with visible labels and count badges in the format `待你拍板 (N)`, `推进中 (M)`, `已完成 (K)`. Panels use `v-show` so existing selectors and tests that locate hidden-panel elements remain compatible, while only the active panel is visible to operators.
- Tab counts combine runs and AI suggestions: pending = pending runs + pending suggestions; progress = in-progress runs; done = terminal runs + resolved suggestions.

### 2. Action feedback and continuity

- After each successful decision, update the local runs/suggestions state from the API response, then refresh lists and switch to the relevant tab while showing a dismissible result banner (`data-test="autopilot-feedback-banner"`):
  - **Adopt** → banner `已采纳并提交离线门禁` (or no-gate variant) + button `查看推进中`; switch to `推进中`, highlight the record. The progress card shows `门禁验收中…` with a progressbar and hint explaining automatic return to pending.
  - **Gate pass via polling** → `refreshActive()` compares previous statuses; on `waiting_gate → gate_passed`, auto-switch to `待你拍板`, highlight the card, show banner `门禁已通过` with next-step description, and render `下一步：提交审批上线；审批通过后可发起线上 A/B 实验` (or experiment-ready variant) on the card. On `waiting_gate → gate_failed`, switch to `已完成`, show a danger banner and link to completed.
  - **Submit approval** → record `approval_submitted_at` locally/from response, switch to `推进中`; banner `已提交发布审批` with link `前往发布审批页` (`result.links.releases` fallback `decision_context.links.releases` or `/rules/releases`). Progress card shows `等待人工审批…` and the release-approval link.
  - **Model brief** → switch to `推进中`; banner `算法优化单已生成` with link `前往 Cases 查看算法单与导出样本` (`/cases/clusters/:clusterId`). Progress card shows `算法优化单已同步` and the same Cases link.
  - **Temporary fallback rule** → switch to `待你拍板` so the operator can adopt it; banner confirms generation.
  - **Dismiss / suggestion accept/dismiss** → switch to `已完成`, banner confirms the outcome; record stays listed in the completed tab.
- Empty pending tab replaces bare `当前没有等待你拍板的提案` with a next-step guide card:
  - clickable gate/approval in-progress count and individual run titles (switch to `推进中` and highlight),
  - running experiments link (`/experiments/list`),
  - Cases scan link (`/cases/items`),
  - re-patrol button triggering the same patrol endpoint.
- Remove the collapsed `<details data-test="autopilot-history">` section; records are always visible in `推进中` or `已完成`.

### 3. Simplified actions and settings dialog

- Header actions: `自动化设置` (opens centered dialog), secondary `启动单条运行` (`data-test="autopilot-start"`), primary `一键全局巡检` (`data-test="autopilot-scan-all"`, loading label `巡检中…`). The patrol bar keeps only the current mode badge, last patrol time and a one-line mode hint; mode buttons are not on the first screen.
- New `AutopilotAutomationDialog.vue`: centered `ElDialog` (`width="560px"`, `data-test="autopilot-settings-dialog"`), no `ElDrawer`, no `.sl-card` inside, mode options `data-test="autopilot-mode-<mode>"` with `aria-pressed` and hint text; selecting a mode PATCHes `/api/rules/autopilot/settings` and updates the current mode badge.
- `AutopilotDecisionCard.vue` action hierarchy:
  - **One primary button** with outcome language: `采纳并自动跑门禁` (`autopilot-adopt-<id>`), `提交审批上线` (`autopilot-submit-approval-<id>`), `生成算法优化单` (`autopilot-triage-brief-<id>`), or `发起线上 A/B 实验` (`autopilot-create-experiment-<id>`) when a passed gate's release is already approved/experiment-eligible.
  - **One secondary button**: `暂不采纳 / 驳回` (`autopilot-dismiss-<id>`) for all three decision statuses.
  - **`更多操作 ▾`** native `<details>` menu with items that each render a title and a one-line hint: `微调规则参数` (`autopilot-tune-<id>`), `仅生成临时止血规则` (`autopilot-triage-temporary-<id>`), `去沙箱深入调试` (`autopilot-sandbox-<id>`), `查看原始运行日志` (`autopilot-decision-detail-<id>`), and `审批通过后可发起实验` (`autopilot-view-releases-<id>`) when experiment is blocked. Menu items remain in the DOM (native details hides them visually) so workflow tests can keep invoking selectors; real users open the menu.
  - `gate_passed` cards include a `下一步` callout (`data-test="autopilot-next-step-<id>"`).
- `AutopilotRuleTuneDialog.vue`: replace per-rule `.sl-card` blocks with `.sl-surface-muted` to comply with the zero-card-frames-inside-dialog rule.

### 4. AI suggestion integration

- New `AutopilotSuggestionCard.vue` renders a suggestion with the same readable context previously shown by the table: cluster title/query, suggestion ID, ruleset name, provider, created time, rule type badges, `formatRulePayload` summaries and match patterns.
- Pending suggestions render in the pending tab decision stream with primary `采纳到规则集` (`autopilot-suggestion-accept-<id>`) and secondary `暂不采纳 / 驳回` (`autopilot-suggestion-dismiss-<id>`), reusing the existing centered accept (ruleset select) and dismiss dialogs and API payloads.
- Resolved suggestions (`accepted`, `dismissed`, `failed`) render as read-only cards in the completed tab; the legacy `ElTable` (`autopilot-suggestions-table`) and related imports are removed.

### 5. Progress/done cards and localization

- New `AutopilotRunProgressCard.vue` (`data-test="autopilot-run-<run_id>"`) shows title, status badge, current step label, ruleset name, pipeline step tracker (`autopilot-stage-*` preserved), live progress (gate/approval/generation/brief/experiment) with links, readable error message, and existing detail/resume/cancel actions (`autopilot-detail-*`, `autopilot-resume-*`, `autopilot-cancel-*`).
- All new UI strings use `t("ux.autopilot.*")` from `apps/web/src/locales/ux/autopilot.zh-CN.ts` / `.en-US.ts`. Existing `overview.autopilot.*` keys remain reused for unchanged labels; main locale files are untouched. English catalog contains no CJK and identical placeholders.

### 6. Tests

- Update `autopilot-cockpit.test.ts` (open settings dialog before checking/changing modes; assert single primary action; assert tabs/counts/action hierarchy and absence of collapsed history) and `autopilot-review.test.ts` (assert legacy table is gone, integrated suggestion cards render readable context, accept/dismiss moves records to completed).
- `terminology.test.ts` catalog listing is updated to include the scaffolded `locales/ux/` domain catalogs (so the locale guard reflects the domain-catalog architecture used by `ux.autopilot`). `eval-streamlined-workflow.test.ts` mounted wrappers are unmounted after each test and after the multi-wrapper calibration test to remove pre-existing leaked state that broke the full-suite run.
- Add `autopilot-ux.test.ts` covering:
  - state tabs/counts and tab switching;
  - header single primary action + centered settings dialog mode persistence and no drawer;
  - decision card 1-primary/1-secondary/more-menu hints;
  - empty pending next-step guide with clickable progress items, experiments/Cases links and re-patrol;
  - adopt feedback + live gate progress + polling gate-pass auto-return + next-step callout + approval submission feedback/release link;
  - model brief feedback banner and Cases links/progress record.
