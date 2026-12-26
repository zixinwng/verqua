# Verqua 侧边栏、页面标题与顶部眉标（Eyebrow）全站统一及命名优化需求文档

> **文档说明**：本需求文档为独立的前端信息架构与文案一致性治理需求，基线代码为 `main` 分支 **`c04018e`**（`feat(web): consolidate quality governance navigation with sidebar pending badges`，已完成顶栏四模块收敛、质量治理侧栏分组及待办角标）。本次仅沉淀方案与改造明细文档，不修改现有业务代码与历史文档。
>
> **执行前提**：后续实施 Agent 必须遵循仓库规范——先通过 OpenSpec（`propose → apply → archive`）立项；本方案为**纯前端文案、页面头部组件与测试规范治理，零后端 API 变更、零数据库 Schema 变更、零既有路由破坏**；新增/变更双语文案同步维护 `apps/web/src/locales/zh-CN.ts`、`apps/web/src/locales/en-US.ts` 及 `apps/web/src/locales/ux/*.ts`，确保中英文键集合与插值占位符 100% 一致且 `en-US` 零中文残留。

---

## 〇、背景、代码现状审计与根因分析

### 0.1 已核实的代码现状痛点（基线 `c04018e`）

经过对 `apps/web/src/navigation.ts`、`apps/web/src/router.ts`、`apps/web/src/layout/AppLayout.vue`、`apps/web/src/ui-kit/{PageHeader.vue,shell.css,primitives.css}`、全部 40 个已挂载业务页面组件及 `apps/web/src/locales/` 双语文案的全量逐页核查，发现以下 7 类系统性问题：

1. **页面顶部小标题（Eyebrow）大量缺失（15 个业务页面无 `:eyebrow`）**
   - **「效果评估」下 3 个页面缺失**：`EvalTasksPage.vue`（`/eval/tasks`）、`EvalArbitrationPage.vue`（`/eval/arbitration`）、`EvalExamPage.vue`（`/eval/exam`）。
   - **「质量治理」下 12 个页面缺失**（该模块共 14 个页面，仅 `AutopilotPage` 与 `OverviewWorkbenchPage` 有眉标）：
     - 问题管理 4 页：`CasesOverviewPage.vue`、`CasesClustersPage.vue`、`CasesClusterDetailPage.vue`、`CasesItemsPage.vue`；
     - 策略干预与底层配置 8 页：`RulesRulesetsPage.vue`、`RulesRulesetDetailPage.vue`、`RulesSandboxPage.vue`、`RulesReleasesPage.vue`、`RulesStrategyOverviewPage.vue`、`RulesBlocklistPage.vue`、`RulesPipelinesPage.vue`、`RulesPipelineDetailPage.vue`。

2. **页面顶部小标题（Eyebrow）残留旧顶栏模块名（11 个页面）与英文大小写分裂（10 个页面）**
   - 顶栏已整合为 **「效果评估」**（`Evaluation`），但以下页面眉标仍为历史旧模块名：
     - 仍显示 **「离线评测」/ `"Offline Evaluation"`**（7 页）：`EvalRoundsPage`、`EvalRoundDetailPage`、`EvalGatesPage`、`EvalGateDetailPage`（`离线评测 · 回归门禁`）、`EvalQuerySetsPage`、`EvalCalibrationPage`、`EvalSettingsPage`。
     - 仍显示 **「流量实验」/ `"Traffic Experiments"`**（4 页）：`ExperimentsListPage`、`ExperimentsGuardrailsPage`、`ExperimentsLayersPage`、`ExperimentsDetailPage`。
   - **「系统设置」全部 10 个页面**的英文眉标为 Sentence case（`"System settings"`），与顶栏 `nav.top.admin`（`"System Settings"`）及其他模块（`"Overview"`、`"Evaluation"`、`"Quality Governance"`）的 Title Case 不一致。

3. **侧边栏标题与页面主标题（H1）不统一（中英文共涉及 18 处差异）**
   - **中文严重割裂（语义过时或文案不一致）**：
     - `/cases/items`：侧边栏 **「Badcase 明细」** vs 页面 H1 **「发现问题」**（旧文案残留）；
     - `/rules/releases`：侧边栏 **「版本与发布」** vs 页面 H1 **「发布与审批」**（审批已收口至 `/inbox`，页面标题未同步）；
     - `/eval/calibration`：侧边栏 **「标准题库与校准」** vs 页面 H1 **「标准题库与 LLM 校准」**；
     - `/experiments/guardrails`：页内 Tab **「护栏告警与结题」** vs 页面 H1 **「护栏与结题」**；
     - `/admin/projects`：侧边栏 **「搜索项目」** vs 页面 H1 **「搜索项目管理」**；
     - `/admin/telemetry`：侧边栏 **「遥测与埋点」** vs 页面 H1 **「遥测与埋点管理」**。
   - **英文术语/单复数/大小写割裂**：
     - `/eval/tasks`：`Rating Workbench` vs `Rating Bench`；
     - `/eval/arbitration`：`Arbitration` vs `Arbitration Bench`；
     - `/eval/calibration`：`Gold Set & Calibration` vs `Golden Question Bank & LLM Calibration`；
     - `/experiments/list`：`Experiment center`（小写）vs `Experiments`；
     - `/overview/workbench`：`Query Diagnostic Workbench` vs `Query Diagnosis Workbench`；
     - `/rules/sandbox`：`Sandbox Testing` vs `Sandbox`；
     - `/cases/clusters` & `/cases/items`：侧边栏小写（`Issue clusters`、`Badcase details`）vs 页面标题 Title Case；
     - `/admin/*` 多个页面：侧边栏 Title Case + `&` + 复数（如 `Members & Permissions`、`API Tokens`、`Audit Logs`），页面 H1 为 Sentence case + `and` + 单数（如 `Members and permissions`、`API Token`、`Audit log`）。

4. **部分侧边栏分组与菜单命名存在重复或认知偏重，可进一步简化提升理解度**
   - **父子同名冗余**：「效果评估」侧栏分组名 `回归门禁` 下仅 1 个菜单项也叫 `回归门禁`，视觉上出现两行连续相同的「回归门禁」。
   - **长命名偏重**：「质量治理 → 诊断与修复」下 `AI 自动修复驾驶舱`（8 字，“驾驶舱”偏营销词）与 `Query 诊断工作台`（8 字）在窄侧栏内偏长，且加上待办角标时容易挤压空间。
   - **详情页头部范式割裂**：6 个详情页中，3 个（`CasesClusterDetailPage`、`RulesRulesetDetailPage`、`RulesPipelineDetailPage`）有 `breadcrumbs` 无 `eyebrow`；另 3 个（`EvalRoundDetailPage`、`EvalGateDetailPage`、`ExperimentsDetailPage`）有 `eyebrow` 无 `breadcrumbs`。

5. **点击顶栏「系统设置」等切换模块时，顶部菜单栏横向跳动**
   - **主因（35–40px 明显右移/左移）**：`apps/web/src/layout/AppLayout.vue`（L487–L493）在 `activeArea === 'admin'` 时会在左侧 `.sl-header__left` 内动态挂载 `<span class="sl-chip" data-test="admin-org-badge">组织级</span>`；而 `apps/web/src/ui-kit/shell.css`（L69–L113）中 `.sl-header` 使用 `display: flex`，中间导航 `.sl-header__center` 采用 `flex: 1 1 auto; justify-content: center;` 仅在“左右剩余空间”内居中。左侧突然变宽（或右侧租户名/通知角标动态变化、窄屏汉堡按钮随 `hideSidebar` 显隐）时，顶部菜单整体随之左右跳动。
   - **次因（1–2px 细微抖动）**：`apps/web/src/ui-kit/primitives.css`（L56 vs L75）中 `.sl-topnav__link` 默认 `font-weight: 450`，激活态 `.is-active` 变为 `font-weight: 550`，字重切换导致文本宽度微小变化，点击任意顶栏项时相邻菜单项轻微位移。

6. **「版本与发布」页默认选中低频的「管线发布」而非高频的「规则集发布」**
   - `apps/web/src/pages/rules/RulesReleasesPage.vue`（L58–L60、L577–L587）当前将 `管线发布` 排在第一个 Tab 并设为默认页，而实际运营中规则集变动远比搜索管线频繁（搜索管线本身已收进折叠的「底层配置」），导致用户每次进入发布页都要多点一次切到「规则集发布」。

7. **侧边栏左下角「阶段 1/2 闭环引导」卡片冗余**
   - `apps/web/src/layout/AppLayout.vue`（L591–L603）在侧栏底部渲染 `[data-test="sidebar-loop-guidance"]`（「阶段 1 · 效果评估 → 下一步：质量治理」等）。顶栏已精简为清晰的 4 模块，左下角卡片信息重复且占用侧栏纵向空间，在「质量治理」8+ 菜单项下更显拥挤。

### 0.2 根因与防回归工程原则

过去两轮导航重构后标题与眉标反复出现漂移，根本原因在于 **缺乏单一真相源（Single Source of Truth）**：
- 40 个页面各自声明了独立的 `*.eyebrow` 文案键，顶栏改名时极易漏改；
- 侧边栏 `labelKey` 与页面 H1 `title` 分别指向不同文案键，改了侧边栏就漏了页面 H1。

本次重构除全量修齐现有文案外，**必须引入架构级收口与自动化单测门禁**：
1. 所有业务页面的 `:eyebrow` 统一收口指向顶栏 4 大模块键（`nav.top.overview` / `nav.top.evaluation` / `nav.top.governance` / `nav.top.admin`），并同步更新历史 `*.eyebrow` 键保持向后兼容；
2. 新增自动化一致性校验单测，防止后续迭代再次出现缺眉标、旧模块名残留或侧边栏/页面标题漂移。

---

## 一、目标规范与全站对照总表

### 1.1 页面头部（`PageHeader.vue`）四条全站硬规范

1. **统一模块眉标（Eyebrow）**：
   - 所有挂载在 `AppLayout` 下的业务页面，顶部必须展示所属顶栏模块的 `eyebrow`：
     - 总览：`总览` / `Overview`（`nav.top.overview`）
     - 效果评估：`效果评估` / `Evaluation`（`nav.top.evaluation`）
     - 质量治理：`质量治理` / `Quality Governance`（`nav.top.governance`）
     - 系统设置：`系统设置` / `System Settings`（`nav.top.admin`）
   - 例外白名单（不归属 4 大业务模块或非 `PageHeader` 布局）：`InboxPage.vue`（全宽独立审批通知中心）、`LandingPage.vue`、`LoginPage.vue`、`NotFoundPage.vue`、`ModuleDisabledPage.vue`（保持 `common.notice` 提示眉标）。
2. **侧边栏标题 = 页面主标题（H1）**：
   - 凡是一对一对应侧边栏菜单项的页面，侧边栏文案与页面 H1 在**中英文下必须逐字一致**。
   - **唯一结构化特例（页内多 Tab 聚合中心）**：`流量实验中心`（`/experiments/*`）在侧边栏为单一入口，页内承载 `ExperimentsCenterTabs.vue` 3 个子 Tab；其 3 个子页面（`/experiments/list`、`/experiments/guardrails`、`/experiments/layers`）的 **H1 必须与对应子 Tab 文案逐字一致**，且均展示 `eyebrow="效果评估"`。
3. **详情页统一「模块眉标 + 返回上级面包屑」范式**：
   - 全部 6 个详情页（`EvalRoundDetailPage`、`EvalGateDetailPage`、`ExperimentsDetailPage`、`CasesClusterDetailPage`、`RulesRulesetDetailPage`、`RulesPipelineDetailPage`）统一同时展示：
     - `eyebrow`：所属顶栏模块（`效果评估` 或 `质量治理`）；
     - `breadcrumbs`：`[{ label: 父列表页名称, to: 父列表页路由 }, { label: 当前实体名称或兜底标题 }]`。
   - 调整 `apps/web/src/ui-kit/PageHeader.vue` 渲染顺序：**`eyebrow` 置于 `breadcrumbs` 之上**，确保列表页与详情页左上角第一行永远是统一的顶栏模块眉标，视觉锚点不跳动。
4. **英文全站统一 Title Case 与符号规范**：
   - 所有顶栏、侧边栏分组、侧边栏菜单、眉标、页面主标题（H1）及 Tab 文案的 `en-US` 统一采用 **Title Case**（如 `System Settings`、`Badcase Details`、`Experiment Center`），并列词统一使用 `&`（如 `Members & Permissions`、`Telemetry & Tracking`），同类实体列表统一使用复数（如 `API Tokens`、`Audit Logs`、`Search Projects`）。

---

### 1.2 侧边栏与页面命名优化建议总览（更易理解）

下表列出**建议调整命名**的条目（侧重消除父子同名、缩短侧栏过长文案、消除中英文认知割裂）；未列出的既有名称心智已足够清晰，保持稳定。

| 位置 | 现状命名（中 / 英） | 建议优化命名（中 / 英） | 优化理由 |
| :--- | :--- | :--- | :--- |
| 效果评估 · 分组 3 | `回归门禁` / `Regression Gates` | **`发布门禁`** / **`Release Gates`** | 原分组名与组内唯一菜单项「回归门禁」完全重名，改分组名为「发布门禁」消除父子同名冗余 |
| 效果评估 · 在线实验菜单 | `流量实验中心` / `Experiment center` | **`流量实验`** / **`Traffic Experiments`** | 移除冗余后缀「中心」/ `center`，与同级「评测轮次」「回归门禁」保持简洁节奏 |
| 效果评估 · 标注/仲裁页英文 | `Rating Workbench` / `Arbitration Bench` | `标注台` / **`Rating Queue`**；`仲裁台` / **`Arbitration`** | 英文同步移除 `Workbench` / `Bench`，两侧完全一致 |
| 效果评估 · 校准页 | 侧栏 `标准题库与校准` vs 页头 `标准题库与 LLM 校准` | 统一为 **`标准题库与校准`** / **`Gold Set & Calibration`** | 兼顾侧栏长度与页面一致性；“LLM 裁判校准”细节由页面副标题承载，同时统一英文 `Gold Set` 术语 |
| 顶栏铃铛 · 审批页 | `审批与通知中心` / `Approval Inbox` | **`审批与通知`** / `Approval Inbox` | 移除中文「中心」后缀，与英文 `Approval Inbox` 一致简洁 |
| 质量治理 · 诊断菜单 1 | `AI 自动修复驾驶舱` / `AI Auto-Fix Cockpit` | **`AI 自动修复`** / **`AI Auto-Fix`** | 移除营销词「驾驶舱」/ `Cockpit`，8 字缩为 6 字避免窄侧栏挤压待办角标 |
| 质量治理 · 诊断菜单 2 | `Query 诊断工作台` / `Query Diagnostic Workbench` | **`Query 诊断`** / **`Query Diagnosis`** | 移除「工作台」/ `Workbench`，与「AI 自动修复」对称简洁并统一 `Diagnosis` 拼写 |
| 质量治理 · 底层配置分组英文 | `底层配置` / `Foundations` | `底层配置` / **`Core Configuration`** | 原英文与「效果评估 → 基础配置（`Foundations`）」完全重名，区分后英文语义更清晰 |
| 质量治理 · 问题管理菜单 3 | 侧栏 `Badcase 明细` vs 页头 `发现问题` | 统一为 **`Badcase 明细`** / **`Badcase Details`** | 彻底消除旧文案「发现问题」造成的页面割裂，统一英文 Title Case |
| 质量治理 · 策略干预菜单 3 | 侧栏 `版本与发布` vs 页头 `发布与审批` | 统一为 **`版本与发布`** / **`Versions & Releases`** | 审批已收口至右上角 `/inbox`，页面标题必须移除「审批」避免误导 |
| 系统设置 · 组织菜单 2 | 侧栏 `搜索项目` vs 页头 `搜索项目管理` | 统一为 **`搜索项目`** / **`Search Projects`** | 去掉多余的「管理」后缀，与同区「模块开关」「成员与权限」「连接器」风格统一 |
| 系统设置 · 接入菜单 4 | 侧栏 `遥测与埋点` vs 页头 `遥测与埋点管理` | 统一为 **`遥测与埋点`** / **`Telemetry & Tracking`** | 去掉多余的「管理」后缀，统一英文 `&` 与 Title Case |

> **已确认命名决策**：全站移除「**驾驶舱**」「**工作台**」「**中心**」（及对应英文 `Cockpit`、`Workbench`、`Center`），不仅覆盖侧边栏与页面主标题，同时连带清零所有站内按钮、引导条与提示文案中的旧称（详见 `PT-04` 完整键清单）。

---

### 1.3 全站 40 个业务页面完整映射总表（目标终态）

#### A. 总览（Overview）与独立全局入口

| 路由 | 页面组件 | 目标 Eyebrow（中 / 英） | 目标侧边栏文案（中 / 英） | 目标页面 H1（中 / 英） | 变更类型 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `/overview` | `OverviewPage.vue` | `总览` / `Overview` | （全宽无侧栏；兜底：`健康度总览` / `Health Overview`） | `健康度总览` / `Health Overview` | 无变更（已对齐） |
| `/inbox` | `InboxPage.vue` | 无（全宽独立审批工作区） | 顶栏铃铛入口（**`审批与通知`** / `Approval Inbox`） | **`审批与通知`** / `Approval Inbox` | 移除「中心」后缀 |

#### B. 效果评估（Evaluation）

| 路由 | 页面组件 | 目标 Eyebrow（中 / 英） | 目标侧边栏 / Tab 文案（中 / 英） | 目标页面 H1（中 / 英） | 变更类型 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `/eval/rounds` | `EvalRoundsPage.vue` | **`效果评估`** / **`Evaluation`** | 离线评估 › `评测轮次` / `Evaluation Rounds` | `评测轮次` / `Evaluation Rounds` | 眉标去旧 |
| `/eval/rounds/:id` | `EvalRoundDetailPage.vue` | **`效果评估`** / **`Evaluation`** | （详情页）面包屑：`评测轮次 / {round.name}` | `{round.name}`（兜底：`轮次详情` / `Round Details`） | 眉标去旧 + 补面包屑 |
| `/eval/tasks` | `EvalTasksPage.vue` | **`效果评估`** / **`Evaluation`** | 离线评估 › `标注台` / **`Rating Queue`** | `标注台` / **`Rating Queue`** | **补眉标** + 英文去 Workbench |
| `/eval/exam` | `EvalExamPage.vue` | **`效果评估`** / **`Evaluation`** | （由标注台进入）面包屑：`标注台 / 标注员准入考试` | `标注员准入考试` / `Rater Qualification Exam` | **补眉标** + 补面包屑 |
| `/eval/arbitration` | `EvalArbitrationPage.vue` | **`效果评估`** / **`Evaluation`** | 离线评估 › `仲裁台` / **`Arbitration`** | `仲裁台` / **`Arbitration`** | **补眉标** + 英文去 Bench |
| `/experiments/list` | `ExperimentsListPage.vue` | **`效果评估`** / **`Evaluation`** | 在线实验 › **`流量实验`**（Tab 1：`实验列表` / `Experiments`） | `实验列表` / `Experiments` | 眉标去旧 + 侧栏精简 |
| `/experiments/guardrails` | `ExperimentsGuardrailsPage.vue` | **`效果评估`** / **`Evaluation`** | 在线实验 › **`流量实验`**（Tab 2：`护栏告警与结题` / `Guardrails & Closure`） | **`护栏告警与结题`** / **`Guardrails & Closure`** | 眉标去旧 + H1 对齐 Tab |
| `/experiments/layers` | `ExperimentsLayersPage.vue` | **`效果评估`** / **`Evaluation`** | 在线实验 › **`流量实验`**（Tab 3：`实验层管理` / **`Experiment Layers`**） | `实验层管理` / `Experiment Layers` | 眉标去旧 + Tab 英文对齐 |
| `/experiments/:id` | `ExperimentsDetailPage.vue` | **`效果评估`** / **`Evaluation`** | （详情页）面包屑：`实验列表 / {experiment.name}` | `{experiment.name}`（兜底：`实验详情` / `Experiment Details`） | 眉标去旧 + 补面包屑 |
| `/eval/gates` | `EvalGatesPage.vue` | **`效果评估`** / **`Evaluation`** | **发布门禁** › `回归门禁` / `Regression Gates` | `回归门禁` / `Regression Gates` | 眉标去旧 + 分组去重名 |
| `/eval/gates/:id` | `EvalGateDetailPage.vue` | **`效果评估`** / **`Evaluation`** | （详情页）面包屑：`回归门禁 / 门禁运行详情` | `门禁运行详情` / `Gate Run Details` | 眉标去旧 + 补面包屑 |
| `/eval/query-sets` | `EvalQuerySetsPage.vue` | **`效果评估`** / **`Evaluation`** | 基础配置 › `查询集` / `Query Sets` | `查询集` / `Query Sets` | 眉标去旧 |
| `/eval/calibration` | `EvalCalibrationPage.vue` | **`效果评估`** / **`Evaluation`** | 基础配置 › `标准题库与校准` / `Gold Set & Calibration` | **`标准题库与校准`** / **`Gold Set & Calibration`** | 眉标去旧 + 中英文标题对齐 |
| `/eval/settings` | `EvalSettingsPage.vue` | **`效果评估`** / **`Evaluation`** | 基础配置 › `评测设置` / `Evaluation Settings` | `评测设置` / `Evaluation Settings` | 眉标去旧 |

#### C. 质量治理（Quality Governance）

| 路由 | 页面组件 | 目标 Eyebrow（中 / 英） | 目标侧边栏文案（中 / 英） | 目标页面 H1（中 / 英） | 变更类型 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `/overview/autopilot` | `AutopilotPage.vue` | `质量治理` / `Quality Governance` | 诊断与修复 › **`AI 自动修复`** / **`AI Auto-Fix`** | **`AI 自动修复`** / **`AI Auto-Fix`** | 侧栏与 H1 精简对齐 |
| `/overview/workbench` | `OverviewWorkbenchPage.vue` | `质量治理` / `Quality Governance` | 诊断与修复 › **`Query 诊断`** / **`Query Diagnosis`** | **`Query 诊断`** / **`Query Diagnosis`** | 侧栏与 H1 精简对齐 |
| `/cases/overview` | `CasesOverviewPage.vue` | **`质量治理`** / **`Quality Governance`** | 问题管理 › `问题概览` / `Issue Overview` | `问题概览` / `Issue Overview` | **补眉标** |
| `/cases/clusters` | `CasesClustersPage.vue` | **`质量治理`** / **`Quality Governance`** | 问题管理 › `问题簇` / **`Issue Clusters`** | `问题簇` / `Issue Clusters` | **补眉标** + 侧栏英文大写 |
| `/cases/clusters/:id` | `CasesClusterDetailPage.vue` | **`质量治理`** / **`Quality Governance`** | （详情页）面包屑：`问题簇 / {cluster.title}` | `{cluster.title}`（兜底：`问题簇详情` / `Cluster Details`） | **补眉标**（保留面包屑） |
| `/cases/items` | `CasesItemsPage.vue` | **`质量治理`** / **`Quality Governance`** | 问题管理 › `Badcase 明细` / **`Badcase Details`** | **`Badcase 明细`** / **`Badcase Details`** | **补眉标** + **修复 H1 旧文案** |
| `/rules/rulesets` | `RulesRulesetsPage.vue` | **`质量治理`** / **`Quality Governance`** | 策略干预 › `规则集管理` / `Ruleset Management` | `规则集管理` / `Ruleset Management` | **补眉标** |
| `/rules/rulesets/:id` | `RulesRulesetDetailPage.vue` | **`质量治理`** / **`Quality Governance`** | （详情页）面包屑：`规则集管理 / {ruleset.name}` | `{ruleset.name}`（兜底：`规则集详情` / `Ruleset Details`） | **补眉标** + 兜底标题优化 |
| `/rules/sandbox` | `RulesSandboxPage.vue` | **`质量治理`** / **`Quality Governance`** | 策略干预 › `沙箱测试` / `Sandbox Testing` | `沙箱测试` / **`Sandbox Testing`** | **补眉标** + 英文对齐 |
| `/rules/releases` | `RulesReleasesPage.vue` | **`质量治理`** / **`Quality Governance`** | 策略干预 › `版本与发布` / `Versions & Releases` | **`版本与发布`** / **`Versions & Releases`** | **补眉标** + **修复 H1 旧文案** |
| `/rules/overview` | `RulesStrategyOverviewPage.vue` | **`质量治理`** / **`Quality Governance`** | 底层配置 › `策略生效总览` / `Strategy Overview` | `策略生效总览` / `Strategy Overview` | **补眉标** |
| `/rules/blocklist` | `RulesBlocklistPage.vue` | **`质量治理`** / **`Quality Governance`** | 底层配置 › `全局黑名单` / `Global Blocklist` | `全局黑名单` / `Global Blocklist` | **补眉标** |
| `/rules/pipelines` | `RulesPipelinesPage.vue` | **`质量治理`** / **`Quality Governance`** | 底层配置 › `搜索管线` / `Search Pipelines` | `搜索管线` / `Search Pipelines` | **补眉标** |
| `/rules/pipelines/:id` | `RulesPipelineDetailPage.vue` | **`质量治理`** / **`Quality Governance`** | （详情页）面包屑：`搜索管线 / {profile.name}` | `{profile.name}`（兜底：`管线详情` / `Pipeline Details`） | **补眉标**（保留面包屑） |

#### D. 系统设置（System Settings）

| 路由 | 页面组件 | 目标 Eyebrow（中 / 英） | 目标侧边栏文案（中 / 英） | 目标页面 H1（中 / 英） | 变更类型 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `/admin/modules` | `AdminModulesPage.vue` | `系统设置` / **`System Settings`** | 组织与权限 › `模块开关` / `Module Switches` | `模块开关` / **`Module Switches`** | 英文 Title Case 对齐 |
| `/admin/projects` | `AdminProjectsPage.vue` | `系统设置` / **`System Settings`** | 组织与权限 › `搜索项目` / `Search Projects` | **`搜索项目`** / **`Search Projects`** | 去「管理」后缀 + 英文对齐 |
| `/admin/members` | `AdminMembersPage.vue` | `系统设置` / **`System Settings`** | 组织与权限 › `成员与权限` / `Members & Permissions` | `成员与权限` / **`Members & Permissions`** | 英文 `&` 与大写对齐 |
| `/admin/connectors` | `AdminConnectorsPage.vue` | `系统设置` / **`System Settings`** | 接入与基础设施 › `连接器` / `Connectors` | `连接器` / `Connectors` | 英文眉标对齐 |
| `/admin/gateways` | `AdminGatewaysPage.vue` | `系统设置` / **`System Settings`** | 接入与基础设施 › `网关节点` / `Gateway Nodes` | `网关节点` / **`Gateway Nodes`** | 英文 Title Case 对齐 |
| `/admin/llm` | `AdminLlmPage.vue` | `系统设置` / **`System Settings`** | 接入与基础设施 › `LLM 提供方` / `LLM Providers` | `LLM 提供方` / **`LLM Providers`** | 英文 Title Case 对齐 |
| `/admin/telemetry` | `AdminTelemetryPage.vue` | `系统设置` / **`System Settings`** | 接入与基础设施 › `遥测与埋点` / `Telemetry & Tracking` | **`遥测与埋点`** / **`Telemetry & Tracking`** | 去「管理」后缀 + 英文对齐 |
| `/admin/tokens` | `AdminTokensPage.vue` | `系统设置` / **`System Settings`** | 接入与基础设施 › `API Token` / `API Tokens` | `API Token` / **`API Tokens`** | 英文复数对齐 |
| `/admin/webhooks` | `AdminWebhooksPage.vue` | `系统设置` / **`System Settings`** | 接入与基础设施 › `外部 Webhook` / `Outbound Webhooks` | `外部 Webhook` / `Outbound Webhooks` | 英文眉标对齐 |
| `/admin/audit` | `AdminAuditPage.vue` | `系统设置` / **`System Settings`** | 审计与治理 › `审计日志` / `Audit Logs` | `审计日志` / **`Audit Logs`** | 英文复数与大写对齐 |

> **未挂载历史页面说明**：`apps/web/src/pages/admin/AdminApprovalsPage.vue`（`/admin/approvals` 已重定向至 `/inbox?category=change_request`）与 `apps/web/src/pages/rules/RulesPipelinePage.vue`（`/rules/pipeline` 已重定向至 `/rules/overview`）当前未在路由表中挂载，不属于本次用户可见 UI 改造范围，无需改动其模板（保留兼容避免破坏旧测试即可）。

---

## 二、分模块详细需求（`PT-01` ~ `PT-08`）

### PT-01：`PageHeader.vue` 视觉顺序微调与详情页统一范式

- **核心目标**：让全站列表页与详情页的顶部层级结构完全一致——第一行永远是所属顶栏模块眉标（`eyebrow`），详情页紧随其后展示可返回父列表的 `breadcrumbs`，再下方是主标题 `h1` 与副标题 `subtitle`。
- **改造要求**：
  1. **调整 `apps/web/src/ui-kit/PageHeader.vue` DOM 顺序**：
     - 将 `<span v-if="props.eyebrow" class="sl-page-header__eyebrow">` 移至 `<nav v-if="props.breadcrumbs && props.breadcrumbs.length > 0" class="sl-page-header__breadcrumbs">` 上方。
     - 检查 `apps/web/src/ui-kit/primitives.css` 中 `.sl-page-header__eyebrow` 与 `.sl-page-header__breadcrumbs` 间距，确保二者同时出现时垂直节奏紧凑自然（无多余留白或粘连）。
  2. **补齐 4 个子/详情页的 `breadcrumbs`**：
     - `EvalRoundDetailPage.vue`：`[{ label: t("eval.rounds.title"), to: "/eval/rounds" }, { label: detail.value?.round.name ?? t("eval.roundDetail.title") }]`
     - `EvalGateDetailPage.vue`：`[{ label: t("eval.gates.title"), to: "/eval/gates" }, { label: t("uxStandards.eval.gateDetailTitle") }]`
     - `ExperimentsDetailPage.vue`：`[{ label: t("experiments.list.title"), to: "/experiments/list" }, { label: experiment.value?.name ?? t("experiments.detail.titleFallback") }]`
     - `EvalExamPage.vue`：`[{ label: t("eval.tasks.title"), to: "/eval/tasks" }, { label: t("eval.exam.title") }]`
     - 均绑定 `@navigate="router.push"`，与既有的 `CasesClusterDetailPage`、`RulesRulesetDetailPage`、`RulesPipelineDetailPage` 行为一致。
- **❌ 禁止反例**：
  - ❌ 禁止在详情页只显示面包屑而不显示模块 `eyebrow`，或只显示 `eyebrow` 而不提供可点击返回的父级面包屑。
  - ❌ 禁止在 `PageHeader.vue` 外另行手写重复的自定义页头 DOM 替代 `PageHeader`。
- **验收标准**：所有列表页与详情页左上角第一行均为模块眉标；全部 6 个详情页及准入考试页均具备可点击返回父列表的面包屑导航。

---

### PT-02：全站页面顶部眉标（Eyebrow）全量补齐与旧文案清零

- **核心目标**：消除全部 15 个页面的眉标缺失和 11 个页面的旧模块名残留，实现全站眉标与顶栏 4 大模块 100% 同源。
- **改造要求**：
  1. **统一采用顶栏模块键作为眉标单一真相源**：
     - 「效果评估」下全部 14 个页面（`eval/*` 10 页 + `experiments/*` 4 页）：`:eyebrow="t('nav.top.evaluation')"`；
     - 「质量治理」下全部 14 个页面（`AutopilotPage`、`OverviewWorkbenchPage`、`cases/*` 4 页、`rules/*` 8 页）：`:eyebrow="t('nav.top.governance')"`；
     - 「系统设置」下全部 10 个页面（`admin/*` 10 页）：`:eyebrow="t('nav.top.admin')"`；
     - 「总览」（`OverviewPage`）：`:eyebrow="t('nav.top.overview')"`。
  2. **同步更新历史 `*.eyebrow` 文案键的值（向后兼容）**：
     - 将 `zh-CN.ts` 与 `en-US.ts` 中既有 `eval.*.eyebrow`、`querySets.eyebrow`、`calibrationPage.eyebrow`、`uxStandards.eval.gateDetailEyebrow`、`experiments.*.eyebrow`、`uxStandards.experiments.layersPageEyebrow` 的值统一更新为「效果评估」/ `"Evaluation"`；
     - 将 `admin.*.eyebrow`、`adminMembers.eyebrow`、`adminGateways.eyebrow` 的英文统一由 `"System settings"` 更新为 `"System Settings"`。
- **❌ 禁止反例**：
  - ❌ 禁止在「效果评估」任一页面顶部继续渲染「离线评测」「流量实验」或「离线评测 · 回归门禁」旧眉标。
  - ❌ 禁止遗漏 `Cases*`、`Rules*` 或 `EvalTasks`、`EvalArbitration`、`EvalExam` 的 `:eyebrow` 属性。
- **验收标准**：任意已挂载业务页渲染后，`.sl-page-header__eyebrow` 均存在且严格等于其所属顶栏模块文案（中英文均匹配）。

---

### PT-03：侧边栏、页内 Tab 与页面主标题（H1）全量统一

- **核心目标**：彻底消除侧边栏文案与对应页面 H1“点 A 进 B”的割裂感，并统一英文 Title Case / 术语 / 单复数。
- **改造要求**：
  1. **修复中文核心不一致（6 处）**：
     - `CasesItemsPage.vue`（`cases.items.title`）：`发现问题` → **`Badcase 明细`**（英文 `Discover Issues` → **`Badcase Details`**）；同步检查 `nav.sidebar.cases.items` 旧键避免术语漂移。
     - `RulesReleasesPage.vue`（`rules.releases.title`）：`发布与审批` → **`版本与发布`**（英文 `Releases & Approvals` → **`Versions & Releases`**）。
     - `EvalCalibrationPage.vue`（`eval.standardBank.title`）：`标准题库与 LLM 校准` → **`标准题库与校准`**（英文 `Golden Question Bank & LLM Calibration` → **`Gold Set & Calibration`**）；副标题 `calibrationPage.subtitle` 保留对标准题库与 LLM 裁判校准的说明。
     - `ExperimentsGuardrailsPage.vue`（`experiments.guardrails.title`）：`护栏与结题` → **`护栏告警与结题`**（与 `ux.experiments.nav.tabGuardrails` 对齐；英文统一为 **`Guardrails & Closure`**，同步更新 `ux.experiments.nav.tabGuardrails`）。
     - `AdminProjectsPage.vue`（`admin.projects.title`）：`搜索项目管理` → **`搜索项目`**（英文 `Search project management` → **`Search Projects`**）。
     - `AdminTelemetryPage.vue`（`admin.telemetry.title`）：`遥测与埋点管理` → **`遥测与埋点`**（英文 `Telemetry and tracking management` → **`Telemetry & Tracking`**）。
     - 顺手修正 `RulesRulesetDetailPage.vue` 兜底标题：`ruleset?.name ?? t('rules.rulesets.title')` → 新增/改用 `规则集详情` / `Ruleset Details`（避免加载态时详情页 H1 显示「规则集管理」）。
  2. **统一英文术语、大小写与单复数（12 处）**：
     - `eval.tasks.title`：`Rating Bench` → `Rating Workbench`；
     - `nav.sidebar.eval.arbitration` & `eval.arbitration.title`：统一为 `Arbitration Workbench`；
     - `ux.experiments.nav.tabLayers`：`Layers` → `Experiment Layers`；
     - `ux.cases.nav.clusters`：`Issue clusters` → `Issue Clusters`；
     - `ux.cases.nav.items`：`Badcase details` → `Badcase Details`；
     - `rules.ia.sandboxTitle`：`Sandbox` → `Sandbox Testing`；
     - `admin.modules.title`：`Module switches` → `Module Switches`；
     - `adminMembers.title`：`Members and permissions` → `Members & Permissions`；
     - `adminGateways.title`：`Gateway nodes` → `Gateway Nodes`；
     - `admin.llm.title`：`LLM providers` → `LLM Providers`；
     - `admin.tokens.title`：`API Token` → `API Tokens`；
     - `admin.audit.title`：`Audit log` → `Audit Logs`。
- **❌ 禁止反例**：
  - ❌ 禁止仅修改 `zh-CN.ts` 而不对齐 `en-US.ts` 和 `locales/ux/*.ts`。
  - ❌ 禁止在页面 H1 保留「发现问题」「发布与审批」等已废弃旧名称。
- **验收标准**：对照 1.3 映射总表，全部 40 个页面在中英文切换下均满足「侧边栏（或页内 Tab）= 页面 H1」。

---

### PT-04：可读性命名精简与全站「驾驶舱 / 工作台 / 中心」及旧标题引用清零

- **核心目标**：在零结构改动的前提下，彻底移除全站文案中的「**驾驶舱**」「**工作台**」「**中心**」（及英文 `Cockpit`、`Workbench`、`Center`），消除「回归门禁」父子重名，并同步清零所有按钮、引导条与提示文案中对「发现问题」「发布与审批」的旧页面引用。
- **改造要求**：
  1. **消除分组重名与区分英文分组名**：
     - `nav.sidebar.evaluation.groups.gates`：`回归门禁` / `Regression Gates` → **`发布门禁`** / **`Release Gates`**（组内菜单项保持 `回归门禁` / `Regression Gates`）。
     - `nav.sidebar.governance.groups.foundations`：中文保持 `底层配置`，英文 `Foundations` → **`Core Configuration`**。
  2. **全量移除「驾驶舱」/ `Cockpit`（已全库核实共 10 处，必须逐一清理）**：
     | i18n Key | 现状（中 / 英） | 目标文案（中 / 英） |
     | :--- | :--- | :--- |
     | `nav.sidebar.overview.autopilot` | `AI 自动修复驾驶舱` / `AI Auto-Fix Cockpit` | **`AI 自动修复`** / **`AI Auto-Fix`** |
     | `overview.autopilot.title` | `AI 自动修复驾驶舱` / `AI Auto-Fix Cockpit` | **`AI 自动修复`** / **`AI Auto-Fix`** |
     | `nextAction.autopilot.cta` | `前往决策驾驶舱` / `Open decision cockpit` | **`前往 AI 自动修复`** / **`Open AI Auto-Fix`** |
     | `cases.clusterDetail.handoffAutopilotLink` | `前往自动修复驾驶舱` / `Go to Autopilot` | **`前往 AI 自动修复`** / **`Go to AI Auto-Fix`** |
     | `cases.governance.routing.autopilotLink` | `前往自动修复驾驶舱` / `Open AI Autopilot` | **`前往 AI 自动修复`** / **`Open AI Auto-Fix`** |
     | `ux.eval.gates.guideAutopilotLink` | `AI 自动修复驾驶舱` / `AI Auto-Fix Cockpit` | **`AI 自动修复`** / **`AI Auto-Fix`** |
     | `ux.eval.gates.guidePrimaryPath` | `日常主路径：在「发布与审批」或「AI 自动修复驾驶舱」一键发起门禁，无需手动填写。` | **`日常主路径：在「版本与发布」或「AI 自动修复」一键发起门禁，无需手动填写。`**（英文同步替换为 `Versions & Releases` 与 `AI Auto-Fix`） |
     | `ux.inbox.actions.openAutopilot` | `前往驾驶舱` / `Open Cockpit` | **`前往 AI 自动修复`** / **`Open AI Auto-Fix`** |
     | `ux.inbox.autopilot.noPreview` | `当前运行暂无回放快照，可前往驾驶舱或沙箱查看。` | **`当前运行暂无回放快照，可前往 AI 自动修复或沙箱测试查看。`**（英文同步替换 `cockpit` → `AI Auto-Fix`、`sandbox` → `Sandbox Testing`） |
     | `modules.overview.description` | `平台健康度与 AI 自动修复驾驶舱。` | **`平台健康度与 AI 自动修复。`** / **`Platform health and AI Auto-Fix.`** |
  3. **全量移除「工作台」/ `Workbench`（已全库核实共 9 处，必须逐一清理）**：
     | i18n Key | 现状（中 / 英） | 目标文案（中 / 英） |
     | :--- | :--- | :--- |
     | `nav.sidebar.overview.workbench` | `Query 诊断工作台` / `Query Diagnostic Workbench` | **`Query 诊断`** / **`Query Diagnosis`** |
     | `workbench.title` | `Query 诊断工作台` / `Query Diagnosis Workbench` | **`Query 诊断`** / **`Query Diagnosis`** |
     | `nav.sidebar.eval.tasks` & `eval.tasks.title` | `标注台` / `Rating Workbench` / `Rating Bench` | `标注台` / **`Rating Queue`** |
     | `nav.sidebar.eval.arbitration` & `eval.arbitration.title` | `仲裁台` / `Arbitration` / `Arbitration Bench` | `仲裁台` / **`Arbitration`** |
     | `eval.roundDetail.stateHint.humanDraft` | 中文已为「标注台」；英文 `...in the workbench.` | 英文改为 **`...in the rating queue.`** |
     | `eval.roundDetail.stateHint.arbitrating` | 中文已为「仲裁台」；英文 `...in the arbitration workbench.` | 英文改为 **`...in Arbitration.`** |
     | `ux.eval.settings.qcFieldHints.requireExam` | 中文已为「标注台」；英文 `...entering the rating workbench.` | 英文改为 **`...entering the rating queue.`** |
     | `cases.stages.hint` | `问题治理按「发现问题 → 归纳与治理问题」推进：先收录 Badcase，再在问题簇工作台完成归并、归因、移交与验证闭环。` | **`问题治理按「Badcase 明细 → 问题簇」推进：先收录 Badcase，再在问题簇完成归并、归因、移交与验证闭环。`**（英文同步移除 `Discover Issues` 与 `workbench`） |
     | `login.subtitle` & `login.panelBody` | `使用平台账号进入一体化搜索质量工作台` / `登录后进入统一工作台：...` | **`使用平台账号进入一体化搜索质量平台`** / **`登录后即可完成全链路治理：...`**（英文已是 `workspace`，无需改） |
  4. **全量移除「中心」/ `Center`（已全库核实共 7 处，必须逐一清理）**：
     | i18n Key | 现状（中 / 英） | 目标文案（中 / 英） |
     | :--- | :--- | :--- |
     | `ux.experiments.nav.center` | `流量实验中心` / `Experiment center` | **`流量实验`** / **`Traffic Experiments`** |
     | `ux.inbox.title` & `ux.inbox.bell.label` | `审批与通知中心` / `Approval Inbox` | **`审批与通知`** / `Approval Inbox` |
     | `ux.inbox.bell.ariaLabel` & `ariaLabelEmpty` | `打开审批与通知中心...` | **`打开审批与通知...`** |
     | `nav.sidebar.rules.inboxBanner` | `...已汇总至右上角审批与通知中心。` | **`...已汇总至右上角审批与通知。`** |
     | `nav.sidebar.rules.inboxBannerLink` | `前往审批通知中心` / `Open Approval Inbox` | **`前往审批与通知`** / `Open Approval Inbox` |
     | `rules.pipeline.goApprovalsAction` | `前往审批中心` / `Go to Approval Center` | **`前往审批与通知`** / **`Go to Approval Inbox`** |
     | `ux.overview.actionCenter.title` | `唯一行动中心` / `Single action center` | **`优先行动`** / **`Priority Actions`** |
  5. **同步清零站内按钮/提示中残留的旧页面名（「发现问题」→「Badcase 明细」、「发布与审批」→「版本与发布」，共 11 处）**：
     - 「发现问题」残留：`nav.sidebar.cases.items`、`cases.overview.emptyHint`、`cases.overview.goDiscover`（→ `前往 Badcase 明细` / `Go to Badcase Details`）、`cases.stages.backDiscover`（→ `返回 Badcase 明细` / `Back to Badcase Details`）、`cases.stages.discover`（→ `Badcase 明细`）、`cases.import.eyebrow`（→ `阶段 1 · 收录 Badcase`）。*(注：`landing.ctaBody` 与 `landing.featuresSubtitle` 中“从评测发现问题到实验验证上线”为自然语言动词短语，非页面名称，保持不动。)*
     - 「发布与审批」残留：`eval.gates.explainerTrigger`、`eval.gates.passActionsHint`、`experiments.detail.closureGoReleases`（→ `前往版本与发布`）、`rules.rulesets.goReleasesAction`（→ `前往版本与发布` / `Go to Versions & Releases`）、`rules.sandbox.handoff.viewReleases`（→ `查看版本与发布` / `View Versions & Releases`）、`ux.eval.gates.guideReleasesLink`（→ `版本与发布` / `Versions & Releases`）、`ux.rules.experiments.overlayRolloutBanner` & `overlayRolloutLink`（→ `版本与发布` / `前往版本与发布`）。
- **❌ 禁止反例**：
  - ❌ 禁止更改 `navigation.ts` 中的分组结构、折叠默认态、路由路径或待办角标口径。
  - ❌ 禁止只改侧边栏名称而遗漏按钮（如「前往驾驶舱」「前往决策驾驶舱」「前往自动修复驾驶舱」「前往审批通知中心」「前往发布与审批」「去发现问题」）与引导文案。
  - ❌ 禁止全局机械查找替换导致误伤 `landing.ctaBody` / `landing.featuresSubtitle` 的自然语言动词“发现问题”或代码变量名 `workbench`。
- **验收标准**：侧边栏无父子重名分组；全站 `locales/` 面向用户的中英文文案中零残留「驾驶舱」「工作台」「中心」（及 `Cockpit`、`Workbench`、`Center`）；所有跳转按钮、引导条与目标页面 H1 100% 同名。

---

### PT-05：自动化一致性门禁与受影响测试同步

- **核心目标**：把本次梳理的规范固化为自动化测试，确保未来新增页面或重构导航时不会再次出现“缺眉标 / 旧文案 / 标题不统一 / 禁用后缀回流”。
- **需新增的守卫测试（建议写入 `apps/web/src/page-header-consistency.test.ts` 或并入 `apps/web/src/terminology.test.ts`）**：
  1. **全量页面眉标存在性检查**：扫描 `apps/web/src/pages/**/*.vue`（排除白名单：`InboxPage.vue`、`LandingPage.vue`、`LoginPage.vue`、`NotFoundPage.vue`、`ModuleDisabledPage.vue`、弹窗组件 `*Dialog.vue`、未挂载遗留页 `AdminApprovalsPage.vue` / `RulesPipelinePage.vue`），断言每个页面均渲染 `<PageHeader` 且显式传入 `:eyebrow`。
  2. **眉标与顶栏模块同源检查**：断言每个已挂载路由对应的页面 `:eyebrow` 均绑定所属 `resolveArea(path)` 的 `nav.top.*` 键（`zh-CN` 与 `en-US` 均不得出现旧文案 `离线评测` / `流量实验` / `System settings`）。
  3. **侧边栏 vs 页面主标题一致检查**：对 `SIDEBAR_NAV` 中除 `experiments-center` 外的所有菜单项，断言其中英文文案与对应页面 `PageHeader :title` 键解析值 100% 相等；对 `experiments` 3 个子页面，断言其 `:title` 与 `ux.experiments.nav.tab{List,Guardrails,Layers}` 100% 相等。
  4. **禁用重工业后缀与旧页面名防回流检查**：断言 `locales/{zh-CN,en-US}.ts` 及 `locales/ux/*.ts` 中所有面向用户文案不含 `驾驶舱`、`工作台`、`中心`、`Cockpit`、`Workbench`、`Center`（以及非自然语言场景的旧页面名 `发布与审批`）。
  5. **英文 Title Case 检查**：校验所有 `TOP_NAV`、`SIDEBAR_NAV` 及页面 H1 的英文文案首字母规范。
- **需同步更新的既有测试清单（已静态核实）**：
  - `apps/web/src/terminology.test.ts`：同步更新锁定的 `nav.sidebar.*` 断言（如 `autopilot`、`groups.gates`、`cases.items` 等）。
  - `apps/web/src/navigation.test.ts`：同步更新侧栏文案断言（`流量实验`、`AI 自动修复`、`Query 诊断`、`发布门禁`）及眉标断言。
  - `apps/web/src/approval-inbox.test.ts` & `apps/web/src/overview-command-center.test.ts`：同步更新 `审批与通知`、`前往 AI 自动修复`、`优先行动` 等文案断言。
  - `apps/web/src/cases-rules-flow.test.ts` & `apps/web/src/cases-workflow.test.ts` & `apps/web/src/pages.test.ts`：将旧断言 `发现问题` 更新为 `Badcase 明细`，`发布与审批` 更新为 `版本与发布`。
  - `apps/web/src/eval-calibration.test.ts`：将旧断言 `标准题库与 LLM 校准` 更新为 `标准题库与校准`。
  - `apps/web/src/experiments-flow.test.ts`：将旧断言 `护栏与结题` 更新为 `护栏告警与结题`。
  - `apps/web/src/telemetry-admin.test.ts`：将旧断言 `遥测与埋点管理` 更新为 `遥测与埋点`。
  - `apps/web/src/i18n.test.ts`：确保中英文键集合、插值占位符与零中文残留门禁全绿。
  - `apps/web/src/ui-kit.test.ts`：如校验 `PageHeader` 的 `eyebrow` / `breadcrumbs` 顺序，同步更新断言。

---

### PT-06：顶栏菜单防跳动（零横向位移）布局加固

- **核心目标**：无论切换至「系统设置」挂载 `组织级` 徽章、切换不同长度的项目名、抑或右侧通知角标/租户名动态变化，桌面端顶部主导航栏始终锁定在视口水平中心，做到 **0px 横向跳动**。
- **改造要求**：
  1. **桌面端 `.sl-header` 改为三列对称 CSS Grid（`apps/web/src/ui-kit/shell.css`）**：
     - 桌面端（`min-width: 960px`）将 `.sl-header` 由 `display: flex` 升级为：
       - `display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); align-items: center; gap: var(--space-4);`
     - `.sl-header__left`：`justify-self: start; min-width: 0; max-width: 100%;`（确保左侧超长项目名或挂载 `admin-org-badge` 时仅在左轨道内部收缩/截断，绝不挤压中间轨道）；
     - `.sl-header__center`：`justify-self: center; min-width: 0;`
     - `.sl-header__right`：`justify-self: end; min-width: 0;`
     - 保留 `data-test="admin-org-badge"` 在 `activeArea === 'admin'` 时的挂载行为（确保 `apps/web/src/project-switcher.test.ts` 断言零破坏），且在 960px–1240px 区间允许 `.sl-project-switcher` 随左侧轨道平滑缩窄（`flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis;`），不挤压中间导航。
     - 平板与手机端（`@media (max-width: 959px)`）维持既有 `display: flex` 与换行流式布局，避免窄屏强行三列挤压。
  2. **消除顶栏链接激活态字重抖动（`apps/web/src/ui-kit/primitives.css`）**：
     - 将 `.sl-topnav__link` 与 `.sl-topnav__link.is-active` 的 `font-weight` 统一保持为 `500`（激活态通过 `--text-muted` → `--text` 颜色对比、图标 `opacity: 1` 及底部 `2px` 指示条清晰区分，与 Vercel 顶栏规范一致），或通过隐藏伪元素预留粗体宽度，确保点击切换任意顶栏 Tab 时相邻菜单项宽度 0px 变化。
- **❌ 禁止反例**：
  - ❌ 禁止为了修跳动而直接删除 `data-test="admin-org-badge"` 导致破坏 `project-switcher.test.ts` 与组织级模式提示。
  - ❌ 禁止在桌面端继续用 `display: flex` + `flex: 1 1 auto` 计算居中位置，导致左右任一侧内容宽度变化即引起顶栏位移。
  - ❌ 禁止在 960px–1280px 常见笔记本视口下因 Grid 三列导致左侧项目选择器或右侧工具栏溢出遮挡中间导航。
- **验收标准**：在桌面端（1280px / 1440px / 1920px）从「总览」「效果评估」「质量治理」点击切换至「系统设置」及切回时，`[data-test="top-nav"]` 的 `getBoundingClientRect().left` 与各菜单项宽度均保持 0px 位移；`project-switcher.test.ts` 保持全绿；窄屏（`<= 959px` 与 `<= 639px`）无溢出或错位。

---

### PT-07：「版本与发布」页（`/rules/releases`）调整为「规则集发布」居首且默认选中

- **核心目标**：按实际操作频次排序，让高频变动的「规则集发布」排在首位并作为默认视图，低频的「管线发布」退居第二 Tab。
- **改造要求**：
  1. **默认 Tab 切换（`apps/web/src/pages/rules/RulesReleasesPage.vue` L58–L60）**：
     - 将 `activeTab` 初始化逻辑从 `route.query.tab === "rulesets" || routeVersion !== "" ? "rulesets" : "pipelines"` 调整为：
       - `const activeTab = ref<"rulesets" | "pipelines">(route.query.tab === "pipelines" ? "pipelines" : "rulesets");`
     - 保留既有深链兼容：`?tab=pipelines` 直达管线发布 Tab，`?tab=rulesets`、`?version=...`、`?ruleset_version=...` 正常聚焦规则集发布 Tab。
  2. **Tab 顺序与英文大小写对齐（`RulesReleasesPage.vue` L577–L587 & `locales/en-US.ts`）**：
     - `<ElTabs>` 内将 `name="rulesets"`（`规则集发布`）调至第一项，`name="pipelines"`（`管线发布`）调至第二项。
     - 同步对齐英文 Title Case：`rules.ia.releasesTabRulesets`：`Ruleset releases` → **`Ruleset Releases`**；`rules.ia.releasesTabPipelines`：`Pipeline releases` → **`Pipeline Releases`**。
- **❌ 禁止反例**：
  - ❌ 禁止破坏 `?tab=pipelines` 或 `?ruleset_version=` 深链定位行为。
- **验收标准**：无 query 参数访问 `/rules/releases` 时，首屏默认选中第一项「规则集发布」并展示 `[data-test="rules-releases-table"]`；点击第二项「管线发布」或携带 `?tab=pipelines` 可正常查看管线发布列表。

---

### PT-08：移除侧边栏左下角「阶段 1/2 闭环引导」卡片

- **核心目标**：精简侧边栏视觉噪音，释放纵向空间，不再在侧栏底部重复展示「阶段 1 · 效果评估 / 阶段 2 · 质量治理 / 平台与组织管理」引导卡片。
- **改造要求**：
  1. **移除 `AppLayout.vue` 中的 `#sidebar-footer` 闭环引导渲染块**：
     - 删除 `apps/web/src/layout/AppLayout.vue` 中 `<template #sidebar-footer>` 下的 `.sl-loop-footer` / `[data-test="sidebar-loop-guidance"]` DOM，以及仅为此服务的 `loopGuidance` computed 与 `getLoopGuidance` 导入。
     - 保留 `AppShell.vue` 中的 `v-if="$slots['sidebar-footer']"` 插槽机制（不传插槽时 `.sl-aside__footer` 自动不渲染，保留组件扩展性）。
     - 清理不再使用的 `.sl-loop-footer*` CSS（或在确认无引用后一并清理）。
  2. **同步更新测试**：
     - 更新 `apps/web/src/navigation.test.ts` 中对 `[data-test="sidebar-loop-guidance"]` 的既有断言，改为断言侧栏不再渲染 `[data-test="sidebar-loop-guidance"]`。
     - `navigation.ts` 中的 `getLoopGuidance` 如已无任何调用方，可同步移除并清理 `terminology.test.ts` 中对应 `loop.guidance` 锁定断言（或按需保留文案键兼容 `i18n.test.ts`）。
- **❌ 禁止反例**：
  - ❌ 禁止删除 `AppShell.vue` 的 `#sidebar-footer` 插槽定义本身（仅在 `AppLayout.vue` 中不再传入）。
  - ❌ 禁止遗留空白的 `.sl-aside__footer` 边框线占用侧栏底部空间。
- **验收标准**：在「效果评估」「质量治理」「系统设置」任意页面下，侧边栏底部均不再渲染「阶段 1/2」引导卡片与多余底部分割线，侧栏菜单空间更充裕。

---

## 三、与既有基线（`c04018e`）冲突审计

| 既有规范 / 模块 | 涉及文件 | 冲突评估 | 协调与对齐方案 |
| :--- | :--- | :--- | :--- |
| `quality-governance-navigation`（`c04018e`） | `navigation.ts`、`AppLayout.vue` | **无冲突（自然收口）** | 保持 4 顶栏、4 分组、底层配置折叠与 4 个待办角标逻辑 100% 不变，仅优化文案与补齐眉标。 |
| `navigation-and-approval-inbox`（`e85880a`） | `InboxPage.vue`、`RulesReleasesPage.vue` | **高度协同** | 将 `RulesReleasesPage` H1 从「发布与审批」改为「版本与发布」，彻底完成审批迁入 `/inbox` 后的最后一公里文案收口。 |
| `global-ux-standards` | `global-ux-standards.test.ts` | **无冲突** | 零新增 `ElDrawer`、零嵌套 `.sl-card`；`PageHeader.vue` 仅调整内部 `eyebrow` 与 `breadcrumbs` 顺序。 |
| `i18n` 与 `terminology` 门禁 | `i18n.test.ts`、`terminology.test.ts` | **需同步更新期望值** | 严禁在 `.vue` 文件中硬编码中文；所有新增/修改文案严格落盘 `locales/{zh-CN,en-US}.ts` 与 `locales/ux/*.ts`。 |

---

## 四、OpenSpec 实施建议与验收自检清单

建议新建 **1 个轻量 OpenSpec 变更**（例如 `align-sidebar-page-titles-and-eyebrows`），单阶段即可完成并归档：

1. **Step 1（组件、顶栏与侧栏瘦身）**：更新 `apps/web/src/ui-kit/PageHeader.vue`（`eyebrow` 置于 `breadcrumbs` 之上），为 4 个详情/子页补齐 `breadcrumbs`；按 `PT-06` 将桌面端 `.sl-header` 升级为三列对称 Grid 并消除 `.sl-topnav__link` 字重抖动；按 `PT-07` 调整 `RulesReleasesPage.vue` 默认 Tab 为「规则集发布」；按 `PT-08` 移除 `AppLayout.vue` 左下角闭环引导卡片。
2. **Step 2（全量眉标收口）**：为 15 个缺失眉标的页面补齐 `:eyebrow`，并将全部 40 个已挂载业务页面的 `:eyebrow` 统一绑定至 `nav.top.{overview,evaluation,governance,admin}`。
3. **Step 3（双语文案对齐与全站关键词清零）**：按 1.3 总表与 `PT-04` 清单更新 `apps/web/src/locales/{zh-CN,en-US}.ts` 与 `apps/web/src/locales/ux/*.ts`，彻底清除「驾驶舱 / 工作台 / 中心」及旧页面名按钮引用。
4. **Step 4（自动化门禁与回归测试）**：新增 `page-header-consistency.test.ts` 守卫测试，同步更新受影响的既有单测，跑通全量检查。

### 验收自检清单

- [ ] **OpenSpec 与基线**：基于 `main`（≥ `c04018e`）完成 OpenSpec 变更并通过 `openspec validate --specs`。
- [ ] **零后端与零路由破坏**：未改动数据库 Schema、后端 API、路由路径及模块守卫。
- [ ] **PT-01（PageHeader 与详情页）**：所有页面 `eyebrow` 均在 `breadcrumbs` 之上；6 个详情页及准入考试页均同时具备 `eyebrow` 与可点击返回父列表的 `breadcrumbs`。
- [ ] **PT-02（全站眉标清零）**：15 个缺失眉标页面全部补齐；11 个旧文案页面全部更新为「效果评估」/ `Evaluation`；「系统设置」全部 10 页英文眉标统一为 `System Settings`。
- [ ] **PT-03（侧栏与 H1 统一）**：中英文下全部 40 个页面满足「侧边栏（或页内 Tab）= 页面 H1」；「发现问题」「发布与审批」等旧标题彻底清除。
- [ ] **PT-04（全站文案清零）**：消除「回归门禁」父子重名；全站文案与按钮零残留「驾驶舱」「工作台」「中心」（及英文 `Cockpit`、`Workbench`、`Center`）及旧页面名引用。
- [ ] **PT-06（顶栏零跳动）**：桌面端切换至「系统设置」挂载 `admin-org-badge` 或切换项目/角标变化时，顶栏主导航栏水平位置与单项宽度均为 0px 位移；`project-switcher.test.ts` 保持通过，窄屏响应正常。
- [ ] **PT-07（版本与发布默认 Tab）**：`/rules/releases` 首 Tab 为「规则集发布」并默认选中；`?tab=pipelines` 与 `?ruleset_version=` 深链正常。
- [ ] **PT-08（侧栏底部精简）**：`AppLayout.vue` 不再渲染 `[data-test="sidebar-loop-guidance"]` 与空白底部边框。
- [ ] **PT-05（测试与构建门禁）**：新增 `page-header-consistency.test.ts` 通过；通过 `pnpm --filter @verqua/web typecheck && pnpm --filter @verqua/web test && pnpm --filter @verqua/web build` 及 `i18n.test.ts`、`terminology.test.ts`、`project-switcher.test.ts`、`global-ux-standards.test.ts`。
