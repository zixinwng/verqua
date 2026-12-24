# Proposal: UX Walkthrough — Experiments (`ux-walkthrough-experiments`)

## Why

The walkthrough in `docs/ux-walkthrough-issues-and-requirements.md` (Chapter 7, UX-EX-01..03) found four concrete usability defects in the experiments module:

1. **New experiment page is a long mixed page**: AI planner and manual form are stacked vertically, basic info and guardrails share one flat grid, the traffic range is split into four separate percentage controls plus a hidden raw bucket block, and variant cards nest four border layers.
2. **Experiment list table is compressed**: eleven unconstrained columns squeeze the experiment name to a few characters and mix layers, traffic, running days, created time, status and guardrail health into separate narrow columns.
3. **Experiment layer management was a drawer** with a resource list stacked above a create form (already migrated to `/experiments/layers` by the global UX standards foundation; this change verifies the delivered page against UX-EX-03 and closes minor gaps).

The global foundation already provides centered-dialog policy, `FormSection`, `PercentRangeControl`, `AdvancedJsonDisclosure` and semantic `DataTable` primitives. This change finishes the experiments module by rebuilding the creation flow as a centered wizard dialog, converging the experiment list columns, and confirming the layer management subpage.

## What Changes

- **UX-EX-01 — New experiment centered dialog wizard**:
  - Replace the long `/experiments/new` page form with a centered `ElDialog` (820px) that opens automatically for the route and keeps all URL query prefill (`project_id`, `cluster_id`, `query_set_id`, `ruleset_version`, `pipeline_profile`, `pipeline_version`, `autopilot_run_id`).
  - Add a top mode switch: **AI 智能创建** (default, first screen exposes only 3 lightweight inputs — goal, candidate ruleset version, primary metric — plus generate; generated plan preview uses the existing `POST /api/experiments/ai/plan` response; 「采纳并核对」 fills the manual state and lands on the final confirm step) and **手动创建** (3-step wizard: ① 基础信息 + 流量分层与区间, ② 对照组与实验组策略, ③ 护栏与目标词集).
  - Step 1 integrates the traffic layer occupancy bar with one compound `PercentRangeControl` (dual-handle slider, inline start/end percentage inputs, bucket conversion summary, one-click auto-allocate free range); raw bucket inputs stay collapsed in the advanced disclosure.
  - Step 2 removes nested card frames: each variant is one muted flat block with only core fields (name/weight, ruleset version, pipeline version, control flag); variant key, raw `algorithmParams` JSON and pipeline tunables live in a per-variant collapsed 「高级参数」 disclosure.
  - Step 3 lays out the four guardrail thresholds in a 2×2 grid with an auto-pause switch, optional query-set import, and default-collapsed raw query-set/JSON sections.
  - Render dialog bodies with zero `.sl-card` frames and no nested `.sl-card .sl-card`; keep existing `data-test` selectors and creation payload.
- **UX-EX-02 — Experiment list column convergence**:
  - Converge the list from 11 columns to 8 core columns: name (semantic name, ≥240px, single-line ellipsis + tooltip), status+guardrail (merged badge cell), traffic allocation (`<layer> · <P% (start-end)>`), bound policy versions, runtime (`已跑 N 天 · MM-DD 创建` / `未启动 · MM-DD 创建`, merging running days and created time), lift preview, decision, actions.
  - Keep wide-table horizontal scroll and sticky first/last columns via `DataTable`; verify 1280/1440 readability through column widths and tests.
- **UX-EX-03 — Verify experiment layer management subpage**:
  - Confirm `/experiments/layers` route + sidebar entry, table listing layers (name, description, salt, running count, bucket occupancy bar/summary), no `ElDrawer`, and a centered 480px create dialog.
  - Align the header create action copy with 「+ 新建实验层」 using a ux-domain locale key.
- **Localization**: all new copy lives only in `apps/web/src/locales/ux/experiments.zh-CN.ts` and `experiments.en-US.ts` under `ux.experiments.*`, with key/placeholder parity and no Chinese in `en-US`. Main locale files are not edited.
- **Tests**: add/update web tests for dialog width, mode switching, step visibility/navigation, URL prefill, AI apply → manual confirm state, no nested cards, percent control integration, 8-column convergence, layer page verification and dialog guard allowlist; update existing experiment flows and cross-module tests that mount `/experiments/new`.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `web-console/workspace-pages`: new-experiment workspace becomes a centered 820px dialog wizard with AI/manual modes and three manual steps; the experiment list converges to eight semantic columns with merged traffic/status/runtime cells; experiment layer management is verified as the `/experiments/layers` subpage with a centered create dialog.

## Impact

- **Web pages/components**: `apps/web/src/pages/experiments/ExperimentsNewPage.vue` (rewritten as dialog wizard), `ExperimentsListPage.vue` (column/row convergence), `ExperimentsLayersPage.vue` (create button copy).
- **Localization**: `apps/web/src/locales/ux/experiments.zh-CN.ts`, `apps/web/src/locales/ux/experiments.en-US.ts`.
- **Tests**: `experiments-new-ux.test.ts`, `experiments-flow.test.ts`, `experiments-lifecycle-ux.test.ts`, `global-ux-standards.test.ts`, `terminology.test.ts` (allow scaffolded `locales/ux` directory), plus cross-module `/experiments/new` tests (`pipeline-visibility.test.ts`, `p2-governance.test.ts`, `autopilot-experiment-prefill.test.ts`).
- **Backend/API/schema**: none. Existing experiment creation, occupancy, query-set, eligible-options and AI plan APIs are reused unchanged.
- **Docs**: this OpenSpec change; no architecture or command changes required.
