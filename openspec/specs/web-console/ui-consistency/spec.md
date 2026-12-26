# web-console/ui-consistency Specification

## Purpose

统一 Verqua Web 控制台的基础交互控件栈、尺寸高度档位、多列表单对齐、列表筛选栏层级与组件库国际化占位符，消除原生控件、自研包装组件与 Element Plus 混用造成的视觉与交互割裂。

## Requirements

### Requirement: Unified Element Plus form control stack
The console MUST render dropdowns with `ElSelect` + `ElOption`, text inputs with `ElInput`/`ElInputNumber`, buttons with `ElButton` (route links via `RouterLink` or `ElButton` navigation), and segmented switches with `ElRadioGroup` + `ElRadioButton`. Native `<select>` elements, `AppInput`, `AppButton` and `.sl-segmented` markup MUST NOT appear in console Vue components, and retired `.sl-select` and `.sl-segmented*` rules MUST be removed from shared primitives CSS.

#### Scenario: No native select or retired wrappers in Vue sources
- **WHEN** scanning `apps/web/src` `.vue` files for `<select`, `AppInput`, `AppButton`, `sl-segmented`, or `sl-grid--2`/`sl-grid--3`
- **THEN** zero matches are returned and `AppInput.vue`/`AppButton.vue` no longer exist

#### Scenario: Dropdown popovers share one themed surface
- **WHEN** any dropdown in rules sandbox, ruleset detail, experiment detail or top project switcher is opened in light or dark theme
- **THEN** it renders an Element Plus select popper styled by `el-overrides.css` rather than a native browser menu

### Requirement: Control size tiers with matching heights
`el-overrides.css` MUST apply size-specific heights instead of forcing `min-height: var(--control-md)` on all input/select wrappers. Default controls (`ElInput`, `ElSelect`, `ElButton` without `size="small"`) MUST render at `36px` height, and small controls (`size="small"` input/select/button and small `ElRadioGroup` with `ElRadioButton`) rendered together in filter bars MUST render at `28px` outer height.

#### Scenario: Small filter controls align pixel-perfectly
- **WHEN** a filter bar renders `<ElRadioGroup size="small">`, `<ElSelect size="small">`, `<ElInput size="small">` and `<ElButton size="small">` side by side
- **THEN** every control's outer wrapper height is 28px with 0px deviation

#### Scenario: Default form controls align at 36px
- **WHEN** a form row renders default-size `ElInput`, `ElSelect` and `ElButton`
- **THEN** each control's outer height is 36px

### Requirement: Top-aligned form grids and canonical grid modifiers
Multi-column `.sl-form-grid` layouts MUST use `align-items: start` so labels and control tops stay level regardless of `.sl-field__hint` content; `.sl-field__label` MUST have `line-height: 1.4`. An action-only column class `.sl-form-grid__action` MUST keep trailing inline buttons bottom-aligned when needed. Local `.sl-grid--2` / `.sl-grid--3` redefinitions MUST be replaced by shared grid modifiers.

#### Scenario: Hint under one field does not shift siblings
- **WHEN** a three-column form grid has a hint under `阶段 ID` next to `Provider 名称` and `失败策略` on `RulesPipelineDetailPage`
- **THEN** all three labels and input tops align on the same horizontal line and the hint flows below the first input

### Requirement: Element Plus locale sync and semantic select placeholders
`App.vue` MUST wrap `<router-view />` in `<ElConfigProvider>` bound reactively to the active vue-i18n locale (`zh-CN` → Element Plus Chinese locale, `en-US` → English locale). Every `ElSelect` MUST declare an i18n `placeholder` with clear business meaning. Switching language MUST update Element Plus built-in texts (select, empty, pagination, date picker) without page reload.

#### Scenario: Chinese mode never leaks English Select or No Data
- **WHEN** locale is `zh-CN` and a select, empty state, pagination or date picker is rendered
- **THEN** Element Plus built-in labels render in Chinese and selects show their semantic Chinese placeholder when empty

#### Scenario: Language toggle updates Element Plus chrome immediately
- **WHEN** user toggles language between `zh-CN` and `en-US`
- **THEN** `ElConfigProvider` locale and all Element Plus empty/pagination/select texts switch immediately to match

### Requirement: FilterBar three-slot toolbar container
The shared `FilterBar` component MUST be the list filter container exposing `#primary` (at most one main-dimension `ElRadioGroup size="small"`), default slot (compact secondary filters), and `#actions` (auxiliary actions plus reset button with `data-test="filter-reset"` when `appliedCount > 0`) in a lightweight toolbar without an outer `.sl-card` frame.

#### Scenario: EvalRoundsPage has one segmented control and distinct target label
- **WHEN** opening the eval rounds list in Chinese
- **THEN** only one `ElRadioGroup` segmented control renders, `targetFilter` is an `ElSelect` with `eval.roundsExt.targetAll` (`全部评测对象` / `All Targets`), and no duplicate `全部轮次` label appears

#### Scenario: Target list pages adopt FilterBar with single segmented row
- **WHEN** any of the 14 target list pages renders its filter bar
- **THEN** it renders inside `FilterBar` and shows at most one flat segmented control in a filter row

#### Scenario: FilterBar shows reset action only when filters applied
- **WHEN** `appliedCount` is 0 versus greater than 0
- **THEN** the reset button is hidden at 0, shown with `data-test="filter-reset"` when positive, and emits `reset` on click

#### Scenario: TimeRangeFilter keeps behavior with radio group buttons
- **WHEN** `TimeRangeFilter` renders presets as `ElRadioGroup`/`ElRadioButton`
- **THEN** `data-test="time-range-option-<days>"`, radio role/checked state and single `update:modelValue`/`change` emission on non-active option click (and no emission on active click) are preserved

### Requirement: Semantic static layout utilities replace inline style sprawl
`primitives.css` MUST provide semantic width (`sl-w-xs`/`sl-w-sm`/`sl-w-md`), spacing and inline flex utility classes. The Top 10 inline-style hotspot files MUST reduce static layout `style="..."` attributes by at least 70% by moving them to classes while preserving dynamic `:style` bindings for data-driven values.

#### Scenario: Hotspot static styles are replaced by utility classes
- **WHEN** counting literal static `style="..."` attributes in the Top 10 hotspot `.vue` files after migration
- **THEN** total static count drops by at least 70% compared with baseline and dynamic `:style` bindings remain functional
