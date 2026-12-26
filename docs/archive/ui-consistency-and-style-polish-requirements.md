# Verqua 前端 UI 一致性与样式细节治理需求文档

- **文档状态**：正式需求（Agent 可直接按阶段实施）
- **适用范围**：`apps/web/src`（基于全量 113 个 `.vue` 文件与 `ui-kit/` 样式系统走查）
- **设计基准**：遵循仓库根目录 `/DESIGN.md` 与 `apps/web/src/ui-kit/tokens.css`（Vercel / Geist 视觉体系）
- **目标**：消除原生 HTML 控件、自研 `App*` 包装与 Element Plus 三套体系混用带来的视觉割裂、布局错位、筛选栏混乱及中英文占位符漏翻问题，收敛全站前端基础组件规范。

---

## 1. 背景与核心问题诊断

通过对 `apps/web/src` 全量 113 个 `.vue` 文件及 `ui-kit/tokens.css`、`ui-kit/primitives.css`、`ui-kit/el-overrides.css`、`main.ts`、`App.vue` 的系统走查，当前页面样式细节问题集中源于 6 类系统性原因：

| 优先级 | 问题编号 | 问题现象 | 影响范围 | 代码根因 |
| :--- | :--- | :--- | :--- | :--- |
| P0 | UI-01 | 多列表单顶部不对齐，有底部提示的字段被顶高 | 23 个文件使用 `.sl-form-grid` | `primitives.css` 第 676 行 `.sl-form-grid` 设置了 `align-items: end` |
| P0 | UI-02 | 中文界面下拉框漏出英文 `"Select"`，空态/分页缺中文 | 22 个文件共 54 处 `<ElSelect>` 无 `placeholder` | `main.ts` 未传 Element Plus `locale`，`App.vue` 无 `<ElConfigProvider>` |
| P0 | UI-03 | 下拉框出现两种截然不同的弹层样式（系统原生深色菜单 vs 浅色圆角弹层） | 21 个文件 108 处原生 `<select>` vs 28 个文件 95 处 `<ElSelect>`（4 页同页混用） | 历史页面保留原生 `<select class="sl-select">`，新页面使用 `<ElSelect>` |
| P1 | UI-04 | 列表页筛选栏出现双分段控件左右对撕、文案重复及 4 种互不兼容布局 | 12+ 个列表页，`ui-kit/FilterBar.vue` 引用数为 0 | 缺少统一筛选栏层级规范；`EvalRoundsPage.vue` 两个 `ElRadioGroup` 复用同一 key 且 `justify-content: space-between` |
| P1 | UI-05 | 输入框、按钮、分段控件三套并存，且 `small` 控件高度被覆写失效 | 输入框 3 套 / 按钮 3 套 / 分段器 2 套 | `el-overrides.css` 对 `.el-input__wrapper` / `.el-select__wrapper` 硬设 `min-height: var(--control-md)`，覆盖了 `small` 尺寸 |
| P2 | UI-06 | 局部自造栅格类名与行内 `style="..."` 泛滥 | 3 个文件自造 `.sl-grid--2/3`；32 个文件含 ≥6 处行内 `style` | 缺少语义化布局工具类与代码规范约束 |

---

## 2. 总体收敛原则（全站红线）

在后续改造与所有新增页面开发中，严格执行以下组件与样式红线：

1. **基础表单与交互控件唯一栈为 Element Plus（经 `el-overrides.css` 桥接至 Vercel/Geist Token）**：
   - 下拉选择：统一使用 `<ElSelect>` + `<ElOption>`，**禁止**新增原生 `<select class="sl-select">`。
   - 文本输入：统一使用 `<ElInput>` / `<ElInputNumber>`，**禁止**新增原生 `<input class="sl-input">` 与 `<AppInput>`。
   - 按钮操作：统一使用 `<ElButton>`，**禁止**新增原生 `<button class="sl-button">`（纯图标按钮使用 `<ElButton text>` 或 `<ElButton circle>`；路由跳转链接使用 `<RouterLink>` 或 `<ElButton>` 配合 `router.push`）。
   - 分段切换：统一使用 `<ElRadioGroup>` + `<ElRadioButton>`（已在 `el-overrides.css` 中统一为 Vercel 分段器样式），**废弃**自研 `.sl-segmented`。
2. **高度基准双档制**：
   - **默认档（`--control-md: 36px`）**：正文表单、弹窗表单、配置页输入项。
   - **紧凑档（`--control-sm: 28px`，`size="small"`）**：列表页筛选栏、表格行内操作、卡片头部工具条、顶部项目切换器。
   - 同一个工具条或同一行表单内的所有控件必须处于同一高度档位，禁止 28px 与 36px 混排。
3. **表单多列顶部对齐原则**：
   - 多列表单网格一律顶部对齐（`align-items: start`），Label 与输入控件基线齐平，底部 `.sl-field__hint` 或校验错误文案向下自然撑开，不反向挤压同行其他字段。
4. **列表页筛选栏主次分层原则**：
   - 每个列表页筛选栏**最多允许 1 组平铺分段控件**（承载最高频主维度）。
   - 其余筛选维度（次级分类、状态、关键词搜索、时间窗等）统一收敛为紧凑型 `<ElSelect size="small">` / `<ElInput size="small">`，统一经由 `ui-kit/FilterBar.vue` 承载。

---

## 3. 分项详细优化需求

### UI-01：修复 `.sl-form-grid` 多列表单对齐与栅格类名漂移（P0）

#### 3.1 根因定位
- `apps/web/src/ui-kit/primitives.css` 第 676–681 行：
  ```css
  .sl-form-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
    gap: var(--space-3);
    align-items: end;
  }
  ```
- 典型失效场景：`apps/web/src/pages/rules/RulesPipelineDetailPage.vue` 第 1126 行 `<div class="sl-form-grid sl-grid--3">` 中，`阶段 ID` 带 `.sl-field__hint`，导致 `阶段 ID` 上浮而同行的 `Provider 名称`、`失败策略` 下沉错位。
- 同时，`primitives.css` 已提供 `.sl-form-grid--two` / `.sl-form-grid--three`，但有 3 个文件在 `<style scoped>` 中重复定义了 `.sl-grid--2` / `.sl-grid--3`：
  - `pages/rules/RulesPipelineDetailPage.vue`
  - `pages/rules/RulesPipelinePage.vue`
  - `pages/rules/RulesSuggestPage.vue`

#### 3.2 改造方案
1. 修改 `apps/web/src/ui-kit/primitives.css`：
   - 将 `.sl-form-grid` 的 `align-items: end;` 修改为 `align-items: start;`。
   - 新增 `.sl-form-grid__action { align-self: end; }`（或对表单内联操作按钮列使用独立工具类），仅供“输入框 + 行末操作按钮”单行对齐使用。
   - 确保 `.sl-field` 内 `.sl-field__label` 具备固定 `line-height: 1.4`，避免中英文混排引起 1–2px 高度抖动。
2. 逐一检查以下 23 个使用 `.sl-form-grid` 的文件，确认改为 `align-items: start` 后没有依赖底部对齐的裸按钮浮到顶部（如有，为该按钮容器加 `.sl-form-grid__action`）：
   - 高频文件：`RulesRulesetDetailPage.vue` (24)、`ExperimentCreateDialog.vue` (21)、`EvalGatesPage.vue` (10)、`ExperimentsMetricsPage.vue` (8)、`AutopilotRuleTuneDialog.vue` (5)、`RulesAiAnswersPage.vue` (5)、`RulesPipelineDetailPage.vue` (5)、`OverviewWorkbenchPage.vue` (4)、`AdminProjectsPage.vue` (4)。
   - 其余文件：`AdminApprovalsPage.vue`、`EvalRoundDetailPage.vue`、`ExperimentsDetailPage.vue`、`RulesSandboxPage.vue`、`AdminTelemetryPage.vue`、`CasesImportDialog.vue`、`AdminAuditPage.vue`、`CasesClusterDetailPage.vue`、`CasesItemsPage.vue`、`CasesTelemetryScanDialog.vue`、`EvalArbitrationPage.vue`、`EvalTasksPage.vue`、`RulesRankingModelDetailPage.vue`、`RulesReleasesPage.vue`。
3. 删除上述 3 个文件中局部定义的 `.sl-grid--2` / `.sl-grid--3`，统一替换为 `.sl-form-grid--two` / `.sl-form-grid--three`。

#### 3.3 验收标准
- `RulesPipelineDetailPage.vue` 的「基础信息」三列（`阶段 ID`、`Provider 名称`、`失败策略`）Label 顶部与输入框顶部严格处于同一水平线，`阶段 ID` 的 hint 位于输入框下方不影响右侧两列。
- 全站搜索 `sl-grid--2`、`sl-grid--3` 返回 0 匹配。

---

### UI-02：接入 Element Plus 全局 Locale 与空值占位符治理（P0）

#### 3.1 根因定位
- `apps/web/src/main.ts` 第 18 行 `app.use(ElementPlus)` 未配置 `locale`；`apps/web/src/App.vue` 仅渲染 `<router-view />`，未包裹 `<ElConfigProvider>`。
- `apps/web/src/i18n.ts` 使用 `vue-i18n` 管理响应式 `i18n.global.locale`（枚举值为 `"zh-CN" | "en-US"`）。
- 全站 **22 个文件共 54 处 `<ElSelect>` 未传 `placeholder`**，导致中文模式下展示 Element Plus 默认英文 `"Select"`。
- 典型失效场景：`RulesPipelineDetailPage.vue` 第 1188 行 `<ElSelect v-model="selectedStage.failurePolicy">` 缺少 `placeholder`，且在未选值/空值时直接展示 `"Select"`。

#### 3.2 改造方案
1. 改造 `apps/web/src/App.vue`：
   ```vue
   <script setup lang="ts">
   import { computed } from "vue";
   import { useI18n } from "vue-i18n";
   import { ElConfigProvider } from "element-plus";
   import zhCn from "element-plus/es/locale/lang/zh-cn";
   import en from "element-plus/es/locale/lang/en";

   const { locale } = useI18n();
   const epLocale = computed(() => (locale.value === "en-US" ? en : zhCn));
   </script>

   <template>
     <ElConfigProvider :locale="epLocale">
       <router-view />
     </ElConfigProvider>
   </template>
   ```
2. 逐一检查以下 22 个文件中缺失 `placeholder` 的 `<ElSelect>`，补充业务语义明确的 i18n `placeholder`（如 `"请选择失败策略"`、`"全部状态"`），同时修复 `RulesPipelineDetailPage.vue` 的 `failurePolicy` 空值匹配问题（确保 `""` 选项能正确显示默认策略标签而非触发空态占位）：
   - `components/ranking/RankingEndpointOrOnnxDialog.vue` (7)
   - `pages/rules/RulesAiAnswersPage.vue` (6)
   - `pages/eval/EvalCalibrationPage.vue` (5)
   - `pages/rules/RulesPipelineDetailPage.vue` (5)
   - `components/ranking/RankingDatasetExportDialog.vue` (3)
   - `components/ranking/RankingTrainWizardDialog.vue` (3)
   - `pages/admin/AdminConnectorsPage.vue` (3)
   - `pages/rules/RulesQueryUnderstandingPage.vue` (3)
   - `pages/eval/EvalRoundDetailPage.vue` (2)
   - `pages/eval/EvalSettingsPage.vue` (2)
   - `pages/rules/RulesRulesetDetailPage.vue` (2)
   - `pages/rules/RulesSandboxPage.vue` (2)
   - `pages/rules/RulesSuggestPage.vue` (2)
   - 其余各 1 处：`ConnectorSchemaEditor.vue`、`RoundCreateWizard.vue`、`TelemetryQuerySetDialog.vue`、`AdminApprovalsPage.vue`、`AdminAuditPage.vue`、`AdminLlmPage.vue`、`EvalGatesPage.vue`、`EvalQuerySetsPage.vue`、`RulesPipelinePage.vue`。

#### 3.3 验收标准
- 中文模式下全站任意 `<ElSelect>`、`ElEmpty`、`ElPagination`、`ElDatePicker` 不再出现英文 `"Select"` / `"No Data"` / `"Total"`。
- 切换右上角语言开关（`zh-CN` ↔ `en-US`）时，Element Plus 组件默认文案实时联动切换。

---

### UI-03：淘汰原生 `<select class="sl-select">`，全站统一 `<ElSelect>`（P0）

#### 3.1 根因定位
- 全站 **21 个文件共 108 处**仍在使用原生 HTML `<select class="sl-select">`，在 macOS/浏览器下弹出操作系统深色毛玻璃菜单；而另外 **28 个文件共 95 处**已使用 `<ElSelect>`，弹出浅色圆角弹层。
- 其中 **4 个文件在同一页面内混用两种下拉框**，割裂感最为明显。

#### 3.2 分批迁移清单（共 21 个文件，108 处）

**Batch A（最高优先级：同页混用 + 全局顶栏，共 5 个文件，23 处）**
- `pages/rules/RulesRulesetDetailPage.vue`（原生 10 处 + ElSelect 7 处）
- `pages/rules/RulesSandboxPage.vue`（原生 6 处 + ElSelect 5 处）
- `pages/eval/EvalRoundDetailPage.vue`（原生 4 处 + ElSelect 3 处）
- `pages/experiments/ExperimentsDetailPage.vue`（原生 2 处 + ElSelect 1 处）
- `layout/AppLayout.vue`（1 处：顶部项目切换器 `.sl-project-switcher`，迁移为 `<ElSelect size="small" class="sl-project-switcher" filterable>`）

**Batch B（核心高频业务页与弹窗，共 8 个文件，69 处）**
- `pages/experiments/ExperimentsMetricsPage.vue`（14 处）
- `components/experiments/ExperimentCreateDialog.vue`（12 处）
- `pages/cases/CasesItemsPage.vue`（8 处）
- `pages/OverviewWorkbenchPage.vue`（7 处）
- `pages/cases/CasesClusterDetailPage.vue`（7 处）
- `pages/cases/CasesClustersPage.vue`（6 处）
- `components/autopilot/AutopilotRuleTuneDialog.vue`（5 处）
- `pages/AutopilotPage.vue`（4 处）
- `pages/admin/AdminMembersPage.vue`（4 处）
- `pages/rules/RulesReleasesPage.vue`（4 处）

*(注：Batch B 按实际列出共 10 个文件、71 处；剩余 6 个文件归入 Batch C。)*

**Batch C（低频页与弹窗，共 6 个文件，14 处）**
- `pages/admin/AdminProjectsPage.vue`（3 处）
- `pages/admin/AdminTelemetryPage.vue`（3 处）
- `pages/rules/RulesBlocklistPage.vue`（3 处）
- `pages/cases/CasesImportDialog.vue`（2 处）
- `pages/experiments/ExperimentsGuardrailsPage.vue`（2 处）
- `pages/experiments/ExperimentsListPage.vue`（1 处）

#### 3.3 迁移实现要点
1. 原生 `<select :value="..." @change="...">` 替换为 `<ElSelect :model-value="..." @update:model-value="...">`（或直接使用 `v-model`）；选项使用 `<ElOption :label="..." :value="..." />`。
2. 注意原生 `<select>` 的事件对象 `($event.target as HTMLSelectElement).value` 在迁移后直接变为选中值 `val`，需同步清理无用的类型断言。
3. 列表筛选场景统一加 `size="small"`，表单场景使用默认尺寸；若原页面依赖 `data-test` 选择器做单测/E2E，保留在 `<ElSelect>` 上。
4. 全部 21 个文件迁移完成后，从 `ui-kit/primitives.css` 移除 `.sl-select` 样式定义（保留 `.sl-project-switcher` 专用于 `<ElSelect>` 宽度约束）。

#### 3.4 验收标准
- 全站搜索 `<select`（忽略注释与测试快照）结果为 **0**。
- 亮色与暗色主题下，所有下拉弹层外观与 `el-overrides.css` 定义的 `.el-select__popper` 完全一致。

---

### UI-04：重构列表页筛选栏规范与 `EvalRoundsPage` 双分段控件问题（P1）

#### 4.1 根因定位
- `apps/web/src/pages/eval/EvalRoundsPage.vue` 第 165–193 行：
  - `.rounds-filter-bar` 使用 `display: flex; justify-content: space-between;`，将 `typeFilter`（`全部轮次 / 常规评测 / 门禁轮次`）与 `targetFilter`（`全部轮次 / 搜索结果 (SERP) / AI 回答`）硬拉至左右两端，中间留白过大。
  - 两个 `ElRadioGroup` 均复用了 `t('eval.roundsExt.typeAll')`（`"全部轮次"`），导致左右同时出现相同标签，视觉上无主次关系。
- 全站列表筛选栏存在 4 套互不兼容的写法，而 `apps/web/src/ui-kit/FilterBar.vue` 当前在业务代码中**引用次数为 0**。

#### 4.2 `ui-kit/FilterBar.vue` 升级规范
将 `ui-kit/FilterBar.vue` 升级为全站唯一列表筛选栏容器，提供清晰的三段式槽位结构：
- `#primary`（可选）：最多放置 **1 组**主维度分段控件（`<ElRadioGroup size="small">`）。
- `default`（默认槽位）：次级筛选条件区，放置紧凑型 `<ElSelect size="small">`、`<ElInput size="small">`、时间范围切换等；各筛选器紧邻排布，`gap: var(--space-2)`，自动换行。
- `#actions`（可选）：右对齐辅助动作区，自动拼接「重置筛选」按钮（当 `appliedCount > 0` 时显示）及刷新/导出等轻操作。
- 视觉容器规范：**不再套外层 `.sl-card` 阴影卡片**，采用轻量化单行工具条（无多余边框嵌套，或仅保留简洁底部间距 `margin-bottom: var(--space-3)`），内部控件统一为 `--control-sm`（28px）或与分段器齐高（34px 外框 / 28px 内部项，见 UI-05 高度对齐）。

#### 4.3 重点页面改造清单
1. **`pages/eval/EvalRoundsPage.vue`**（直接解决图 1）：
   - 保留左侧 `typeFilter` 作为 `#primary` 主分段控件（`全部轮次 / 常规评测 / 门禁轮次`）。
   - 将右侧 `targetFilter` 改为 `<ElSelect size="small">` 放入次级筛选区，新增独立 i18n 文案：
     - `eval.roundsExt.targetAll`：`"全部评测对象"`（英文 `"All Targets"`），不再复用 `typeAll`。
     - 选项：`全部评测对象` / `搜索结果 (SERP)` / `AI 回答`。
   - 状态筛选 `statusFilter` 与 `targetFilter` 并排放置于次级筛选区，统一左对齐，取消 `justify-content: space-between` 拉扯。
2. **其余列表页统一迁入 `FilterBar.vue`**：
   - `EvalGatesPage.vue`、`EvalTasksPage.vue`、`EvalArbitrationPage.vue`、`EvalSettingsPage.vue`
   - `ExperimentsListPage.vue`、`ExperimentsGuardrailsPage.vue`
   - `CasesClustersPage.vue`、`CasesItemsPage.vue`、`CasesClusterDetailPage.vue`
   - `RulesReleasesPage.vue`、`AdminApprovalsPage.vue`、`AdminTelemetryPage.vue`、`AdminAuditPage.vue`
3. **淘汰 `.sl-segmented`**：
   - 将 `components/experiments/ExperimentCreateDialog.vue` 与 `ui-kit/TimeRangeFilter.vue` 中的 `.sl-segmented` 迁移为 `<ElRadioGroup>` + `<ElRadioButton>`，随后从 `primitives.css` 移除 `.sl-segmented*` 样式。

#### 4.4 验收标准
- 全站任意列表页同一行内不超过 1 组平铺分段控件。
- `EvalRoundsPage.vue` 不再出现重复的 `"全部轮次"`，且所有筛选项在 1280px 与 1440px 视口下紧凑对齐、无大段异常留白。
- 上述 13 个列表页全部通过 `FilterBar.vue` 渲染筛选栏。

---

### UI-05：收敛输入框、按钮并修复 `el-overrides.css` 控件高度冲突（P1）

#### 5.1 根因定位
1. **隐藏的高度覆写 Bug**：`apps/web/src/ui-kit/el-overrides.css` 第 207–213 行对 `.el-input__wrapper, .el-select__wrapper` 全局设置了 `min-height: var(--control-md);`（36px），导致传入 `size="small"` 的 `<ElInput size="small">` 与 `<ElSelect size="small">` 依然被撑到 36px，与旁边的 `<ElButton size="small">`（28px）或分段器（34px）无法齐平。
2. **控件三套并存**：
   - 输入框：原生 `<input class="sl-input">`（16 文件 68 处）、`<AppInput>`（2 文件 16 处）、`<ElInput>`（44 文件 198 处）。
   - 按钮：`<AppButton>`（7 文件 56 处）、原生 `.sl-button`（26 文件 61 处）、`<ElButton>`（74 文件 595 处）。

#### 5.2 改造方案
1. **修复 `apps/web/src/ui-kit/el-overrides.css` 高度档位**：
   - 显式区分 default / small / large 三档高度，确保同尺寸的 Button / Input / Select / RadioGroup 高度像素级一致：
     ```css
     .el-input--small .el-input__wrapper,
     .el-select--small .el-select__wrapper {
       min-height: var(--control-sm); /* 28px */
       font-size: 12.5px;
     }
     .el-input--large .el-input__wrapper,
     .el-select--large .el-select__wrapper {
       min-height: var(--control-lg); /* 42px */
     }
     ```
   - 同步校准 `.el-radio-group:has(.el-radio-button)` 高度：默认总高 `36px`（内项 `28px` + `padding: 3px` + `border: 1px`），`size="small"` 时总高 `28px`（内项 `22px` + `padding: 2px` + `border: 1px`），使其在筛选栏中与 `<ElSelect size="small">`、`<ElButton size="small">` 严格齐平。
2. **输入框收敛为 `<ElInput>`**：
   - 迁移 2 个 `<AppInput>` 文件：`ExperimentCreateDialog.vue` (13)、`LoginPage.vue` (3)，完成后删除 `ui-kit/AppInput.vue`。
   - 迁移 14 个业务文件中的原生 `<input class="sl-input">`：`ExperimentsMetricsPage.vue` (11)、`AutopilotRuleTuneDialog.vue` (10)、`AdminTelemetryPage.vue` (9)、`ExperimentCreateDialog.vue` (8)、`RulesSandboxPage.vue` (6)、`EvalRoundDetailPage.vue` (4)、`AppLayout.vue` (3)、`AdminMembersPage.vue` (3)、`AdminProjectsPage.vue` (3)、`CasesImportDialog.vue` (2)、`ExperimentsDetailPage.vue` (2)、`ExperimentsLayersPage.vue` (2)、`AutopilotPage.vue` (1)、`OverviewWorkbenchPage.vue` (1)。（`PercentRangeControl.vue` 内部原生数值滑块微调框可保留或同步替换为 `ElInputNumber`。）
3. **按钮收敛为 `<ElButton>`**：
   - 迁移 7 个 `<AppButton>` 文件：`ExperimentsDetailPage.vue` (17)、`ExperimentCreateDialog.vue` (15)、`ExperimentsMetricsPage.vue` (14)、`LandingPage.vue` (5)、`LoginPage.vue` (2)、`ExperimentsListPage.vue` (2)、`ExperimentsLayersPage.vue` (1)，完成后删除 `ui-kit/AppButton.vue`。
   - 迁移高频 `.sl-button` 文件（优先处理 `WorkbenchAiSection.vue`、`EvalGateDetailPage.vue`、`AutopilotPage.vue`、`OverviewPage.vue`、`OverviewWorkbenchPage.vue`、`AppLayout.vue`、`CasesOverviewPage.vue`、`ExperimentsDetailPage.vue` 等共 25 个业务文件）。

#### 5.3 验收标准
- 筛选栏中并排的 `<ElRadioGroup size="small">`、`<ElSelect size="small">`、`<ElInput size="small">`、`<ElButton size="small">` 渲染高度均为 `28px`（误差 0px）。
- 表单中并排的默认尺寸 `<ElInput>`、`<ElSelect>`、`<ElButton>` 渲染高度均为 `36px`（误差 0px）。
- `AppInput.vue` 与 `AppButton.vue` 退出业务依赖，全站无新增 `.sl-input` / `.sl-button`。

---

### UI-06：高频页面行内 `style="..."` 治理（P2）

#### 6.1 根因定位
全站共 **32 个文件包含 ≥6 处行内 `style="..."`**，大量重复出现 `width: 180px`、`margin-top: 12px`、`display: flex; gap: 8px` 等临时补丁，导致同类页面间距与宽度漂移。

#### 6.2 改造方案
1. 在 `ui-kit/primitives.css` 中补充少量高频语义化工具类（如 `.sl-w-xs` / `.sl-w-sm` / `.sl-w-md` 对应筛选器标准宽度 `120px / 160px / 220px`，`.sl-inline--between`、`.sl-mt-2` / `.sl-mt-3`）。
2. 优先重构 Top 10 重灾区文件中的静态布局行内样式（动态数据如进度条百分比、颜色变量 `:style="{ width: pct + '%' }"` 保留不动）：
   - `pages/eval/EvalRoundDetailPage.vue` (48)
   - `pages/experiments/ExperimentsDetailPage.vue` (40)
   - `pages/cases/CasesClusterDetailPage.vue` (32)
   - `pages/admin/AdminTelemetryPage.vue` (22)
   - `pages/eval/EvalGatesPage.vue` (21)
   - `pages/rules/RulesPipelineDetailPage.vue` (19)
   - `pages/eval/EvalCalibrationPage.vue` (18)
   - `pages/admin/AdminAuditPage.vue` (17)
   - `pages/rules/RulesRulesetDetailPage.vue` (17)
   - `pages/rules/RulesAiAnswersPage.vue` (15)

#### 6.3 验收标准
- 上述 Top 10 文件中静态布局类 `style="..."` 减少 ≥70%，不引入任何新的视觉回归。

---

## 4. 建议分阶段实施计划（供 Coding Agent 执行）

建议按以下 4 个独立 PR / 阶段推进，每阶段均可独立编译、单测和肉眼回归，避免大范围改动难以审查：

| 阶段 | 包含需求 | 预估改动规模 | 合并前必跑检查 |
| :--- | :--- | :--- | :--- |
| **Phase 1（全局地基与 P0 速赢）** | UI-01（`.sl-form-grid` 对齐 + `.sl-grid--*` 清理）+ UI-02（`App.vue` 全局 `ElConfigProvider` + 54 处 `placeholder` 补齐）+ UI-05.1（`el-overrides.css` 高度档位修复） | ~28 文件，改动小而集中 | `pnpm --filter web typecheck` + `pnpm --filter web build` + 人工验收 `RulesPipelineDetailPage` |
| **Phase 2（下拉框全面统一）** | UI-03（Batch A → B → C 共 21 文件 108 处原生 `<select>` → `<ElSelect>` + 废弃 `.sl-select`） | 21 文件 + `primitives.css` | 全站 `grep "<select"` 为 0 + 既有前端单测全通过 |
| **Phase 3（筛选栏与基础控件收敛）** | UI-04（升级 `FilterBar.vue` + 修复 `EvalRoundsPage` + 13 列表页迁移 + 废弃 `.sl-segmented`）+ UI-05.2/5.3（输入与按钮收敛） | ~35 文件 | 人工走查 4 大核心模块列表页（Eval / Experiments / Cases / Rules）亮暗双主题 |
| **Phase 4（样式洁癖清理）** | UI-06（Top 10 文件静态行内 `style` 抽离） | 10 文件 + `primitives.css` | 关键页面截图对比无布局偏移 |

---

## 5. 自动化校验与防回退检查清单

每次提交前可运行以下静态扫描脚本确认未回退：

```bash
# 1. 确认原生 <select> 已清零（Phase 2 后应为 0）
rg "<select\b" apps/web/src --glob "*.vue"

# 2. 确认自定义栅格类名已清零（Phase 1 后应为 0）
rg "\bsl-grid--[23]\b" apps/web/src --glob "*.vue"

# 3. 确认 .sl-segmented 与 AppInput / AppButton 已清零（Phase 3 后应为 0）
rg "sl-segmented|<AppInput\b|<AppButton\b" apps/web/src --glob "*.vue"

# 4. 确认 TypeScript 类型检查与构建通过
pnpm --filter web typecheck && pnpm --filter web build
```
