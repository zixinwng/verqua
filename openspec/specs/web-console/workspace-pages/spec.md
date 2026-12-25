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
重构 MUST 保留现有路由路径、查询参数深链、后端 API 依赖契约、租户模块开关守卫与 Admin 角色守卫；除本变更明确要求的行为变更（3 步评测向导、`query_set_id` 导出、分组侧栏与状态驱动单主操作）外，既有 `data-test` 标识与交互 MUST 保留或迁移到新的菜单中继续可用，对应 Web 测试 MUST 同步更新并全部通过。
#### Scenario: 既有功能测试全部通过
- **WHEN** 执行 `pnpm --filter @verqua/web test`
- **THEN** 与新行为相关的既有测试和新增测试全部通过，且 `pnpm --filter @verqua/web typecheck` 与 `pnpm --filter @verqua/web build` 成功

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

### Requirement: Experiments new page route context prefill and structured controls
新建实验页 MUST 从路由参数 `project_id`、`cluster_id`、`query_set_id`、`ruleset_version`、`pipeline_profile`、`pipeline_version` 预填上下文：`ruleset_version` 同时进入规划器输入与实验组 `variants[1].ruleset_version`，pipeline 预填实验组绑定，query set 以名称/版本/查询数结构化展示并随创建提交 `query_set_id`，关联簇随创建提交 `cluster_ids`；`project_id` 作用于数据加载与提交。唯一实验层自动预选。原始查询集 JSON 与分组 `algorithmParams` JSON 默认折叠在 `<details>` 高级区，同时保留现有 `data-test` 选择器。

#### Scenario: Route context prefills planner, treatment variant and linked entities
- **WHEN** 用户打开 `/experiments/new?project_id=proj-1&ruleset_version=rp-main-v1&pipeline_profile=alt&pipeline_version=pl-alt-v2&cluster_id=clu-1&query_set_id=qs-1`
- **THEN** 规划器输入与 `experiment-variant-ruleset-1` 均为 `rp-main-v1`，实验组 pipeline 绑定为 `alt::pl-alt-v2`，页面展示问题簇 `clu-1` 与查询集 `qs-1` 的结构化摘要，且创建请求包含 `project_id: "proj-1"`、`query_set_id: "qs-1"`、`cluster_ids: ["clu-1"]` 以及实验组 `ruleset_version: "rp-main-v1"`

#### Scenario: Sole layer is auto-selected
- **WHEN** 当前项目只返回一个实验层
- **THEN** 实验层下拉框自动选中该层并加载该层的桶位占用

#### Scenario: Raw JSON editors are collapsed by default
- **WHEN** 新建实验页渲染完成
- **THEN** 查询集原始 JSON 与分组 `algorithmParams` 的容器是未设置 `open` 的折叠 `<details>` 高级区，但保留的 `experiment-query-set` 与 `experiment-variant-algorithm-params-*` `data-test` 字段仍可操作并参与提交

### Requirement: Layer bucket occupancy visualization and auto-allocation
新建实验页 MUST 在流量区间上方按当前实验层展示桶位占用条（占用/空闲分段与占用实验标签），并在实验层或范围变化时刷新；提供「自动分配空闲区间」按钮把选中范围设为无冲突空闲区间；当当前范围与运行中或暂停实验重叠时显示冲突提示并阻止提交；提交冲突 `409 bucket_conflict` 显示本地化冲突错误。

#### Scenario: Occupancy bar renders segments and occupied experiments
- **WHEN** 所选实验层的占用接口返回一个占用 `0-2000` 的运行中实验与其余空闲区间
- **THEN** 页面渲染占用/空闲分段条、占用实验名称与 `0-2000` 范围文案

#### Scenario: Auto-allocate selects a free range and stays in sync with percentage inputs
- **WHEN** 用户点击「自动分配空闲区间」且存在宽 `2000` 的空闲区间 `2000-4000`
- **THEN** 原始桶号变为 `2000`/`4000`，百分比输入与滑块同步为 `20`/`40`

#### Scenario: Overlapping range blocks submission
- **WHEN** 用户填写的区间与占用接口返回的运行中或暂停实验重叠
- **THEN** 页面显示本地化桶位冲突错误、不发送创建请求，并在服务端返回 `409 bucket_conflict` 时展示冲突实验信息

### Requirement: Multi-guardrail creation controls
新建实验页 MUST 提供结构化多维护栏配置：零结果率上限（保留 `experiment-guardrail-zero-result-max`）、P95 延迟上限（ms）、CTR 最大相对跌幅（%）、错误率上限（%）与「严重越界自动暂停实验」开关；校验范围并随创建载荷提交 `guardrail_p95_latency_max_ms`、`guardrail_ctr_drop_max_rel`、`guardrail_error_rate_max`、`guardrail_auto_pause`；AI 方案应用时填充其零结果阈值并保留其他手动配置。

#### Scenario: Structured guardrail values submit normalized payload
- **WHEN** 用户填写 P95 延迟上限 `500`、CTR 最大跌幅 `10`（%）、错误率上限 `2`（%）并开启自动暂停后提交
- **THEN** 创建请求包含 `guardrail_p95_latency_max_ms: 500`、`guardrail_ctr_drop_max_rel: 0.1`、`guardrail_error_rate_max: 0.02` 与 `guardrail_auto_pause: true`

#### Scenario: Invalid guardrail values block submit with localized message
- **WHEN** 用户输入的 CTR 跌幅或错误率超出 `0-100%` 或 P95 延迟非正数
- **THEN** 摘要侧栏与表单显示对应的本地化校验错误并阻止创建请求

### Requirement: Experiment detail runtime controls and lifecycle audit
实验详情页 MUST 对 `running` 实验提供「暂停实验（紧急止血）」与「调整流量」，对 `paused` 实验提供「恢复运行」与「调整流量」，通过居中 `ElDialog` 收集必填原因与确认（扩量支持 5% / 20% / 50% / 自定义百分比），调用暂停/恢复/扩量接口并刷新状态；页面展示生命周期事件时间线（事件、原因、操作人、时间与桶位范围）。既有启动、刷新、结题、发送到评测按钮与 `data-test` 选择器 MUST 保留。

#### Scenario: Pause requires reason in a centered dialog
- **WHEN** 用户在运行中实验点击暂停、未填写原因就确认，随后填写原因并确认
- **THEN** 空原因显示校验错误且不调用接口；填写原因后调用暂停接口并展示更新后的 `已暂停` 状态与新的生命周期事件

#### Scenario: Ramp presets call ramp endpoint with traffic percentage
- **WHEN** 用户在扩量弹窗选择 `50%` 预设并填写原因后确认
- **THEN** 前端调用 `POST /api/experiments/experiments/:id/ramp` 并发送 `{ traffic_pct: 50, reason }`，成功后刷新实验范围与变体子区间

#### Scenario: Lifecycle timeline renders audit records
- **WHEN** 生命周期接口返回暂停、恢复或扩量记录
- **THEN** 页面时间线按时间展示本地化事件名称、原因、操作人、时间与桶位范围

### Requirement: Experiment detail statistical rigor and trend chart
实验详情页 MUST 在分组对比表展示相对对照组 Lift（Δ%）、95% 置信区间、p-value 与本地化显著性标签（显著正向/显著负向/不显著/样本不足，对照组显示基准），显示样本量进度条（当前/所需样本与 α / Power / MDE，无法估算时显式说明），提供轻量 SVG 折线趋势图并支持 day/hour 粒度与 CTR/CVR/零结果率切换和图例；顶部 KPI 优先使用报告 `summary` 的一致口径，缺失时回退为曝光加权而非简单平均，零分母/小样本不得显示伪造数值。

#### Scenario: Variant table shows lift, CI, p-value and significance label
- **WHEN** 报告返回 treatment 的 `relative_lift: 0.5`、置信区间、`p_value: 0.0007` 与 `significance: "significant_positive"`
- **THEN** 对比表展示 Lift `+50.00%`、置信区间、p-value 与「显著正向」徽标，对照组行显示基准标签

#### Scenario: Small sample and unavailable sample size are honest
- **WHEN** 报告返回 `significance: "insufficient_sample"` 与 `sample_size.required_total: null`
- **THEN** 表格显示「样本不足」且不显示伪造的显著性数值，样本量进度区显示无法估算说明而不是 0% 进度

#### Scenario: Trend chart toggles metric and granularity
- **WHEN** 用户在趋势图切换粒度到 `hour` 并切换指标为零结果率
- **THEN** 前端以 `granularity=hour` 请求报告并渲染包含对照组/实验组图例的 SVG 折线图与对应数据点

#### Scenario: Summary KPIs use pooled server values
- **WHEN** 报告包含 `summary` 且其 MRR 与前端旧简单平均不同
- **THEN** `experiment-kpi-mrr` 等 KPI 展示 `summary` 的精确值；缺少 `summary` 时回退为曝光加权 MRR 等一致口径

### Requirement: Experiment detail conclusion dialog context
实验详情页结论弹窗 MUST 自动带出实验关联问题簇（多选、显示标题与 ID，加载失败降级为已保存 ID）与各分组 `ruleset_version`/pipeline 版本只读摘要，移除主路径中手填逗号 Cluster ID 与原始 JSON 输入（原始证据 JSON 仅保留在默认折叠的高级区）；提交仍发送 `human_confirmed`、顶层 `cluster_ids` 与 `evidence.cluster_ids`。

#### Scenario: Conclusion dialog auto-populates linked clusters and variant versions
- **WHEN** 用户打开关联了 `clu-1` 且 treatment 绑定 `rp-main-v1` 的实验结题弹窗
- **THEN** 问题簇多选默认选中 `clu-1` 并展示其标题，弹窗只读展示 `rp-main-v1` 等版本摘要，提交请求包含 `cluster_ids: ["clu-1"]` 与 `evidence.cluster_ids: ["clu-1"]` 及结构化备注

#### Scenario: Cluster list failure degrades to saved IDs
- **WHEN** 加载项目问题簇列表失败
- **THEN** 弹窗仍显示并选中实验保存的关联问题簇 ID，用户仍可提交结论

### Requirement: Rollout closure actions and send-to-eval entity IDs
`rollout` 确认后展示结题联动区：提供「一键全量生效」按钮通过现有发布/管线激活接口激活 `published_experiment` 胜出版本，未审批版本仅展示状态并链接 `/rules/releases` 不得绕过审批；展示关联簇状态并可通过 Cases 状态接口推进为 `verified`（待验证）。`rollback`/`investigate` 点击发送到评测 MUST 仅传递 `experiment_id`、`cluster_id`、`query_set_id` 等实体 ID（默认 `create=1`），不得在 URL 中拼接 queries JSON。

#### Scenario: Rollout links to activation contracts without bypassing approval
- **WHEN** 结题提交后胜出规则版本处于 `published_experiment`
- **THEN** 联动区展示胜出变体版本与关联簇并提供「一键全量生效」按钮调用激活接口；若版本处于 `pending_approval` 或 `draft`，仅展示状态与 `/rules/releases` 链接且不调用激活接口

#### Scenario: Linked cluster can be advanced to verification
- **WHEN** 用户点击联动区的「标记关联簇为待验证」
- **THEN** 前端对每个关联簇调用 `POST /api/cases/clusters/:id/status` 并发送 `{ status: "verified" }`，成功后刷新簇状态

#### Scenario: Send to eval passes entity IDs only
- **WHEN** 用户在已结题实验点击「发送到评测验证」
- **THEN** 路由跳转到 `/eval/rounds`，查询参数包含 `experiment_id`、`cluster_id`、`query_set_id` 与 `create=1`，不包含 `queries` 或 JSON 字符串

### Requirement: Experiment list summary information
实验列表页 MUST 将桶号区间格式化为 `P% (start-end)`（如 `50% (0-5000)`），并展示绑定策略版本（`ruleset_version` 与 pipeline version）、运行天数、核心指标 Lift 预览（指标、Δ%、p-value/显著性）与护栏健康状态徽标；数据来自 `GET /api/experiments/summaries`（按 `project_id`/`layer_id` 过滤），接口缺失或失败时降级为从实验行派生的信息且保持可操作；保留既有列表、实验层抽屉与启动 `data-test` 选择器。

#### Scenario: List row shows formatted traffic and summary badges
- **WHEN** 实验列表返回范围为 `0-5000` 的实验以及包含策略版本、运行天数、Lift 与 `critical` 护栏健康的摘要
- **THEN** 表格行展示 `50% (0-5000)`、绑定版本、`N 天`、Lift 预览与「严重」护栏健康徽标

#### Scenario: Summary endpoint failure degrades gracefully
- **WHEN** 摘要接口失败或缺失摘要条目
- **THEN** 列表仍展示实验与 `P% (start-end)` 流量格式、从变体派生的绑定版本，并在缺失字段显示 `—` 而不报错阻塞

### Requirement: Guardrails page filtering, handling and one-click pause
护栏与结题页 MUST 支持按状态（`open`/`acknowledged`/`resolved`）与严重程度筛选并携带参数刷新列表，以中文业务标签展示告警类型、严重程度、建议结论与状态并保留原始枚举注解以兼容既有测试；提供确认告警（`PATCH /alerts/:id` status=acknowledged）、标记已处理（resolved）与「一键暂停实验」操作（居中 `ElDialog` 填写原因，调用 `POST /alerts/:id/pause-experiment`），操作后刷新并提示；切换项目自动刷新。既有 `guardrail-detail-link-*` 等 `data-test` 选择器 MUST 保留。

#### Scenario: Status and severity filters request filtered alerts
- **WHEN** 用户在护栏页选择状态 `open` 与严重程度 `critical`
- **THEN** 列表请求携带 `status=open&severity=critical` 与当前 `project_id` 并仅展示匹配告警

#### Scenario: Acknowledge and resolve actions update alert state
- **WHEN** 用户点击某条待处理告警的「确认告警」或「标记已处理」
- **THEN** 前端调用 `PATCH /api/experiments/alerts/:id` 发送对应 `status` 并展示更新后的状态标签与成功提示

#### Scenario: One-click pause confirms with reason in a centered dialog
- **WHEN** 用户在严重告警行点击「一键暂停实验」、填写原因并确认
- **THEN** 前端打开居中 `ElDialog`，确认后调用 `POST /api/experiments/alerts/:id/pause-experiment` 并刷新告警与实验状态

### Requirement: Console localization and compatibility
所有新增文案 MUST 同步写入 `apps/web/src/locales/zh-CN.ts` 与 `apps/web/src/locales/en-US.ts`（键集合与插值占位符完全一致，`en-US` 不得残留中文），页面、组件与工具中不得硬编码中文；新增确认表单统一使用居中 `ElDialog`；API DTO 与手写客户端 `src/api/types.ts`、`src/api/client.ts` 及测试 MUST 同步，保留既有路由路径、模块/管理员守卫与 `data-test` 选择器。

#### Scenario: Terminology and locale guards stay green
- **WHEN** 执行 `pnpm --filter @verqua/web test`
- **THEN** `terminology.test.ts` 确认页面源码无硬编码中文，`i18n.test.ts` 确认 `zh-CN`/`en-US` 键集合与占位符一致且 `en-US` 无中文，客户端测试覆盖新增端点与类型

#### Scenario: Existing selectors and guards remain intact
- **WHEN** 现有实验流程同步测试与模块守卫测试运行
- **THEN** 既有 `data-test` 选择器、`experiments` 模块 `meta.module` 守卫、路由路径与管理员守卫保持有效

### Requirement: Unified Multi-Tab Detail Page Skeleton
Complex entity detail pages across the console (`ExperimentsDetailPage`, `EvalRoundDetailPage`, `RulesRankingModelDetailPage`, `CasesClusterDetailPage`) SHALL follow a unified skeleton: `PageHeader` → compact single-line summary/status bar → top standard `ElTabs` synchronized with the URL `?tab=` query parameter.

#### Scenario: Multi-tab detail pages persist tab via query string
- **WHEN** a user selects a tab on any unified detail page and reloads the URL
- **THEN** the URL reflects `?tab=<key>` and the same tab remains active after reload

### Requirement: Ranking Model Detail Four-Tab Layout and Bindings View
`RulesRankingModelDetailPage` SHALL expose four `ElTabs` (`overview` default, `versions`, `jobs`, `bindings`) synced with `?tab=`. `overview` SHALL add a model configuration summary card; `bindings` SHALL render `bound_endpoints` (with health, latency, deploy and test actions) and `bound_pipelines` (with links to `/rules/pipelines/:id`) and empty-state CTAs.

#### Scenario: Bindings tab displays endpoints and linked pipelines
- **WHEN** `getModelDetail` returns bound endpoints and bound pipelines and the user opens `?tab=bindings`
- **THEN** both lists render with status badges, endpoint actions, and a clickable link to `/rules/pipelines/:profile_id`

### Requirement: Problem Cluster Detail Four-Tab Layout
`CasesClusterDetailPage` SHALL keep `PageHeader`, the window bar, and four KPI tiles above four `ElTabs` (`overview` default, `samples`, `routing`, `events`) synced with `?tab=`. Clicking the cases KPI tile SHALL activate `samples`, scroll to, and highlight the members section.

#### Scenario: Clicking cases KPI navigates to samples tab
- **WHEN** a user opens a cluster detail page on `overview` and clicks the cases count KPI tile
- **THEN** the active tab switches to `samples`, scrolls to the members section, and applies the highlight state

### Requirement: Eval Gate Detail Top Configuration Summary Card
`EvalGateDetailPage` SHALL render a compact two-row gate run configuration card between `PageHeader` and the KPI grid displaying trigger source (ruleset/pipeline version with link), baseline and candidate round links, query set name/id and environment, gate mode, and threshold preset tier (`relaxed`, `standard`, `strict`, or `custom`), while preserving the bottom `source_ref` and collapsed raw JSON disclosure.

#### Scenario: Gate detail surfaces run configuration above KPIs
- **WHEN** a user opens `/eval/gates/:id`
- **THEN** the gate run configuration card appears above the KPI grid with clickable round and release links and the derived threshold tier
