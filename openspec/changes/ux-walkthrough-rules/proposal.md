# Proposal: Rules Information Architecture and Traffic Distribution Scopes (`ux-walkthrough-rules`)

## Why

The walkthrough in `docs/ux-walkthrough-issues-and-requirements.md` (Chapter 6, UX-RU-01 and UX-RU-02) found two gaps in the intervention console:

1. Operators face engine-centric rule grouping (`pre_recall` / `post_recall` / `score_adjust` / `finalize`) and a flat rule form that exposes 15+ fields at once, making it hard to map a business intent to the right rule and easy to misconfigure an action.
2. Traffic distribution (`boost` / `bury`) cannot target specific shops or a precise parent-category → subcategory slice. The `shops` scope only existed for `block` / `filter`, and categories were flat comma-separated text with no hierarchy, so selecting a subcategory could hit same-named subcategories under unrelated parents.

## What Changes

- **Business-intent rule taxonomy (UX-RU-01)**: group the eight rule types into four business intents — 词义与召回 (`synonym`, `rewrite`), 流量扶持与打压 (`boost`, `bury`), 位置强控与兜底 (`pin`, `fallback`), 屏蔽与过滤 (`block`, `filter`) — used by the ruleset detail list filter tabs, rule row intent labels, and the business-intent selector in the add/edit dialog (`optgroup` rule type select).
- **Three-section structured rule editor with live preview (UX-RU-01)**: rebuild the add/edit dialog into ① trigger (match mode + trigger terms + word-pack multi-entry creating one rule per trigger term), ② action (business intent + rule type + only required action params), ③ default-collapsed advanced settings (priority, rule group, conditions, active window, linked cluster, raw JSON debug + existing legacy fallback). Add a reactive natural-language preview sentence (e.g. `当用户搜索包含「咖啡机」时，商家「德龙官方旗舰店」排序加权 ×1.5`). Preserve existing `data-test` selectors and serialization compatibility.
- **Shop scope for boost/bury (UX-RU-02)**: add `shops` as a `boost`/`bury` scope end-to-end — shared types, authoring validation, compiler, runtime matcher, conflict detection, sandbox applied-rule provenance, SERP diff matching, scope-option lookup endpoint (`GET /api/rules/scope-options`) and a searchable multi-select (fallback manual ID entry when no catalog is available).
- **Hierarchical category scope (UX-RU-02)**: add `parent_category` + `sub_categories` to authoring/compiled `boost`/`bury` payloads and runtime matching that requires the item's parent category to match and its subcategory (attribute such as `子类`, or a path segment in `category`) to be one of the selected subcategories. Frontend replaces the flat category input with a cascading L1 → multi-subcategory selector while keeping the legacy flat `categories` array and flat input in a collapsed compatibility disclosure.
- **Downstream visibility**: format new scopes readably in `formatRulePayload` / `SerpDiffPanel` / sandbox diff rule labels; payload provenance is attached to `applied_rules` and `serp_diff.matched_rules`; localized copy lives only in `apps/web/src/locales/ux/rules.{zh-CN,en-US}.ts` under `ux.rules.*`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `rules-pipeline-governance`: scoped `boost`/`bury` matching dimensions for shops and hierarchical categories, scope option catalog endpoint, validation/conflict/diff provenance semantics, backward compatibility for legacy flat category payloads.
- `web-console/rules-ia`: business-intent rule grouping and filters, three-section rule editor with live preview and collapsed advanced settings, shop and hierarchical category scope controls, readable rule/sandbox labels, and per-domain localization.

## Impact

- **Shared/runtime/rules**: `packages/shared/src/types.ts`; `packages/runtime/src/rules.ts`; `packages/rules/src/rules/{schemas,compiler,conflicts}.ts`, `serp-diff.ts`, `sandbox.ts`, `scope-options.ts` (new), `routes.ts`, `index.ts`, `ai/suggest.ts`; `apps/api/src/app.ts` scope options wiring.
- **Web console**: `apps/web/src/pages/rules/RulesRulesetDetailPage.vue`, `RulesSandboxPage.vue`, `components/rules/SerpDiffPanel.vue`, `utils/{ruleForm,ruleFormat,labels}.ts`, `api/ux/rules.ts` (new), `api/types.ts` additive payload fields, `ui-kit/FormSection.vue` + `primitives.css` collapsible variant, `locales/ux/rules.{zh-CN,en-US}.ts`.
- **Tests**: new runtime/rules/api scope tests, updated `apps/web` rule form/format/labels/SerpDiffPanel tests, new `rules-ux-ia.test.ts`; existing sandbox/release/flow tests kept passing; terminology test updated for mirrored `ux` locale catalogs.
- **No database schema change**: rule payloads remain JSON in `rule_items.payload_json` / release snapshots; no migration or `build:pg` change is required. Golden vectors remain unchanged because legacy payload behavior is preserved.
