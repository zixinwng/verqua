# Verqua 顶栏五模块重构与全局审批通知中心需求文档（效果评估整合 + 高信噪比审批收口）

> **文档说明**：本需求文档为独立的产品与信息架构重构需求，基线代码为 `main` 分支 **`dbbc912`**（`feat(seed): align demo seed data with decoupled pipelines and git-style rulesets`，已包含 Round 1 `ux-walkthrough-*`、Round 2 `R2-01..R2-06` 与规则/管线解耦 `RP-01..RP-06`）。本次仅沉淀方案文档，不修改现有代码与历史文档。
>
> **执行前提**：后续实施 Agent 必须遵循仓库规范——先通过 OpenSpec（`propose → apply → archive`）立项；本方案核心设计为**零数据库 Schema 变更**（通过 `apps/api` 聚合 BFF 复用既有服务与表），如后续扩展持久已读状态再严格同步所属包 5 处双数据库方言（`src/db/schema.sqlite.ts`、`src/db/schema.pg.ts`、`drizzle/0001_init.sql`、`drizzle-pg/0001_init.sql`、`src/db/migrations.ts` 内联 SQL）并跑通 `pnpm build:pg`；新增双语文案同步维护 `zh-CN` / `en-US`（优先落盘 `apps/web/src/locales/ux/inbox.{zh-CN,en-US}.ts` 及 `zh-CN.ts`/`en-US.ts` 导航键，确保键集合与占位符完全一致且 `en-US` 零中文残留）。

---

## 〇、背景、代码现状痛点与继承红线

### 0.1 已核实的代码现状痛点（基线 `dbbc912`）

1. **顶栏模块偏多且「流量实验」形成单菜单侧栏孤岛**
   - `apps/web/src/navigation.ts`（L38–L50、L244–L255）当前顶栏为 6 项：`总览`、`离线评测`、`问题治理`、`干预与规则`、`流量实验`、`系统设置`。
   - 因 Round 2 `R2-05` 已将实验列表、护栏告警与结题、实验层管理收敛至页内 `apps/web/src/components/experiments/ExperimentsCenterTabs.vue`（L28–L103），点击顶栏「流量实验」后左侧栏仅剩 1 项「流量实验中心」，视觉空洞。
   - 业务语义上，「离线评测」与「流量实验」本质均为**搜索质量评估**（前者发版前离线评估，后者放量中线上验证），共用「查询集」资产，且分别持有「回归门禁」与「实验护栏」两道上线风控防线。

2. **上线审批与关键拍板按后端数据表散落在多处，用户不会主动逐页翻找**
   - `apps/web/src/pages/AutopilotPage.vue`（`/overview/autopilot`）：AI 规则建议采纳、门禁通过后推进提审/开实验、模型轨分诊。
   - `apps/web/src/pages/rules/RulesReleasesPage.vue`（`/rules/releases`）：规则集（含 `Main`/`Overlay` 吸收合入与历史回退）及搜索管线版本发布审批。
   - `apps/web/src/pages/admin/AdminApprovalsPage.vue`（`/admin/approvals`）：平台生产变更审批（`change_requests`，如遥测源启用/配置修改/停用/拉数）。
   - `apps/web/src/pages/experiments/ExperimentsGuardrailsPage.vue`（`/experiments/guardrails`）：线上实验护栏越界告警确认与一键暂停。
   - `apps/web/src/pages/OverviewPage.vue` 与 `apps/api/src/overview-command-center.ts`（L568–L690）、`apps/web/src/utils/nextAction.ts`（L116–L220）：总览页仅提供数量汇总与“指路牌”式跳转链接，点击后仍把用户踢回各模块形态各异的页面，无法在同一处连审清零。

3. **系统设置侧栏为全站唯一超长扁平列表**
   - `apps/web/src/navigation.ts`（L256–L326）`SIDEBAR_NAV.admin` 平铺 11 项菜单，包含本应归入全局审批收口的「审批队列」，缺乏清晰的分组层级。

### 0.2 继承的全局 UX 与工程硬性红线

1. **容器铁律（`apps/web/src/global-ux-standards.test.ts` L350–L357）**：新建/编辑/确认/向导一律居中 `ElDialog`，重度评审与工作区使用独立页面，**严禁新增 `ElDrawer`**（仅白名单 `pages/admin/AdminAuditPage.vue` 的只读速览）。
2. **最近公共容器原则 & 同屏去重自检（沿用 Round 2）**：同屏不得重复展示相同筛选器、版本号组合或功能入口按钮；`.sl-card .sl-card` 禁止嵌套边框。
3. **租户模块开关零破坏**：`enabled_modules`（`eval | cases | rules | experiments`）与后端 `requireModule`、`DomainEventBus` 保持独立，不允许为前端导航合并而篡改后端权限模型。
4. **人工审批安全铁律**：仅人类用户会话可审批，严禁 API Token / AI / 自动化绕过；保留项目级审批策略（`dual_review` 防自批、`self_review`、`gate_auto_admit`）与既有审计、事件、Webhook 链路。

---

## 一、目标信息架构与整体蓝图

```mermaid
flowchart TB
    subgraph TopBar["顶栏导航（5 个业务模块 + 右侧独立通知铃铛）"]
        M1["总览 (/overview)"]
        M2["效果评估 (/eval/rounds 或 /experiments/list)"]
        M3["问题治理 (/cases/overview)"]
        M4["干预与规则 (/rules/overview)"]
        M5["系统设置 (/admin/modules, 仅管理员)"]
        BELL["审批与通知中心铃铛 (/inbox, 高信噪比角标)"]
    end

    subgraph EvalSidebar["效果评估 侧栏（按模块开关动态显隐）"]
        G1["离线评估: 评测轮次 / 标注台 / 仲裁台"]
        G2["在线实验: 流量实验中心 (保留页内 3 Tab, 不展开)"]
        G3["回归门禁: 发版前防线 (与实验护栏语义互通)"]
        G4["基础配置 (默认折叠): 查询集 / 标准题库与校准 / 评测设置"]
    end

    subgraph InboxPage["审批与通知中心 /inbox (类 Notion 左右分栏)"]
        LEFT["左栏: 护栏告警(P0) / 发布审批(P1) / 生产变更(P1) / AI 策略拍板(P2)"]
        RIGHT["右栏: 就地评审与处置 (复用现有 Diff / SERP / 结构化摘要)"]
    end

    subgraph BFF["apps/api/src/approval-inbox.ts (只读聚合 BFF, 零 Schema 变更)"]
        SVC1["rulesService (规则集与管线发布 + Autopilot)"]
        SVC2["changeRequestService (生产变更单)"]
        SVC3["experimentsService (开放护栏告警)"]
    end

    M2 --> EvalSidebar
    BELL --> InboxPage
    LEFT --> RIGHT
    InboxPage -->|"读取聚合列表与计数"| BFF
    BFF --> SVC1
    BFF --> SVC2
    BFF --> SVC3
    RIGHT -->|"写操作直调既有业务端点"| SVC1
    RIGHT -->|"写操作直调既有业务端点"| SVC2
    RIGHT -->|"写操作直调既有业务端点"| SVC3
```

### 新旧顶栏与侧栏映射总表

| 维度 | 改造前（基线 `dbbc912`） | 改造后（目标方案） |
| :--- | :--- | :--- |
| **顶栏业务模块** | 6 项：`总览` / `离线评测` / `问题治理` / `干预与规则` / `流量实验` / `系统设置` | **5 项**（非管理员 4 项）：`总览` / **`效果评估`** / `问题治理` / `干预与规则` / `系统设置` |
| **顶栏右侧快捷入口** | 租户名、语言、主题、账号、退出 | 新增**独立铃铛图标按钮 + 未处理数字角标**（类 Notion / 通讯工具通知中心），直达 `/inbox` |
| **「效果评估」侧栏** | 拆为两个顶栏；「流量实验」左侧仅剩 1 项孤岛 | 合并为 4 组：**离线评估** / **在线实验**（仍为「流量实验中心」单入口 + 页内 3 Tab）/ **回归门禁** / **基础配置（默认折叠）** |
| **审批与关键拍板入口** | 分散在 `Autopilot`、`发布与审批`、`系统设置 → 审批队列`、`护栏告警` 四处 | **统一收口到 `/inbox`**（仅含 P0 护栏告警、P1 发布审批与生产变更、P2 AI 策略拍板，就地审完） |
| **问题归因 / 标注与仲裁** | 留在各模块，总览页汇总提示 | **保持不变**，留在「问题治理」与「效果评估」内处理，不污染审批红点 |
| **「干预与规则」发布页** | 侧栏文案「发布与审批」（`/rules/releases`） | 保留路由与历史/回滚能力，侧栏微调为「**版本与发布**」 |
| **「系统设置」侧栏** | 11 项扁平列表（含「审批队列」） | 移除「审批队列」（`/admin/approvals` 重定向至 `/inbox?category=change_request`），剩余 10 项分为 **3 组**（组织与权限 / 接入与基础设施 / 审计与治理） |

---

## 二、分模块详细需求（`IA-01` ~ `IA-06`）

### IA-01：顶栏五模块精简与「效果评估」整合（合并离线评测与流量实验）

- **核心目标**：顶栏从 6 项收敛为 5 项（非管理员 4 项），消除「流量实验」单菜单孤岛，并将离线评估、在线实验与双层上线防线（发版前门禁 + 放量中护栏）统一归入「**效果评估**」（英文 `Evaluation`）。
- **改造要求**：
  1. **顶栏定义升级（`apps/web/src/navigation.ts` `TOP_NAV` / `ModuleArea`）**：
     - 业务区域收敛为 5 项：`overview`（总览）、`evaluation`（效果评估，关联模块数组 `modules: ["eval", "experiments"]`）、`cases`（问题治理）、`rules`（干预与规则）、`admin`（系统设置，`adminOnly: true`）。
     - **显隐与落地逻辑**：只要租户启用 `eval` 或 `experiments` 任一模块，顶栏即展示「效果评估」；点击后若 `eval` 启用则默认进 `/eval/rounds`，若仅 `experiments` 启用则默认进 `/experiments/list`；`annotator` 登录后无显式 `redirect` 时仍默认落地 `/eval/tasks`。
     - `resolveArea(path)` 与 `isTopNavActive`：`/eval/*` 与 `/experiments/*` 均映射到 `evaluation` 并高亮「效果评估」顶栏项。
  2. **`SIDEBAR_NAV.evaluation` 分组设计（保留流量实验页内 3 Tab）**：
     - **离线评估**（仅 `eval` 启用时展示）：`评测轮次`（`/eval/rounds`）、`标注台`（`/eval/tasks`，带待标角标）、`仲裁台`（`/eval/arbitration`，受 `canArbitrate` 守卫，带待仲裁角标）。
     - **在线实验**（仅 `experiments` 启用时展示）：`流量实验中心`（`/experiments/list`，`aliases` 保留 `/experiments/guardrails`、`/experiments/layers`、`/experiments/new`；**保留 `ExperimentsCenterTabs.vue` 页内 3 个子 Tab，不在左侧栏拆开**；支持挂载未处理护栏告警角标 `expGuardrails`）。
     - **回归门禁**（仅 `eval` 启用时展示）：`回归门禁`（`/eval/gates`）；同时在 `EvalGatesPage.vue` 引导区与 `ExperimentsGuardrailsPage.vue` 页头补齐“发版前离线门禁 + 放量中线上护栏”双层防线语义说明与一键互跳链接（仅在对方模块启用时渲染）。
     - **基础配置（默认折叠）**（仅 `eval` 启用时展示）：`查询集`（`/eval/query-sets`，标注离在线共用资产）、`标准题库与校准`（`/eval/calibration`）、`评测设置`（`/eval/settings`）。
  3. **底部闭环引导适配**：`getLoopGuidance` 适配 `evaluation`（如 `eval` 与 `cases` 启用时引导「下一步：问题治理」，对应模块禁用时自动隐藏）。
  4. **路由与后端开关零改动**：保持 `/eval/*`、`/experiments/*` 全部既有 URL 及 `enabled_modules` 的 `eval`、`experiments` 独立开关不变。
- **❌ 禁止反例**：
  - ❌ 禁止把「实验列表 / 护栏告警与结题 / 实验层管理」3 个页内 Tab 展开拆成左侧栏 3 个独立菜单项。
  - ❌ 禁止修改后端 `enabled_modules` 枚举或删掉独立 `eval` / `experiments` 模块开关。
  - ❌ 禁止破坏 `/eval/*`、`/experiments/*` 既有深链与 `annotator` 登录默认落地 `/eval/tasks` 的规则。
- **验收标准**：全模块租户顶栏仅展示 5 项（非管理员 4 项），点击「效果评估」正确按模块开关落地并展示分组侧栏；进入 `/experiments/*` 时顶栏「效果评估」高亮且页内 3 Tab 完整保留；仅启用 `experiments` 或仅启用 `eval` 时另一组自动隐藏。

---

### IA-02：顶栏独立「审批与通知中心」快捷入口（类 Notion / 通讯工具铃铛）

- **核心目标**：为影响线上的关键审核与紧急告警提供一个与普通业务模块明显区分的全局常驻快捷入口，点击即达统一收口视图。
- **改造要求**：
  1. **位置与视觉设计（`apps/web/src/layout/AppLayout.vue` `#header-actions`）**：
     - 放置于顶栏右侧工具区（紧邻租户标识、语言切换、主题切换与用户头像），**不混入中间 5 个文字模块 Tab**。
     - 采用 `Bell` 图标按钮 + 紧凑未处理数字角标（`data-test="topnav-inbox-trigger"` 与 `data-test="topnav-inbox-badge"`），风格遵循 `DESIGN.md`（极简黑白灰 + Geist Blue）。
     - **角标语义分级**：
       - `total_pending === 0`：仅显示中性铃铛图标，无红点；
       - `urgent_count > 0`（存在 P0 线上护栏告警）：角标使用高对比告警红（`danger`）；
       - 仅存在 P1/P2 待审批或 AI 拍板：角标使用强调色（`accent` / 单色高对比）；
       - 当前路由为 `/inbox` 时，按钮呈现明显激活态。
  2. **交互形态（严守无 `ElDrawer` 铁律）**：
     - 默认方案：**点击铃铛直接导航至独立工作区 `/inbox`**（也可叠加可选轻量 Popover 预览最近 5 条高优事项并附「进入审批通知中心」跳转 `/inbox`）。
     - **严禁使用 `ElDrawer` 侧滑抽屉**承载通知或审批列表。
  3. **全局状态与角标同步（`apps/web/src/stores/inbox.ts`）**：
     - 新增轻量 Pinia Store 管理 `summary` 与加载态。
     - 触发刷新时机：用户登录后、切换顶栏项目选择器（含「全部项目」）后、路由进入 `/inbox` 时、以及在 `/inbox` 或原业务页完成审批/驳回/采纳/暂停操作后实时刷新。
     - 对 `annotator` 或无任何审批权限的角色：后端静默返回 `total_pending: 0`，前端不产生任何 `403` 报错弹窗。
- **❌ 禁止反例**：
  - ❌ 禁止将审批通知中心实现为 `ElDrawer` 侧滑抽屉。
  - ❌ 禁止将审批通知中心与业务模块混排成顶栏第 6 个文字 Tab。
  - ❌ 禁止把低优批量归因、常规标注或分歧仲裁计入顶栏铃铛红点，引发告警麻木。
- **验收标准**：任意业务页顶栏右上角均可看到铃铛入口与准确角标；存在 P0 告警时角标呈危险态，清零后角标自动消失；切项目、审批完成、刷新页面后角标与 `/inbox` 队列一致。

---

### IA-03：后端跨模块高信噪比聚合 BFF（`apps/api/src/approval-inbox.ts`，零 Schema 变更）

- **核心目标**：在 `apps/api` 宿主层以只读聚合方式统一输出“影响线上的高信噪比待审/告警队列”，保证零数据库 Schema 变更、零业务包交叉依赖、零第二套审批写逻辑。
- **改造要求**：
  1. **架构与挂载**：
     - 参照 `apps/api/src/overview-command-center.ts` 在 `apps/api/src/` 新增 `approval-inbox.ts`，同时挂载 `/api/inbox/*` 与 `/v1/inbox/*`（需登录态，遵循项目范围隔离与模块开关）。
     - **不修改任何包 Drizzle Schema、不新增迁移表**，业务包之间保持零直接互相导入。
  2. **严格收口范围（4 类影响线上的高信噪比条目）**：
     - `guardrail`（**P0**）：`experiments` 模块启用时读取 `exp_alerts` 中 `status = "open"` 的线上实验护栏越界告警。
     - `release`（**P1**）：`rules` 模块启用时读取 `rule_releases`（`status = "pending_approval"`，自动涵盖 `Main` 发版、`Overlay` 发版、`Overlay` 吸收合入与历史回退发版）及 `rule_pipeline_versions`（`status = "pending_approval"`）。
     - `change_request`（**P1**）：仅租户 `owner`/`admin` 或对应项目 `project_admin` 可见，读取 `platform` `change_requests` 中 `status = "pending"` 的生产变更单；非管理员自动跳过且绝不返回 `403`。
     - `autopilot`（**P2**）：`rules` 模块启用时读取 `rule_autopilot_runs` 中处于人工拍板节点（`awaiting_adoption`、`model_track_recommended`、`gate_passed` 且待提审/待开实验）的条目与待处理 AI 规则建议。
     - **显式排除**：问题簇 AI 归因/合并/修复验证队列（`cases`）、常规人工标注任务与标注分歧仲裁（`eval`）**均不进入** `/api/inbox/*`。
  3. **API 契约定义**：
     - `GET /api/inbox/summary?project_id=&scope=project|all`
       - 返回：`{ total_pending, urgent_count, counts: { guardrail, release, change_request, autopilot }, degraded_categories: string[], updated_at }`
     - `GET /api/inbox/items?project_id=&scope=project|all&category=all|guardrail|release|change_request|autopilot&state=pending|handled&limit=50&offset=0`
       - 返回：`{ items: InboxItem[], total, counts, degraded_categories }`
     - 标准化 `InboxItem` 字段：
       - `id`（稳定复合键：`guardrail:<alert_id>` / `release:<version>` / `pipeline_release:<version>` / `cr:<id>` / `autopilot:<run_id>`）
       - `category`（`guardrail | release | change_request | autopilot`）、`sub_type`（如 `ruleset_release` / `pipeline_release` / `telemetry_source` / `autopilot_run` / `guardrail_alert`）
       - `priority`（`P0 | P1 | P2`）
       - `title`、`summary`、`project_id`、`project_name`、`submitted_by`、`created_at`、`status`
       - `can_act: boolean`、`cannot_act_reason?: string`（如 `dual_review_self_submitted`、`insufficient_role`、`human_approval_required`）
       - `target_route: string`（回原资产页兜底深链）
       - `meta: Record<string, unknown>`（轻量摘要字段；完整 Diff/SERP 由右栏选中后按需调用既有详情 API 获取）
     - 单类别查询异常时写入 `degraded_categories` 并降级返回其余可用类别，避免整页崩溃。
  4. **写操作零分叉原则**：
     - **不新增第二套审批/驳回/暂停写端点**。前端就地处置时统一直调既有业务 API：
       - 规则集发布：`/api/rules/releases/:version/{approve,reject}`
       - 管线发布：`/api/rules/pipeline/versions/:version/{approve,reject}`
       - 生产变更：`/api/platform/change-requests/:id/{approve,reject,apply}`
       - AI 策略拍板：`/api/rules/autopilot/runs/:id/{adopt,dismiss,submit-approval,triage}`
       - 护栏告警：`/api/experiments/alerts/:id`（PATCH）、`/api/experiments/alerts/:id/pause-experiment`
     - 确保 `dual_review` 防自批、`human_approval_required`、审计日志、领域事件与 Webhook 行为与原入口 100% 一致。
- **❌ 禁止反例**：
  - ❌ 禁止在 `approval-inbox.ts` 内复制第二套状态机绕过 `dual_review` 或人类会话校验。
  - ❌ 禁止在 `packages/{eval,cases,rules,experiments}` 之间新增跨包 Drizzle Schema 直接 import。
  - ❌ 禁止把 `cases` 归因确认或 `eval` 标注/仲裁塞进 `/api/inbox/*`。
- **验收标准**：单测覆盖 4 类汇总、优先级排序（`P0 > P1 > P2`）、`dual_review` 自提 `can_act: false` 标识、租户角色裁剪（`owner/admin` vs `editor` vs `annotator` 均无 403）、禁用模块静默跳过与单源异常降级。

---

### IA-04：`/inbox` 沉浸式审批与通知中心页面（类 Notion 左右分栏，就地审完）

- **核心目标**：打造高信噪比、可连续清零的审批工作区，选中即审、审完自动切换下一条，无需在多个业务模块之间反复跳转。
- **改造要求**：
  1. **路由与沉浸布局**：
     - 新增需登录路由 `/inbox`（`name: "inbox"`，对应组件 `apps/web/src/pages/InboxPage.vue`），在 `AppLayout.vue` / `AppShell.vue` 中为 `/inbox` 提供无左侧业务菜单干扰的全宽工作区模式（类似 Notion Inbox 沉浸体验）。
     - 页面采用 **Master-Detail 左右分栏**：左侧约 `340px–380px` 固定可滚队列 + 右侧自适应主评审面板；窄屏自动退化为列表/详情切换视图。
     - 支持 URL 深链 `/inbox?category=<cat>&item_id=<id>` 自动选中对应分类与条目，支持键盘 `↑ / ↓` 切换条目。
  2. **左栏队列体验**：
     - 顶部分类筛选 Tab（仅展示当前用户有权限且对应模块已启用的类别）：`全部 (N)`、`护栏告警`、`发布审批`、`生产变更`（管理员/项目管理员可见）、`AI 策略拍板`。
     - 状态切换：`待处理`（默认） / `最近已处理`（近 7 天团队/个人已处置记录，便于回溯）。
     - 列表卡片排序：按 `P0 > P1 > P2`、同级按提交/触发时间倒序；展示优先级色标、分类徽标、项目名（「全部项目」视角下必显）、标题、提交人/AI 来源与等待时长。
  3. **右栏四类就地评审面板（复用现有组件，杜绝嵌套 `.sl-card`）**：
     - **规则集 / 管线发布评审面板**：展示目标版本与当前 `active` 版本的规则/阶段 Diff（含 `Main`/`Overlay` 吸收与回退批次摘要）、冲突检测、门禁结果及项目审批策略提示（`dual_review` 下本人提交禁用「批准」按钮并显式说明原因），提供审批意见输入、「批准发布」「驳回」与「查看原版本详情」链接。
     - **生产变更评审面板（`change_requests`）**：复用 `AdminApprovalsPage` 的结构化摘要视图（变更类型、目标资源、字段 Before→After、执行状态），原始 `diff`/`payload`/`apply_result` 收口至默认折叠的 `AdvancedJsonDisclosure`，支持就地「批准并应用 / 批准 / 驳回」。
     - **AI 自动修复策略拍板面板**：展示来源问题簇、诊断摘要、建议规则自然语言可读摘要与 `SerpDiffPanel`（多 Query Before/After 对比），沿用 `AutopilotPage` 的极简操作：1 主按钮（采纳并跑门禁 / 提交审批 / 发起实验 / 生成算法单）+ 1 次按钮（必填原因驳回）+ 跳沙箱/运行详情链接。
     - **P0 护栏告警处置面板**：展示触发实验、指标越界详情与自动暂停状态，支持就地「确认告警」「一键暂停实验（居中 `ElDialog` 填写必填原因）」及跳实验详情链接。
  4. **连续清零闭环**：
     - 任一条处置成功后给出 toast 反馈、即时刷新 `useInboxStore` 扣减顶栏铃铛角标、将该条移出待处理列表并自动选中下一条。
     - 全部处理完毕时展示简洁空态（「影响线上的待审事项已全部清空」+ 前往总览/各业务模块快捷链接）。
- **❌ 禁止反例**：
  - ❌ 禁止点选待办后仍强制用户跳转回原业务模块才能完成「批准 / 驳回 / 采纳 / 暂停」。
  - ❌ 禁止在评审面板首屏平铺原始 JSON（必须折叠至 `AdvancedJsonDisclosure`）。
  - ❌ 禁止在右栏评审面板内嵌套多层带边框 `.sl-card`。
- **验收标准**：4 类事项均可在 `/inbox` 内完成从查看证据到最终处置的完整闭环，无页面踢跳；审批完成后角标与队列同步递减并自动选中下一条；双人审批拦截与空态展示符合预期。

---

### IA-05：存量分散入口收敛、路由向后兼容与系统设置侧栏分组

- **核心目标**：消除“审批入口多头并存”的困惑，同时保证历史书签、既有深链与自动化流程零断链。
- **改造要求**：
  1. **系统设置（`SIDEBAR_NAV.admin`）精简与 3 组化**：
     - 移除侧栏「审批队列」菜单（11 项 → 10 项）。
     - `apps/web/src/router.ts` 将 `/admin/approvals` 改为**向后兼容重定向**至 `/inbox?category=change_request`。
     - 同步更新 `AdminTelemetryPage.vue` 在提交变更单后的提示文案与跳转链接，直指 `/inbox?category=change_request`。
     - 剩余 10 项按 3 组排布：
       - **组织与权限**：模块开关、搜索项目、成员与权限
       - **接入与基础设施**：连接器、网关节点、LLM 提供方、遥测与埋点、API Token、外部 Webhook
       - **审计与治理**：审计日志
  2. **干预与规则（`/rules/releases`）重定位**：
     - 保留 `/rules/releases` 路由、`?ruleset_version=` 深链与历史发布/回滚能力。
     - 侧栏文案从「发布与审批」调整为「**版本与发布**」，页面顶部增加轻量提示条引导审批人「所有待你审批的发布均已汇总至右上角审批通知中心（`/inbox?category=release`）」。
  3. **总览首页（`/overview`）与 AI 自动修复（`/overview/autopilot`）协同收敛**：
     - 更新 `apps/api/src/overview-command-center.ts` 与 `apps/web/src/utils/nextAction.ts`：`alerts`、`pending_approvals`、`autopilot` 三类高优影响线上事项的主 CTA 跳转统一升级为 `/inbox?category=guardrail|release|change_request|autopilot`（可携带首条 `item_id`）。
     - `attributions`（问题簇归因）与 `eval_arbitration`（标注分歧仲裁）维持跳转 `/cases/clusters?queue=pending_attribution` 与 `/eval/arbitration`，严格对齐“只收口影响线上动作、业务复核留原模块”的边界。
     - `AutopilotPage.vue` 保留「一键全局巡检」「自动化等级设置」「推进中与已完成运行日志」及待拍板视图；与 `/inbox?category=autopilot` 共享后端数据，任意一侧处置后双方同步。
- **❌ 禁止反例**：
  - ❌ 禁止直接删除 `/admin/approvals` 路由导致历史书签或旧提示链接 404。
  - ❌ 禁止在总览首页点击「待审批发布」后仍把用户分流踢回 `/rules/releases` 或 `/admin/approvals` 让其手动切换。
- **验收标准**：访问 `/admin/approvals` 自动重定向至 `/inbox?category=change_request`；「系统设置」侧栏为清晰 3 组共 10 项；总览页点击 P0/P1/P2 待办直达 `/inbox` 对应分类，点击 P3 归因/仲裁直达对应专职模块；规则发布历史与回滚功能完好。

---

### IA-06：受影响测试清单、双语文案与规范对齐

- **双语文案落盘**：
  - 新增 `apps/web/src/locales/ux/inbox.zh-CN.ts` 与 `apps/web/src/locales/ux/inbox.en-US.ts`（统一命名空间 `ux.inbox.*`，涵盖铃铛文案、分类 Tab、空态、不可审批提示、4 类面板标签与状态文案）。
  - 同步更新 `apps/web/src/locales/zh-CN.ts` 与 `apps/web/src/locales/en-US.ts`：`nav.top.evaluation`（「效果评估」/ `"Evaluation"`）、`nav.sidebar.evaluation.*`、`nav.sidebar.admin.groups.*` 以及规则侧栏「版本与发布」（`"Versions & Releases"`）。
  - 必须通过 `apps/web/src/i18n.test.ts`（键集合与插值占位符一致，`en-US` 无中文残留）。
- **需同步更新的既有测试**：
  - `apps/web/src/navigation.test.ts`（断言 5 个顶栏入口、`/eval` 与 `/experiments` 合并高亮、「流量实验中心」单入口未拆开、系统设置 3 组共 10 项无「审批队列」）。
  - `apps/web/src/module-guard.test.ts`（断言仅开 `eval` 或仅开 `experiments` 时的顶栏显隐与落地）。
  - `apps/web/src/overview-command-center.test.ts` & `apps/web/src/overview-pending-approvals.test.ts`（断言高优 CTA 路由升级为 `/inbox?category=...`）。
  - `apps/web/src/admin-approvals.test.ts` & `apps/web/src/admin-approvals-readable.test.ts` & `apps/web/src/telemetry-admin.test.ts`（适配 `/admin/approvals` 重定向及结构化视图迁入 `/inbox`）。
- **需新增的测试**：
  - `apps/api/test/approval-inbox.test.ts`：覆盖 4 类汇总、优先级排序、`dual_review` 防自批 `can_act`、角色权限裁剪、禁用模块跳过、单源异常降级。
  - `apps/web/src/approval-inbox.test.ts`：覆盖顶栏铃铛红点状态、`/inbox` 分类/状态筛选、深链定位、4 类就地审批/驳回/采纳/暂停后角标实时更新与自动切换下一条、`/admin/approvals` 重定向。
  - 继续通过 `apps/web/src/global-ux-standards.test.ts`（确保无新增 `ElDrawer`、无嵌套 `.sl-card`）。

---

## 三、与既有基线（`dbbc912`，含 Round 1 / Round 2 / `RP-01..06`）冲突审计

| 既有规范 / 提交 | 涉及模块与文件 | 冲突评估 | 协调与对齐方案 |
| :--- | :--- | :--- | :--- |
| Round 2 `R2-05` | `ExperimentsCenterTabs.vue`、`ExperimentCreateDialog.vue`、`ExperimentsListPage.vue` | **无冲突** | 严格保留页内 3 Tab 与居中新建弹窗，仅在侧栏合并进「效果评估」，不展开为 3 个侧栏项。 |
| `RP-02` / `RP-03` | `rule_releases`（`Main` / `Overlay` / 吸收合入 / 批次历史回退） | **无冲突（天然利好）** | 吸收合入与回退发布同样写入 `rule_releases`（`pending_approval`），自动被 `IA-03` 聚合至 `/inbox`，无需额外硬编码。 |
| `RP-04` | `SIDEBAR_NAV.rules` 顺序与 `RulesReleasesPage.vue` | **轻量文案调整** | 保留 `RP-04` 六项顺序与全部功能，仅将「发布与审批」文案调整为「版本与发布」并增加审批通知中心引导条。 |
| `global-ux-standards` | `global-ux-standards.test.ts`（`ElDrawer` 白名单、嵌套 `.sl-card` 扁平化） | **无冲突（硬约束）** | 铃铛入口导航至独立左右分栏页 `/inbox`，禁用 `ElDrawer`，右栏面板复用 `AdvancedJsonDisclosure` 与扁平分区。 |
| `overview-command-center` | `apps/api/src/overview-command-center.ts`、`apps/web/src/utils/nextAction.ts` | **路由升级需对齐** | 保留原 `pending_approvals` 计数与 breakdown 字段兼容；仅将 `alerts`/`pending_approvals`/`autopilot` 跳转目标升级至 `/inbox?category=...`。 |

---

## 四、已确认产品决策（Confirmed Decisions）

以下 5 项产品决策已由产品负责人拍板定稿，后续实施 Agent 直接按此执行，无需重复确认：

1. **顶栏精简为 5 个业务模块，合并模块定名为「效果评估」**：原「离线评测」与「流量实验」合并至「效果评估」（4 字，英文 `Evaluation`）；顶栏业务项为 `总览 / 效果评估 / 问题治理 / 干预与规则 / 系统设置（仅管理员）`。
2. **「流量实验中心」保持页内 3 子 Tab**：在「效果评估」左侧栏内保留「流量实验中心」单一入口，不将「实验列表 / 护栏告警与结题 / 实验层管理」展开为 3 个侧栏菜单项。
3. **离线回归门禁与实验护栏共处「效果评估」**：两者作为上线风控的“发版前 + 放量中”双层防线，同处「效果评估」模块内并通过引导说明与互跳链接建立语义关联。
4. **审批收口坚持高信噪比原则**：统一列表仅收拢关键影响线上的 4 类事项——`护栏告警 (P0)`、`规则集与管线发布审批 (P1)`、`生产变更审批 (P1)`、`AI 自动修复策略拍板 (P2)`；常规问题簇归因/合并与离线标注/分歧仲裁留在各自业务模块处理。
5. **审批与通知中心采用顶栏独立铃铛入口**：参考通讯工具 / Notion Inbox 范式，位于顶栏右侧工具区，与业务模块导航视觉区分；点击进入独立全宽左右分栏页面 `/inbox` 就地完成审核与清零（不使用 `ElDrawer`）。

---

## 五、实施拆分建议与验收自检清单

建议新建 **1 个 OpenSpec 变更**（例如 `restructure-nav-and-approval-inbox`），按以下两阶段顺序实施，降低单次 PR 评审与回归风险：

- **阶段 1（导航骨架与分组）**：完成 `IA-01`（顶栏 5 模块与「效果评估」合并、双层防线互跳）+ `IA-05` 中「系统设置」3 组化与规则侧栏「版本与发布」改名（暂保留原审批跳转过渡）。
- **阶段 2（聚合 BFF + 铃铛 + `/inbox` + 入口收敛）**：完成 `IA-03`（`approval-inbox.ts` 只读聚合 BFF）+ `IA-02`（`useInboxStore` + 顶栏铃铛）+ `IA-04`（`/inbox` 左右分栏与 4 类就地评审面板）+ `IA-05` 剩余收口（`/admin/approvals` 重定向、总览/遥测链接切换至 `/inbox`）+ `IA-06`（全量测试与双语文案校验）。

### 验收自检清单

- [ ] **OpenSpec 与基线**：基于 `main`（≥ `dbbc912`）完成对应 OpenSpec 变更并通过 `openspec validate --specs`。
- [ ] **零 Schema 破坏**：未改动任何包数据库 Schema / 迁移文件；跨模块聚合仅存在于 `apps/api/src/approval-inbox.ts`。
- [ ] **IA-01（五模块与效果评估）**：顶栏 5 项（非管理员 4 项），「流量实验中心」保持页内 3 Tab 未拆开；`eval` 与 `experiments` 模块开关独立兼容，`annotator` 登录仍落地 `/eval/tasks`。
- [ ] **IA-02（顶栏铃铛）**：位于右侧工具区并与业务 Tab 视觉区分；P0 危险红角标、P1/P2 强调角标、零待办无红点；无 `ElDrawer`。
- [ ] **IA-03（聚合 BFF）**：`/api/inbox/{summary,items}` 与 `/v1/inbox/{summary,items}` 仅收口 4 类高信噪比事项；无第二套写接口；无 `403` 泄漏；单类失败可降级。
- [ ] **IA-04（`/inbox` 就地审完）**：左右分栏支持分类/状态筛选、键盘切换、深链选中；4 类事项均可在右侧面板就地处置并自动切下一条、扣减顶栏角标；无首屏裸 JSON 与嵌套 `.sl-card`。
- [ ] **IA-05（存量入口收敛）**：`/admin/approvals` 平滑重定向 `/inbox?category=change_request`；「系统设置」3 组共 10 项；「版本与发布」保留历史与回滚；总览 P0/P1/P2 CTA 直达 `/inbox`，P3 归因/仲裁仍回原模块。
- [ ] **IA-06（测试与门禁）**：双语文案通过 `apps/web/src/i18n.test.ts`；通过 `pnpm --filter @verqua/api test`、`pnpm --filter @verqua/web typecheck && pnpm --filter @verqua/web test && pnpm --filter @verqua/web build`、`pnpm test` 及 `global-ux-standards.test.ts`。
