# Tasks

## 1. 基础工具与共享布局

- [x] 1.1 新增 `apps/web/src/utils/labels.ts` 统一映射已知后端状态/严重程度/决策/模式/告警类型为中文标签，并新增 `labels.test.ts` 覆盖已知值、未知值回退与 ID 不翻译；运行 `pnpm --filter @verqua/web test -- labels` 通过
- [x] 1.2 新增 `apps/web/src/utils/nextAction.ts` 计算总览最高优先级下一步建议（alerts → suggestions → attributions → recentRuns → clear），并新增 `nextAction.test.ts` 覆盖全部优先级分支；运行对应 Vitest 用例通过
- [x] 1.3 在 `apps/web/src/ui-kit/primitives.css` / `shell.css` 增加共享工作区布局类（`.sl-workspace`、`__main`、`__rail`、`.sl-section-head`、`.sl-toolbar` 等）及窄屏单列降级规则；运行 `pnpm --filter @verqua/web typecheck` 与现有样式/组件测试通过

## 2. 闭环引导与总览

- [x] 2.1 在 `apps/web/src/navigation.ts` 增加模块闭环阶段与下一阶段元数据，在 `AppLayout.vue` + `AppShell.vue` 侧栏底部渲染「当前阶段 · 下一步」出口并遵守租户模块开关；在 `navigation.test.ts` 新增全模块显示下一步、下一模块未启用不渲染链接两个用例并通过
- [x] 2.2 新增 `apps/web/src/ui-kit/WorkflowGuide.vue` 阶段导航组件（展示阶段轨迹与下一步操作 slot）并导出/补充单测；运行 `pnpm --filter @verqua/web test -- ui-kit` 通过
- [x] 2.3 重构 `OverviewPage.vue`：接入 `recommendNextAction` 主建议区与数据测试标识、行动队列补明确行动文案与空闲态、最近自动修复运行使用中文状态标签，保留既有 KPI/收件箱选择器；在 `pages.test.ts` 新增主建议优先级与零待办状态断言并通过

## 3. 新建实验工作台

- [x] 3.1 重构 `ExperimentsNewPage.vue` 为「主工作区 + 实时摘要侧栏」布局：摘要展示名称/实验层/流量区间/零结果护栏/分组数量/校验错误/创建按钮，替换该页内联布局样式并保留全部既有字段与 `data-test`；在 `experiments-flow.test.ts` 或新测试新增摘要随输入更新与校验错误显示用例并通过

## 4. 实验详情与状态可读化

- [x] 4.1 重构 `ExperimentsDetailPage.vue` 为 Tab/分栏任务区（报告与对比、护栏告警、AI 解读与结题）并保留全部 pane DOM 与页头操作；原有 `experiments-flow.test.ts` 全部通过且新增区域结构断言通过
- [x] 4.2 实验详情告警表、Autopilot 运行/建议列表与总览最近运行改用 `utils/labels.ts` 中文标签映射（原始值保留在标题/辅助字段），更新并补充测试覆盖 `waiting_gate → 等待门禁`、`zero_result_guardrail` 与 `critical` 中文展示并通过

## 5. 规则沙箱与详情页任务层级

- [x] 5.1 重构 `RulesSandboxPage.vue` 为 AI 规则建议与实时沙箱预览并排工作台（窄屏堆叠单列），移除该页内联布局样式并保留全部表单/预览行为；`pages.test.ts` 及 `cases-rules-flow.test.ts` 相关用例通过
- [x] 5.2 重构 `CasesClusterDetailPage.vue`：顶部接入 `WorkflowGuide`，主任务区为 KPI + 归因卡片 + 修复动作，生命周期/成员/事件等辅助信息置于次级区，保留全部 data-test 与事件；`cases-rules-flow.test.ts` 用例通过并新增首屏结构断言
- [x] 5.3 重构 `EvalRoundDetailPage.vue`：页头下方接入 `WorkflowGuide` 展示阶段与下一步建议（含轮次状态驱动的操作提示），保留既有标签页/按钮/轮询行为；`eval-flow.test.ts` 全部通过并补充工作流指引断言

## 6. 集成验证与文档同步

- [x] 6.1 清理本次重构页面新增/残留的布局内联 `style`（保留表格宽度等必要属性），用 grep 核对重构页面仅剩必要写法，并运行 `pnpm --filter @verqua/web test` 全绿
- [x] 6.2 真实浏览器复核总览、新建实验、实验详情、规则沙箱、问题簇详情、评测轮次详情在 1000px 桌面与窄屏/暗色主题下的布局与交互，确认控制台无错误、工作区不重叠不溢出
- [x] 6.3 运行 `pnpm --filter @verqua/web test`、`pnpm --filter @verqua/web typecheck`、`pnpm --filter @verqua/web build` 并记录全部通过
- [x] 6.4 更新 `AGENTS.md` 与 `openspec/specs/verqua-architecture.md` 记录闭环引导、工作区布局与状态标签约定，核对文档与实现一致

## Workflow follow-up

- Run `openspec validate redesign-frontend-closed-loop-ux --strict` before archive.
- Archive the change with `openspec archive redesign-frontend-closed-loop-ux` so the two new capability specs merge into `openspec/specs/`.
