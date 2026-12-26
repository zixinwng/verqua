# 详情页信息架构重构、测评管线闭环与 UX 缺陷修复需求文档

- **文档状态**：已完成并归档（2026-12-26）
- **创建日期**：2026-12-25
- **适用范围**：Verqua 前端控制台（`apps/web`）及离线评测服务（`packages/eval`、`apps/api`）
- **关联背景**：排序模型与 Demo 数据需求实施完成后的全站实测走查反馈

---

## 1. 背景与目标

在近期功能迭代（特别是 A/B 实验详情页补充配置信息、首页 AI 助手上线、排序模型落地）后，实际使用与全站走查中暴露出以下 5 类高频体验与信息架构问题：

1. **Query 诊断 A/B 版本对比 hover 持续闪烁（P0）**：鼠标移入版本 A / 版本 B 商品行时页面持续抖动闪烁，严重影响诊断可读性。
2. **总览侧边栏「AI 助手」缺少图标（P0）**：导航项配置了图标名但图标注册表遗漏，导致视觉缺口。
3. **A/B 实验详情页过长且子 Tab 位置靠下（P0）**：补充实验配置卡片后，配置区与生命周期流将原有 3 个子 Tab 挤到两屏以下，用户极难发现，且未使用标准 Tab 组件。
4. **新建测评无法直观指定管线，测评详情页缺少执行配置与命中规则（P0/P1）**：用户想针对某条管线建测评时，管线覆写藏在第 2 步「离线对比目标」中且不回显线上当前生效版本；测评详情页既不展示普通轮次的管线/策略集/连接器配置，也未记录每条 Query 命中的规则。
5. **全站其余详情页存在同类信息架构问题（P1）**：排序模型详情页接口已返回绑定端点与管线但未渲染；问题簇详情页 7 个区块垂直堆叠过长；质量门禁详情页配置藏在页面最底部；测评轮次详情页顶部步骤条与引导条双重堆叠挤压 Tab。

### 优先级总览

| 编号 | 模块 | 核心问题 | 优先级 | 涉及端 |
| --- | --- | --- | --- | --- |
| REQ-01 | Query 诊断 (`SerpDiffPanel`) | Hover 触发上方详情区动态插入导致死循环闪烁 | P0 | 前端 |
| REQ-02 | 侧边栏导航 (`AppShell`) | 总览「AI 助手」缺失 `ChatDotRound` 图标 | P0 | 前端 |
| REQ-03 | A/B 实验详情 (`ExperimentsDetailPage`) | 页面过长、子 Tab 位置靠下、非标准 Tab 样式 | P0 | 前端 |
| REQ-04 | 离线测评 (`RoundCreateWizard` / `EvalRoundDetailPage` / `packages/eval`) | 建测评指定管线心智割裂；详情页缺执行配置快照与命中规则 | P0 / P1 | 前端 + 后端 |
| REQ-05 | 全站详情页规范统一 (`RankingModel` / `Cluster` / `Gate` / `EvalRound`) | 补齐缺失配置展示、收敛长页面为顶部标准 `ElTabs` | P1 | 前端 |

---

## 2. REQ-01：Query 诊断 A/B 版本对比 hover 闪烁修复（P0）

### 2.1 问题根因

在 `apps/web/src/components/rules/SerpDiffPanel.vue` 中：
- 详情面板 `<div v-if="activeItem" class="serp-item-detail sl-surface-muted">` 渲染在双栏对比列表 `.serp-diff-panel__grid` **正上方**；
- `activeItem` 的计算逻辑为 `hoveredItemId.value ?? pinnedItemId.value`；
- 当未固定选中任何商品时，鼠标移入版本 A 或版本 B 任意商品行触发 `@mouseenter="hoveredItemId = item.item_id"` → 上方动态插入高度约 80~200px 的 `serp-item-detail` → 整个 `.serp-diff-panel__grid` 被向下推开 → 鼠标位置脱离原商品行触发 `@mouseleave="hoveredItemId = null"` → `serp-item-detail` 销毁、列表弹回原位 → 再次落回鼠标下方触发 `@mouseenter`，形成高频闪烁死循环。

### 2.2 改造方案

1. **彻底解耦 hover 与布局高度变化**：
   - Hover 商品行（`hoveredItemId`）**仅**用于：
     - 版本 A / 版本 B 双栏内同一 `item_id` 的联动高亮（`.is-item-active`）；
     - 顶部命中规则 Chip（`.serp-rule-chip`）的联动高亮（`.is-highlighted`）。
   - Hover **严禁**导致列表上方或行内发生任何高度变化。
2. **详情面板改为点击固定展示，并下移至双栏列表下方**：
   - `serp-item-detail` 的展示条件改为仅依赖 `pinnedItem`（即用户点击某行或键盘按 `Enter` 后展示，不再响应 `hoveredItemId`）；
   - 将 `serp-item-detail` 移动至 `.serp-diff-panel__grid` **下方**（紧邻被拦截商品区上方），即使展开或切换商品也绝不挤压双栏列表位置；
   - 在 `serp-item-detail__head` 右侧增加一个「收起 / 取消固定」小按钮（并支持点击同一行或按 `Escape` 键取消固定）；
   - 在双栏顶部或规则 Chip 区域补充轻提示文案（如“点击任意结果行可固定查看命中规则明细”），降低发现成本。
3. **规则 Chip 与商品行联动保持兼容**：
   - 保留 `hoveredRuleId` / `pinnedRuleId` 高亮与置灰（`.is-rule-highlight` / `.is-rule-dimmed`）交互；
   - 保留 `data-test="serp-item-rule-detail"`、`data-test="serp-before-item"`、`data-test="serp-after-item"` 等测试钩子。

### 2.3 验收标准

- [ ] 鼠标在版本 A、版本 B 任意商品行上悬停、缓慢移动或快速划过时，`.serp-diff-panel__grid` 的垂直位置（`getBoundingClientRect().top`）完全静止，无任何闪烁或抖动；
- [ ] Hover 任意商品行时，左右两栏对应 `item_id` 同步高亮，顶部对应规则 Chip 同步高亮；
- [ ] 点击任意商品行后，列表下方稳定展示该商品的命中规则明细，再次点击同一行或点击关闭按钮可收起。

---

## 3. REQ-02：总览侧边栏「AI 助手」图标缺失修复（P0）

### 3.1 问题根因

- `apps/web/src/navigation.ts`（L123）为 `overview-assistant` 配置了 `icon: "ChatDotRound"`；
- `apps/web/src/ui-kit/AppShell.vue`（L1–L66）手动维护了一张 `NAV_ICONS` 映射表，**遗漏了 `ChatDotRound` 的导入与注册**；
- `navIcon("ChatDotRound")` 返回 `undefined`，导致 `<ElIcon v-if="navIcon(item.icon)">` 不渲染图标。

### 3.2 改造方案

1. 在 `apps/web/src/ui-kit/AppShell.vue` 中从 `@element-plus/icons-vue` 导入 `ChatDotRound`，并注册到 `NAV_ICONS` 映射表中；
2. 检查桌面端侧边栏与移动端抽屉菜单（`#sl-nav-drawer`）均共用 `navIcon(item.icon)`，确保两处同步生效；
3. **防回归测试**：在前端单测中新增校验用例，遍历 `SIDEBAR_NAV` 下所有菜单项（含 `items` 与 `groups[*].items`），断言每一项声明的 `icon` 均能在 `AppShell` 图标映射表中命中有效组件，杜绝后续新增菜单漏配图标。

### 3.3 验收标准

- [ ] 进入「总览」区域时，左侧边栏「AI 助手」与「搜索健康概览」均正常显示对齐的图标；
- [ ] 窄屏抽屉菜单中「AI 助手」图标正常显示；
- [ ] 侧边栏图标完整性单元测试通过。

---

## 4. REQ-03：A/B 实验详情页信息架构重构（P0）

### 4.1 现状问题

`apps/web/src/pages/experiments/ExperimentsDetailPage.vue` 当前垂直顺序为：
1. `PageHeader`
2. 整块「实验配置」大卡片（基础信息网格 + 护栏阈值 + 分析参数 + 变体配置大表 + 原始 JSON）
3. 「当前结论」卡片 + 「闭环处理」卡片
4. 「生命周期操作记录」卡片
5. 3 个 `AppButton` 拼成的伪 Tab（`实验报告` / `护栏告警` / `AI 解读`）

问题在于：首屏被配置卡片和生命周期流占满，最核心的「实验报告」与子 Tab 切换条被推到两屏之外，且按钮式 Tab 与全站其余详情页（`ElTabs`）视觉割裂。

### 4.2 目标信息架构

重构为 **Header + 紧凑状态横幅 + 顶部标准 `ElTabs`** 结构：

1. **顶部 `PageHeader`（保持不变，精简 `#meta`）**：
   - 保留实验名称、状态 Badge、启动/暂停/恢复/扩量/确认结论/发起离线评测等核心操作按钮；
   - `#meta` 保留核心速览（分桶范围与流量占比、分流单位、实验层名称）。
2. **紧凑状态提示区（条件渲染，位于 Tab 正上方，高度克制）**：
   - 仅在以下高优先级状态存在时渲染紧凑 Banner（不再平铺整块长卡片）：
     - **SRM 分流异常告警 Banner**（`srmBreached` 时置顶警示）；
     - **已得出结论 / 待闭环处理紧凑横幅**（若 `lastConclusion` 存在，展示结论 Badge、胜出变体、理由摘要，以及一键生效胜出策略/推进问题簇的操作入口）。
3. **顶部标准 `ElTabs`（紧贴 Header / 状态横幅下方，支持 URL Query `?tab=report|config|alerts|interpret` 同步）**：

| Tab Name | 中文标签 | 包含内容 | 默认选中 |
| --- | --- | --- | --- |
| `report` | **实验报告** | 统计周期与计算时间、核心 KPI（曝光/CTR/CVR/护栏状态/MRR/改写率/P95 延迟）、样本量进度条、变体效果对比表（含提升率/置信区间/p-value/显著性）、趋势折线图（日/小时粒度切换）、Query 分层明细表、系统建议结论 | 是（默认） |
| `config` | **实验配置** | 实验描述与配置版本号、基础分流与关联资源（实验层/分桶范围/分流单位/未分配兜底/词集/关联问题簇）、护栏阈值配置、统计分析参数（主指标/alpha/power/MDE 等）、变体配置明细表（角色/分桶/规则集/Overlay/管线及跳转/Tunables/Payload）、**生命周期操作日志**（从页面中段迁入此处底部）、原始配置 JSON 折叠面板 | 否 |
| `alerts` | **护栏与告警** | Tab 标签带告警数量角标（如 `护栏与告警 (2)`）；告警明细表（类型/严重度/变体/说明/建议动作）或健康空态 | 否 |
| `interpret` | **AI 解读** | AI 能力禁用提示（若关闭）、`AiInsightCard`（推荐决策/置信度/胜出变体/原因列表/一键采纳）、重新生成解读按钮 | 否 |

### 4.3 兼容性与细节要求

- 支持通过 URL 参数 `?tab=config` 直达指定 Tab，切换 Tab 时使用 `router.replace` 静默更新 query，刷新页面停留在当前 Tab；
- 保留或按语义映射既有 `data-test` 标识（如 `experiment-config-panel`、`experiment-report`、`experiment-alerts`、`experiment-ai-interpret`、`experiment-lifecycle-events`），同步更新对应前端测试；
- 「实验配置」与「实验报告」均使用 `ElTabs` 懒渲染或 `v-show` 切换，确保切回报告 Tab 时趋势图 SVG 尺寸正常。

### 4.4 验收标准

- [ ] 打开任意 A/B 实验详情页，首屏即可直接看到顶部 4 个标准 `ElTabs`（实验报告 / 实验配置 / 护栏与告警 / AI 解读），无需向下滚动即可切换；
- [ ] 默认进入「实验报告」Tab，核心指标与对比表首屏可见；
- [ ] 切换至「实验配置」Tab 可完整查看实验配置、变体管线/策略集与生命周期操作日志；
- [ ] 刷新页面能保持当前选中的 Tab。

---

## 5. REQ-04：新建测评管线指定重构 & 测评详情配置与命中明细补齐（P0 / P1）

### 5.1 现状痛点分析

基于 `apps/web/src/components/eval/RoundCreateWizard.vue`、`apps/web/src/pages/eval/EvalRoundDetailPage.vue` 与 `packages/eval/src/rounds.ts` 的代码核查：
1. **新建测评心智割裂**：第 1 步仅能选连接器环境（`primary` / `staging`）和 `top_k`，无法直观指定“本次测评要跑哪条管线”；实际指定管线/策略集的入口藏在第 2 步「离线对比目标」中，用户很容易误以为那是“另一个对照对象”，不确定当前测评到底走不走那条管线；
2. **线上默认配置不透明**：未选择覆写时，文案写“沿用当前线上版本”，但界面未展示当前线上实际生效的是哪条管线和哪个策略集；
3. **只支持对比模式，不支持纯单管线测评**：只要选了管线/规则集覆写，后端就强制创建一条隐藏的 `baseline` 轮次并双倍拉取/回放；
4. **测评详情页缺少执行配置与命中明细**：
   - 未设置 `comparison_target` 的普通轮次，在 `EvalRoundDetailPage.vue` 完全看不到连接器、环境、`top_k`、管线版本、策略集版本；
   - 后端回放结构 `EvalComparisonReplayItem` 仅返回 `{ query, items, error }`，未持久化每条 Query/Item 命中的策略集与规则（`matched_rules`），导致详情页无法回答“这条 Query 命中了哪些策略集/规则”。

### 5.2 前端改造：新建测评向导（`RoundCreateWizard.vue`）

1. **将「评测执行目标（管线与策略集）」前置到第 1 步（连接器模式下）**：
   - 在第 1 步选择「连接器实时拉取（`connector`）」后，紧接环境（`primary` / `staging`）和 `top_k` 下方展示「评测目标与对比配置」卡片：
     - **当前线上生效配置回显**：自动展示当前项目在所选环境下的线上生效管线（`profile @ version`）与生效策略集版本（`ruleset @ version`），消除黑盒感；
     - **评测模式单选**（清晰区分用户意图）：
       - **模式 A：单目标评测（默认）**——直接针对所选管线与策略集拉取/回放结果并打分（可沿用线上当前生效版，也可显式指定某条管线版本或策略集版本，**不额外创建隐藏基线轮次**）；
       - **模式 B：与线上基线对比评测**——自动拉取当前线上基线作为对照，同时用所选管线/策略集版本回放作为候选结果，开启详情页「对比」Tab（即复用现有 `comparison_target` 逻辑）。
     - **管线版本选择器**与**规则集版本选择器**：
       - 保留可清空（清空即“沿用线上当前生效版本”），选项列表中标注当前线上生效版本徽标（如 `线上生效`）；
       - 若同时覆写管线与规则集，继续展示联合变更提示（`comparisonJoint`）。
   - 第 2 步聚焦「评分模式、LLM 模型与历史标签复用」，不再混杂管线选择，逻辑职责更清晰；
   - 第 3 步「确认提交」汇总页清晰列出：连接器环境、`top_k`、评测模式（单目标 / 基线对比）、实际执行的管线版本与策略集版本。

### 5.3 后端改造：执行快照与规则命中持久化（`packages/eval` & `apps/api`）

1. **新增单目标指定管线/策略集参数（向下兼容 `comparison_target`）**：
   - 在 `CreateRoundInput`（`packages/eval/src/rounds.ts`）中支持：
     - `execution_target?: EvalComparisonTarget | null`（单目标回放：仅写入当前轮次，不创建隐藏 `baseline` 轮次）；
     - 保留原有 `comparison_target?: EvalComparisonTarget | null`（对比模式：创建隐藏 `baseline` 轮次 + 当前候选轮次）。
   - 若请求中未传 `execution_target` 且未传 `comparison_target`，则在连接器模式下依然正常走连接器默认搜索，但同步查询并记录当前项目线上生效的管线与策略集元信息。
2. **持久化执行配置快照（`round.config.execution_snapshot`）**：
   - 所有通过连接器创建的测评轮次，统一在 `round.config.execution_snapshot` 中落库以下结构：
     ```json
     {
       "source_mode": "connector",
       "connector_id": "conn_xxx",
       "connector_name": "电商主搜 ES",
       "env": "primary",
       "top_k": 10,
       "eval_mode": "single_target",
       "pipeline": {
         "profile_id": "pp_xxx",
         "profile": "default",
         "name": "默认主搜管线",
         "version": "pl-v3",
         "source": "override"
       },
       "ruleset": {
         "ruleset_id": "rs_xxx",
         "name": "大促干预规则集",
         "version": "rp-v12",
         "source": "live_active"
       }
     }
     ```
   - 手动导入（`manual`）轮次记录 `source_mode: "manual"` 及导入来源说明；
   - `GET /api/eval/rounds/:id` 返回的 `EvalRoundDetail` 透出解析后的 `execution_snapshot`（兼容历史无该字段的轮次，返回 `null`）。
3. **持久化回放/检索命中的策略集与规则明细（`matched_rules`）**：
   - 扩展 `EvalComparisonReplayItem` 与 `RoundInputItem`，支持可选字段：
     - Query 级：`effective_query?: string`、`expanded_queries?: string[]`、`matched_rules?: SerpRuleHit[]`；
     - Item 级：`matched_rules?: SerpRuleHit[]`、`score?: number`；
   - 在落库 `eval_items` 时，将商品级 `matched_rules` 存入现有 `attrs`（或新增 `trace_meta` JSON 列，建议优先通过结构化 JSON 字段存储以降低迁移风险），并在轮次级/查询级汇总本次命中的策略集列表与规则频次统计，供详情页快速展示。
   - **历史数据兼容**：旧轮次无 `matched_rules` 时，前端友好提示“历史轮次未记录规则命中轨迹”，不报错、不展示空白占位。

### 5.4 前端改造：测评轮次详情页（`EvalRoundDetailPage.vue`）

1. **精简顶部区域，提升 Tab 首屏可见性**：
   - 当前 `EvalRoundDetailPage.vue` 在 `ElTabs` 上方同时堆叠了 `PageHeader`、`round-state-stepper`、`round-comparison-target` Banner、`round-active-hint` Banner 和 `WorkflowGuide`，把 Tab 压低了半屏；
   - 改造方案：将 `WorkflowGuide` 改为可折叠帮助按钮（默认收起）或内联到步骤条右侧提示，仅保留单行紧凑的步骤条与「本次执行配置摘要条」。
2. **顶部新增紧凑「执行配置摘要条」**：
   - 直接在 `PageHeader` 下方以紧凑 Tag/Chip 条展示：
     - 数据源与环境（如 `连接器：电商主搜 · 主搜环境 · Top 10` 或 `手动导入`）；
     - 实际管线（如 `管线：默认主搜管线 @ pl-v3`，点击可跳转 `/rules/pipelines/:profile_id`）；
     - 实际策略集（如 `策略集：大促干预规则集 @ rp-v12`，点击可跳转 `/rules/rulesets/:ruleset_id`）；
     - 评测模式标识（`单目标评测` 或 `对比线上基线`）。
3. **在 `ElTabs` 中新增「测评配置与命中」Tab（或归入配置面板）**：
   - 完整展示：连接器/环境/`top_k`、查询集名称与链接、评分模式与 LLM 模型、历史标签复用统计、管线与策略集版本明细；
   - 展示**本轮命中规则汇总表**（按命中策略集/规则类型/命中 Query 数聚合），点击可筛选下方 Query 列表。
4. **在 Query 明细与对比视图中展示单条命中规则**：
   - 在详情页展开具体 Query 及商品列表时，展示该 Query 的改写词、命中的策略集标签及每个商品命中的规则 Badge（如 `置顶`、`加权 +0.3`、`同义词扩展`），复用与 `SerpDiffPanel` 一致的规则标签展示样式。

### 5.5 验收标准

- [ ] 新建测评第 1 步即可清晰看到当前线上生效的管线与策略集，并能直接选择“单目标评测指定管线”或“与线上基线对比”；
- [ ] 单目标指定管线创建测评后，不会多出无意义的隐藏基线轮次，且实际拉取的结果严格走所选管线；
- [ ] 测评详情页顶部一眼可见当前轮次走的管线、策略集、连接器环境与 `top_k`，支持点击跳转对应管线/策略集详情；
- [ ] 测评详情页能看到本轮命中的策略集汇总及每条 Query/商品命中的规则明细；历史旧轮次正常降级展示不报错。

---

## 6. REQ-05：全站其他详情页配置补全与顶部 Tab 规范统一（P1）

### 6.1 全站详情页统一信息架构规范

以目前结构最清晰的 `RulesPipelineDetailPage.vue` 为标杆，全站所有复杂详情页统一遵循以下规范：

1. **统一布局骨架**：`PageHeader` → 紧凑摘要/状态条（最多 1 行）→ 顶部标准 **`ElTabs`** → 各 Tab 模块内容；
2. **统一组件**：全部使用 Element Plus 的 `ElTabs` / `ElTabPane`，禁止使用多个按钮拼接伪 Tab；
3. **URL 状态同步**：所有多 Tab 详情页统一通过 `?tab=<tabKey>` 同步当前激活 Tab，支持刷新保持与深链跳转；
4. **配置可见性原则**：任何实体详情页（实验、测评、门禁、排序模型、问题簇、管线、策略集）必须清晰展示该实体的核心配置与上下游关联跳转，不得只依赖折叠 JSON 或让用户返回列表猜配置。

### 6.2 排序模型详情页（`RulesRankingModelDetailPage.vue`）

- **现状问题**：后端 `rankingApi.getModelDetail(modelId)` 已经返回了 `bound_endpoints`（绑定的推理服务地址与健康状态）和 `bound_pipelines`（引用该模型的管线列表），但前端模板**完全没有渲染这两块信息**；同时页面缺少模型基础配置（算法框架/模型类型、特征配置摘要、目标优化指标）的展示。
- **改造方案**：
  - 在 `PageHeader` 下方引入顶部标准 `ElTabs`，拆分为 4 个 Tab：
    1. **`overview`（概览与特征，默认）**：离线评估 KPI 网格（NDCG@5、NDCG@10、MRR、AUC-CTR、AUC-CVR、预估 GMV 提升）+ 模型基础配置摘要卡（Slug、算法类型/框架、优化目标、当前生效版本、创建时间）+ Top 15 特征重要性柱状条；
    2. **`versions`（版本管理）**：模型版本列表、设为生效版本、下载模型产物（ONNX/TXT/CBM）；
    3. **`jobs`（训练任务）**：Trainer 未配置 Docker 引导提示 + 训练任务进度/日志/取消表格；
    4. **`bindings`（部署与管线绑定）**：
       - **绑定推理端点列表**（渲染 `boundEndpoints`：端点名称、Slug、协议/URL、超时设置、最近健康状态 Badge、打开部署向导/测试连通性按钮；未绑定时展示引导按钮）；
       - **关联管线列表**（渲染 `boundPipelines`：管线名称、Slug、绑定版本号、点击直达 `/rules/pipelines/:id`；未关联时提供“前往管线配置绑定”入口）。

### 6.3 问题簇详情页（`CasesClusterDetailPage.vue`）

- **现状问题**：文件超 106 KB，7 个大 `<section>` 从上到下垂直堆叠（时间窗控制、KPI、线上/离线聚合指标、AI 归因、溯源、处置路由、代表 Query 与 Badcase、事件流），单页滚动极长。
- **改造方案**：
  - 顶部保留 `PageHeader` + 紧凑时间窗切换条与 4 个核心 KPI Tile；
  - 下方引入顶部标准 `ElTabs`：
    1. **`overview`（概览与归因，默认）**：线上/离线聚合指标面板 + AI 归因分析卡片（含人工确认/编辑归因）；
    2. **`samples`（代表样本与 Badcase）**：代表 Query 列表、关联 Badcase 表格、导出 JSONL/CSV、保存为查询集；
    3. **`routing`（处置与溯源）**：问题溯源（来源实验/测评/管线/策略集链接）+ 处置路由面板（转入规则沙箱 / AI 自动修复 / 模型迭代 Brief / 创建工单）；
    4. **`events`（操作日志）**：问题簇状态变更与处置事件流。

### 6.4 质量门禁详情页（`EvalGateDetailPage.vue`）

- **现状问题**：页面主体直接是 KPI 与回归明细表，而门禁本身的运行配置（对比基线、候选规则集/管线版本、查询集、环境、阈值档位）被弱化在页面最底部一条灰字 `source_ref` 和折叠 JSON 中。
- **改造方案**：
  - 在 `PageHeader` 与 KPI 卡片之间增加紧凑的「门禁运行配置」卡片（2 行网格），清晰展示：
    - 触发来源（规则集/管线版本号，带跳转链接）；
    - 基线轮次与候选轮次直达链接；
    - 评测词集名称与环境（`primary` / `staging`）；
    - 使用的门禁模式（快速 LLM / 人机混合）与放行红线档位（宽松/标准/严格/自定义）。
  - 底部保留 `AdvancedJsonDisclosure` 供研发排障。

---

## 7. 实施建议与分期排期

建议分 3 个阶段推进，先止血 P0 体验缺陷，再补齐测评管线闭环与全站规范：

| 阶段 | 范围 | 预计工作量 | 交付价值 |
| --- | --- | --- | --- |
| **Phase 1（快速止血）** | REQ-01（Query 诊断 hover 闪烁）+ REQ-02（AI 助手图标）+ REQ-03（A/B 实验详情页顶部 Tab 化） | 1~1.5 人天 | 立即消除明显视觉 Bug 与 A/B 详情页超长痛点 |
| **Phase 2（测评闭环）** | REQ-04（新建测评管线前置与单目标模式 + 后端执行快照与 `matched_rules` 持久化 + 测评详情配置与命中展示） | 2~3 人天 | 彻底打通“指定管线测评 → 看清走了哪条管线、命中哪些规则”的核心业务链路 |
| **Phase 3（全站统一）** | REQ-05（排序模型、问题簇、质量门禁、测评轮次详情页配置补全与 `ElTabs` 统一） | 1.5~2 人天 | 全站详情页体验一致、配置透明、无遗漏字段 |

---

## 8. 质量保障与兼容要求

1. **国际化（i18n）同步**：所有新增 Tab 标签、配置字段名、评测模式说明与空态文案，必须同步补充 `zh-CN` 与 `en-US` 两套词条，严禁硬编码中文。
2. **历史数据兼容**：
   - 旧测评轮次无 `execution_snapshot` 或 `matched_rules` 时，前端优雅降级提示，不得出现 `undefined` 或白屏；
   - `comparison_target` 接口字段保持完全向后兼容，不影响现有回归门禁、自动化测试及外部 MCP 调用。
3. **测试覆盖**：
   - `SerpDiffPanel` 新增单测：验证 hover 商品行不会渲染/撑开 `serp-item-detail`，仅点击固定后展示；
   - `AppShell` 新增单测：验证 `SIDEBAR_NAV` 全量 `icon` 均已注册；
   - `ExperimentsDetailPage` 更新单测：验证顶部 4 个 `ElTabs` 渲染与 `?tab=` 同步；
   - `packages/eval` 新增单测：验证单目标 `execution_target`、对比 `comparison_target`、默认线上回退三种场景下 `execution_snapshot` 与 `matched_rules` 正确落库与返回；
   - `RulesRankingModelDetailPage` 新增单测：验证 `bound_endpoints` 与 `bound_pipelines` 在「部署与管线绑定」Tab 正确渲染。
