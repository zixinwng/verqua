# Tasks

## 1. Shared, runtime and rules engine support for new boost/bury scopes

- [x] 1.1 Extend shared `MutableMatchFields` / `BoostPayload` / `BuryPayload` types with `shops`, `parent_category` and `sub_categories`; update runtime validation (`withMutableFields`, `categoryHierarchyFields`), `itemMatchesFields()` hierarchy matching (parent required + subcategory from attributes/path, no cross-parent leak) and keep legacy payloads working.
- [x] 1.2 Update authoring schemas (`parseBoost`/`parseBury` with `shops` scope, `parent_category`+`sub_categories` validation and scope constraints), compiler output (shop scope and hierarchy while preserving legacy flat compiled payload shape), conflict stacking targets (`shops`, `categories:parent/sub`) and `serp-diff` item matching/provenance (`payload` on `SerpRuleHit`).
- [x] 1.3 Add `payload` to sandbox `AppliedRuleInfo`, add `buildRuleScopeOptions()` helper and `GET /api/rules/scope-options` route; wire `getDemoCatalog()` provider in `apps/api/src/app.ts`; update AI rule suggestion prompt scope docs.
- [x] 1.4 Add backend tests: runtime validation/matching/cross-parent isolation (`packages/runtime/test/ux-rules-scopes.test.ts`), rules schema/compiler/conflicts/preview/scope-options (`packages/rules/test/ux-rules-scopes.test.ts`), app API scope options + shop/hierarchy preview (`apps/api/test/ux-rules-scopes.test.ts`).

## 2. Frontend business-intent IA and structured rule editor (UX-RU-01)

- [x] 2.1 Add business-intent group definitions/helpers in `utils/labels.ts` and tests.
- [x] 2.2 Add collapsible `FormSection` support (`collapsible`/`defaultOpen`) and collapsed styling in `ui-kit/primitives.css` while preserving non-collapsible consumers.
- [x] 2.3 Refactor `RulesRulesetDetailPage.vue` list filters to business-intent tabs with counts and row intent labels (keeping execution-hook badge/test selector); rebuild the add/edit dialog into three sections: trigger (match mode + pattern + word-pack multi-entry), action (intent buttons + `optgroup` type select + type-specific params), default-collapsed advanced settings (priority, cluster, group, conditions, dates, enabled, legacy fallback JSON, raw payload JSON debug).
- [x] 2.4 Add reactive natural-language preview sentence (`rule-form-preview`) and multi-trigger word-pack creation (`splitTriggerTerms`, chips, one rule per trigger on submit); preserve all legacy `rule-form-*` / `rule-payload-*` / condition / pin selectors and serialization behavior.

## 3. Shop and hierarchical category scope controls (UX-RU-02)

- [x] 3.1 Add new UX API module `apps/web/src/api/ux/rules.ts` (`getScopeOptions` via shared `apiRequest`) and additive `payload` fields on web `AppliedRuleInfo` / `SerpRuleHit`.
- [x] 3.2 Extend `utils/ruleForm.ts` with `splitTriggerTerms`, `deserializeCategoryScope`, `deserializeShopScope`, `serializeCategoryScope` and tests; extend `utils/ruleFormat.ts` for readable shop (with optional name resolver) and hierarchy summaries while preserving legacy output.
- [x] 3.3 Update the rule dialog scope controls: include `shops` for boost/bury; searchable multi-select by shop name/ID with manual ID fallback when no catalog is loaded; cascading parent L1 + multi-subcategory picker for boost/bury categories with collapsed legacy flat category input; serialize shops/hierarchy/legacy flat payloads and hydrate all of them for editing.
- [x] 3.4 Update `SerpDiffPanel.vue` rule hit labels and `RulesSandboxPage.vue` applied rule summaries to render payload-backed readable labels for new scopes; verify sandbox preview diff displays new scope labels and score changes.

## 4. Localization, documentation and verification

- [x] 4.1 Add all new copy exclusively under `apps/web/src/locales/ux/rules.zh-CN.ts` and `rules.en-US.ts` with mirrored keys/placeholders (no CJK in en-US); do not modify main locale catalogs; update terminology test for the `locales/ux` directory mirror check.
- [x] 4.2 Add web tests: utility helpers (`ruleForm.test.ts`, `labels.test.ts`, `ruleFormat.test.ts`), `SerpDiffPanel` payload labels (`serp-diff-panel.test.ts`), full dialog/list/sandbox flows (`rules-ux-ia.test.ts`), update test helpers default mock for `/api/rules/scope-options`; keep existing rules form/flow/sandbox/release tests passing.
- [x] 4.3 Run `pnpm --filter @verqua/web test`, `pnpm --filter @verqua/web typecheck`, `pnpm --filter @verqua/web build`, backend package tests for shared/runtime/rules/adapters/gateway/api, and `openspec validate ux-walkthrough-rules --strict`; no DB schema change so `pnpm build:pg` is not required.

## Workflow follow-up

- Archive `ux-walkthrough-rules` after review and merge, syncing the deltas into `openspec/specs/`; do not archive directly from the apply step.
