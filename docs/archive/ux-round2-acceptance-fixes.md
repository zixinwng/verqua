# Verqua 第二轮验收修复需求清单（Round 2 Acceptance Fixes）

> **文档说明**：本清单为**独立的新一轮修复需求**，基于对上一轮 36 项 UX 改造交付结果的逐页走查与全仓库代码审计整理而成。请严格按本文档逐项执行，**不要再回头混读上一轮旧需求文档**。

---

## 〇、Coding Agent 强制执行守则（防过度执行 / 防过拟合）

上一轮交付中出现了「机械按组件重复标注时间范围」「把弹窗套在空白路由页里」等过度字面理解问题。本轮所有改动必须遵守以下 3 条硬性红线：

1. **最近公共容器原则（Nearest Common Container）**
   - 同一区块或同一张表共享同一个时间窗、对比基准或版本口径时，**只在区块头 / 筛选条标一次**，其下的所有子卡片（`MetricTile`）与表格列**静默继承，严禁重复标注**。
   - **唯一例外**：当某个子项的数据口径与父区块**不同**时（例如：线上近 7 天区块里的「离线最新评测快照」卡；或表格中某一行无实时埋点而回退为「历史快照」PV），才在该子项上单独标出差异标签。
2. **同屏去重自检（No Same-Screen Duplication）**
   - 交付前逐屏检查：同一视口内，**同一时间范围文案、同一版本号组合、同一功能入口按钮**均不得重复出现 2 次及以上。
3. **以「❌ 禁止反例」作为验收红线**
   - 每条需求均附带显式反例，代码评审与单测均需验证未踩反例。

---

## 一、P0 必须修复项（严重排版 / 功能缺口 / 漏改项）

### R2-01：修复 `PageHeader` 被右侧操作区挤成竖排字的严重布局 Bug（全局组件 + 3 个 Cases 页面）

- **问题定位**：
  - `apps/web/src/ui-kit/shell.css`（L564–L642）：桌面端 `.sl-page-header` 未设置 `flex-wrap: wrap`，右侧 `.sl-page-header__actions` 为 `flex: 0 0 auto`（不收缩），左侧 `.sl-page-header__main` 为 `min-width: 0` 且无 `flex-basis` 保底；
  - `apps/web/src/pages/cases/CasesOverviewPage.vue`（L190）：`#actions` 内使用 `flex-wrap: nowrap` 硬塞了 `TimeRangeFilter` + 2 个按钮；
  - `apps/web/src/pages/cases/CasesClustersPage.vue`（L434）：`#actions` 内塞了 `TimeRangeFilter` + 3 个按钮；
  - `apps/web/src/pages/cases/CasesItemsPage.vue`（L591）：`#actions` 内塞了 `TimeRangeFilter` + 5 个按钮。
  - 上述叠加导致左侧标题（如「问题概览」）与副标题被严重挤压成竖排单字换行。
- **改造要求**：
  1. **组件级兜底（`apps/web/src/ui-kit/shell.css`）**：
     - 给 `.sl-page-header` 增加 `flex-wrap: wrap`；
     - 给 `.sl-page-header__main` 增加 `flex: 1 1 320px`，保证标题与副标题在任何桌面宽度下都不会被压成竖排。
  2. **页面级收口（3 个 Cases 页面）**：
     - `CasesOverviewPage.vue`、`CasesClustersPage.vue`、`CasesItemsPage.vue` 均将 `<TimeRangeFilter>` **移出** `PageHeader #actions`；
     - `PageHeader #actions` **仅保留纯操作按钮**（如「扫描」「刷新」「AI 聚类」等），移除 `CasesOverviewPage.vue:190` 的内联 `flex-wrap: nowrap`；
     - 将 `<TimeRangeFilter>` 放到下方内容区工具条或 KPI 区块头（与 `OverviewPage.vue` 的「线上搜索健康度」区块头对齐）。
- **❌ 禁止反例**：
  - ❌ 禁止把 `<TimeRangeFilter>` 与多个按钮并排塞进 `PageHeader #actions`。
  - ❌ 禁止在 1280px 宽度下出现页面标题或副标题被挤压成窄竖排的情况。
- **验收标准**：1280px–1440px 宽度下，`CasesOverviewPage`、`CasesClustersPage`、`CasesItemsPage` 标题与副标题舒展单行/双行显示，时间筛选条位置统一且不与标题互相挤压。

---

### R2-02：清理全站时间范围过度重复标注，补齐实验详情页时间口径

- **问题定位**：
  - `apps/web/src/pages/OverviewPage.vue`（L630–L688）：区块头已展示 `healthWindow` 与 `较前 N 天（环比）`，但下方 5 张线上 `MetricTile` 又全部传了 `:window-label="healthWindowLabel"`，且每张卡的 `:hint` 再次重复拼接 `· 较前 N 天（环比）`。
  - `apps/web/src/pages/cases/CasesOverviewPage.vue`（L257–L297）：顶部已有 `TimeRangeFilter`，下方 5 张 KPI `MetricTile` 又各自重复传了 `:window-label="overviewWindowLabel"`。
  - `apps/web/src/pages/cases/CasesClustersPage.vue`（L469–L475, L735）与 `CasesItemsPage.vue`（L702–L706, L783）：顶部已有 `TimeRangeFilter`，紧接着下方又放一条冗余的 `TimeWindowBadge` + `windowMeta` 文案；表头 `PV` 列又重复拼了日期串；表格每一行实时 PV 单元格里还重复贴了 `sl-window-badge`。
  - `apps/web/src/pages/cases/CasesClusterDetailPage.vue`（L1346–L1395, L2008–L2135）：**同一页出现了两个控制同一个 `days` 变量的 `TimeRangeFilter`**（顶部 L1346 + 验证面板内 L2010），且时间标签在顶部 bar、KPI 卡、在线聚合头、验证面板头、4 张验证 KPI 卡、成员表头重复出现 6 次以上。
  - `apps/web/src/pages/cases/CaseDetailDialog.vue`（L454–L525）：弹窗顶部已有 `TimeRangeFilter`，旁边紧挨着重复的 `TimeWindowBadge`，下方 PV 行与在线指标区块头又各重复标了一次时间窗。
  - `apps/web/src/pages/experiments/ExperimentsDetailPage.vue`（L1525–L1561）：**反向遗漏**——7 张指标卡区块完全没有标注统计时间范围。
- **改造要求（严格执行「最近公共容器原则」）**：
  1. **`OverviewPage.vue`**：
     - 保留区块头的 `TimeRangeFilter`、精确日期范围与 `较前 N 天（环比）` 说明；
     - 移除 5 张线上 `MetricTile` 的 `:window-label` 属性，并从每张卡的 `:hint` 中去掉重复的 `· 较前 N 天（环比）`（保留涨跌幅数值及悬停 Tooltip 展示上期精确日期与基数）；
     - 仅保留第 6 张离线 NDCG 卡的 `:window-label="evalSnapshotLabel"`（因其口径独立于线上 N 天窗口）。
  2. **`CasesOverviewPage.vue`**：
     - 仅在 KPI 区块头（与 `TimeRangeFilter` 同行）展示一次时间范围，移除下方 5 张 `MetricTile` 的 `:window-label`。
  3. **`CasesClustersPage.vue` & `CasesItemsPage.vue`**：
     - 保留一处 `TimeRangeFilter`（其自身已带时间范围回显），删除紧挨着它的冗余 `TimeWindowBadge` + `windowMeta` 提示条；
     - 表格列头恢复简洁为 `PV`，**仅当某一行 `pv_source === "stored"`（回退历史快照）时**在单元格内显示轻量 `快照` 标签；正常实时数据不贴徽标。
  4. **`CasesClusterDetailPage.vue`**：
     - **删除验证面板内第二个重复的 `TimeRangeFilter`（L2010）**，全页仅保留顶部唯一的时间筛选条（并去掉它旁边重复的 `TimeWindowBadge` 与 `windowMeta`）；
     - 移除顶部 `cluster-kpi-pv`、在线聚合区块头、验证面板 3 张实时 `MetricTile` 上重复的 `:window-label` / `TimeWindowBadge`；仅保留 `stored_affected_pv` 的「建簇快照」差异标签。
  5. **`CaseDetailDialog.vue`**：
     - 弹窗顶部保留唯一 `TimeRangeFilter`，移除紧挨着的 `TimeWindowBadge`、PV 旁重复的 `activeWindowLabel` 以及在线指标区块头重复的 `TimeWindowBadge`（同样仅在 `pvSource === "stored"` 时保留 `快照` 差异标签）。
  6. **`ExperimentsDetailPage.vue`**：
     - 在指标区块头部补齐**一处**统计周期标注（如 `统计周期：{started_at} ~ {ended_at 或 当前}`），**不要**在 7 张 `MetricTile` 下各自重复贴标签。
- **❌ 禁止反例**：
  - ❌ 禁止在区块头已显示「近 7 天」时，下方每张 KPI 卡片再次显示「近 7 天」。
  - ❌ 禁止在同一页面放置 2 个控制同一时间窗口的 `TimeRangeFilter`。
- **验收标准**：全站所有指标页均有且仅有 1 处清晰的时间归属说明，仅口径不同的子项（离线快照 / 历史回退快照）才显示独立差异徽标。

---

### R2-03：重构 Query 诊断工作台（`OverviewWorkbenchPage.vue`）——消除 3 处元信息重复 + 补齐真正的「版本 A vs 版本 B」双版本对比

- **问题定位**：
  - `apps/web/src/pages/OverviewWorkbenchPage.vue`：
    1. **元信息重复 3 遍**：`workbench-engine` 内先用 `workbench-version-combo` 展示管线版本 + 规则集版本 + 生效规则 chips；紧接着下方 4 张 `MetricTile` 又单独重复了管线版本、生效规则版本、黑名单版本、命中规则数；再下面又把 `workbench-matched-rules` 徽章列了一遍；
    2. **缺少真正的 A/B 双版本对比**：顶栏 `workbench-input-grid` 只有单组 `pipelineSelection` + `rulesetSelection`，后端 `fetchWorkbenchDiagnosis` 实际上只拿“裸引擎无规则”和“单组规则”做 diff，用户无法选择「版本 A（基线）」与「版本 B（候选）」进行对比，也看不出干预前后分别是哪两个版本。
- **改造要求**：
  1. **顶栏升级为显式「版本 A vs 版本 B」双版本对比选择器**：
     - 保留 `Query` 与 `环境（primary / staging）` 输入；
     - 下方并排提供两列清晰的对比对象选择：
       - **版本 A（对照基线）**：`管线版本` + `规则集版本`（默认：`当前线上生效版本`；支持快捷切换为「无规则裸引擎」或任意历史版本）；
       - **版本 B（候选方案）**：`管线版本` + `规则集版本`（可选草稿/实验版本/任意历史版本）。
  2. **后端诊断接口适配**：
     - 扩展诊断 API（保持向后兼容），支持传入 `baseline: { pipeline_profile?, pipeline_version?, ruleset_version? }` 与 `candidate: { pipeline_profile?, pipeline_version?, ruleset_version? }`，分别跑出 A/B 两侧 SERP、有效 Query、黑名单版本与命中规则明细。
  3. **合并重复元信息为单条紧凑摘要条**：
     - **彻底删除** `workbench-engine` 内那 4 张重复的 `MetricTile` 以及单独平铺的规则徽章区；
     - 合并为**单条紧凑诊断摘要条**，清晰呈现：`有效 Query`、`黑名单版本`、`命中规则数（点击展开规则明细并联动高亮 SERP）`。
  4. **SERP 对比列头明确标注版本身份**：
     - `SerpDiffPanel` 左右两栏列头直接显示 `版本 A · {pipeline@vX} + {ruleset@vY}` 与 `版本 B · {pipeline@vX'} + {ruleset@vY'}`，保留双向联动高亮与排名变化徽标。
- **❌ 禁止反例**：
  - ❌ 禁止在摘要条之外再放 4 张 `MetricTile` 重复展示管线版本、规则版本、命中规则数。
  - ❌ 禁止只提供单组版本下拉框而让用户猜左列和右列分别是什么版本。
- **验收标准**：用户可在工作台内自由选择「版本 A（管线+规则）」与「版本 B（管线+规则）」即时对比，左右 SERP 列头版本清晰，元信息无任何重复展示。

---

### R2-04：修复离线评测标注台仍用裸 `Enter` 提交的漏改问题

- **问题定位**：
  - `apps/web/src/components/eval/GradingWorkbenchCard.vue`（L126）：当前代码仍是 `if (event.key === "Enter" && !event.shiftKey && !isInput && selectedGrade.value !== null)`，裸 `Enter` 依然直接提交，极易导致标注员误触。
- **改造要求**：
  1. 修改 `onKeydown` 逻辑：
     - **仅当 `(event.metaKey || event.ctrlKey) && event.key === "Enter"` 且 `selectedGrade.value !== null` 时触发 `handleSubmit()`**（兼容 macOS `⌘ + Enter` 与 Windows/Linux `Ctrl + Enter`）；
     - 即使当前焦点位于理由输入框（`textarea`）内，按下 `⌘ + Enter` / `Ctrl + Enter` 也应能直接触发提交（该分支必须在 `if (isInput ...)` 拦截之前执行）；
     - **裸 `Enter` 在页面任何位置均绝不触发提交**（在 `textarea` 内保持正常换行）。
  2. 同步更新快捷键提示文案（`eval.workbench.shortcutHint` 中英文）：例如 `数字键 0–{max} 选分 · ⌘/Ctrl + Enter 提交`。
  3. 补充前端单元测试：验证裸 `Enter` 不触发 `submit` 事件、`metaKey + Enter` 与 `ctrlKey + Enter`（含焦点在理由输入框时）均正常触发 `submit`。
- **❌ 禁止反例**：
  - ❌ 禁止保留任何裸 `Enter` 直接提交评分的分支。
- **验收标准**：标注台与仲裁台复用同一 `GradingWorkbenchCard`，裸按 `Enter` 绝不误提交，`⌘/Ctrl + Enter` 稳定提交。

---

## 二、P1 架构收敛与遗漏补齐项

### R2-05：收口流量实验导航与重复入口，重构为「统一实验中心 3 Tab」+ 真正的列表页内弹窗

- **问题定位**：
  1. **入口严重重复**：`apps/web/src/navigation.ts`（L226–L253）左侧栏已经放了 4 项（实验列表、实验层管理、AI 建实验向导、护栏与结题），而 `apps/web/src/pages/experiments/ExperimentsListPage.vue`（L309–L320）右上角又重复放了「实验层管理」和「AI 建实验向导」两个跳转按钮。
  2. **「新建实验」做成伪弹窗（上一轮遗漏）**：`apps/web/src/pages/experiments/ExperimentsNewPage.vue`（L703）把 `<ElDialog>` 放进了独立空路由页 `/experiments/new`，导致点「新建实验」会离开实验列表页、在一个空白页面上弹出弹窗，关闭时再跳回列表，违背弹窗不打断上下文的原则。
  3. **「护栏与结题」（`ExperimentsGuardrailsPage.vue`）**：本质上是跨实验的告警处置队列，与实验列表高度关联，但目前作为孤立菜单与实验列表割裂。
- **改造要求**：
  1. **左侧栏收敛**：
     - 从 `navigation.ts` 的 `SIDEBAR_NAV.experiments` 中**移除「AI 建实验向导」**（新建是页面主动作，不是导航菜单）；
     - 将流量实验收口为统一工作区入口（左侧栏保留 1 个「流量实验中心」入口，或将 3 个子视图收口为页面顶部 3 个一级 Tab，**严禁在左侧栏和页面右上角同时重复出现「实验层管理」或「新建实验」**）。
  2. **统一实验中心顶部 3 Tab 布局**（路由支持 `/experiments/list`、`/experiments/guardrails`、`/experiments/layers` 双向同步，保证所有历史深链不失效）：
     - **Tab 1：实验列表（默认）**
       - 右上角仅保留**唯一主按钮「+ 新建实验」**（彻底移除右上角重复的「实验层管理」按钮）；
       - 筛选栏在「实验层筛选」旁增加轻量开关**「仅看有护栏告警」**。
     - **Tab 2：护栏告警与结题**（Tab 标签旁展示红色未处理告警数徽标 `N`）
       - 承接 `ExperimentsGuardrailsPage.vue` 的告警队列与快捷操作（确认 / 解决 / 暂停实验 / 查看实验详情）。
     - **Tab 3：实验层管理**
       - 承接 `ExperimentsLayersPage.vue` 的实验层列表、桶位占用条与右上角「+ 新建实验层」居中弹窗。
  3. **将新建实验改造为真正的列表页内弹窗**：
     - 将 `ExperimentsNewPage.vue` 中的弹窗主体抽离为 `apps/web/src/components/experiments/ExperimentCreateDialog.vue`；
     - 在 `ExperimentsListPage.vue` 内直接挂载 `<ExperimentCreateDialog>`，点击右上角「+ 新建实验」原地弹出，不离开列表页；创建成功后直接关闭弹窗并刷新列表（或按需跳详情）；
     - `/experiments/new` 路由保留为兼容重定向：自动重定向至 `/experiments/list?create=1&...`（完整透传 `ruleset_version`、`cluster_id`、`query_set_id`、`pipeline_profile`、`pipeline_version`、`autopilot_run_id` 等 Query 参数），进入列表页后自动拉起并预填弹窗。
- **❌ 禁止反例**：
  - ❌ 禁止左侧栏与页面右上角同时出现两个「实验层管理」或两个「新建实验 / AI 建实验向导」。
  - ❌ 禁止点击「新建实验」后跳转到一个空白路由页再弹出 `ElDialog`。
- **验收标准**：流量实验模块入口零重复；顶部 3 Tab 在列表、护栏告警（带未处理数角标）、实验层之间一键切换；点击「新建实验」在列表页上方直接弹出弹窗，外部带参深链也能自动拉起预填弹窗。

---

### R2-06：补齐 Cases 两大超宽 `ElTable` 的首末列固定（`UX-GL-02` 遗漏项）

- **问题定位**：
  - `apps/web/src/pages/cases/CasesItemsPage.vue`（L752–L865）：15 列超宽表（`min-width: 1780px`），使用 Element Plus `<ElTable>`，未配置固定列；
  - `apps/web/src/pages/cases/CasesClustersPage.vue`（L700–L835）：14 列超宽表（`min-width: 1480px`），使用 Element Plus `<ElTable>`，未配置固定列。
  - 横向滚动查看后方指标与状态列时，左侧核心名称列（Query / 问题簇标题）与右侧操作列直接滚出视野。
- **改造要求**：
  - `CasesItemsPage.vue`：选择列与 `Query` 列添加 `fixed="left"`，`操作` 列添加 `fixed="right"`；
  - `CasesClustersPage.vue`：选择列与 `问题簇标题` 列添加 `fixed="left"`，`操作` 列添加 `fixed="right"`。
- **验收标准**：在 1280px 宽度下横向滚动两张超宽表时，左侧名称列与右侧操作列始终粘性可见，无错位或遮挡。

---

## 三、交付自检清单（Agent 完成前必须逐项确认）

- [ ] `R2-01`：`PageHeader` 在 1280px 宽度下不会把「问题概览 / 问题簇 / Badcase 明细」挤成竖排，时间筛选器已移出 `#actions`
- [ ] `R2-02`：`OverviewPage`、`CasesOverviewPage`、`CasesClustersPage`、`CasesItemsPage`、`CasesClusterDetailPage`、`CaseDetailDialog` 均无重复时间窗标签，`CasesClusterDetailPage` 只剩 1 个 `TimeRangeFilter`，`ExperimentsDetailPage` 已在区块头补齐 1 处周期标注
- [ ] `R2-03`：`OverviewWorkbenchPage` 已删除 4 张重复 `MetricTile`，支持显式「版本 A vs 版本 B」双版本对比，左右 SERP 列头明确显示对应版本
- [ ] `R2-04`：`GradingWorkbenchCard` 裸 `Enter` 不再提交，`⌘/Ctrl + Enter`（含理由输入框内）可正常提交，单测通过
- [ ] `R2-05`：流量实验无重复入口，收口为统一 3 Tab（列表 / 护栏告警带角标 / 实验层），新建实验为真正的列表页内弹窗且兼容 `/experiments/new` 深链重定向
- [ ] `R2-06`：`CasesItemsPage` 与 `CasesClustersPage` 超宽表已固定首列名称与末列操作
- [ ] 全量前端单测与类型检查通过（`pnpm test` / `pnpm typecheck`）
