# Spec Delta

## ADDED Requirements

### Requirement: Business-Intent Rule Taxonomy and List Filters
The ruleset detail console SHALL group the eight rule types into four business intents — 词义与召回 (`synonym`, `rewrite`), 流量扶持与打压 (`boost`, `bury`), 位置强控与兜底 (`pin`, `fallback`), 屏蔽与过滤 (`block`, `filter`) — and SHALL use these groups in both the ruleset detail list filter tabs and the add/edit rule type selector. Rule rows MUST display an intent label while preserving the execution-hook badge and existing edit/toggle/delete selectors.

#### Scenario: Filter rules by business intent
- **WHEN** an operator opens a ruleset detail page containing synonym, boost and block rules and selects the traffic-control intent tab
- **THEN** the table shows only boost/bury rules, the block and synonym rows are hidden, and each visible row exposes its business-intent label

#### Scenario: New rule defaults follow the active intent filter
- **WHEN** an operator selects the block-filter intent tab and clicks add rule
- **THEN** the rule type selector defaults to `block` and every rule type remains grouped under the four intent optgroups

### Requirement: Three-Section Structured Rule Editor with Live Preview
The add/edit rule dialog SHALL present ① trigger (match mode, pattern and word-pack multi-entry creating one rule per term), ② action (business intent, rule type and only required params), and ③ default-collapsed advanced settings (priority, group, conditions, window, cluster, enabled, legacy fallback and raw JSON debug), with a reactive natural-language preview and preserved legacy selectors/serialization.

#### Scenario: Advanced settings are collapsed by default
- **WHEN** an operator opens the add-rule dialog
- **THEN** the advanced section renders as a closed disclosure while priority, conditions, dates, cluster selector and raw JSON remain in the DOM and editable after expanding, and the dialog contains no nested `.sl-card`

#### Scenario: Word-pack input creates one rule per trigger term
- **WHEN** an operator fills pattern `咖啡机`, adds a word pack containing `咖啡壶` and `咖啡豆`, fills the synonym action and submits
- **THEN** the console posts three rules with the same action payload and match patterns `咖啡机`, `咖啡壶` and `咖啡豆`, and the preview lists all three trigger terms

#### Scenario: Live preview updates from form inputs
- **WHEN** an operator changes the trigger pattern, action type, scope, target values, weight or shop selection
- **THEN** the preview sentence updates reactively (for example `当用户搜索包含「咖啡机」时，对商家「德龙官方旗舰店」排序加权 ×1.5`) without submitting the form

#### Scenario: Legacy selectors and fallback serialization remain compatible
- **WHEN** an existing flow edits conditions through the advanced structured rows or legacy `rule-form-conditions` JSON, or edits pins through `rule-payload-pins`, and submits
- **THEN** the submitted payload/conditions match the existing API contract and reopening the rule restores the same values

### Requirement: Shop and Hierarchical Category Scope Controls
The rule editor SHALL offer `shops` as a boost/bury scope and use a cascading parent + multi-subcategory picker for boost/bury categories. With catalog options shops MUST be searchable by name/ID; without a catalog manual comma-separated IDs MUST work. Hierarchy serializes `parent_category` and `sub_categories`, while the collapsed legacy flat input keeps `values` when no hierarchy is chosen.

#### Scenario: Shop boost is selected from the catalog and submitted
- **WHEN** scope options include `德龙官方旗舰店 (shop_vip)` and an operator configures a boost with scope `shops`, selects that shop, sets weight `1.5` and submits
- **THEN** the preview uses the shop name and the request payload is `{ scope: "shops", values: ["shop_vip"], mode: "multiply", weight: 1.5 }`

#### Scenario: Manual shop ID fallback works without a catalog
- **WHEN** `/api/rules/scope-options` returns no shops and an operator selects scope `shops`
- **THEN** the editor shows a manual comma-separated shop ID input and serializes the entered IDs into `payload.values`

#### Scenario: Hierarchical category selection and validation
- **WHEN** an operator selects parent category `配件` and subcategories `保护膜` and `支架`, sets weight `2` and submits, and later attempts to submit a boost with parent `家电` but no subcategories
- **THEN** the first submission posts `{ scope: "categories", parent_category: "配件", sub_categories: ["保护膜", "支架"], mode: "multiply", weight: 2 }` without a flat `values` array, and the incomplete hierarchy is rejected with a localized error and no request

#### Scenario: Legacy flat category values still submit
- **WHEN** an operator leaves the hierarchy empty and uses the collapsed flat category input with `家电`
- **THEN** the submitted payload keeps the legacy `{ scope: "categories", values: ["家电"], ... }` shape without `parent_category` or `sub_categories`

#### Scenario: Editing hydrates shop and hierarchy rules
- **WHEN** an operator edits a rule whose stored payload uses shop scope or `parent_category`/`sub_categories`
- **THEN** the preview and selectors reflect the stored shop/name/subcategories and saving preserves the corresponding payload fields

### Requirement: Readable Rule Labels and Sandbox Provenance for New Scopes
Rule payload formatting and the sandbox `SerpDiffPanel` SHALL render shop and hierarchical category rules readably (including optional shop-name resolution and parent/subcategory labels), falling back to legacy formatting for payloads without the new fields. Sandbox preview views MUST display applied rule payload summaries and matched-rule labels with score/rank changes for new scopes.

#### Scenario: SerpDiffPanel renders shop and hierarchy rule labels
- **WHEN** a diff item's matched rule contains payload `{ scope: "shops", values: ["shop_vip"], mode: "multiply", weight: 1.5 }` or `{ scope: "categories", parent_category: "配件", sub_categories: ["保护膜", "支架"], mode: "multiply", multiplier: 0.5 }`
- **THEN** the panel shows readable labels `商家「shop_vip」×1.5` and `类目「配件」下 保护膜、支架 ×0.5` instead of only the rule type and pattern

#### Scenario: Sandbox preview surfaces new scope hits and deltas
- **WHEN** a sandbox single-query preview runs with `serp_diff.matched_rules` carrying shop-scope payload
- **THEN** the result panel renders the rule label, item title and rank movement (`↑1`) alongside the score delta, and legacy payloads without payload data keep the existing `类型 · pattern` label

### Requirement: Rules UX Localization in Per-Domain Catalogs
All new rules console copy SHALL live exclusively under `apps/web/src/locales/ux/rules.zh-CN.ts` and `apps/web/src/locales/ux/rules.en-US.ts` (accessed as `ux.rules.*`) with identical key sets and interpolation placeholders and no CJK characters in the en-US catalog. Main locale catalogs SHALL NOT be modified for these keys, and mirrored ux catalogs MUST exist for every domain file.

#### Scenario: New copy resolves in both locales
- **WHEN** the ruleset detail, rule editor, preview, payload summaries and sandbox render in zh-CN or en-US
- **THEN** every new string resolves through `ux.rules.*` with matching placeholders and no raw key or Chinese character in en-US

#### Scenario: Terminology guard accepts mirrored ux catalogs
- **WHEN** the terminology source guard scans the locales directory
- **THEN** it accepts `en-US.ts`, `ux` and `zh-CN.ts`, verifies every `*.zh-CN.ts` file under `locales/ux` has a matching `*.en-US.ts` file, and still rejects Chinese copy in page sources
