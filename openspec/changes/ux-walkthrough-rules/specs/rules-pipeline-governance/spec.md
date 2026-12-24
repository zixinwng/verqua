# Spec Delta

## ADDED Requirements

### Requirement: Scoped Boost/Bury for Shops and Hierarchical Categories
The rules authoring schema, compiler and runtime SHALL support `shops` as a `boost`/`bury` scope and a hierarchical category scope via `parent_category` plus `sub_categories`. Hierarchical rules MUST match only items whose parent matches and whose subcategory is selected, never same-named subcategories under other parents. Legacy flat `categories` payloads MUST keep existing matching and compiled shape.

#### Scenario: Shop boost and bury adjust only matching shop items
- **WHEN** a ruleset contains a `boost` rule with `scope: "shops"`, `values: ["shop_vip"]`, `mode: "multiply"`, `weight: 1.5` and a `bury` rule targeting another shop, and a query returns items from both shops plus other shops
- **THEN** only items whose `shop_id` is `shop_vip` have their score multiplied by 1.5, only the buried shop's items have their score multiplied by the configured bury multiplier (or are demoted to the bottom), and the applied rule IDs include both shop rules

#### Scenario: Hierarchical category matches parent and selected subcategories only
- **WHEN** a `boost` rule uses `scope: "categories"`, `parent_category: "配件"`, `sub_categories: ["保护膜"]` and the result set contains a `配件` item with `子类=保护膜`, a `数码` item with `子类=保护膜`, a `配件` item with `子类=支架`, and a `配件/保护膜` path item
- **THEN** only the `配件` + `保护膜` item and the `配件/保护膜` path item are weighted by the rule, while the `数码` same-named subcategory and the `配件` + `支架` item keep their original scores

#### Scenario: Invalid hierarchy is rejected
- **WHEN** a rule request supplies `parent_category` without `sub_categories`, or supplies hierarchy fields with a non-`categories` scope
- **THEN** authoring validation rejects the request with a 422 validation error describing the invalid field

#### Scenario: Legacy flat category payloads stay compatible
- **WHEN** a `boost` rule uses the legacy flat payload `{ scope: "categories", values: ["手机"], mode: "multiply", weight: 2 }`
- **THEN** compilation produces the existing flat `categories: ["手机"]` payload without hierarchy/shop keys and runtime matching continues to match by `item.category`

### Requirement: Rule Scope Option Catalog Endpoint
`GET /api/rules/scope-options` SHALL return authenticated rules-module consumers a deterministic `{ shops: [{ id, name, type? }], categories: [{ name, sub_categories }] }` option catalog for rule scope pickers. The API host SHALL derive options from catalog product metadata (`shop_id`, `shop_name`, `shop_type`, subcategory attributes) when available and return empty arrays when no provider is configured.

#### Scenario: Scope options include shop names and category tree
- **WHEN** a user requests `GET /api/rules/scope-options` with a valid session against the demo catalog
- **THEN** the response lists shops by id and readable name (for example `shop_official_delonghi` → `德龙官方旗舰店`) and categories with sorted `sub_categories` (for example `配件` → `["保护膜", "支架"]`)

#### Scenario: Missing provider degrades to empty arrays
- **WHEN** the rules routes are created without a scope option provider
- **THEN** `GET /api/rules/scope-options` returns `{ shops: [], categories: [] }` and the console still allows manual scope entry

### Requirement: Rule Stacking Conflict and Sandbox Diff Provenance for New Scopes
Conflict detection SHALL include `shops` and hierarchical `parent_category`/`sub_categories` targets when reporting `boost_bury_stacking` warnings. Sandbox single and batch preview responses SHALL expose compiled payloads on `applied_rules` and `serp_diff.matched_rules` so the console can render readable shop and hierarchy labels alongside score/rank deltas.

#### Scenario: Stacking warnings cover shop and hierarchy scopes
- **WHEN** boost and bury rules target the same shop ID or the same parent/subcategory pair
- **THEN** conflict detection emits `boost_bury_stacking` warnings whose details identify the `shops:<id>` or `categories:<parent>/<sub>` target and composite multiplier

#### Scenario: Sandbox preview surfaces payload-backed hits
- **WHEN** a sandbox preview runs with shop-scope or hierarchy-scope boost/bury rules
- **THEN** `applied_rules` entries include the compiled payload, `serp_diff.items[*].matched_rules` include matching payload hits, and matching items report the expected `after_score` and `score_delta` while non-matching parents/subcategories remain unchanged
