# Design

## Context

当前 `apps/web/src` 同时存在三套控件：原生 `<select class="sl-select">`（21 文件 108 处）、`<input class="sl-input">`（业务 66 处 + `PercentRangeControl` 2 处）、`AppInput`/`AppButton`（16/57 处）、`.sl-button` 原生按钮，以及已桥接 Vercel token 的 `ElInput`/`ElSelect`/`ElButton`（74 文件使用）。

关键代码现状（已在 `main@45702b0` 核实）：
- `el-overrides.css` 第 251–258 行 `.el-input__wrapper, .el-select__wrapper { min-height: var(--control-md); }` 覆盖了 Element Plus `size="small"` 的高度；`.el-button` 高度由显式 `height` 控制（36px / small 28px）。
- `.el-radio-group:has(.el-radio-button)` 当前 `padding: 3px` + 内项 `height: 28px` + `border: 1px` = 38px 外高，`size="small"` 无区分。
- `App.vue` 仅含 `<router-view />`；`main.ts` `app.use(ElementPlus)` 未传 locale；vue-i18n 在 `i18n.global.locale`（`"zh-CN" | "en-US"`）。
- `FilterBar.vue` 目前只有默认槽、`#actions` 和硬编码中文 `COMMON_UI_COPY.reset`（不随语言切换响应），0 个业务页面引用；其样式在 `shell.css` / `primitives.css` 中（需核实 `.sl-filter-bar` 位置）。
- `TimeRangeFilter.vue` 现有测试（`global-ux-standards.test.ts`、`overview-command-center.test.ts`、`cases-*.test.ts`）依赖 `[data-test="time-range-option-N"]` 的 `aria-checked` 属性、`role="radio"` 数量、`trigger("click")` 触发 emit、点击当前激活项不 emit。
- 约 20 个测试文件通过本地 `field()`/`setField()` 或直接 `wrapper.find('[data-test=...]').setValue()` 操作原生 `<select>` / `<input class="sl-input">`（断言 `element.value` 或 `setValue`）。Element Plus `ElSelect` 根节点是 `<div>`，内部 `<input class="el-select__input" readonly>` 的 value 是显示标签而非选项值，因此迁移后这些测试辅助必须同步适配（使用 ElSelect 的 `update:modelValue`/`change` emit 与 `modelValue` prop），不能保留原生 DOM `setValue` 假设。

## Goals / Non-Goals

**Goals:**
- 视觉与 DOM 层只保留 Element Plus 单一交互栈（经 `el-overrides.css` 桥接），保持全部业务逻辑、`data-test` 标识与路由行为不变。
- 全部静态门禁可机器校验（grep 计数、CSS 规则断言、组件挂载高度/结构断言、`typecheck`、`build`、`vitest`）。

**Non-Goals:**
- 不改后端 API、DTO 字段、Schema、审批或分流逻辑。
- 不统一重构表格内部业务排版或重写与 UI 一致性无关的页面布局；不做需求文档外的像素级重新设计。
- 不强制移除 `PercentRangeControl.vue` 内部紧凑数值微调输入框（需求文档明确允许保留，保留 `.sl-input` 局部样式或局部覆盖）；但业务页面与弹窗中的 `.sl-input` 全部迁移。
- 不在本次实施中执行 OpenSpec archive（留给用户审阅后归档）。

## Decisions

1. **`ElConfigProvider` 放在 `App.vue` 包裹 `<router-view />`**
   - `computed(() => locale.value === "en-US" ? en : zhCn)`，数据源 `useI18n().locale`。
   - `main.ts` 保留 `app.use(ElementPlus)` 注册全局组件，不全局固定 locale（避免与响应式 `ElConfigProvider` 冲突）。
   - 备选方案（在 `main.ts` 传静态 locale）被否决：语言切换不会响应。

2. **控件高度用尺寸修饰符覆写而非改 `--el-component-size` 单变量**
   - `.el-input__wrapper, .el-select__wrapper` 默认 `min-height: var(--control-md); height: var(--control-md);`（明确 36px）；追加 `.el-input--small .el-input__wrapper, .el-select--small .el-select__wrapper { min-height: var(--control-sm); height: var(--control-sm); }` 与 `--large` 对应 `var(--control-lg)`（注意放在默认规则之后保证级联优先级）。
   - `.el-select__wrapper` 默认还有上下 `padding`，显式 `height` + `min-height` 并校准 `padding` 保证内外一致 36/28px。
   - 分段器 `.el-radio-group:has(.el-radio-button)`：默认 `height: 36px; padding: 3px;`，内项 `.el-radio-button__inner` `height: 28px`；`&.el-radio-group--small`（EP 根类名为 `el-radio-group` + `size` class？需核实：EP RadioGroup 在根 `<div class="el-radio-group">` 是否加尺寸类。经核实 Element Plus `radio-group` 根节点不加 `el-radio-group--small`，尺寸类在 `el-radio-button` 上是 `el-radio-button--small`）。因此使用 `.el-radio-group:has(.el-radio-button--small)` 选择器：容器 `height: 28px; padding: 2px; box-sizing: border-box;`，`.el-radio-button--small .el-radio-button__inner` `height: 22px; padding: 0 10px; font-size: 12px;`。同时避免 `.el-radio-button__inner` 默认 `border: 1px solid transparent` + `box-sizing` 产生高度差，统一 `box-sizing: border-box`。
   - `ElButton` 已有 `height: 36px` / `--small 28px` / `--large 42px`，确认 `box-sizing: border-box`。

3. **原生 `<select>` → `<ElSelect>` 迁移规范**
   - `v-model="x"` 直接保留在 `<ElSelect>` 上（`ElSelect` 原生支持 `v-model`）。
   - 原来 `:value="expr" @change="($event) => ..."`：改为 `:model-value="expr" @update:model-value="..."`；若 handler 期望事件对象（`( $event.target as HTMLSelectElement ).value`），改为直接接收 `val` 并清理断言（注意部分代码 `@change="fn"` 期望 value 而非 Event，逐一核对函数签名）。
   - `<option value="...">label</option>` → `<ElOption value="..." label="..." />`；`:value="..."` + 插值 label → `:label="..." :value="..."`。若 `<option :value="x">{{ label }}</option>` 转换时用 `label` 属性（保持文本一致）。
   - 空字符串 `<option value="">全部</option>`：保留 `value=""`（Element Plus `ElOption` 支持空字符串 value，默认可清空显示 label；当 modelValue 为 `""` 且存在 `value=""` 的 option 时，`ElSelect` 显示该 option 的 label——但 `failurePolicy` 场景需求要求确保 `""` 正确显示默认策略标签，需实测确认 EP 对空字符串 value 的 selectedLabel 处理，必要时用非空 sentinel 或在 computed 中映射）。
   - 尺寸：筛选栏/工具条/表格行内一律 `size="small"`；弹窗正文表单用默认尺寸（或同一行统一档位）。
   - `data-test` 保留在 `<ElSelect>` 根属性上；宽度通过 class（如 `sl-w-sm`、`sl-w-md`）或保留原 scoped class 控制（`.sl-select` 宽度类替换为独立 class，避免依赖已删除的 `.sl-select`）。
   - 顶栏项目切换器 `<ElSelect size="small" class="sl-project-switcher" filterable data-test="project-switcher">`，保留 `sl-project-switcher` 宽度样式（改写为作用于 `.el-select` 宽度，不依赖 `.sl-select`）。

4. **测试适配策略（不削弱断言）**
   - 在 `apps/web/src/test/helpers.ts` 新增导出：
     - `setControlValue(wrapper: VueWrapper, testId: string, value: unknown)`：若 `[data-test]` 是原生 `input/select/textarea` 则 `.setValue`；若根节点含 `.el-select__wrapper` 或是 `.el-select`，通过 `findComponent(ElSelect)` 或遍历 `findAllComponents(ElSelect)` 匹配 `attributes('data-test') === testId`（也兼容 teleported 到 body 的 dialog：`document.body.querySelector` + `getComponent` 不易时，优先在 `wrapper.findAllComponents(ElSelect)` 与挂载树中匹配，因为 `ElDialog` 默认 appendTo body 但 Vue 组件树仍在 `wrapper` 内，`wrapper.findAllComponents(ElSelect)` 能找到 teleported dialog 内的组件！）→ 调用 `vm.$emit("update:modelValue", value)` 与 `vm.$emit("change", value)`（注意：仅对显式使用 `@change` 且监听组件 change 的组件触发 change；对 `v-model` 组件同时 emit `change` 无害，EP 自身选择时也是先 emit `update:modelValue` 再 emit `change`）。随后 `await nextTick()` + `await flushPromises()`。
     - `controlValue(wrapper, testId)`：原生元素返回 `.value`；`ElSelect` 返回 `vm.props("modelValue")`（若无 vm 则返回选中项文本）。
   - 各受影响测试文件中的 `field()`/`setField()`：让 `setField` 委托给 `setControlValue`，并将针对 select 的 `(field(...).element as HTMLSelectElement).value` 断言替换为 `controlValue(...)`（或在 `field()` 中不改返回类型，只把 select value 读取点改掉）。直接 `wrapper.find('[data-test="X"]').setValue(Y)` 且 `X` 属于迁移控件的调用点替换为 `setControlValue`。
   - `<ElInput>` 的 `data-test` 位于根 `<div>`，因此 `field()` 已能正确向下找到 `input` 做 `setValue`（`ElInput` 监听内部 input 的原生 `input` 事件，工作正常）；仅需处理少数直接 `wrapper.find('[data-test=X]').setValue()` 的调用点。
   - `<ElButton>` 根节点就是原生 `<button>`，因此 `trigger("click")` 和 `.attributes("disabled")` 与原来原生 `<button>` 完全一致（注意 `<ElButton disabled>` 在根 button 上有 `disabled` 属性，测试 `toHaveProperty("disabled", true)` / `.attributes("disabled")` 均兼容）。

5. **`AppButton` → `<ElButton>` 映射**
   - `variant="primary"` → `type="primary"`；`variant="secondary"`（默认）→ 默认（无 type 或 `type="default"`）；`variant="ghost"` → `text` 或 `link`（视觉接近 ghost，用 `text` 避免下划线）；`variant="danger"` → `type="danger"`。
   - `size="sm"` → `size="small"`；`size="md"` → 默认尺寸。
   - `testId="foo"` → `data-test="foo"`（部分调用方传 `data-test`，两种都要兼容处理）。
   - `loading` / `disabled` 直接透传；`type="submit"` 保留 `native-type="submit"`（ElButton 的 prop 是 `native-type`！原生 `type` 属性传给 ElButton 会变成按钮样式 type！务必注意：`AppButton` 的 `type` 是 HTML button type，映射为 `native-type`）。

6. **`AppInput` → `<ElInput>` 映射**
   - `AppInput` 渲染 `<label class="sl-field"><span class="sl-field__label">...</span><input class="sl-input" data-test=testId .../><span class="sl-field__hint">`。
   - 替换为外层 `<label class="sl-field">`（保留 label 与 hint 布局）内嵌 `<ElInput :model-value="..." @update:model-value="..." :type="..." :placeholder="..." :disabled="..." :autocomplete="..." data-test="..." />`。
   - 注意 `type="number"` 的 `AppInput`：原 `update:modelValue` emit 的是 string；保留 `@update:model-value` 回传 string，不改成 number 以免破坏 `v-model` 字符串类型假设。

7. **`FilterBar.vue` 升级与 `TimeRangeFilter` 迁移**
   - `FilterBar` props 增加 `showReset`? 不需要——保持 `appliedCount`、`resetLabel`（默认值改为通过 `useI18n()` 响应式取 `t("common.reset")` 或 `ui` 文案；检查 `zh-CN.ts` 是否已有 `common.reset`，若无则用现有双语 key 或 `resetLabel` 缺省回退 `COMMON_UI_COPY.reset`——为响应式双语，在 `FilterBar` 内用 `useI18n()` 优先 `te("common.reset")`）。增加 `#primary` 槽位，结构：
     ```html
     <div class="sl-filter-bar">
       <div v-if="$slots.primary" class="sl-filter-bar__primary"><slot name="primary" /></div>
       <div class="sl-filter-bar__fields"><slot /></div>
       <div v-if="$slots.actions || appliedCount > 0" class="sl-filter-bar__actions">
         <slot name="actions" />
         <ElButton v-if="appliedCount > 0" size="small" text data-test="filter-reset" @click="emit('reset')">{{ resolvedResetLabel }}</ElButton>
       </div>
     </div>
     ```
     注意：原有 `FilterBar` 测试若断言 `.sl-filter-bar__reset` class 存在（grep 确认 `ui-kit.test.ts` 是否有 FilterBar 测试），保留 class `sl-filter-bar__reset` 在 `ElButton` 上即可。
     `.sl-filter-bar` CSS：检查现有定义（`shell.css` 或 `primitives.css`），改为轻量 flex-wrap 工具条，无 `.sl-card` 阴影，保留 `.sl-filter-bar__fields` 内部 flex `gap: var(--space-2)`。
   - `TimeRangeFilter.vue` 用 `<ElRadioGroup :model-value="props.modelValue" size="small"?>`：
     - 注意 `size` prop：原来 `size?: "sm" | "md"`，映射 `sm` → `size="small"`、`md` → 默认（36px 总高）。
     - `<ElRadioButton v-for="preset in presets" :key="preset" :value="preset" :data-test="`time-range-option-${preset}`" :aria-checked="preset === modelValue ? 'true' : 'false'" role="radio" @click="onPresetClick(preset)">` —— 需实测点击行为与 `aria-checked` 落点！
     - 更稳妥且完全满足测试与无障碍的实现：保留 `<ElRadioGroup>` 语义容器与 `v-model`，在每个 `ElRadioButton` 上设置 `:label`? 不，`ElRadioButton` 用 `value`（EP 2.14 `label` 作为 value 已废弃，用 `value`）。
     - 测试要求：
       - `wrapper.find('[data-test="time-range-option-7"]').attributes("aria-checked")` → `data-test` 和 `aria-checked` 都会透传到 `ElRadioButton` 根 `<label>` 上 ✓
       - `expect(wrapper.findAll('[role="radio"]')).toHaveLength(3)` → 如果 `role="radio"` 也透传到根 `<label>` 上，就是恰好 3 个（内部原生 `<input type="radio">` 自带隐式 role 但 `findAll('[role="radio"]')` 只匹配显式 attribute selector！）✓ 完美。
       - `await wrapper.find('[data-test="time-range-option-7"]').trigger("click")` 点击激活项不 emit → `ElRadioGroup` 内部处理 change 时，如果 value 未变，EP `handleChange` 检查 `value === modelValue` 不会重复 emit？需实测；用 `@click` 拦截或 `@change` 处理：`ElRadioGroup @change="onChange"` 只在值变化时触发（原生 radio input change 在点击已选中 radio 时不会触发！因为 radio 已 checked，浏览器不会 fire change 事件；但 `<label>` click 会触发 input click，input 已 checked 则不 fire change）。所以在 jsdom 中点击 label 是否触发内层 input click？jsdom 的 label activation behavior 会在 click 事件冒泡阶段转发到 control（`label.control`）。`trigger("click")` 在 `<label>` 上派发 `bubbles: true` 的 MouseEvent，jsdom 实现 `HTMLLabelElement` activation behavior 会调用 `input.click()`（前提是事件未被 preventDefault，且 target 不是交互元素本身）。为稳妥，可在 `ElRadioButton` 内用一个 `<span data-test=...>`？不，那样测试 `attributes("aria-checked")` 在 span 上也可以，但 `trigger("click")` 在 span 上会冒泡到 label 再触发 label activation！span 在 label 内部 → click span 冒泡到 label → label activation 转发 click 到 input → input change → ElRadioGroup 更新 modelValue 并 emit。这样 `trigger("click")` 100% 可靠，不依赖 label 自身 activation！
     - 因此方案：`ElRadioGroup :model-value="props.modelValue" @update:model-value="onUpdate"` 内放 `<ElRadioButton v-for="preset in presets" :key="preset" :value="preset" :disabled="props.disabled"><span class="time-range-filter__option" :data-test="`time-range-option-${preset}`" role="radio" :aria-checked="preset === props.modelValue ? 'true' : 'false'">{{ props.formatPreset(preset) }}</span></ElRadioButton>`。
       - `[data-test]`、`aria-checked`、`role="radio"` 都在内部 `<span>` 上（`findAll('[role="radio"]')` 恰好 3 个，因为 ElRadioButton 内部 input 无显式 `role` attribute）。
       - 点击 span（无论激活与否）→ 冒泡触发 label/input click；若值改变，`onUpdate(val)` emit `update:modelValue` 与 `change`；若值未变（点击激活项），原生 radio 不触发 change / 或我们在 `onUpdate` 里 `if (props.disabled || val === props.modelValue) return;` 双保险拦截！
       - `data-test="time-range-filter"` 与 `data-test="time-range-window"` 及 `time-range-filter--sm` 类保持不变。
   - 同理，`ExperimentCreateDialog.vue` 中的 `.sl-segmented`（先查具体位置）迁移为标准 `<ElRadioGroup size="small"><ElRadioButton :value="...">...</ElRadioButton></ElRadioGroup>`。

8. **`.sl-grid--2` / `.sl-grid--3` 清理细节**
   - `RulesPipelineDetailPage.vue` 中 5 处是 `class="sl-form-grid sl-grid--2/3"`（局部 scoped CSS 定义了 `.sl-grid--2/3` 列数覆盖）：删除局部 `.sl-grid--2/3` 定义，类名改为 `sl-form-grid sl-form-grid--two` / `sl-form-grid sl-form-grid--three`（检查局部 `.sl-grid--3` 是否定义了 `grid-template-columns: repeat(3, minmax(0, 1fr))` 而非 auto-fit，确保 `primitives.css` 的 `.sl-form-grid--three` 语义匹配；若原 `.sl-form-grid--three` 在移动端媒体查询里 collapse 为 1 列，行为一致）。
   - `RulesPipelinePage.vue`（`class="sl-grid sl-grid--3"`）与 `RulesSuggestPage.vue`（`class="sl-grid sl-grid--3/2"`）是普通卡片网格而非表单网格：不能直接换成 `sl-form-grid--three`（会额外加 form-grid gap 或行为差异）。处理：改用明确语义的非漂移类，如新增 `sl-grid--cols-2` / `sl-grid--cols-3` 到 `primitives.css`（名字不含 `sl-grid--2`/`sl-grid--3`，满足 rg `\bsl-grid--[23]\b` 为 0），或页面私有语义类名（如 `pipeline-card-grid` / `suggest-preview-grid`）。选后者（语义化局部类名）最干净、零冲突。

9. **行内静态 style 治理（UI-06）**
   - `primitives.css` 新增工具类：
     - 宽度：`.sl-w-xs { width: 120px; }`、`.sl-w-sm { width: 160px; }`、`.sl-w-md { width: 220px; }`、`.sl-w-lg { width: 280px; }`、`.sl-w-full { width: 100%; }`
     - 弹性布局：`.sl-inline`（flex, align-items center, gap space-2）、`.sl-inline--wrap`、`.sl-inline--between`（justify-content space-between）、`.sl-stack`（flex column, gap space-2）、`.sl-flex-1 { flex: 1 1 auto; min-width: 0; }`、`.sl-flex-none { flex: 0 0 auto; }`
     - 间距：`.sl-mt-1`/`.sl-mt-2`/`.sl-mt-3`/`.sl-mt-4`（对应 `--space-1/2/3/4`）、`.sl-mb-2`/`.sl-mb-3` 等。
   - 对 Top 10 文件中的纯静态 `style="..."` 替换为等价 class（为保持零视觉回归，对于非标准宽度如 `width: 72px` 可在文件 `<style scoped>` 中定义语义类名，或扩展少量宽度工具类）。统计减少比例确保 ≥70%。

## Risks / Trade-offs

- [原生 select 的 `@change` 内联表达式含 `$event.target.value` 或解构] → 迁移时逐个文件审查并简化参数为选中值，跑 `vue-tsc` 与相关测试文件双重验证。
- [ElSelect 的 `value=""` 空字符串选项被当成空值显示 placeholder] → 实测验证；对 `failurePolicy` 等必须显示默认标签的字段，确保 option `value=""` 时 EP `selectedLabel` 显示 label（EP 判断 `hasValue` 用 `modelValue !== undefined && modelValue !== null && modelValue !== ''`！若 EP 把 `''` 视为空值，则需把业务状态空串映射到非空 sentinel（如 `"__default__"`）或在 ElOption 上处理）。→ **已预判 EP 行为：Element Plus `isEmptyValue` 通常包含 `''`（`value === '' || value == null || Array.isArray(value) && !value.length`），所以 `failurePolicy` 等依赖 `""` 显示默认标签的下拉框必须用 sentinel 映射 computed（对外 model 仍存 `""`）！** 实施时对含 `<option value="">` 且非 placeholder 用途的 select 逐一检查。
- [`AppButton` 的 `type` 与 `ElButton` 的 `type` 含义不同] → 严格映射 `native-type`。
- [修改共享 `field()` 或全局替换 `.setValue` 误伤未迁移原生 input] → 只在测试文件中针对已迁移的 `data-test` 精准替换，跑全量 `apps/web` vitest 确认 0 失败。
- [大规模迁移引入视觉细节偏移（宽度丢失）] → 原生 `<select class="sl-select">` 若原来有局部宽度或默认 100% 宽，ElSelect 默认 `width: 100%`（EP 2.x `.el-select` 默认 `width: 100%`？EP 默认 `display: inline-block; width: 100%` 还是固定宽？需检查 `el-select` 默认 CSS：EP 2.14 `.el-select` 是 `display: inline-block; position: relative; vertical-align: middle; width: 100%` 还是 `width: 204px`? 检查 theme-chalk css 确认并给筛选栏 select 明确 `sl-w-sm/md` 宽度类，避免撑满整行）。
- [页面既有 `data-test` 断言组件数量（如 `findAllComponents(ElSelect)` 计数）] → 全量测试兜底，逐一核对失败项。

## Migration Plan

按需求文档 4 个阶段在同一分支顺序提交/推进，每阶段独立通过测试与 typecheck：
1. Phase 1：UI-01 + UI-02 + UI-05.1（CSS 地基 + `App.vue` + placeholder）。
2. Phase 2：UI-03（21 文件 `<select>` → `<ElSelect>` + 移除 `.sl-select` + 测试辅助适配）。
3. Phase 3：UI-04（`FilterBar` + 14 列表页 + 去 `.sl-segmented`）+ UI-05.2/5.3（输入与按钮收敛、删 `AppInput`/`AppButton`）。
4. Phase 4：UI-06（Top 10 静态行内样式抽离 ≥70%）+ 全量验证（`vitest`、`typecheck`、`build`、浏览器亮暗双主题抽查）+ 文档同步。

回滚策略：独立分支 + 按 Phase 独立 commit，任意阶段可单独 revert 而不影响其他阶段。

## Workflow follow-up (non-tracked)

- 完成并经用户确认后执行 `openspec archive ui-consistency-and-style-polish`。
