# Design

## Context

See `proposal.md` for motivation. 当前 `apps/web` 已有 Field Instrument 视觉 tokens、Element Plus 桥接与重做的落地页/登录页/总览视觉壳，但导航仍只有模块名、关键页面仍是大段纵向卡片、状态与告警类型直接渲染后端枚举，且页面内仍有约 160 处内联样式。路由、`data-test` 选择器、API 客户端与模块/Admin 守卫已有完整测试覆盖，重构必须在这些约束内完成。

## Goals / Non-Goals

**Goals:**
- 让用户在任意模块知道「当前闭环阶段 + 下一步去哪」。
- 将总览、新建实验、实验详情、规则沙箱、问题簇详情、评测轮次详情改造成任务导向工作区，减少纵向冗长与主次不分。
- 用统一映射消除已知后端枚举的裸露英文展示。
- 用共享布局类替换重构页面的内联样式，补齐窄屏降级与新增单测。

**Non-Goals:**
- 不改后端 API、数据库 Schema、路由表或权限守卫。
- 不引入新的状态管理或 UI 框架，不重做落地页与登录页。
- 不把所有 24 个页面逐页重写；保持未重构页面在新设计系统下可用。
- 不改变现有 `data-test` 选择器的语义与已有业务操作行为。

## Decisions

### 1. 闭环阶段元数据放在导航层，壳层统一消费
在 `navigation.ts` 增加每个模块的闭环阶段描述（`stageIndex`、`nextStage` 与下一步文案 key），`AppLayout` 把当前模块元数据传给 `AppShell` 的侧栏 footer slot 渲染“当前阶段 · 下一步：xxx”链接。仅当下一阶段模块已启用时渲染链接；`overview` 与 `admin` 显示通用闭环入口或隐藏。
- **理由**：不新增路由即可落地；导航测试只校验 `.sl-nav__link` 文本，footer 用独立 `.sl-loop-next` 类不会破坏现有断言。
- **备选**：新增独立“闭环工作台”路由——改动大、与既有模块 IA 重叠，不采用；把阶段写进 locale 字符串在前端解析——脆弱，不采用。

### 2. 总览下一步建议用纯函数计算
新增 `utils/nextAction.ts` 导出 `recommendNextAction(data)`，返回稳定的 key、目标路由、数量与文案 key；优先级为 alerts → suggestions → attributions → recentRuns → clear。组件只负责渲染与 `router-link`。
- **理由**：优先级规则可单测、无 Vue 依赖；后续可在其他页面复用。
- **备选**：在模板里写一串 `v-if`——难测试且容易与文案漂移。

### 3. 状态/标签映射集中管理
新增 `utils/labels.ts`，为已知枚举集合（Autopilot run status、gate status、cluster status、experiment decision、alert severity、common modes 等）提供键名解析与统一回退；页面统一使用 `t()` 或映射函数。对测试可能依赖的原始值，保留在 `title` 或详情字段中，只改变可见标签。
- **理由**：避免每个页面各写一个 `statusLabel` 且漏翻译；可集中补单测。
- **备选**：逐页零散补 locale 判断——重复且无法保证一致性。

### 4. 页面工作区布局采用共享 CSS Grid 类，保留全部 DOM
在 `primitives.css` 增加 `.sl-workspace`（主区 + 侧栏两列）、`.sl-workspace__main`、`.sl-workspace__rail`、`.sl-section-head`、`.sl-toolbar` 等；窄屏（≤1080px 或 ≤760px 按密度）降级单列，侧栏 `position: sticky` 仅桌面生效。
- **新建实验**：主区包含现有全部表单（目标/AI 规划、实验设置、查询集、分组）；右侧 `summary rail` 用已有响应式状态实时计算名称、实验层、流量区间、零结果护栏、分组数、校验错误与创建按钮。**不做分步向导**，避免隐藏字段破坏既有测试直接操作输入的路径。
- **实验详情**：用 `ElTabs` 组织「报告与对比 / 护栏告警 / AI 解读与结题」，默认报告；Element Plus Tabs 默认保留所有 pane 的 DOM，因此既有全链路测试仍可找到并操作隐藏 pane 内的控件；页头操作保持可见。
- **规则沙箱**：把现有「AI 规则建议」与「实时沙箱预览」两个 card 放进 `.sl-workspace` 左右两栏，结果区域放在预览栏内并占主导宽度；小屏自然堆叠。
- **问题簇详情 / 评测轮次详情**：KPI 与归因/下一步放主区顶部；生命周期、成员表、事件时间线放入下方次级区或侧栏；用 `WorkflowGuide` 展示阶段与下一步操作。
- **备选**：为新建实验做严格分步向导——交互更线性但会隐藏字段、增加测试改造成本且用户需来回跳步，不采用；用 Tab 隐藏未激活内容——若使用 `lazy` 会破坏测试与深链，不采用。

### 5. 详情页闭环指引组件
新增 `ui-kit/WorkflowGuide.vue`：接收当前阶段、步骤状态与 slots，展示阶段轨迹与下一步动作链接/按钮位；`eval-round-detail`、`cases-cluster-detail`、`experiments-detail` 使用它。样式复用 tokens，不耦合 API。
- **理由**：三处详情页共享同一阶段语言，视觉一致；组件纯 props/slots，符合 ui-kit 约定。
- **备选**：每页复制一串 chip——重复且样式会漂移。

### 6. 测试与验证策略
- 新增单测：`utils/nextAction.test.ts`、`utils/labels.test.ts`、`ui-kit` 的 `WorkflowGuide` 渲染测试；页面结构测试断言新建实验摘要实时更新、总览下一步建议优先级、实验详情 tabs 保留 DOM、沙箱并排容器存在。
- 现有 58 个 Web 测试全部保持通过；`typecheck`、`build` 作为门禁。
- 用真实浏览器复核桌面（1000px 当前环境）与窄屏布局、亮暗主题、交互跳转与无控制台错误。
- 源文件静态检查辅助确认重构页面不再新增内联布局 `style`（保留表格 `width:100%` 等必要写法除外）。

## Risks / Trade-offs

- [实验详情使用 Tab 后既有测试或用户找不到隐藏内容] → 不使用 `lazy`，所有 pane 默认挂载；页头保留核心操作；在真实浏览器验证切换与测试通过。
- [中文标签映射改变既有测试断言] → 先检查 `experiments-flow` / `cases-rules-flow` / `pages.test` 是否断言原始枚举文本；对必须保留的原始值放到 `title` 或辅助字段，不断言破坏。
- [摘要侧栏在窄屏挤压表单] → 断点降级单列并让侧栏排到主区之后或之前（摘要放顶部紧凑显示），用浏览器布局检查。
- [总览新增优先级区导致信息重复] → 行动队列保留每行入口，主建议只突出最高优先级一条，避免重复大段文案。
- [重构范围大，可能破坏 `data-test`] → 逐页保留原选择器与事件处理器，只调整模板容器与布局；每步运行 Web 测试。
- [内联样式清理不彻底] → 限定到本次重构页面；未重构页面的遗留 inline style 不在本变更范围，后续单独清理。

## Migration Plan

1. 在新分支（当前 `feat/frontend-redesign` 上继续或另开分支）按 `tasks.md` 顺序实施；先加工具函数与测试，再改共享组件/导航，最后逐页重构。
2. 每个阶段运行 `pnpm --filter @verqua/web test` 与 `typecheck`；全部完成后运行 `build` 与浏览器实测。
3. 回滚策略：本变更无数据迁移与后端变更，可按文件/提交回退；保留既有路由与选择器使回滚安全。
4. 完成并验证后运行 `openspec archive redesign-frontend-closed-loop-ux`，把两个新 capability 合并进 `openspec/specs/`，并同步 `AGENTS.md` 与 `verqua-architecture.md`。

## Open Questions

（无阻塞性未知项；若实施中发现既有测试直接断言原始英文枚举，将在 `utils/labels.ts` 回退策略与 `title` 保留中解决，不改变规格。）
