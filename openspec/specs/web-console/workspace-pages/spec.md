# web-console/workspace-pages Specification

## Purpose

定义 Verqua 控制台中高负载工作页面的组织方式、可读状态文案与样式维护约束，使页面从平铺卡片的调试面板转变为以用户任务为中心、可扫描、可响应式降级的工作台。

## Requirements

### Requirement: 新建实验工作台
新建实验页 MUST 采用主工作区加实时摘要侧栏的布局：主区包含目标与 AI 规划、实验设置、查询集与分组；摘要侧栏 MUST 实时展示名称、实验层、流量区间、零结果护栏、分组数量、校验错误与创建按钮。窄屏下 MUST 降级为单列。
#### Scenario: 摘要随表单输入实时更新
- **WHEN** 用户在新建实验页填写实验名称、流量区间或调整分组
- **THEN** 摘要侧栏同步显示最新名称、流量区间与分组数量

#### Scenario: 校验错误在摘要侧栏可见且可提交前拦截
- **WHEN** 用户缺少必填字段或多于一个对照组并点击创建
- **THEN** 摘要侧栏显示阻止创建的错误消息，且不会发送创建请求

### Requirement: 实验详情任务分组
实验详情页 MUST 将指标报告与分组对比、护栏告警、AI 解读与结题分到清晰的任务区域（Tab 或分栏），同时保持状态、刷新、填写结题结论与发送到评测验证在首屏可达；所有原有数据区 MUST 继续渲染在页面 DOM 中。
#### Scenario: 实验详情默认展示报告与对比
- **WHEN** 用户打开实验详情页
- **THEN** 默认区域可见曝光量、点击率、转化率、零结果护栏和分组对比表，且「填写结题结论」「发送到评测验证」操作可见

#### Scenario: 切换到护栏告警区域
- **WHEN** 用户在实验详情页切换到护栏告警区域
- **THEN** 页面展示告警表格或空状态，且不会丢失已加载的报告与 AI 解读内容

### Requirement: 规则沙箱并排工作台
规则沙箱页在宽屏 MUST 以主工作台展示「管线与规则回放配置」（支持选择管线及其草稿或已发布版本、绑定的多个规则集或临时规则、环境与查询）与「回放结果与阶段轨迹」（前后 Diff、新进/上升/下降/拦截条目、跨规则集冲突与逐阶段 `stage_traces`）；AI 规则建议 MUST 收口到次级 Tab 或弹窗中，同时保留 `?cluster_id=` 深链自动切换/预填能力。窄屏下 MUST 堆叠为单列。

#### Scenario: 宽屏并排展示建议与预览
- **WHEN** 用户在宽屏视口打开 `/rules/sandbox`
- **THEN** 主工作台左右并排展示回放配置（管线草稿/版本、规则集与查询）与回放结果区，AI 规则建议作为次级 Tab/弹窗入口保留在工作台内且可一键切换

#### Scenario: 沙箱预览结果保持在可见主区
- **WHEN** 用户选择指定管线（草稿或已发布版本）、输入查询并点击运行沙箱预览
- **THEN** 预览结果在主工作区右侧可见展示，包含重写查询、结果变化、`applied_rulesets`、跨规则集冲突与逐阶段 `stage_traces`

#### Scenario: 从问题簇深链打开 AI 规则建议
- **WHEN** 用户携带 `?cluster_id=<id>` 参数打开 `/rules/sandbox`
- **THEN** 页面保留并自动预填该问题簇 ID，用户可在 AI 规则建议 Tab/弹窗中生成、审查、采纳或忽略规则建议

#### Scenario: 窄屏下工作区降级为单列
- **WHEN** 用户在 390px 宽度打开 `/rules/sandbox`
- **THEN** 配置区与结果区堆叠为单列，页面不出现整体横向滚动

### Requirement: 问题簇与评测轮次详情任务层级
问题簇详情与评测轮次详情 MUST 将主任务（归因与修复动作 / 评测概览与下一步）放在主视觉层级，将生命周期、成员表、事件时间线等辅助信息放入次级区域，并保留所有既有操作和 `data-test` 选择器。
#### Scenario: 问题簇详情主次分明
- **WHEN** 用户打开问题簇详情页
- **THEN** 首屏可见阶段导航、KPI、归因卡片与主要操作，成员列表与生命周期事件位于其后的次级区域

#### Scenario: 评测轮次详情首屏可见下一步
- **WHEN** 用户打开评测轮次详情页
- **THEN** 页头展示当前阶段与下一步建议，且预标注、完成本轮与标签页切换仍可操作

### Requirement: 状态与技术枚举可读化
界面中已知的后端状态、严重程度、结论、模式、告警类型与角色枚举 MUST 以中文业务标签展示，不得直接裸露原始枚举字符串；ID、版本号、查询词与用户输入内容 MUST 保持原值。
#### Scenario: 自动修复运行状态展示中文标签
- **WHEN** 自动修复运行返回 `status: "waiting_gate"`
- **THEN** 页面与总览最近运行列表展示「等待门禁」而非 `waiting_gate`

#### Scenario: 实验告警类型与严重程度展示中文标签
- **WHEN** 实验告警返回 `alert_type: "zero_result_guardrail"` 与 `severity: "critical"`
- **THEN** 实验详情告警表展示对应中文告警类型与「严重」标签，原始 ID 字段不受影响

### Requirement: 重构页面的样式与响应式约束
本次重构涉及的总览、新建实验、实验详情、规则沙箱、问题簇详情与评测轮次详情 MUST 使用共享布局样式类而非新增内联布局 `style`，并在 1000px 与 390px 宽度下保持主要内容无横向页面溢出、操作按钮可换行。
#### Scenario: 窄屏下工作区降级为单列
- **WHEN** 用户在 390px 宽度打开新建实验页或规则沙箱页
- **THEN** 主区与侧栏/并排列堆叠为单列，页面不出现整体横向滚动

### Requirement: 既有契约与守卫保持兼容
重构 MUST 保留现有路由路径、`data-test` 标识、后端 API 调用契约、租户模块开关守卫与 Admin 角色守卫，现有 Web 测试套件 MUST 继续全部通过。
#### Scenario: 既有功能测试全部通过
- **WHEN** 执行 `pnpm --filter @verqua/web test`
- **THEN** 原有与新增测试用例全部通过，且 `pnpm --filter @verqua/web typecheck` 与 `pnpm --filter @verqua/web build` 成功

### Requirement: Experiment Pause and Resume Controls
The experiment detail page SHALL show a `暂停实验` action when status is `running` with a second confirmation explaining assignment stops, and a `恢复实验` action when status is `paused`. Confirming pause or clicking resume SHALL call the corresponding API and refresh state.

#### Scenario: Pausing from the detail page requires confirmation
- **WHEN** an operator clicks 暂停实验 on a running experiment and confirms the warning
- **THEN** the page calls the pause endpoint, shows the paused status and replaces the action with 恢复实验

#### Scenario: Cancelling pause sends no request
- **WHEN** an operator clicks 暂停实验 and cancels the confirmation
- **THEN** no pause request is sent and the experiment stays running

#### Scenario: Resuming from the detail page
- **WHEN** an operator clicks 恢复实验 on a paused experiment
- **THEN** the page calls the resume endpoint and restores the running status and pause action

### Requirement: Experiment Lift Significance and Trend Visuals
The variant comparison table SHALL show each treatment arm's signed relative CTR and CVR lift, p-value and a significance badge labeled 显著正向 / 显著负向 / 不显著 / 样本不足 (control shown as baseline). The report tab SHALL render a dependency-free trend chart from `daily_series` distinguishing control and treatment variants, with an empty state when no series exist.

#### Scenario: Comparison table shows lift and significance badges
- **WHEN** the report contains a treatment arm with positive significance and another with insufficient sample
- **THEN** the table shows signed relative lift percentages, p-values and the corresponding 显著正向 / 样本不足 badges while control shows baseline

#### Scenario: Daily trend chart renders series
- **WHEN** `daily_series` contains multiple dates for control and treatment
- **THEN** the report tab renders the SVG trend chart with a legend distinguishing both variants and dated points

### Requirement: De-Developerized Experiment Conclusion Dialog
The conclusion dialog SHALL use a project-scoped multi-select of problem clusters, optional structured `关键指标` and `结论备注` fields and a default-collapsed raw evidence JSON section, remaining backward compatible with existing evidence payloads.

#### Scenario: Submitting structured conclusion with selected cluster options
- **WHEN** the operator selects clusters from the project cluster options, enters key metrics and a note, and submits a conclusion
- **THEN** the request contains `decision`, `variant_key`, `reason`, `human_confirmed: true`, `cluster_ids` including the selected IDs and `evidence` with `cluster_ids`, `key_metrics` and `note`

#### Scenario: Raw JSON evidence remains compatible in advanced section
- **WHEN** the operator expands the advanced section and enters a JSON object as raw evidence
- **THEN** the submitted `evidence` includes those JSON keys merged with selected `cluster_ids` and structured fields without failing validation

#### Scenario: Cluster list unavailable still permits submission
- **WHEN** loading project clusters fails
- **THEN** the dialog remains usable with an empty cluster selector and conclusions can still be submitted without cluster ids
