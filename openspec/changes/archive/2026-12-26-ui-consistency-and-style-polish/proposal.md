# Proposal

## Why

控制台目前混用原生 HTML 控件、自研 `AppButton`/`AppInput`/`.sl-*` 包装与 Element Plus 三套体系，导致下拉弹层外观割裂、中文界面漏出英文 `"Select"`、小尺寸输入框被覆写成 36px、多列表单因底部对齐错位，以及列表筛选栏双分段控件对撕和筛选容器各自为政。依据 `docs/ui-consistency-and-style-polish-requirements.md` 与 `/DESIGN.md`，统一收敛到经 `el-overrides.css` 桥接的 Element Plus 单一控件栈。

## What Changes

- 多列表单网格改为顶部对齐（`align-items: start`），新增行末操作对齐工具类，清理局部 `.sl-grid--2` / `.sl-grid--3` 自定义栅格漂移，固定字段标签行高。
- 接入响应式 Element Plus 全局 locale（`ElConfigProvider` 随 `zh-CN`/`en-US` 切换），为全部 `ElSelect` 补齐业务语义化 i18n `placeholder` 并修复空值默认项展示。
- 淘汰全部 108 处原生 `<select>`（21 个文件），统一迁移为 `<ElSelect>` + `<ElOption>`（含顶栏项目切换器），移除 `.sl-select` 样式；同步将无 `data-test` 的场景补齐语义占位与紧凑档尺寸。
- 升级 `ui-kit/FilterBar.vue` 为三段式（`#primary` / 默认槽 / `#actions`）无卡片包裹工具条；重构 `EvalRoundsPage` 双分段控件（`targetFilter` 改为 `ElSelect` 并使用独立 `targetAll` 文案），14 个列表页筛选栏统一迁入 `FilterBar`；淘汰 `.sl-segmented`（`ExperimentCreateDialog` 与 `TimeRangeFilter` 改用 `ElRadioGroup` + `ElRadioButton`）。
- 修复 `el-overrides.css` 控件高度覆写，显式区分 small（28px）/ default（36px）/ large（42px）及对应分段器总高；迁移 `AppInput`（删除组件）、`AppButton`（删除组件）、原生 `<input class="sl-input">` 与业务 `<button class="sl-button">` 为 `ElInput`/`ElInputNumber`/`ElButton`（路由链接保留 `RouterLink` 或 `ElButton` 跳转）。
- 在 `primitives.css` 补充高频宽度/间距/弹性语义工具类，清理 Top 10 行内样式重灾区文件 ≥70% 的静态布局 `style="..."`（保留动态数据绑定样式）。
- 同步适配受组件迁移影响的单元测试辅助函数（保持断言强度与 `data-test` 选择器），并更新 `AGENTS.md` 与 `DESIGN.md` 控件栈规范说明。

## Capabilities

### New Capabilities
- `web-console/ui-consistency`: 定义 Web 控制台基础表单/筛选控件栈、尺寸档位、多列对齐、筛选栏分层、组件库国际化与占位符、静态布局工具类的统一行为规范。

### Modified Capabilities

（无：既有规格未强制原生 `<select>` / `.sl-select` / `AppButton` 行为，新增能力独立承载本次收敛约束。）

## Impact

- 影响范围仅限 `apps/web/src`（`.vue` 页面/组件、`ui-kit/`、`locales/`、`test/helpers.ts` 与 `*.test.ts`）、`AGENTS.md`、`DESIGN.md` 与 OpenSpec 文档。
- 不改后端 API、数据库 Schema、路由结构、模块开关或 `data-test` 标识语义。
- 删除 `ui-kit/AppInput.vue` 与 `ui-kit/AppButton.vue` 并从 `ui-kit/index.ts` 移除导出；`TimeRangeFilter` 对外 props/emits/`data-test` 契约保持兼容。
- 新增 i18n key 同步维护 `zh-CN` 与 `en-US`（含 `locales/ux/*`），满足 `i18n.test.ts` 键集合与占位符一致性校验。
