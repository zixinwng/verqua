# Design

## Context

- Rule authoring payloads are stored as JSON (`rule_items.payload_json`) and compiled by `packages/rules/src/rules/compiler.ts` into the frozen `CompiledRulesetEnvelope` validated by `packages/runtime/src/rules.ts`. Runtime `score_adjust` hooks call `itemMatchesFields()` for `boost`/`bury` against `item.category`, `brand`, `shop_id` and `attributes`.
- The demo catalog (`@verqua/demo-search` `demo-v2`) stores L1 category in `product.category` and subcategory labels in `attributes.子类` for most verticals; shop metadata is `shop_id` plus `attributes.shop_name` / `shop_type`.
- `RulesRulesetDetailPage.vue` had already been split into three `FormSection`s by the global UX foundation, but advanced fields were still expanded, the type selector was flat, and scopes were limited to `items|categories|brands|attr` for boost/bury. The sandbox `SerpDiffPanel` rendered rule hits as `type + match pattern` only because `matched_rules` lacked payload data.
- The web locale layout now supports per-domain `locales/ux/*.zh-CN.ts` / `*.en-US.ts` catalogs merged under `ux.<domain>` by the main catalogs. This change puts all new rules copy under `ux.rules.*` to minimize conflicts with parallel module branches.

## Goals / Non-Goals

**Goals:**
- Business-intent rule taxonomy used consistently in list filters, row badges, and the editor selector.
- Three-section editor (trigger / action / collapsed advanced) with live natural-language preview, word-pack multi-trigger creation, and full legacy selector/serialization compatibility.
- `boost`/`bury` support for `shops` and precise `parent_category` + `sub_categories`, backward compatible with legacy flat `categories`.
- Visible provenance in sandbox preview / SERP diff and readable rule formatting, including optional shop-name resolution.
- Deterministic, additive scope-option endpoint derived from the catalog; graceful manual fallback in the UI.

**Non-Goals:**
- No database schema or migration changes; no change to deterministic multi-ruleset merge ordering or approval/release policy.
- No change to legacy flat-category matching semantics or golden vectors.
- Do not edit `OverviewWorkbenchPage.vue` (shared formatting/helpers are updated for it instead).
- No changes to main locale catalogs (`zh-CN.ts` / `en-US.ts`); all new keys live in `locales/ux/rules.*`.

## Decisions

### 1. Payload shape and matching semantics

- **Shops**: authoring payload uses the existing scope/values convention: `{ scope: "shops", values: ["shop_id"], mode, weight }`. Compiler emits `shops: unique(values)` alongside `item_ids/categories/brands/attr_match` only for shop-scoped rules (legacy compiled payload shape for flat categories stays byte-identical to keep compiler/golden expectations unchanged). Runtime `withMutableFields()` normalizes `shops` and `itemMatchesFields()` matches `item.shop_id`.
- **Hierarchical categories**: authoring payload uses `{ scope: "categories", parent_category: "配件", sub_categories: ["保护膜"], mode, weight }` (no `values` required when hierarchy is present). Compiler emits `{ parent_category, sub_categories }` with empty flat `categories`, and omits `shops` when unused. Schema requires both fields together and only allows them with `scope: "categories"`.
- **Item subcategory resolution**: runtime helper splits `item.category` on `/`, `>`, `›` into parent + path subcategories, and collects attribute values from `子类`, `sub_category`, `subcategory`, `subCategory`, `category_l2`, `category_l3`, `二级类目`, `三级类目`. A hierarchical rule matches only when the item's parent equals `parent_category` and its subcategory set intersects `sub_categories` — same-named subcategories under another parent never match. Legacy flat `categories` still exact-match `item.category`, so existing payloads and golden vectors are untouched.
- **Conflicts**: `adjustmentTargets()` adds `shops:<id>` and `categories:<parent>/<sub>` targets so `boost_bury_stacking` warnings cover the new dimensions.
- **Diff/provenance**: `SerpRuleHit` and `AppliedRuleInfo` gain optional `payload`; `buildSerpDiff` copies the compiled payload into each hit, and `previewRuleset` copies it into `applied_rules`. Sandbox batch responses reuse `preview.applied_rules` unchanged. Frontend `formatRulePayload` formats shops with optional `resolveShopName`, hierarchy with `parent › subs`, and falls back to legacy formatting for old payloads. `SerpDiffPanel` renders `formatRulePayload` when a hit carries payload, otherwise keeps the legacy `类型 · pattern` label.

### 2. Scope option catalog endpoint

- New pure helper `buildRuleScopeOptions(products)` in `@verqua/rules` derives deterministic sorted `shops: [{id,name,type?}]` and `categories: [{name, sub_categories[]}]` from catalog product metadata (`shop_name`, `shop_type`, `子类` keys).
- `GET /api/rules/scope-options` is registered on the rules routes (same auth/module middleware as other rules endpoints) and calls an injected provider; `apps/api` wires `() => buildRuleScopeOptions(getDemoCatalog())`. When no provider is configured the route returns empty arrays.
- Frontend calls the endpoint via the new `apps/web/src/api/ux/rules.ts` (`rulesUxApi.getScopeOptions`) using the shared `apiRequest`; fetch failure or empty arrays falls back to manual comma-separated ID entry for shops and free-form create for categories.

### 3. Business-intent taxonomy and editor UX

- `utils/labels.ts` defines `RULE_INTENT_GROUPS`, `RULE_TYPES_BY_INTENT_GROUP`, `RULE_TYPE_INTENT_GROUP` and helpers used by the detail page:
  - `semantic_recall`: `synonym`, `rewrite`
  - `traffic_control`: `boost`, `bury`
  - `position_fallback`: `pin`, `fallback`
  - `block_filter`: `block`, `filter`
- Ruleset detail list tabs become intent tabs with counts and rows show the intent label under the type cell; the execution-hook badge (`rule-hook-<id>`) is preserved. The add dialog shows four intent buttons and an `optgroup`-grouped `rule-form-type` select (all eight options always present so existing tests/flows that set any type still work); clicking an intent selects that group's default type and applies scope/weight defaults.
- Three `FormSection`s: trigger (match mode, pattern, word-pack input + removable chips; adding terms creates one rule per trigger term on submit for new rules), action (intent + type + type-specific params), advanced (`collapsible` + default closed). `FormSection.vue` gains optional `collapsible`/`defaultOpen` props rendering a native `<details>` root with the same body/head markup and `sl-form-section--collapsible` styling; existing non-collapsible callers are unchanged.
- Live preview is a computed sentence built from the current form state with all fragments in `ux.rules.preview.*`. It uses the resolved shop names and hierarchy labels, and shows a localized incomplete hint when required action params are missing.
- Word-pack multi-trigger: `splitTriggerTerms()` splits on comma / newline / semicolon / `、` and dedupes. For new rules, submit validates action/conditions/time once then posts one rule per effective pattern; editing continues to update a single rule pattern.
- Scope UI: `shops` appears for boost/bury (and existing block/filter) scope selects. With catalog shops, an `ElSelect` (multiple, filterable, allow-create) renders names/ids and serializes `shopValues`; without catalog shops a manual `rule-payload-values` input serializes comma-separated IDs. For boost/bury `categories`, an `ElSelect` parent picker + multi `ElSelect` subcategory picker (allow-create, disabled until parent chosen) populates `parentCategory`/`subCategories`; the legacy flat `rule-payload-values` input moves into a default-collapsed `<details data-test="rule-payload-category-flat">`, preserving existing tests and legacy payloads.
- Legacy compatibility: `rule-form-*`, `rule-payload-*`, condition/pin selectors, and the collapsed `rule-advanced-fallback` JSON/pins fallback are preserved. All scope/trigger helpers live in `utils/ruleForm.ts` with unit tests.

### 4. Localization and tests

- All new strings live only in `apps/web/src/locales/ux/rules.zh-CN.ts` and `rules.en-US.ts` with identical keys/placeholders; `i18n.test.ts` checks parity and CJK absence.
- `terminology.test.ts` is updated to accept the scaffolded `locales/ux` directory while asserting each `.zh-CN.ts` has a mirrored `.en-US.ts`.
- Tests cover runtime validation/matching/cross-parent isolation, compiler/conflict/preview/SERP provenance, app API scope-options + preview, web intent tabs, collapsed advanced section, word-pack multi-create, shop hierarchy selection/manual fallback, legacy flat serialization, edit hydration, sandbox label rendering, and utility/formatting helpers. Golden vectors are not regenerated.

## Risks / Trade-offs

- **Multi-trigger submit** posts sequentially; if a later request fails, earlier rules remain created. Acceptable for this UX polish; error is surfaced and list reloads on retry. Editing stays single-pattern.
- **Subcategory metadata source** assumes item attributes or category path conventions; connectors without either will not match hierarchy subcategories until they expose one of the recognized keys. Parent-only/hierarchy validation remains deterministic.
- **Scope catalog** currently returns the demo catalog regardless of project connector; real connectors can supply product metadata through the injected `scopeOptions` provider later. Frontend gracefully falls back to manual IDs.
- **No schema change** means stored payloads remain schemaless JSON; validation happens at authoring/compile/runtime boundaries (same as existing rules).
