# Spec Delta

## ADDED Requirements

### Requirement: Experiment Layer Management Page and Create Dialog
Experiment layer management SHALL live at `/experiments/layers` with a sidebar entry and a link from the experiments list (preserving `data-test="experiment-layers-open"`). The page MUST list layers with name, description, salt, running-experiment count and bucket occupancy, and MUST create a new layer in a centered `ElDialog` rather than a right-side drawer.

#### Scenario: Opening layer management navigates to its own page
- **WHEN** an operator clicks the experiment layers entry from the experiment list
- **THEN** the router navigates to `/experiments/layers` and the page lists existing layers with their salt and occupancy information without opening a drawer

#### Scenario: Creating a layer uses a centered dialog
- **WHEN** an operator opens the create-layer dialog, fills name, description and salt and submits
- **THEN** the existing layer creation API is called with the entered fields, the dialog closes on success, and the layer list refreshes with the new layer

### Requirement: New Experiment Form Hierarchy and Integrated Range
The new-experiment page SHALL keep its workspace and live summary rail while grouping fields into semantic sections, flattening nested variant/pipeline cards into muted surfaces, and replacing split range sliders/inputs with one integrated percentage range control whose raw bucket fields live in a collapsed advanced disclosure. Existing `data-test` selectors and submitted range values MUST remain compatible.

#### Scenario: New experiment form exposes grouped sections and one range control
- **WHEN** an operator opens the new-experiment page
- **THEN** basic info, traffic allocation, variants and guardrails appear as distinct sections, the percentage inputs and sliders form one compound control, raw bucket inputs and raw query/variant JSON are collapsed by default, and nested variant surfaces have no card border

## MODIFIED Requirements

### Requirement: Experiment list summary information
实验列表页 MUST 将桶号区间格式化为 `P% (start-end)`（如 `50% (0-5000)`），并展示绑定策略版本（`ruleset_version` 与 pipeline version）、运行天数、核心指标 Lift 预览（指标、Δ%、p-value/显著性）与护栏健康状态徽标；数据来自 `GET /api/experiments/summaries`（按 `project_id`/`layer_id` 过滤），接口缺失或失败时降级为从实验行派生的信息且保持可操作；列表 MUST 使用语义列宽（实验名称列至少 240px、单行省略并提供完整内容 Tooltip，状态/指标/时间/操作列定宽不换行），宽表默认在容器内平滑横向滚动并固定首列与末列；保留既有列表、指向独立实验层管理页 `/experiments/layers` 的入口与启动 `data-test` 选择器。

#### Scenario: List row shows formatted traffic and summary badges
- **WHEN** 实验列表返回范围为 `0-5000` 的实验以及包含策略版本、运行天数、Lift 与 `critical` 护栏健康的摘要
- **THEN** 表格行展示 `50% (0-5000)`、绑定版本、`N 天`、Lift 预览与「严重」护栏健康徽标

#### Scenario: Summary endpoint failure degrades gracefully
- **WHEN** 摘要接口失败或缺失摘要条目
- **THEN** 列表仍展示实验与 `P% (start-end)` 流量格式、从变体派生的绑定版本，并在缺失字段显示 `—` 而不报错阻塞

#### Scenario: Experiment name column stays readable and layers open as a page
- **WHEN** 实验名称较长且用户在 1280px 宽度下查看实验列表并点击实验层管理入口
- **THEN** 名称列保持至少 240px 并以单行省略、悬停显示完整名称，状态/指标/操作列不竖排换行，点击入口后进入 `/experiments/layers` 而不是打开侧拉栏
