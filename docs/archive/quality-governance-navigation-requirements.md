# Verqua 顶栏四模块收敛与「质量治理」导航重构需求文档

> **文档说明**：本需求文档为独立的产品与信息架构重构需求，基线代码为 `main` 分支 **`e85880a`**（`feat(web,api): restructure navigation and add approval inbox`，已包含「效果评估」整合、全局审批与通知中心 `/inbox` 及「系统设置」三组化）。本次仅沉淀需求方案文档，不修改现有业务代码与历史文档。
>
> **执行前提**：后续实施 Agent 必须遵循仓库规范——先通过 OpenSpec（`propose → apply → archive`）立项；本方案为**纯前端信息架构与导航层重构，零后端 API 变更、零数据库 Schema 变更、零既有路由破坏**；新增/变更双语文案同步维护 `apps/web/src/locales/zh-CN.ts` 与 `apps/web/src/locales/en-US.ts`，确保键集合与占位符完全一致且 `en-US` 零中文残留。

---

## 〇、背景、代码现状痛点与继承红线

### 0.1 已核实的代码现状痛点（基线 `e85880a`）

1. **「总览」混入高频排查与修复工具，导致质量排查链路横跨三个顶栏**
   - `apps/web/src/navigation.ts`（L37–L47、L108–L130）当前顶栏为 5 项：`总览`、`效果评估`、`问题治理`、`干预与规则`、`系统设置`。
   - `SIDEBAR_NAV.overview` 包含 3 项：`健康度总览`（`/overview`）、`Query 诊断工作台`（`/overview/workbench`）、`AI 自动修复驾驶舱`（`/overview/autopilot`）。
   - 业务语义上，`健康度总览` 是全局看盘与待办入口，而 `Query 诊断工作台` 与 `AI 自动修复驾驶舱` 均为高频的微观明细诊断与处置工具。将其挂在「总览」下，导致用户在完成“诊断明细 → 问题归因 → 策略修复 → 沙箱发布”一条连续工作流时，不得不在 **总览 / 问题治理 / 干预与规则** 三个顶栏间反复跳转。

2. **「问题治理」体量偏轻，与已整合的「效果评估」层级失衡**
   - `SIDEBAR_NAV.cases`（L203–L224）仅含 3 项（`问题概览`、`问题簇`、`Badcase 明细`），而同级顶栏「效果评估」已通过四组分层 + 折叠「基础配置」收拢了离在线全部评估资产，顶栏颗粒度不再对称。

3. **面向 1–2 人 AI 驱动闭环团队，高频与低频策略功能未做分层**
   - Verqua 的核心使用形态是极精简团队（1–2 名搜索质量负责人）高度依赖 AI 跑通完整搜索质量闭环。
   - `SIDEBAR_NAV.rules`（L225–L266）当前将高频动作（`规则集管理`、`沙箱测试`、`版本与发布`）与极低频的底层运维配置（`策略生效总览`、`全局黑名单`、`搜索管线`）平铺在同一层级，缺少类似「效果评估 → 基础配置」的折叠收口。

### 0.2 继承的全局 UX 与工程硬性红线

1. **容器铁律（`apps/web/src/global-ux-standards.test.ts`）**：严禁新增 `ElDrawer`，保持居中 `ElDialog` 与独立页面范式，严禁 `.sl-card .sl-card` 嵌套边框。
2. **租户模块开关零破坏**：`enabled_modules`（`eval | cases | rules | experiments`）与后端 `requireModule`、`DomainEventBus` 保持独立，不允许为前端导航合并而篡改后端权限与模块开关模型。
3. **既有路由与深链零破坏**：保留 `/overview/autopilot`、`/overview/workbench`、`/cases/*`、`/rules/*` 全部既有 URL、查询参数及 `router.ts` 模块守卫（尤其是 `/overview/autopilot` 受 `meta: { module: "rules" }` 保护），确保审批中心 `/inbox`、总览页 CTA、跨页跳转与历史书签全部零断链。
4. **复用既有隐藏侧栏能力**：`apps/web/src/layout/AppLayout.vue`（L380）已支持 `:hide-sidebar`，总览页精简为单页大盘后直接复用该能力，不额外引入新布局模式。

---

## 一、目标信息架构与整体蓝图

```mermaid
flowchart TB
    subgraph TopBar["顶栏导航（4 个业务模块 + 右侧独立通知铃铛）"]
        M1["总览 (/overview · 无侧栏全宽大盘)"]
        M2["效果评估 (/eval/rounds 或 /experiments/list)"]
        M3["质量治理 (默认 /overview/autopilot)"]
        M4["系统设置 (/admin/modules, 仅管理员)"]
        BELL["审批与通知中心铃铛 (/inbox)"]
    end

    subgraph GovSidebar["质量治理 侧栏（按模块开关动态显隐，结构对标「效果评估」）"]
        G1["诊断与修复: AI 自动修复驾驶舱 (rules) / Query 诊断工作台"]
        G2["问题管理 (cases): 问题概览 / 问题簇 / Badcase 明细"]
        G3["策略干预 (rules): 规则集管理 / 沙箱测试 / 版本与发布"]
        G4["底层配置 (rules, 默认折叠): 策略生效总览 / 全局黑名单 / 搜索管线"]
    end

    M3 --> GovSidebar
    M2 -. "阶段 1 · 效果评估 → 下一步：质量治理" .-> M3
    M3 -. "阶段 2 · 质量治理 → 下一步：效果评估" .-> M2
```

### 新旧顶栏与侧栏映射总表

| 维度 | 改造前（基线 `e85880a`） | 改造后（目标方案） |
| :--- | :--- | :--- |
| **顶栏业务模块** | 5 项：`总览` / `效果评估` / `问题治理` / `干预与规则` / `系统设置` | **4 项**（非管理员 3 项）：`总览` / `效果评估` / **`质量治理`** / `系统设置` |
| **顶栏右侧快捷入口** | 独立审批通知铃铛（`/inbox`）、租户、语言、主题、账号 | **保持不变** |
| **「总览」布局** | 左侧栏 3 项（健康度总览 / Query 诊断工作台 / AI 自动修复驾驶舱） | **隐藏左侧栏，全宽展示「健康度总览」**，成为纯粹的首页指挥大盘 |
| **「效果评估」侧栏** | 4 组：离线评估 / 在线实验 / 回归门禁 / 基础配置（折叠） | **保持不变**（仅同步底部闭环引导为「下一步：质量治理」） |
| **「质量治理」侧栏** | 分散在「总览」「问题治理」「干预与规则」3 个顶栏 | 合并为 4 组：**诊断与修复** / **问题管理** / **策略干预** / **底层配置（默认折叠）** |
| **「质量治理」默认落地页** | 无统一入口 | 默认落地 **`AI 自动修复驾驶舱`（`/overview/autopilot`）**；按模块开关依次降级至 `/cases/overview` → `/overview/workbench` |
| **「系统设置」侧栏** | 3 组共 10 项 | **保持不变** |

---

## 二、分模块详细需求（`QG-01` ~ `QG-05`）

### QG-01：顶栏四模块收敛与「质量治理」区域定义

- **核心目标**：顶栏业务模块从 5 项收敛为 4 项（非管理员 3 项），形成「**总览（看大盘） → 效果评估（测好坏） → 质量治理（查明细并动手修） → 系统设置（管接入与权限）**」的清晰心智模型。
- **改造要求**：
  1. **顶栏定义升级（`apps/web/src/navigation.ts`）**：
     - `ModuleArea` 枚举更新为：`"overview" | "evaluation" | "governance" | "admin"`（移除独立的 `"cases"` 与 `"rules"`）。
     - `TOP_NAV` 收敛为 4 项：
       1. `overview`（`/overview`，`nav.top.overview`：「总览」/ `"Overview"`）
       2. `evaluation`（`/eval/rounds`，`modules: ["eval", "experiments"]`，`nav.top.evaluation`：「效果评估」/ `"Evaluation"`）
       3. `governance`（默认 `/overview/autopilot`，`nav.top.governance`：「质量治理」/ `"Quality Governance"`）
       4. `admin`（`/admin/modules`，`adminOnly: true`，`nav.top.admin`：「系统设置」/ `"System Settings"`）
  2. **显隐与智能落地规则（`isTopNavVisible` / `resolveTopNavTo`）**：
     - **显隐**：`governance` 顶栏项对所有登录用户保持可见（因为组内「Query 诊断工作台」无 `enabled_modules` 限制，即使租户同时关闭 `cases` 与 `rules` 仍可使用实时 Query 诊断）。
     - **点击落地优先级（`resolveTopNavTo`）**：
       1. 若 `isModuleEnabled("rules")` 为 `true` → 返回 `/overview/autopilot`（`AI 自动修复驾驶舱`）；
       2. 否则若 `isModuleEnabled("cases")` 为 `true` → 返回 `/cases/overview`（`问题概览`）；
       3. 否则 → 返回 `/overview/workbench`（`Query 诊断工作台`）。
  3. **区域映射与顶栏高亮（`resolveArea` / `isTopNavActive`）**：
     - `/overview/autopilot`、`/overview/workbench`、`/cases`、`/cases/*`、`/rules`、`/rules/*` 全部映射到 `governance`，并高亮 `data-test="topnav-governance"`。
     - 仅 `/overview`（精确路径）映射到 `overview` 并高亮 `data-test="topnav-overview"`；`/inbox` 保持无业务顶栏高亮。
- **❌ 禁止反例**：
  - ❌ 禁止保留独立的 `topnav-cases` 或 `topnav-rules` 顶栏项。
  - ❌ 禁止在 `rules` 模块未启用时，点击「质量治理」强行跳转 `/overview/autopilot` 导致触发 `ModuleDisabledPage`。
  - ❌ 禁止修改后端 `enabled_modules` 枚举或合并 `cases`、`rules` 模块开关。
- **验收标准**：全模块租户顶栏仅展示 4 项（非管理员 3 项）；点击「质量治理」默认进入 `/overview/autopilot`；访问 `/overview/autopilot`、`/overview/workbench`、`/cases/*`、`/rules/*` 时顶栏均高亮「质量治理」；禁用 `rules` 后点击「质量治理」平滑落至 `/cases/overview`，`cases` 与 `rules` 均禁用时落至 `/overview/workbench`。

---

### QG-02：「质量治理」四组侧边栏与低频折叠配置

- **核心目标**：以与「效果评估」完全一致的侧栏分组与折叠节奏，把「诊断修复 → 问题管理 → 策略干预 → 底层配置」铺在一条垂直动线上，默认展开 8 项高频工作台、折叠 3 项低频底层配置。
- **改造要求**：
  1. **`SidebarItemDefinition` 支持项级模块守卫（可选 `module?: EnabledModule`）**：
     - 在 `apps/web/src/navigation.ts` 中为 `SidebarItemDefinition` 增加可选字段 `module?: EnabledModule`，并在 `buildSidebarSections` 的 `mapItems` 中增加 `!item.module || isModuleEnabled(item.module)` 过滤逻辑。
     - 用途：在「诊断与修复」分组内，`AI 自动修复驾驶舱`（`/overview/autopilot`）绑定 `module: "rules"`，而 `Query 诊断工作台`（`/overview/workbench`）不绑定模块，保证无 `rules` 开关的租户不会看到不可访问的菜单项。
  2. **`SIDEBAR_NAV.governance` 完整四组定义（严格按顺序）**：
     - **分组 1：`诊断与修复`**（`id: "gov-diagnose"`，`nav.sidebar.governance.groups.diagnose`）
       1. `AI 自动修复驾驶舱`（`/overview/autopilot`，`icon: "MagicStick"`，`module: "rules"`）
       2. `Query 诊断工作台`（`/overview/workbench`，`icon: "Search"`）
     - **分组 2：`问题管理`**（`id: "gov-cases"`，`module: "cases"`，`nav.sidebar.governance.groups.cases`）
       3. `问题概览`（`/cases/overview`，`icon: "DataAnalysis"`）
       4. `问题簇`（`/cases/clusters`，`icon: "Aim"`）
       5. `Badcase 明细`（`/cases/items`，`icon: "Collection"`，`aliases: ["/cases/badcases"]`）
     - **分组 3：`策略干预`**（`id: "gov-rules"`，`module: "rules"`，`nav.sidebar.governance.groups.rules`）
       6. `规则集管理`（`/rules/rulesets`，`icon: "SetUp"`）
       7. `沙箱测试`（`/rules/sandbox`，`icon: "Brush"`）
       8. `版本与发布`（`/rules/releases`，`icon: "Stamp"`）
     - **分组 4：`底层配置`**（`id: "gov-foundations"`，`module: "rules"`，`collapsible: true`，`defaultCollapsed: true`，`nav.sidebar.governance.groups.foundations`）
       9. `策略生效总览`（`/rules/overview`，`icon: "DataAnalysis"`，`aliases: ["/rules/pipeline"]`）
       10. `全局黑名单`（`/rules/blocklist`，`icon: "Warning"`）
       11. `搜索管线`（`/rules/pipelines`，`icon: "Connection"`）
  3. **折叠组自动展开体验**：
     - 沿用现有可折叠侧栏组组件行为（与「效果评估 → 基础配置」一致）：默认折叠，用户通过深链或站内跳转直接进入 `/rules/overview`、`/rules/blocklist`、`/rules/pipelines`（及 `/rules/pipelines/:id`）时，保持对应分组可展开且当前菜单项高亮可见。
  4. **侧边栏待办数量角标（补充需求）**：
     - 总原则：**只要存在需要用户参与的待办，对应侧栏菜单项就必须显示待办数量角标**。沿用现有侧栏 `badgeKey` 机制（`apps/web/src/navigation.ts` → `buildSidebarSections` → `AppShell.vue` `.sl-nav__badge`，`data-test="nav-badge-<item-id>"`）；数量为 `0` 时隐藏角标，不显示 `0` 占位。当前明确需要用户参与的待办来源包括 AI 自动修复、发布审批与待处理 Badcase。
     - **`AI 自动修复驾驶舱`**（`/overview/autopilot`，`badgeKey: "govAutopilot"`）：取审批与通知中心汇总 `GET /api/inbox/summary` 的 `counts.autopilot`（待拍板 Autopilot 运行 + 待处理 AI 规则建议），与顶栏铃铛及驾驶舱「待你拍板」口径一致；仅 `rules` 模块启用时加载与显示。
     - **`问题簇`**（`/cases/clusters`，`badgeKey: "govPendingAttribution"`）：取 `GET /api/cases/clusters` 返回的 `queue_counts.pending_attribution`（待归因问题簇数）；仅 `cases` 模块启用时加载与显示。
     - **`Badcase 明细`（待处理的 Badcase）**（`/cases/items`，`badgeKey: "govPendingBadcases"`）：取 `GET /api/cases/cases?status=new,triaged,attributed,fixing,verified,reopened&limit=1` 返回的 `total`（全部未关闭 / 待处理 Badcase 数，口径与总览「待治理 Badcase」`active_badcases` 一致，不再仅统计 `pending_unclustered_badcases`）；仅 `cases` 模块启用时加载与显示。
     - **`版本与发布`（发布与审批）**（`/rules/releases`，`badgeKey: "govPendingReleases"`）：取 `GET /api/inbox/summary` 的 `counts.release`（规则集与管线 `pending_approval` 待审批发布数）；仅 `rules` 模块启用时加载与显示。
     - 其余菜单项（`问题概览`、`Query 诊断工作台`、`规则集管理`、`沙箱测试` 与「底层配置」分组）当前无独立待办计数，不展示角标；若后续页面新增需要用户参与的待办队列，必须同步补充角标口径与测试。
     - **刷新与降级**：进入「质量治理」区域、路由变化、切换项目（含管理员「全部项目」组织视角，此时 inbox 使用 `scope=all` 且问题簇统计与待处理 Badcase 统计均不带 `project_id`）及模块开关变化时自动刷新；与审批与通知中心共用 `useInboxStore` 计数状态；任一计数请求失败时对应角标静默降级为 0（各请求互不影响），不阻塞页面渲染或导航。
- **❌ 禁止反例**：
  - ❌ 禁止将 `策略生效总览`、`全局黑名单`、`搜索管线` 默认展开在主视线中导致侧栏冗长。
  - ❌ 禁止打乱「诊断与修复 → 问题管理 → 策略干预 → 底层配置」的闭环顺序。
  - ❌ 禁止把 `AI 自动修复驾驶舱` 暴露给未开启 `rules` 模块的租户。
- **验收标准**：全模块租户进入「质量治理」时，侧栏默认展示 3 个展开分组共 8 项 + 1 个折叠分组「底层配置」（展开后含 3 项，总计 11 项）；每项均有 SVG 图标；禁用 `cases` 时仅隐藏「问题管理」组；禁用 `rules` 时仅保留「诊断与修复（含 Query 诊断工作台）」与「问题管理」；`AI 自动修复驾驶舱`、`问题簇`、`Badcase 明细`、`版本与发布` 显示对应待办数量角标（0 隐藏），其余项无角标，禁用模块不请求也不显示对应角标，切换项目或「全部项目」视角时角标同步刷新。

---

### QG-03：「总览」全宽化与侧栏隐藏

- **核心目标**：将「总览」还原为纯粹的搜索健康度与待办指挥大盘，消除搬迁后左侧栏仅剩 1 项的视觉空洞。
- **改造要求**：
  1. **复用 `AppLayout.vue` 隐藏侧栏机制**：
     - 在 `apps/web/src/layout/AppLayout.vue` 中，将 `:hide-sidebar="isInboxRoute"` 扩展为 `:hide-sidebar="isInboxRoute || isOverviewRoute"`（其中 `isOverviewRoute` 匹配精确路径 `/overview`）。
     - 同步调整 `SIDEBAR_NAV.overview` 仅保留 `健康度总览`（作为结构兜底，不在 `/overview` 页面渲染左侧栏）。
  2. **总览页内跳转链接保持畅通**：
     - 总览页现有快捷入口、治理漏斗下钻、以及待办卡片跳转至 `/overview/autopilot`、`/cases/clusters`、`/rules/rulesets`、`/inbox` 等路由保持完全可用；点击后自然切入「质量治理」或「审批通知中心」上下文并正确高亮对应顶栏与侧栏项。
- **❌ 禁止反例**：
  - ❌ 禁止在 `/overview` 页面渲染仅含 1 项「健康度总览」的孤岛侧边栏。
  - ❌ 禁止删除 `/overview/workbench` 或 `/overview/autopilot` 既有路由路径。
- **验收标准**：进入 `/overview` 时顶栏高亮「总览」，页面无左侧业务侧栏、全宽展示健康度大盘；从总览页点击进入 `AI 自动修复驾驶舱` 或 `问题簇` 后，左侧「质量治理」分组侧栏正常出现且顶栏切换高亮至「质量治理」。

---

### QG-04：双闭环引导收敛与页眉标签（Eyebrow）文案对齐

- **核心目标**：让侧边栏底部闭环引导和页面顶部的模块眉标与新的四模块结构完全一致，消除旧模块名残留。
- **改造要求**：
  1. **侧栏底部闭环引导（`apps/web/src/navigation.ts` `getLoopGuidance`）**：
     - 原先 3 段线性引导收敛为清晰的**双环路闭环**：
       - `evaluation`：`阶段 1 · 效果评估` → 下一步：`质量治理`（跳转目标调用 `resolveTopNavTo(governance)`，若当前租户可用则展示）。
       - `governance`：`阶段 2 · 质量治理` → 下一步：`效果评估`（跳转目标调用 `resolveTopNavTo(evaluation)`，仅在 `eval` 或 `experiments` 任一启用时展示）。
       - `admin`：`平台与组织管理`（无下一步链接）。
     - 注：`overview` 已隐藏侧栏，无需展示侧栏底部闭环卡片。
  2. **页面眉标（Eyebrow）与导航文案统一**：
     - `AutopilotPage.vue`（`overview.autopilot.eyebrow`）与 `OverviewWorkbenchPage.vue`（`workbench.eyebrow`）：眉标由「总览」/ `"Overview"` 调整为「质量治理」/ `"Quality Governance"`（或「质量治理 · 诊断与修复」），避免身处「质量治理」侧栏下页面左上角仍写着「总览」。
     - `cases/*` 与 `rules/*` 页面眉标保持各自子领域语义（「问题治理」/「干预与规则」）或统一前缀，确保页面内层级清晰、不与顶栏产生违和感。
- **❌ 禁止反例**：
  - ❌ 禁止在 `governance` 侧栏底部仍显示旧的「下一步：规则修复」或「阶段 3 · 干预与规则」文案。
  - ❌ 禁止在 `AutopilotPage` 或 `OverviewWorkbenchPage` 移入「质量治理」后，页面眉标仍错误显示「总览」。
- **验收标准**：在「效果评估」任意子页，侧栏底部显示「阶段 1 · 效果评估 → 下一步：质量治理」；在「质量治理」任意子页，侧栏底部显示「阶段 2 · 质量治理 → 下一步：效果评估」（当 `eval` 与 `experiments` 均禁用时隐藏下一步链接）；驾驶舱与诊断工作台页眉不再显示「总览」。

---

### QG-05：双语文案与受影响测试清单

- **双语文案落盘（`apps/web/src/locales/zh-CN.ts` & `en-US.ts`）**：
  - 新增 `nav.top.governance`：`质量治理` / `Quality Governance`
  - 新增 `nav.sidebar.governance`：
    - `heading`：`质量治理` / `Quality Governance`
    - `groups.diagnose`：`诊断与修复` / `Diagnosis & Fix`
    - `groups.cases`：`问题管理` / `Issue Management`
    - `groups.rules`：`策略干预` / `Rule Intervention`
    - `groups.foundations`：`底层配置` / `Foundations`
  - 更新 `loop.guidance`：
    - `evalNext`：`下一步：质量治理` / `Next: Quality Governance`
    - `governanceStage`：`阶段 2 · 质量治理` / `Stage 2 · Quality Governance`
    - `governanceNext`：`下一步：效果评估` / `Next: Evaluation`
  - 更新 `overview.autopilot.eyebrow` 与 `workbench.eyebrow` 为「质量治理」/ `"Quality Governance"`。
  - 必须通过 `apps/web/src/i18n.test.ts`（中英文键集合与插值占位符一致，`en-US` 零中文残留）。
- **需同步更新的既有测试**：
  - `apps/web/src/navigation.test.ts`：
    - 断言顶栏收敛为 4 项：`["总览", "效果评估", "质量治理", "系统设置"]`；
    - 断言 `/overview` 隐藏侧边栏；
    - 断言 `/overview/autopilot`、`/overview/workbench`、`/cases/*`、`/rules/*` 均高亮 `topnav-governance` 并展示「质量治理」分组侧栏（默认展开 8 项，折叠「底层配置」含 3 项）；
    - 断言「质量治理」侧栏待办角标：`AI 自动修复驾驶舱`（`counts.autopilot`）、`问题簇`（`queue_counts.pending_attribution`）、`Badcase 明细`（`/api/cases/cases` 未关闭状态 `total`，即待处理 Badcase 数）、`版本与发布`（`counts.release`）在非零时渲染 `nav-badge-*`、0 隐藏、无待办项无角标、失败静默降级为 0；
    - 断言 `sidebar-loop-guidance` 双闭环引导（效果评估 ↔ 质量治理）。
  - `apps/web/src/module-guard.test.ts`：
    - 更新原 `topnav-cases` / `topnav-rules` 断言，覆盖仅开 `cases`、仅开 `rules`、均关闭三种组合下「质量治理」的落地路由与侧栏分组/菜单显隐。
    - 覆盖「质量治理」待办角标的模块显隐：禁用 `cases` 时不发起角标用问题簇请求且不渲染问题簇/Badcase 角标，禁用 `rules` 时隐藏来源角标；覆盖切换项目与「全部项目」视角（`scope=all`、问题簇统计不带 `project_id`）的刷新。
  - `apps/web/src/terminology.test.ts`：对齐新增 `nav.top.governance` 与侧栏分组术语断言。
  - `apps/web/src/rules-ux-ia.test.ts` / `apps/web/src/rules-reshape.test.ts` / `apps/web/src/cases-rules-ux-overhaul.test.ts`：同步检查任何对旧 `SIDEBAR_NAV.rules` 或旧顶栏高亮的断言。

---

## 三、与既有基线（`e85880a`）冲突审计

| 既有规范 / 模块 | 涉及文件 | 冲突评估 | 协调与对齐方案 |
| :--- | :--- | :--- | :--- |
| `navigation-and-approval-inbox`（`e85880a`） | `navigation.ts`、`AppLayout.vue`、`InboxPage.vue` | **无冲突（自然延续）** | 延续「效果评估」的 4 组 + 折叠「基础配置」范式；`/inbox` 顶栏铃铛、左右分栏及 `target_route` 深链（如 `/overview/autopilot`、`/rules/releases`）均零变动。 |
| `RP-04`（规则与管线解耦 IA） | `SIDEBAR_NAV.rules`、`RulesStrategyOverviewPage`、`RulesPipelinesPage` | **位置重组，功能零删减** | 原 6 项全部保留在「质量治理」内：高频 3 项（规则集管理 / 沙箱测试 / 版本与发布）置于「策略干预」，低频 3 项（策略生效总览 / 全局黑名单 / 搜索管线）收口至默认折叠的「底层配置」。 |
| `module-guard`（租户模块开关） | `router.ts`、`navigation.ts` | **需精确对齐项级守卫** | 为 `SidebarItemDefinition` 补齐可选 `module` 字段，使 `AI 自动修复驾驶舱` 与 `router.ts` 中的 `meta: { module: "rules" }` 严格一致；`resolveTopNavTo` 按 `rules → cases → workbench` 优雅降级。 |
| `global-ux-standards` | `global-ux-standards.test.ts` | **无冲突（硬约束）** | 不新增 `ElDrawer`、不新增嵌套 `.sl-card`；总览复用 `:hide-sidebar` 隐藏侧栏。 |
| `overview-command-center` | `OverviewPage.vue`、`nextAction.ts` | **无冲突** | 总览页保留全部大盘模块与 CTA 跳转，仅在布局层隐藏左侧栏以扩大展示画幅。 |

---

## 四、已确认产品决策（Confirmed Decisions）

以下 6 项产品决策已由产品负责人拍板定稿，后续 OpenSpec 立项与实施 Agent 直接按此执行，无需重复确认：

1. **顶栏收敛为 4 个业务模块**：`总览` / `效果评估` / `质量治理` / `系统设置（仅管理员）`，右侧保留独立审批与通知中心铃铛。
2. **新整合模块定名为「质量治理」**：英文 `"Quality Governance"`，面向 1–2 人强依赖 AI 跑完质量闭环的使用场景，统一承接诊断、问题管理、策略干预与底层配置。
3. **「质量治理」默认落地「AI 自动修复驾驶舱」**：点击顶栏「质量治理」默认进入 `/overview/autopilot`；当 `rules` 模块未启用时依次降级至 `/cases/overview`、` /overview/workbench`。
4. **侧边栏四组顺序与默认折叠定型**：按 `诊断与修复（AI 自动修复驾驶舱 / Query 诊断工作台）` → `问题管理（问题概览 / 问题簇 / Badcase 明细）` → `策略干预（规则集管理 / 沙箱测试 / 版本与发布）` → `底层配置（默认折叠：策略生效总览 / 全局黑名单 / 搜索管线）` 排布，与「效果评估」的视觉与折叠节奏保持一致。
5. **「总览」精简为无侧栏全宽大盘**：移出诊断工作台与自动驾驶舱后，`/overview` 隐藏左侧业务侧栏，专注健康度总览与全局待办。
6. **「质量治理」侧栏显示待办数量角标**：只要存在需要用户参与的待办，对应菜单项就显示角标（0 隐藏）；当前口径为 `AI 自动修复驾驶舱 ← counts.autopilot`、`问题簇 ← queue_counts.pending_attribution`、`Badcase 明细（待处理的 Badcase）← /api/cases/cases 未关闭状态 total`、`版本与发布（发布与审批）← counts.release`；遵守模块开关与项目/全部项目范围，各请求失败独立静默降级为 0，后续新增需用户参与的待办队列须同步补充角标。

---

## 五、OpenSpec 实施建议与验收自检清单

建议新建 **1 个轻量 OpenSpec 变更**（例如 `consolidate-quality-governance-nav`），单阶段即可完成并归档：

1. 更新 `apps/web/src/navigation.ts`（`ModuleArea`、`TOP_NAV`、`SIDEBAR_NAV`、`resolveArea`、`isTopNavActive`、`resolveTopNavTo`、`buildSidebarSections`、`getLoopGuidance`）。
2. 更新 `apps/web/src/layout/AppLayout.vue`（`/overview` 复用 `:hide-sidebar`）。
3. 同步 `apps/web/src/locales/zh-CN.ts`、`apps/web/src/locales/en-US.ts` 与相关页面眉标文案。
4. 更新 `apps/web/src/navigation.ts` 侧栏 `badgeKey` 与 `apps/web/src/layout/AppLayout.vue` 待办计数加载（本次补充不新增文案键，沿用既有导航标签与 `.sl-nav__badge` 样式），并更新 `navigation.test.ts`、`module-guard.test.ts`、`terminology.test.ts` 及受影响的规则/治理单测，补充待办角标来源、模块/项目范围与降级覆盖。

> 补充说明：侧栏待办数量角标作为 `QG-02` 补充需求，通过独立轻量 OpenSpec 变更 `add-governance-sidebar-badges` 实施并合并入主规格 `web-console/quality-governance-navigation`。

### 验收自检清单

- [ ] **OpenSpec 与基线**：基于 `main`（≥ `e85880a`）完成 OpenSpec 变更并通过 `openspec validate --specs`。
- [ ] **零后端与零路由破坏**：未改动数据库 Schema、后端 API 及既有 `/overview/autopilot`、`/overview/workbench`、`/cases/*`、`/rules/*` 路由定义。
- [ ] **QG-01（四模块顶栏）**：顶栏展示 4 项（非管理员 3 项）；点击「质量治理」默认落至 `/overview/autopilot`，按 `rules → cases → workbench` 模块开关正确降级。
- [ ] **QG-02（质量治理侧栏）**：4 组顺序准确，默认展开 8 项、「底层配置」默认折叠含 3 项（策略生效总览 / 全局黑名单 / 搜索管线）；禁用 `rules` 或 `cases` 时按分组与项级守卫准确裁剪；需要用户参与的待办角标（AI 自动修复驾驶舱 / 问题簇 / 待处理 Badcase / 版本与发布）按口径显示、0 隐藏、模块/项目范围正确且失败静默降级。
- [ ] **QG-03（总览全宽化）**：`/overview` 隐藏左侧栏且高亮「总览」；从总览跳转至驾驶舱/问题簇/规则集后侧栏与顶栏高亮切换准确。
- [ ] **QG-04（双闭环引导与眉标）**：侧栏底部呈「效果评估 ↔ 质量治理」双闭环引导；驾驶舱与 Query 诊断工作台眉标已更新为「质量治理」。
- [ ] **QG-05（测试与门禁）**：双语文案通过 `apps/web/src/i18n.test.ts`；通过 `pnpm --filter @verqua/web typecheck && pnpm --filter @verqua/web test && pnpm --filter @verqua/web build` 及 `global-ux-standards.test.ts`。
