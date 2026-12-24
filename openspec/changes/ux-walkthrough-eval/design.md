# Design

## Context

- `RoundCreateWizard.vue` currently loads `platformApi.getQuerySet(id)` and renders the first 8 query tags. Query set items carry `query`, `category`, `daily_pv`, `stratum`, `tags_json`; `query_type` lives on `eval_queries` keyed by `query_hash` per project.
- Comparison targets are a discriminated union `ruleset | pipeline`; `apps/api/src/eval-comparison-replay.ts` loads either published ruleset rules or a published pipeline definition (plus its bound active rulesets) and replays through `rulesService.preview`.
- `/api/eval/projects/:id/arbitration/next` treats only tenant `owner`/`admin` as privileged; `WorkbenchSummary` returns only pending counts. The web sidebar merged 标注台/仲裁台 under one item and rendered `EvalWorkbenchTabs` on both pages.
- `EvalQuerySetsPage` puts sampling/telemetry/manual actions in the page header and also a duplicate sampling+import button row in the 项目查询库 tab toolbar.
- `EvalCalibrationPage` stacks gold labels, reuse labels, calibration controls, confusion matrix, mismatch table, lock status and history on one page. Manual entry is the default add dialog tab; reuse labels are only rows with a per-row promote button.
- `EvalSettingsPage` stacks every config block vertically; `from=calibration&focus=prompt` scrolls to the prompt section.
- Tests mount routed pages under jsdom (`apps/web/src/test/helpers.ts`), use `data-test` selectors, enforce locale parity (`i18n.test.ts`), drawer allowlist / dialog card guards (`global-ux-standards.test.ts`) and terminology/nav keys (`terminology.test.ts`).

## Goals / Non-Goals

**Goals:**

- Deliver all eight Eval walkthrough requirements with backend support where aggregation, filtering, batch writes or role checks are needed.
- Preserve existing routes (`/eval/tasks`, `/eval/arbitration`, `/eval/rounds`, `/eval/calibration`, `/eval/settings`, `/eval/query-sets`, `/eval/gates`, `/eval/gates/:id`), existing API compatibility and selectors used by flows where not intentionally changed.
- Keep new locale keys only in `locales/ux/eval.{zh-CN,en-US}.ts`; keep dialogs centered and free of nested `.sl-card` frames; no `ElDrawer`.

**Non-Goals:**

- No DB schema changes or migrations (all new behavior derives from existing tables).
- No change to how gates replay rulesets/pipelines internally, beyond surfacing presets and explanation.
- No redesign of calibration scoring math or blind review.

## Decisions

### 1. Query set profile aggregation (UX-EV-01)

- **Backend** `packages/eval/src/query-set-profile.ts`: `getQuerySetProfile(db, tenantId, projectId, querySetId)` verifies project + query set ownership, loads `query_set_items`, joins `eval_queries.query_type` by `query_hash`, and computes:
  - `total_queries`, `pv_known_count`, `pv_coverage_ratio`, `total_daily_pv`, `library_daily_pv` (sum of `eval_queries.daily_pv` in the project, null when non-positive) and `traffic_share` (null when library total unknown).
  - Strata (`head`, `mid`, `tail`, `zero_result`, optional `unknown`): declared `stratum` wins (`torso` maps to `mid`), otherwise `zero_result` tag/PV <= 0, PV thresholds `>=2000` head / `>=500` mid / `>0` tail, missing PV -> `unknown`. Each stratum stores count, ratio and up to 3 unique sample queries.
  - Top-5 category buckets (uncategorized counted in `missing.category`), query-type buckets (normalized `eval_queries.query_type`, fallback tag match for `brand/category/attribute/scenario`, else `unknown`), and `missing: {pv, category, stratum, query_type}`.
- **Route**: `GET /projects/:id/query-sets/:querySetId/profile` inside the eval routes app.
- **Frontend**: `apps/web/src/api/ux/eval.ts` exposes `getQuerySetProfile`, `isQuerySetProfile` and `buildLocalQuerySetProfile`. `RoundCreateWizard` fetches the profile after loading query set detail; on any error/invalid shape it falls back to the local approximation from detail items. The card shows four stat tiles, a stacked strata bar + legend, top-5 categories, query-type rows, representative sample chips per stratum, a missing-field hint, and a >500-query warning with mode-specific estimated duration and cost (`llm_cascade` low, `llm_panel` medium, `llm_human`/`human` high).

### 2. Baseline + independent overrides (UX-EV-02)

- **Target type**: extend `EvalComparisonTarget` with
  `{ type: "combined", ruleset_id?: string, ruleset_version: string, pipeline: { profile, version, profile_id? } }` while keeping existing `ruleset` and `pipeline` variants unchanged. Update both `packages/eval/src/rounds.ts` and `apps/web/src/api/types.ts`.
- **Replay**: `createEvalComparisonReplay` factors `resolveRuleset` and `resolvePipeline`; `combined` resolves both, uses the candidate pipeline definition and the compiled rules from the candidate ruleset release, and passes both pipeline + ruleset metadata to `rulesService.preview`. Existing ownership/status validations apply to both halves.
- **Wizard**: step 2 shows a baseline box naming the step-1 env (`primary`/`staging`) active online config and two independent clearable selects. Submitting a single override sends the original target shape; both sends `combined`. When both are set, a warning block explains the combined effect and recommends splitting rounds. Review step shows the baseline note and combined summary.

### 3. Role-split rating and arbitration (UX-EV-03)

- **Permission model**: `resolveProjectRole` maps tenant `owner`/`admin` to `project_admin`; explicit `project_memberships` wins; otherwise tenant role maps editor/annotator/viewer. Arbitration is allowed iff the effective project role is `project_admin`. Frontend `navigation.ts` mirrors this with `effectiveProjectRole` / `canAccessArbitration`.
- **Backend**: `WorkbenchSummary` adds `can_arbitrate`. `/workbench/summary` and `/arbitration/next` compute `actorCanArbitrate` using `resolveProjectRole` (user sessions only).
- **Frontend**: `SidebarItemDefinition.requiresArbitration`; `buildSidebarSections(area, translate, badges, { canArbitrate })` filters gated items. Eval execution group now has `eval-tasks` (`/eval/tasks`, aliases `/eval/exam`, badge `evalTasks`) and `eval-arbitration` (`/eval/arbitration`, badge `evalArbitration`). `AppLayout` stores both counts and `canArbitrate` from auth role/project roles plus summary fallback. `router.ts` adds `meta.requiresArbitration` and `createArbitrationGuard` redirecting unauthorized users to `/eval/tasks`. Login refreshes `/auth/me` after login so project roles are available. `EvalWorkbenchTabs.vue` is deleted and removed from both pages.

### 4. Gates guide and create dialog (UX-EV-04)

- `EvalGatesPage` replaces the collapsed explainer with a persistent three-step ordered guide and links to `/rules/releases` and `/overview/autopilot` (preserving `data-test="gates-explainer-banner"` and adding step/link test ids).
- Create dialog (820px) keeps three `FormSection`s: 测什么 (ruleset/version/query set), 怎么测 (mode cards with time/accuracy copy, env/topK, baseline select + auto-replay hint), 放行红线 (loose/standard/strict presets updating the four threshold fields, advanced thresholds inside a default-collapsed native `<details>` with per-field explanations). Standard preset defaults: `0.02 / 0.1 / 0.05 / 0.6`; loose `0.05 / 0.2 / 0.1 / 0.4`; strict `0.01 / 0.05 / 0.02 / 0.8`. Existing `gate-form-*` selectors and payload fields are unchanged; `gate-form-mode` marks the mode-card group.

### 5. Query set actions and contextual sampling (UX-EV-05)

- `EvalQuerySetsPage` header actions become tab-aware: on `sets` show sampling primary (`open-sampling-wizard`), telemetry (`open-telemetry-query-set`) and manual (`open-manual-create`); on `library` show a single primary import button (`open-library-import`). The library toolbar import button is removed and the old duplicate sampling button is replaced by a secondary `sample-filtered-library` contextual action with title hint.
- `QuerySetSamplingWizard` accepts an optional `initialFilters` prop (`q`, `category`, `query_type`, `min_pv`, `max_pv`), applied after reset on open. Header sampling passes no filters so unfiltered behavior and `spec.filters === undefined` remain unchanged.

### 6. Standard question management and calibration tabs (UX-EV-06, UX-EV-07)

- **Backend** `packages/eval/src/standard-bank.ts`:
  - `listStandardBankCandidates`: resolves each round item's winning judgment (`arbitration > human > reused > llm`, latest wins) into candidate sources `arbitration`, `human_consistent`, `llm_high` (confidence >= 0.8) or `llm_low`; exposes counts by source/grade/tags, `already_standard` and filters by source, grade, `has_symptom_tags`, keyword.
  - `promoteStandardBankCandidates`: upserts standard gold labels from `item_row_id` list with optional edited grade/reason/symptom tags, validating project ownership and grade range.
  - `bulkPromoteGoldLabels`: promotes existing active labels by id to `is_standard = true`.
  - `lookupProductMetadata`: looks up product title/category/image/price/attrs/query from latest round snapshot, then gold labels; route falls back to project connector `fetchByIds` when configured.
  - Routes: `GET /projects/:id/standard-bank/candidates`, `POST /projects/:id/standard-bank/promote`, `POST /projects/:id/gold-labels/bulk-promote`, `GET /projects/:id/products/lookup`.
- **Frontend**: `EvalCalibrationPage` top-level `ElTabs` (`bank`, `calibration`). Bank tab has status strip, sub-tabs standard/reuse; reuse pool shows description, search/grade/tag filters, select-all/clear, checkbox column and batch promote (plus row promote). Calibration tab hosts existing provider/threshold/run controls, result KPIs, confusion matrix, mismatch table, lock actions/status and history. Add-standard dialog tabs are ordered round (default), upload, manual. Round tab loads candidates via new API with source/grade/tag filters, editable grade/reason cells and multi-select batch submit. Manual tab has lookup button + blur-triggered lookup filling title/category/price. Existing `gold-label-*` selectors and upload JSON/CSV parsing remain compatible.

### 7. Settings sub-tabs (UX-EV-08)

- `EvalSettingsPage` wraps content in `ElTabs` (`scoring`, `prompt`, `quality`, `reuse`) with descriptions. `scoring` holds grading levels and symptom tags; `prompt` holds guidelines, prompt, calibration banner, prompt version and muted lock block (keeps `from=calibration&focus=prompt` deep-link selecting this tab and highlighting the section); `quality` holds QC fields, field hints and light/standard/strict presets; `reuse` holds fingerprint chips and qc ratio with explanations.
- QC presets: light (`require_exam=false`, `exam_size=5`, `exam_pass_score=0.6`, `kappa=0.5`, `golden_mix=0.05`, breaker `4/30/0.6/alert`), standard (`true/10/0.8/0.6/0.05/2/20/0.7/suspend`), strict (`true/20/0.85/0.75/0.1/1/10/0.8/suspend`). Active preset computed from form values.
- Save button lives in the page header with an unsaved indicator computed from a serialized form snapshot refreshed after load/save.

### 8. Localization and testing

- All new copy is added to `locales/ux/eval.zh-CN.ts` / `en-US.ts` (`ux.eval.*`) with identical keys/placeholders and no CJK in en-US. Existing locale files are untouched except the terminology test directory filter.
- Tests: web eval flows assert profile card, combined wizard payload, persistent gate guide/presets, tab-aware query sets + contextual filters, calibration tabs/candidate promotion/reuse bulk promote/lookup, settings tabs/presets/unsaved/deep-link, sidebar role split and route guard; backend package/API tests cover combined replay (including API integration), profile aggregation, candidate filtering/promotion/bulk promote/lookup and workbench `can_arbitrate`.
