# Tasks

## 1. Phase 1 — 全局地基与 P0 速赢（UI-01 / UI-02 / UI-05.1）

- [x] 1.1 编写失败测试（`ui-consistency.test.ts` 源码守卫 + 组件挂载测试）覆盖 `.sl-form-grid` `align-items: start`、`.sl-field__label` `line-height: 1.4`、`.sl-form-grid__action`、无 `sl-grid--[23]`、`App.vue` 含响应式 `ElConfigProvider` 且 zh-CN/en-US 切换 EP locale、ElSelect placeholder 补齐，确认先失败后通过
- [x] 1.2 修改 `primitives.css` 表单网格对齐与标签行高、修复 `el-overrides.css` small/default/large 输入与选择框高度（28/36/42px）及 small/default 分段器高度（28/36px）；清理 3 个文件中 `.sl-grid--2`/`.sl-grid--3`（表单网格改用 `--two`/`--three`，普通卡片网格改语义类名），验证 23 个 `.sl-form-grid` 使用文件无底部裸按钮错位（必要时用 `.sl-form-grid__action`）
- [x] 1.3 改造 `App.vue` 使用 `<ElConfigProvider :locale="epLocale">`；补齐全部无 `placeholder` 的 `<ElSelect>`（业务语义 i18n 文案，双语同步写入对应 locale 文件），修复 `RulesPipelineDetailPage` `failurePolicy` 空值显示默认策略标签
- [x] 1.4 运行 `ui-consistency.test.ts`、`i18n.test.ts`、`global-ux-standards.test.ts` 与 `pnpm --filter @verqua/web typecheck` 确认 Phase 1 通过

## 2. Phase 2 — 下拉框全面统一（UI-03）

- [x] 2.1 扩展源码守卫测试断言 `rg "<select\b"` 在 `apps/web/src/**/*.vue` 为 0、`primitives.css` 无 `.sl-select` 样式定义但保留 `.sl-project-switcher` 宽度规则；先在 `test/helpers.ts` 提供兼容原生与 `ElSelect` 的 `setControlValue` / `controlValue` 辅助并添加单元测试
- [x] 2.2 Batch A 迁移（`RulesRulesetDetailPage`、`RulesSandboxPage`、`EvalRoundDetailPage`、`ExperimentsDetailPage`、`AppLayout` 顶栏项目切换器）：原生 select → `ElSelect` + `ElOption`，筛选/工具栏/行内用 `size="small"`，保留 `data-test` 与宽度约束
- [x] 2.3 Batch B 迁移（`ExperimentsMetricsPage`、`ExperimentCreateDialog`、`CasesItemsPage`、`OverviewWorkbenchPage`、`CasesClusterDetailPage`、`CasesClustersPage`、`AutopilotRuleTuneDialog`、`AutopilotPage`、`AdminMembersPage`、`RulesReleasesPage`）
- [x] 2.4 Batch C 迁移（`AdminProjectsPage`、`AdminTelemetryPage`、`RulesBlocklistPage`、`CasesImportDialog`、`ExperimentsGuardrailsPage`、`ExperimentsListPage`），并从 `primitives.css` 移除 `.sl-select` 规则
- [x] 2.5 同步适配涉及这些 select 的测试断言/`field`/`setField` 调用（不削弱断言强度），运行 `apps/web` 全量 vitest 与 `typecheck` 确认通过

## 3. Phase 3 — 筛选栏与基础控件收敛（UI-04 / UI-05.2 / UI-05.3）

- [x] 3.1 升级 `ui-kit/FilterBar.vue`（`#primary` / 默认槽 / `#actions`、轻量无卡片工具条样式、`resetLabel` 响应式双语、重置按钮保留 `data-test="filter-reset"`）并补组件测试
- [x] 3.2 迁移 `TimeRangeFilter.vue` 与 `ExperimentCreateDialog.vue` 的 `.sl-segmented` 到 `ElRadioGroup` + `ElRadioButton`（保持 `TimeRangeFilter` 全部 `data-test`、`role="radio"`、`aria-checked`、激活项点击不 emit 契约），移除 `primitives.css` 中 `.sl-segmented*`
- [x] 3.3 重构 `EvalRoundsPage.vue`：保留 `typeFilter` 为 `#primary` 唯一分段器，`targetFilter` 改为 `ElSelect size="small"` 并使用新增 `eval.roundsExt.targetAll`（`全部评测对象` / `All Targets`）与 `statusFilter` 左对齐排列
- [x] 3.4 将清单内 14 个列表页筛选栏迁入 `FilterBar`（`EvalRoundsPage`、`EvalGatesPage`、`EvalTasksPage`、`EvalArbitrationPage`、`EvalSettingsPage`、`ExperimentsListPage`、`ExperimentsGuardrailsPage`、`CasesClustersPage`、`CasesItemsPage`、`CasesClusterDetailPage`、`RulesReleasesPage`、`AdminApprovalsPage`、`AdminTelemetryPage`、`AdminAuditPage`），每行最多 1 组分段控件，保持既有 `data-test`
- [x] 3.5 迁移 `<AppInput>`（`ExperimentCreateDialog`、`LoginPage`）到 `ElInput` 并删除 `ui-kit/AppInput.vue` 及导出；迁移业务 `<input class="sl-input">`（14 个业务文件）到 `ElInput`（数字场景按需 `ElInput` `type="number"` 保持字符串 v-model 语义，尺寸随所在行档位）
- [x] 3.6 迁移 `<AppButton>`（7 文件）与业务原生 `<button class="sl-button">` 到 `<ElButton>`（`variant→type/text`、`size="sm"→small`、`testId→data-test`、`type` HTML 属性→`native-type`，`RouterLink` 保留为路由链接或改 `ElButton` 跳转），删除 `ui-kit/AppButton.vue` 及导出与 `.sl-button` 遗留引用；同步更新相关测试辅助并跑通全量 vitest、`typecheck`、`build` 及新增 Phase 3 源码守卫测试

## 4. Phase 4 — 静态行内样式治理（UI-06）

- [ ] 4.1 在 `primitives.css` 补充语义宽度（`sl-w-xs/sm/md/lg/full`）、间距（`sl-mt-*`/`sl-mb-*`）与弹性布局工具类（`sl-inline`、`sl-inline--between`、`sl-stack`、`sl-flex-1` 等）
- [ ] 4.2 重构 Top 10 文件（`EvalRoundDetailPage`、`ExperimentsDetailPage`、`CasesClusterDetailPage`、`AdminTelemetryPage`、`EvalGatesPage`、`RulesPipelineDetailPage`、`EvalCalibrationPage`、`AdminAuditPage`、`RulesRulesetDetailPage`、`RulesAiAnswersPage`）静态布局 `style="..."`，保留动态 `:style` 绑定，测试验证静态行内样式减少 ≥70%

## 5. 集成验证与文档同步

- [ ] 5.1 运行需求文档全部静态扫描（`<select`、`sl-grid--[23]`、`sl-segmented|<AppInput|<AppButton` 为 0）与 `pnpm --filter @verqua/web typecheck`、`pnpm --filter @verqua/web build`、`pnpm --filter @verqua/web test` 全量通过
- [ ] 5.2 启动前后端在浏览器抽查核心页面（管线详情基础信息三列对齐、评测轮次筛选栏、沙箱/规则集详情下拉、顶栏项目切换、zh-CN/en-US 切换 EP 文案）亮暗主题并核对无控制台报错
- [ ] 5.3 更新 `AGENTS.md` 全局 UX 规范底座（统一 Element Plus 控件栈、FilterBar、双档高度与红线约束）与 `DESIGN.md` 组件实现约定，运行 `openspec validate ui-consistency-and-style-polish --strict` 通过

## Workflow follow-up

- 用户审阅并确认后执行 `openspec archive ui-consistency-and-style-polish` 同步主规格并归档变更。
