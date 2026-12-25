# Design

## Context

See `proposal.md` for motivation and scope. Existing constraints that shape this implementation:

- Dual-database schema parity (SQLite/D1 + PostgreSQL) requires updating 5 files per package whenever schema tables/columns change. Avoiding schema changes keeps this change low-risk and backward compatible.
- `productFingerprint` in `@verqua/eval` drives gold-label reuse across evaluation rounds; any per-item trace metadata stored in `eval_items.attrs` must not alter the fingerprint.
- Multiple Vitest suites rely on existing `data-test` hooks and non-lazy DOM presence across `ExperimentsDetailPage`, `CasesClusterDetailPage`, `EvalRoundDetailPage`, `RoundCreateWizard`, `SerpDiffPanel`, and `RulesRankingModelDetailPage`.
- Both `zh-CN` and `en-US` locale catalogs are verified by `apps/web/src/i18n.test.ts` (exact key parity, matching placeholders, zero CJK in `en-US`).

## Goals / Non-Goals

**Goals:**
- Fix P0 interaction flicker (`SerpDiffPanel`) and missing navigation icon (`ChatDotRound`) with automated regression guards.
- Standardize complex detail pages around `PageHeader` → compact status/summary strip → top standard `ElTabs` synced with `?tab=` via `router.replace`.
- Close the eval pipeline loop end-to-end without schema migrations: Step 1 target selection (`single_target` vs `compare_baseline`), live config echo, `execution_snapshot` + rule hit persistence, and round detail config/rule-hits inspection.

**Non-Goals:**
- No database schema migrations (`0001_init.sql` untouched).
- No removal of existing `comparison_target` API contract or legacy round compatibility.
- No changes to the root checkout or unrelated untracked files.

## Decisions

1. **Zero-migration JSON trace persistence (`eval_rounds.config` + `eval_items.attrs._eval_trace`)**
   - `execution_snapshot`, `query_traces`, and `matched_rules_summary` are stored inside `eval_rounds.config` JSON. `getRound` parses them back safely and returns `execution_snapshot: null` for legacy rounds.
   - Item-level `score` and `matched_rules` are stored under `eval_items.attrs._eval_trace`, attached *after* `productFingerprint(...)` runs on the original `attrs`. This guarantees gold-label reuse fingerprints remain byte-for-byte identical.
   - *Alternative considered*: Adding new columns on `eval_rounds`/`eval_items` across 5 dual-DB files. Rejected because JSON fields already exist and avoid unnecessary schema churn.

2. **Decoupled hover vs click-to-pin state in `SerpDiffPanel`**
   - `hoveredItemId` feeds only highlight states (`.is-item-active` and rule-chip `.is-highlighted`), never conditional DOM rendering.
   - `pinnedItemId` exclusively drives the detail panel, which sits *below* `.serp-diff-panel__grid` so even toggling pinned state never shifts the rows under the pointer.

3. **Shared `NAV_ICONS` registry in `ui-kit/navIcons.ts`**
   - Exporting `NAV_ICONS` separately lets `navigation.test.ts` import and assert directly that every `SIDEBAR_NAV` item resolves to a real icon component, preventing future drift.

4. **Non-lazy `ElTabs` with `?tab=` synchronization**
   - Keep `ElTabPane` without `lazy` so existing tests inspecting DOM elements across panes keep working reliably, while syncing `activeTab` with `route.query.tab` using `router.replace` so deep links and page refreshes persist tab state.
   - Include a helper composable or consistent local pattern on `ExperimentsDetailPage`, `EvalRoundDetailPage`, `RulesRankingModelDetailPage`, and `CasesClusterDetailPage`.

## Risks / Trade-offs

- [Existing tests assert old `SerpDiffPanel` hover-shows-detail or Step-2 wizard comparison selectors] → Update affected tests (`serp-diff-panel.test.ts`, `eval-streamlined-workflow.test.ts`, `experiments-flow.test.ts`, `experiments-lifecycle-ux.test.ts`, `cases-ux-walkthrough.test.ts`, `ranking-models.test.ts`) to match the new spec contracts while preserving unrelated `data-test` hooks.
- [`eval_rounds.config` size grows with many queries and matched rules] → Cap rule payload fields and store compact rule hit summaries; legacy rounds remain lightweight.
- [`CasesClusterDetailPage` keeps KPI click-to-members behavior across tabs] → Clicking `cluster-kpi-cases` switches `activeTab` to `"samples"`, waits `nextTick()`, then scrolls and highlights `membersSectionRef`.
