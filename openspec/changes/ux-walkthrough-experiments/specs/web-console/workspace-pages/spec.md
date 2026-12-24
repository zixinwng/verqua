# Spec Delta

## ADDED Requirements

### Requirement: New Experiment Centered Dialog Wizard
`/experiments/new` SHALL render a centered 820px `ElDialog` wizard with independent AI and manual modes, route prefill, zero `.sl-card` frames and no nested cards.

#### Scenario: Opening the new experiment route uses a centered dialog
- **WHEN** an operator navigates to `/experiments/new?ruleset_version=rp-main-v1&project_id=proj_demo_main`
- **THEN** a centered dialog of width `820px` opens with no right-side drawer, route-prefilled values are available, and existing create/prefill selectors render inside the dialog

#### Scenario: AI mode exposes three inputs and adopts into manual confirmation
- **WHEN** the operator stays in the default AI mode, enters an experiment goal, optional candidate version and primary metric, generates a plan from `POST /api/experiments/ai/plan`, and clicks 「采纳并核对」
- **THEN** the AI panel initially contained exactly three inputs, the plan preview renders source/hypothesis/variants/analysis/rationale/risks without card nesting, and adopting switches to manual mode on step 3 with prefilled name, description, traffic range, guardrails and variants

#### Scenario: Manual mode walks three visible steps
- **WHEN** the operator switches to manual mode and uses next/prev or clicks step indicators
- **THEN** step 1 shows basic info plus layer occupancy and the integrated traffic range control, step 2 shows variants only, step 3 shows the 2×2 guardrail grid, auto-pause switch, optional query set, collapsed raw JSON and confirm summary, and the create action is visible on the final step

#### Scenario: Modes keep independent state
- **WHEN** the operator edits manual fields, switches to AI mode, edits the AI goal, and switches back
- **THEN** manual field values and the current wizard step are preserved, while the AI goal value remains preserved when returning to AI mode

### Requirement: Experiment List Column Convergence
The experiment list SHALL converge to eight semantic columns with merged status+guardrail, traffic allocation, runtime, sticky first/last columns and graceful summary fallback.

#### Scenario: List renders eight converged columns
- **WHEN** the list loads experiments with a layer name, traffic range, summaries, guardrail health and decision
- **THEN** the table header has eight columns (`实验名称`, `状态与护栏`, `流量分配`, `绑定策略版本`, `运行时长`, `核心 Lift 预览`, `结题结论`, `操作`), the name column is pinned left with width `260px`/`min-width: 240px`, the actions column is pinned right, traffic renders `<layer> · <P% (start-end)>`, status and guardrail badges share one cell, and runtime renders `已跑 N 天 · MM-DD 创建`

#### Scenario: List degrades gracefully without summaries
- **WHEN** the summaries endpoint fails or omits an experiment
- **THEN** the row still renders from the experiment with fallback policy versions, formatted traffic allocation, `未启动 · MM-DD 创建`, missing summary fields omitted or shown as `—`, and draft start action remains available

### Requirement: Experiment Layer Management Subpage Verification
Experiment layer management SHALL remain on `/experiments/layers` with sidebar/link entry, occupancy visualization and a centered 480px create dialog opened by 「+ 新建实验层」 without any drawer.

#### Scenario: Layer page lists occupancy and opens create dialog
- **WHEN** an operator navigates from the experiment list to `/experiments/layers` and clicks 「+ 新建实验层」
- **THEN** a centered dialog opens with name/description/salt inputs and submit action, the table shows layer salt, running count and occupancy bar summary, and no drawer is rendered

## MODIFIED Requirements

### Requirement: 新建实验工作台
新建实验页 MUST 收口为居中宽弹窗（`ElDialog`，820px）向导而非独立长页面，提供互不干扰的「AI 智能创建 / 手动创建」模式切换。AI 模式首屏 MUST 仅保留实验目标、待验证版本、核心指标 3 个轻量输入与生成方案按钮，方案预览采用扁平浅灰区块（不使用嵌套卡片），点击「采纳并核对」MUST 将方案预填至手动配置并切入手动确认步骤；手动模式 MUST 为 3 步向导（基础信息与流量分配、对照组与实验组策略、护栏与目标词集），历史 URL 上下文与既有 `data-test` 选择器、创建载荷、校验规则 MUST 保留；弹窗内不得出现 `.sl-card` 外框或嵌套卡片。

#### Scenario: 摘要随表单输入实时更新
- **WHEN** 用户在弹窗手动向导中填写实验名称、流量区间或调整分组并查看第 3 步确认摘要
- **THEN** 确认摘要同步显示最新名称、所属实验层、流量区间、零结果护栏与分组数量

#### Scenario: 校验错误在摘要侧栏可见且可提交前拦截
- **WHEN** 用户缺少必填字段或多于一个对照组并点击创建
- **THEN** 弹窗第 3 步确认摘要显示阻止创建的错误消息，且不会发送创建请求

#### Scenario: 手动模式三步向导切换与校验
- **WHEN** 用户在手动模式第 1 步填写基础信息与流量区间、点击下一步进入第 2 步、再进入第 3 步并点击创建，但缺少必填字段或多于一个对照组
- **THEN** 步骤面板按顺序切换且仅当前步骤可见，创建前校验在弹窗内展示本地化错误并阻止发送创建请求

#### Scenario: AI 方案采纳后进入预填确认态
- **WHEN** 用户在 AI 模式生成方案并点击「采纳并核对」
- **THEN** 弹窗切到手动模式的第 3 步，名称、描述、流量区间、零结果护栏与分组已按方案预填，并展示「已采纳 AI 方案」提示与创建按钮

### Requirement: Experiments new page route context prefill and structured controls
`/experiments/new` 弹窗向导 MUST 继续从路由参数 `project_id`、`cluster_id`、`query_set_id`、`ruleset_version`、`pipeline_profile`、`pipeline_version` 预填上下文：`ruleset_version` 进入 AI 候选版本输入与实验组 `variants[1].ruleset_version`，pipeline 预填实验组绑定，query set 以名称/版本/查询数结构化展示并随创建提交 `query_set_id`，关联簇随创建提交 `cluster_ids`；`project_id` 作用于数据加载与提交，唯一实验层自动预选。弹窗顶部保留关联问题簇与查询集上下文摘要；原始查询集 JSON 与分组 `algorithmParams` JSON 继续默认折叠在 `<details>` 高级区并保留全部既有 `data-test` 选择器。

#### Scenario: Route context prefills planner, treatment variant and linked entities
- **WHEN** 用户打开 `/experiments/new?project_id=proj-1&ruleset_version=rp-main-v1&pipeline_profile=alt&pipeline_version=pl-alt-v2&cluster_id=clu-1&query_set_id=qs-1`
- **THEN** 弹窗顶部展示问题簇 `clu-1` 与查询集 `qs-1` 的结构化摘要，AI 候选版本输入与 `experiment-variant-ruleset-1` 均为 `rp-main-v1`，实验组 pipeline 绑定为 `alt::pl-alt-v2`，且创建请求包含 `project_id: "proj-1"`、`query_set_id: "qs-1"`、`cluster_ids: ["clu-1"]` 以及实验组 `ruleset_version: "rp-main-v1"`

#### Scenario: Sole layer is auto-selected
- **WHEN** 当前项目只返回一个实验层
- **THEN** 实验层下拉框自动选中该层并加载该层的桶位占用

#### Scenario: Raw JSON editors are collapsed by default
- **WHEN** 弹窗渲染完成并切到手动模式第 2、3 步
- **THEN** 查询集原始 JSON 与分组 `algorithmParams` 的容器是未设置 `open` 的折叠 `<details>` 高级区，但保留的 `experiment-query-set` 与 `experiment-variant-algorithm-params-*` `data-test` 字段仍可操作并参与提交

#### Scenario: Route context renders inside the dialog wizard
- **WHEN** 用户打开带 `ruleset_version`、`pipeline_profile`、`pipeline_version`、`cluster_id` 与 `query_set_id` 的 `/experiments/new`
- **THEN** 上下文以浅灰区块展示在弹窗模式切换下方，不出现侧拉栏且不阻断 AI/手动模式切换

### Requirement: Experiment list summary information
实验列表页 MUST 将 11 列收敛为 8 个核心列：实验名称（语义名称列至少 240px、单行省略并提供完整内容 Tooltip）、状态与护栏（合并状态徽标与护栏健康徽标）、流量分配（`<实验层> · <P% (start-end)>`）、绑定策略版本、运行时长（合并运行天数与创建日期，如 `已跑 3 天 · 12-15 创建`）、核心 Lift 预览、结题结论与操作。核心 Lift 与绑定版本数据来自 `GET /api/experiments/summaries`（按 `project_id`/`layer_id` 过滤），接口缺失或失败时降级为实验行派生信息；表格 MUST 在超宽时容器内平滑横向滚动并固定首末列，保留实验层管理链接（指向 `/experiments/layers`）与启动、查看详情 `data-test` 选择器。

#### Scenario: List row shows formatted traffic and summary badges
- **WHEN** 实验列表返回范围 `0-5000` 且所属实验层为 `默认实验层` 的实验，并带有策略版本、运行天数 3、Lift 与 `critical` 护栏健康摘要
- **THEN** 表格行展示 `默认实验层 · 50% (0-5000)`、绑定版本、`已跑 3 天 · 12-15 创建`、Lift 预览与「严重」护栏健康徽标

#### Scenario: Summary endpoint failure degrades gracefully
- **WHEN** 摘要接口失败或缺失摘要条目
- **THEN** 列表仍展示实验与 `P% (start-end)` 流量格式、从变体派生的绑定版本与未启动运行时长，并在缺失字段显示 `—` 而不报错阻塞

#### Scenario: Converged table pins name and actions in eight columns
- **WHEN** 用户在 1280px 或 1440px 宽度查看实验列表
- **THEN** 表格为 8 列宽表并启用容器内横向滚动，实验名称列左侧粘性固定且至少 240px 单行省略，操作列右侧粘性固定，状态与护栏合并单元格、流量分配与运行时长合并文案可读

### Requirement: Multi-guardrail creation controls
新建实验页 MUST 在弹窗手动向导第 3 步提供结构化多维护栏配置：零结果率上限（保留 `experiment-guardrail-zero-result-max`）、P95 延迟上限（ms）、CTR 最大相对跌幅（%）、错误率上限（%）与「严重越界自动暂停实验」开关（`experiment-guardrail-auto-pause`）；四项阈值以 2×2 网格排布并校验范围，随创建载荷提交 `guardrail_p95_latency_max_ms`、`guardrail_ctr_drop_max_rel`、`guardrail_error_rate_max`、`guardrail_auto_pause`；AI 方案应用时填充其零结果阈值并保留其他手动配置。校验错误显示在弹窗内并阻止创建。

#### Scenario: Structured guardrail values submit normalized payload
- **WHEN** 用户在手动向导第 3 步填写 P95 延迟上限 `500`、CTR 最大跌幅 `10`（%）、错误率上限 `2`（%）并开启自动暂停后提交
- **THEN** 创建请求包含 `guardrail_p95_latency_max_ms: 500`、`guardrail_ctr_drop_max_rel: 0.1`、`guardrail_error_rate_max: 0.02` 与 `guardrail_auto_pause: true`

#### Scenario: Invalid guardrail values block submit with localized message
- **WHEN** 用户输入的 CTR 跌幅或错误率超出 `0-100%` 或 P95 延迟非正数
- **THEN** 弹窗内显示对应的本地化校验错误并阻止创建请求
