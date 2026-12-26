# Verqua 干预规则与搜索管线架构重塑需求文档（Pipeline 解耦 + Git 式规则集治理 + 黑名单去版本化）

> **文档说明**：本需求文档为独立的产品与架构重塑需求，基线代码为 `main` 分支 **`feb6177`**（`fix(ux): complete round 2 acceptance fixes (R2-01..R2-06)`，已包含 Round 1 `ux-walkthrough-*` 与 Round 2 全部修复）。
>
> **执行前提**：后续实施 Agent 必须遵循仓库规范——先通过 OpenSpec（`propose → apply → archive`）立项；任何涉及数据库 Schema 的变更必须同步更新对应包 5 处方言文件（`src/db/schema.sqlite.ts`、`src/db/schema.pg.ts`、`drizzle/0001_init.sql`、`drizzle-pg/0001_init.sql`、`src/db/migrations.ts` 内联 SQL）并跑通 `pnpm build:pg`；新增文案同步维护 `zh-CN` / `en-US`（优先落盘 `apps/web/src/locales/ux/*.{zh-CN,en-US}.ts` 且占位符一致）。

---

## 〇、背景、代码现状痛点与继承红线

### 0.1 已核实的代码现状痛点（基线 `feb6177`）

1. **管线与规则集错误耦合（实例级绑定）**
   - `packages/rules/src/db/schema.sqlite.ts` 定义了 `rule_pipeline_ruleset_bindings`，并在 `rule_pipeline_versions.definition_json` 中快照 `ruleset_bindings: string[]`（`packages/runtime/src/pipeline/types.ts`、`packages/rules/src/pipelines.ts`）。
   - `packages/runtime/src/runtime.ts`（`resolveRuleset` L170–L253）在管线存在绑定时，实验组的 `variant.ruleset_version` 对同规则集做**替换**、对未绑定规则集做**追加**，造成“复用管线 A 但完全换掉规则”极不直观；调整默认挂哪些规则集也要重走管线发版审批。
   - 下游被迫写反向猜表逻辑：如 `packages/rules/src/autopilot/pipeline.ts`（L304–L318）需要根据 `ruleset_id` 反查 `rule_pipeline_ruleset_bindings` 来决定跳转新建实验时带哪个 `pipeline`。
   - 底层执行引擎 `packages/runtime/src/pipeline/engine.ts` 本身已将 `definition`（管线）与 `ruleset`（规则集）分开传入，耦合完全位于控制面与装配层。

2. **多规则集扁平叠加缺乏权威主基线与合并历史**
   - 当前不支持规则集之间的包含/吸收（Absorb / Merge）；多规则集叠加由 `packages/runtime/src/rules.ts` 的 `mergeCompiledRulesets`（L567–L614）在运行时摊平并按 `priority DESC, binding_order ASC, rule_id ASC` 排序。
   - 不同规则类型的重叠语义不同（`packages/runtime/src/pipeline/hooks.ts` L142–L435）：`rewrite` 互斥取最高优先级 1 条；`synonym`/`block`/`fallback` 并集叠加；`boost`/`bury` 逐条连乘/累加（易跨包互相打架）；`pin` 按坑位插入挤位。长期多包并行叠加会形成“单包各自无冲突、线上拼起来打架”的治理盲区。

3. **导航与信息架构将低频管线置于高频规则集之前**
   - `apps/web/src/navigation.ts`（L202–L236）当前顺序为 `管线总览 (/rules/pipeline) → 规则集管理 → 沙箱测试 → 发布与审批 → 全局黑名单`。
   - 实际业务角色中，搜索管线（电商、内容、多路召回、是否含广告混排）在业务定型后极少变更；策略产品经理日常高频迭代的是**规则集**与**实验对比**。

4. **全局黑名单 UI 暴露误导性的“黑名单版本”概念**
   - `packages/rules/src/rulesets.ts`（L518–L603）中，每次新增或移除黑名单条目都会**自动将 `seq + 1`**（拼接 `gb-org<N>-p<M>`）并**立即线上生效**，系统根本没有黑名单草稿、手动发版或版本切换/回滚 UI。
   - `apps/web/src/pages/rules/RulesBlocklistPage.vue`（L344–L349）却将 `blocklist_version` 作为首屏第一个 KPI 卡片高亮展示；`feb6177` 后的 `apps/web/src/pages/OverviewWorkbenchPage.vue`（L506–L509）摘要条也仍保留 `workbench-blocklist-version`。该字段底层仅用于 Gateway ETag 缓存同步指纹与审计标识。

### 0.2 继承的全局 UX 硬性红线（沿用 Round 2）

实施本需求所有页面与弹窗时，必须继续遵守 Round 2 的 3 条硬性守则：
1. **最近公共容器原则**：同一区块或表格共享的时间窗/基准版本只在容器头标一次，子 `MetricTile` 与单元格静默继承，仅口径差异项单独标出。
2. **同屏去重自检**：同一视口内，同一时间范围文案、同一版本号组合、同一功能入口按钮不得重复出现 2 次及以上。
3. **显式 `❌ 禁止反例`**：每条 `RP-*` 均附带验收红线，评审与测试需覆盖未踩反例。

---

## 一、目标领域模型与核心架构

将原有混杂在管线上的绑定关系彻底上移，形成**「独立资产层 → 装配/路由层 → 前置安全护栏」**的清晰三层结构，并引入类 Git 的 **Main + Overlay** 规则集工作流：

```mermaid
flowchart TB
    subgraph Guardrail["前置安全护栏（即时生效，无手动发版心智）"]
        BLK["全局黑名单 (组织合规 + 项目业务)<br/>底层保留 ETag 指纹，前端只显示生效条数与更新时间"]
    end

    subgraph Assets["独立资产层（互相零绑定，仅通过 Hook 槽位契约对接）"]
        PIPE["搜索管线 Pipeline<br/>纯 Stage 编排 + 业务模板库<br/>开放 Hook: pre_recall / post_recall / score_adjust / finalize"]
        subgraph RS["Git 式规则集管理 RuleSets"]
            MAIN["唯一主规则集 Main<br/>rp-project-main-v1 → v2 → v3<br/>保留吸收批次历史 (Merge Batch)"]
            OV1["优化小规则集 Overlay A<br/>(新增 / 覆盖 / 停用规则)"]
            OV2["优化小规则集 Overlay B / 短期活动包<br/>(并行实验 / 到期归档)"]
        end
    end

    subgraph Assembly["装配与流量路由层（显式组合）"]
        BASE["项目线上基线 (Live Baseline)<br/>默认管线 + Main active 版本"]
        EXP["实验分组 (Experiment Variant)<br/>默认复用线上管线（可切换其他管线）<br/>+ Main 版本 或 Main + Overlay 叠加"]
        SBX["沙箱测试 / 诊断工作台 / 离线评测<br/>任意管线 × 任意规则策略自由组合"]
    end

    BLK -->|"命中直接拦截"| BASE
    BLK -->|"命中直接拦截"| EXP
    PIPE --> BASE
    PIPE --> EXP
    PIPE --> SBX
    MAIN --> BASE
    MAIN --> EXP
    MAIN --> SBX
    OV1 -.->|"实验期动态叠加"| EXP
    OV1 -.->|"推全：冲突检测 + 吸收合入"| MAIN
    OV2 -.->|"到期停用 → archived"| RS
```

---

## 二、分模块详细需求（`RP-01` ~ `RP-06`）

### RP-01：搜索管线与规则集彻底解耦 + 业务管线模板库

- **核心目标**：管线回归“纯执行编排骨架 + 业务模板”，不再持久化或快照任何规则集绑定关系。
- **改造要求**：
  1. **Schema 与契约解耦**：
     - 移除 `rule_pipeline_ruleset_bindings` 表（同步 5 处双数据库方言定义与内联 SQL，并执行 `pnpm build:pg`）。
     - 从 `PipelineDefinition`（`packages/runtime/src/pipeline/types.ts`、`definition.ts`）中移除 `ruleset_bindings?: string[]` 字段及校验逻辑；管线仅声明开放的 `rule_hook` 阶段（`pre_recall` / `post_recall` / `score_adjust` / `finalize`），总览/沙箱继续保留“该管线跳过哪些 Hook 类型”的契约提示。
     - 清理 `packages/rules/src/pipelines.ts`、`rulesets.ts` 中围绕绑定与 `referencing_pipelines` 的 CRUD/查询。
  2. **项目级线上默认管线配置**：
     - 每个搜索项目显式指定一条「线上默认管线」（沿用 `slug = "default"` 或在项目配置中维护 `default_pipeline_profile` + `active_version`，未自定义时回退系统预设 `pl-default-v1`）。
  3. **业务管线模板库**：
     - 在 `packages/rules/src/pipeline-catalog.ts` 扩展内置只读业务模板，支持新建管线时一键克隆：
       - **电商标准模板**（含 `pre_recall → recall → post_recall → score_adjust → rank → finalize`）
       - **内容检索模板**（偏向相关度/语义重排，无商品强属性预设）
       - **多路召回融合模板**（预留多路 `recall` + 融合节点结构占位，与现有单路引擎向后兼容）
       - **含广告混排模板**（在 `rank/rerank` 与 `finalize` 之间包含 `ad_mix` 阶段）
  4. **下游调用方全面清理**：
     - `packages/runtime/src/runtime.ts`（`resolveRuleset`）：删除基于 `boundRulesetIds` 的解析分支；运行时规则集完全由**调用方/路由层**传入（默认流量用项目 `Main active`；实验分组用该 Variant 显式指定的 `Main 版本` 或 `Main + Overlay` 组合）。
     - `packages/rules/src/sandbox-context.ts`：不再根据 `pipeline_profile_id` / `pipeline_version` 隐式加载绑定规则集；管线参数与规则集参数完全独立。
     - `packages/rules/src/autopilot/pipeline.ts`（L304–L318）：删除反查 `rule_pipeline_ruleset_bindings` 猜测管线的逻辑，默认指向项目线上默认管线。
     - `apps/api/src/eval-comparison-replay.ts`：不再读取 `definition.ruleset_bindings`，改为显式传入对比的规则策略参数。
     - `apps/api/src/pipeline-overview.ts`：基于项目默认管线 + `Main active` + 运行中实验的显式管线/规则策略生成总览数据。
     - `apps/web/src/pages/rules/RulesPipelineDetailPage.vue`：移除“M:N 规则集绑定”配置 Tab，仅保留「阶段编排与 Hook 槽位」「版本与发布历史」（可展示当前哪些运行中实验正在使用该管线）。
- **❌ 禁止反例**：
  - ❌ 禁止在管线创建、编辑或发版表单中再次引入规则集绑定下拉框。
  - ❌ 禁止修改默认规则集挂载关系时要求重新提交管线发版审批。
  - ❌ 禁止运行时在管线 A 上选了规则集 B 却隐式把旧规则集 A 悄悄追加进来。
- **验收标准**：新建/发版管线不涉及任何规则集 ID；管线与规则集可独立演进、独立审批；`pnpm build:pg` 与 `runtime`/`rules`/`api` 单元测试全绿。

---

### RP-02：类 Git 规则集管理模型（唯一主规则集 `Main` + 优化小规则集 `Overlay`）

- **核心目标**：解决“一个项目该建一个还是多个规则集”的困惑，以单一权威主干 + 并行增量分支承接策略日常迭代与多人协作。
- **改造要求**：
  1. **规则集角色与生命周期（`rule_sets` 表扩展，同步 5 处方言）**：
     - 新增 `kind`：`main` | `overlay`（默认兼容历史主规则集为 `main`，其余为 `overlay`）。
     - **唯一性约束**：每个项目有且仅有 **1 个 `main` 规则集**（版本线 `rp-<project_slug>-main-v<n>`），作为线上唯一常驻权威基线；`main` 不可删除，不可标记为 `absorbed`/`archived`。
     - **`overlay`（优化小规则集 / 策略分支）** 支持多人并行创建（如 Badcase 簇修复、专题调优、大促临时包），新增字段：
       - `lifecycle_status`：`active`（进行中）| `absorbed`（已吸收合入主规则集，只读）| `archived`（已归档/到期停用，只读）；
       - `base_main_version`：创建/变基时参考的 `Main` 版本（仅用于 Diff 提示与冲突检查）；
       - `absorbed_into_version` / `absorbed_batch_id` / `absorbed_at`：吸收后回链目标 `Main` 版本与批次；
       - `is_ephemeral`（布尔，默认 `false`）与可选 `expires_at`：标识短期活动包（如双 11 / 节假日策略），支持到期自动/手动归档，默认不合入主干。
  2. **完整 Patch 增量语义（已确认）**：
     - `rule_items` 在 `overlay` 规则集中新增可选 `op`：`add`（默认新增）| `override`（覆盖 `target_main_rule_id` 指定的主干规则）| `disable`（实验期临时屏蔽 `target_main_rule_id` 指定的主干规则）。
     - **双入口并存**：紧急微调或单人小改动允许直接在 `Main` 上编辑草稿走审批发版；多人并行优化、新策略实验或专题/大促包走 `Overlay` 分支，验证后按需吸收合入 `Main`。
     - 保留 Round 1 `UX-RU-01` 四大业务意图分类、三段式表单、实时自然语言预览以及 `UX-RU-02` 店铺与层级类目维度，在 `Main` 与 `Overlay` 编辑器中完全复用。
  3. **确定性运行时叠加规则（`Main + Overlay`）**：
     - 当实验分组指定「`Main 版本` + `Overlay 版本`」时，编译/执行引擎先应用 `Overlay` 的 `disable` / `override` 补丁到 `Main` 规则集合，再并入 `add` 新增规则，最后沿用确定性排序（`priority DESC, overlay_order ASC, rule_id ASC`）执行各 Hook：
       - `rewrite`：互斥取最高优先级 1 条；
       - `synonym` / `block` / `fallback`：并集叠加；
       - `boost` / `bury`：非 `override` 的独立规则连乘/累加（冲突检测中提示 `boost_bury_stacking` 警告）；
       - `pin`：按坑位插入排序；
       - **全局黑名单**始终最前置拦截，压过 `Main` 与 `Overlay`。
     - 实验组产物、沙箱结果与搜索 Trace 必须记录完整的组合来源（`main_version` + `overlay_versions[]` + 每条命中规则的 `source_ruleset_version`）。
- **❌ 禁止反例**：
  - ❌ 禁止同一项目出现 2 个及以上 `kind = "main"` 的主规则集。
  - ❌ 禁止在 `absorbed` 或 `archived` 状态的只读小规则集上继续新增/修改规则（需引导基于 `Main` 新建小包）。
  - ❌ 禁止不提示跨包冲突就把 `Main + Overlay` 的规则静默拼接上线。
- **验收标准**：项目初始化/Demo seed 自动拥有唯一 `main` 规则集；可同时创建多个 `overlay` 小包各自走实验审批且互不覆盖草稿；运行时 `add` / `override` / `disable` 行为与单测严格一致。

---

### RP-03：推全吸收合入（Absorb / Merge）与历史精准动刀（Revert / Cherry-pick Split）

- **核心目标**：实现“实验推全 → 吸收进主规则集 → 事后发现问题按批次整批回退或单条抽离”，彻底告别维护多个线上规则集的历史包袱。
- **改造要求**：
  1. **吸收批次记录表（`rule_merge_batches`，同步 5 处方言）**：
     - 每次将 `Overlay` 吸收合入 `Main`（或执行回退/抽离变更）时，写入不可变批次记录：`id`、`tenant_id`、`project_id`、`main_ruleset_id`、`target_main_version`、`base_main_version`、`source_overlay_ruleset_id`、`source_overlay_version`、`linked_experiment_id`、`action_type`（`absorb` | `revert_batch` | `split_edit`）、`diff_summary_json`（保存本批 `added` / `overridden` / `disabled` 的规则前后快照）、`merged_by`、`approved_by`、`created_at`。
     - `rule_items` 增加可选 `source_batch_id` 与 `source_overlay_ruleset_id`，使主规则集内每条规则可追溯“源自哪个优化包、哪次合入批次”。
  2. **吸收合入流程（Absorb Workflow）**：
     - **触发入口**：① 关联某 `Overlay` 的实验结题选择 `rollout`（推全）时自动引导/生成吸收草稿（**不绕过审批**）；② 规则集详情页手动点击「吸收合入主规则集」。
     - **全量冲突预检与结构化 Diff**：基于**当前最新 `Main active`** 对待合入的 `Overlay` 做 `detectConflicts` 全量检测，展示：新增 N 条、覆盖修改 M 条（含前后字段 Diff）、停用 K 条、阻断性冲突/警告；若存在 `base_main_version != current Main active` 的版本漂移，高亮冲突项需人工确认。
     - **原子发布与状态流转**：经项目审批策略（默认 `dual_review`）通过后：
       1. 生成并激活新主版本 `Main v(N+1)`（旧 `Main vN` 置为 `superseded`）；
       2. 写入 `rule_merge_batches`；
       3. 将源 `Overlay` 规则集标记为 `absorbed`（只读，显示「已于 YYYY-MM-DD 吸收至 Main v(N+1)」及直达链接）。
     - **短期活动包归档**：`is_ephemeral = true` 的活动包到期后提供「结束并归档」按钮，直接置为 `archived`，**不污染 `Main`**。
  3. **历史精准动刀（Revert / Cherry-pick Split）**：
     - 主规则集详情页新增「吸收与变更历史」时间线（按 `rule_merge_batches` 倒序展示）。
     - 点开任意历史批次的居中 `ElDialog`，列出该批引入/修改/停用的每一条规则及其前后快照，提供两类安全操作（均生成新 `Main` 草稿/候选版本 `Main v(N+2)`，走冲突检查 + 门禁 + 审批，**不篡改历史版本快照**）：
       - **一键整批回退（Revert Batch）**：撤销本批所有 `added`（删除）、恢复本批所有 `overridden` / `disabled` 到合入前快照（若后续批次又修改过同一条规则，标记冲突交由人工二选一）。
       - **勾选抽离 / 编辑（Cherry-pick Split）**：勾选该批中需要丢弃或微调的特定规则，保留同批其余健康规则，直接进入新 `Main` 候选版发布流程。
- **❌ 禁止反例**：
  - ❌ 禁止实验结题推全后仍保留 `Overlay` 为“线上并行常驻第二套规则集”而不提示吸收/归档。
  - ❌ 禁止回退操作直接原地篡改历史 `rule_releases` 快照（必须打出新版本号 `Main v(N+2)` 留痕）。
  - ❌ 禁止整批回退时静默覆盖后续批次已修改过的同 ID 规则。
- **验收标准**：完整闭环测试通过——创建 Overlay → 叠加 Main 跑实验 → 推全并审批吸收成 `Main v2`（Overlay 变 `absorbed` 只读）→ 查看批次历史 → 对其中 1 条规则做抽离丢弃或整批回退生成 `Main v3`，其余规则不受影响。

---

### RP-04：规则模块信息架构重构（规则集前置）与新版「策略生效总览」

- **核心目标**：匹配策略 PM 真实工作重心，总览页一眼看清线上基线与实验差异，管线退居低频架构模板配置。
- **改造要求**：
  1. **侧栏导航重排（`apps/web/src/navigation.ts` `SIDEBAR_NAV.rules`）**：
     1. **策略生效总览**（`/rules/overview`，原 `/rules/pipeline` 路由保留兼容重定向至 `/rules/overview`，同步更新 `cases` 等处的 `loop.guidance.nextTo`）
     2. **规则集管理**（`/rules/rulesets`，置顶卡片展示唯一「主规则集 Main」及当前 `active` 版本，下方为「优化小规则集 Overlay」列表并带 `进行中 / 已吸收 / 已归档` 筛选 Tab）
     3. **沙箱测试**（`/rules/sandbox`）
     4. **发布与审批**（`/rules/releases`，保留管线发布与规则集发布/吸收审批 Tab）
     5. **全局黑名单**（`/rules/blocklist`）
     6. **搜索管线**（`/rules/pipelines`，定位为「业务模板与阶段编排」，弱化日常存在感）
  2. **新版「策略生效总览」只聚焦回答 3 个核心问题**（遵守同屏去重）：
     - **卡片区 1（线上主流量基线）**：当前生效的「默认管线名称 + 版本」、「主规则集 `Main vN`（含生效规则数）」、「全局黑名单生效条数（点击跳黑名单）」。
     - **卡片区 2（运行中实验与流量分配）**：按实验层列出所有 `running` 实验分组，清晰呈现每组的：流量占比、生效规则策略（`Main vN` 或 `Main vN + Overlay X`）、以及**管线一致性标记**：
       - 与线上默认管线相同时，展示简洁中性标签：**「复用线上管线」**；
       - 与线上默认管线不同时，高亮差异标签（如 **`管线差异：semantic-rerank@v1`**）。
     - **可展开细节**：点击某一行实验分组或主流量卡片，可在居中弹窗查看各 Hook 阶段（`pre_recall / post_recall / score_adjust / finalize`）下各来源规则的分布计数。
- **❌ 禁止反例**：
  - ❌ 禁止总览页继续把“管线列表目录”作为首屏核心主视觉压在规则集前面。
  - ❌ 禁止总览页在顶部基线卡片、表格单元格、弹窗里反复堆砌相同的版本号字符串。
  - ❌ 禁止在总览页首屏展示 `blocklist_version`（参见 `RP-06`）。
- **验收标准**：1280px–1440px 下打开「干预与规则」默认进入 `/rules/overview`，3 秒内能分辨“线上跑哪个 Main 版本 + 默认管线”“哪些实验在测哪些 Overlay”“哪些实验换了管线”。

---

### RP-05：沙箱测试、新建实验与诊断工作台协同适配

- **核心目标**：让所有消费“管线 + 规则”的下游工具面与解耦后的 `Main + Overlay` 模型无缝对接，并严格落在 Round 2（`feb6177`）已重构的目标组件上。
- **改造要求**：
  1. **沙箱测试（`apps/web/src/pages/rules/RulesSandboxPage.vue`）**：
     - 拆分为两个完全独立的维度选择：「**搜索管线**（默认选中线上默认管线，可切换草稿/其他管线）」×「**规则策略**（`Main 指定版本` 或 `Main active + Overlay 小包`）」。
     - 保留单条、问题簇批量、查询集批量回放与 `SerpDiffPanel` 结构化对比，以及「保存并生成发布草稿」。
  2. **新建实验弹窗（严格基于 `feb6177` 新增的 `apps/web/src/components/experiments/ExperimentCreateDialog.vue`）**：
     - Step 2（对照组与实验组策略）中，每个 Variant 默认勾选/显示「**复用线上管线**」，仅在用户切换「更换实验管线」时展开管线与版本下拉框（并支持 `pipeline.tunables` 编辑）。
     - 规则策略选择器支持选择「`Main` 指定版本」或「`Main active` + `Overlay` 小规则集版本」（后端 `POST /experiments` 准入校验同步允许 `published_experiment`/`active` 状态的 `Main` 版本或 `Overlay` 版本，拒绝 `draft`/`absorbed`/`archived`）。
     - `/experiments/new` 路由保持 `feb6177` 的重定向机制（`redirect → /experiments/list?create=1&...`），确保透传并预填 `overlay_ruleset_version`、`main_ruleset_version`、`pipeline_profile`、`pipeline_version` 等全部参数。
  3. **Query 诊断工作台（严格基于 `feb6177` 重构的 `apps/web/src/pages/OverviewWorkbenchPage.vue` 与 `apps/api/src/workbench.ts`）**：
     - 在 `feb6177` 已实现的 `baseline` / `candidate` 双版本选择器与 API 契约上**向后兼容扩展**可选字段 `overlay_ruleset_version`（支持两侧各自独立组合 `pipeline + main 版本 + 可选 overlay`）。
     - `SerpDiffPanel` 左右列头清晰显示组合标签（如 `版本 A · default + Main v2` vs `版本 B · default + Main v2 + Overlay 手机壳调优`）。
- **❌ 禁止反例**：
  - ❌ 禁止重新把新建实验做回独立空白路由页弹窗（必须改在 `ExperimentCreateDialog.vue`）。
  - ❌ 禁止破坏 `feb6177` 中 `workbench.ts` 已支持的 `baseline` / `candidate` 双侧入参兼容性（包括 `bare: true` 裸引擎对照）。
  - ❌ 禁止在沙箱里选管线时仍隐式覆盖用户已选的规则策略。
- **验收标准**：沙箱、实验弹窗、诊断工作台三处均能自由组合「任意管线 × `Main` / `Main + Overlay`」，且 `experiments-flow.test.ts`、`workbench.test.ts`、`workbench-ux.test.ts` 等既有回归测试扩展通过。

---

### RP-06：全局黑名单 UI 去除“黑名单版本”管理心智

- **核心目标**：消除“为什么界面上有黑名单版本号却找不到升级/发版入口”的认知困惑，保留底层同步能力。
- **改造要求**：
  1. **后端与网关协议保持不变**：`blocklist_version`（`gb-org<N>-p<M>`）继续在 `packages/rules/src/rulesets.ts` 内部自动递增，用于 Gateway `GET /v1/rules/delivery/blocklist/active` 的 `ETag`/`304` 缓存刷新与搜索响应审计元信息。
  2. **黑名单管理页（`apps/web/src/pages/rules/RulesBlocklistPage.vue`）**：
     - 移除首屏第一个「黑名单版本」`MetricTile`（L344–L349）；
     - 调整为简洁可读的 KPI 卡片：**「生效条目总数（含组织合规 / 项目业务拆解）」**、**「最近更新时间」**（可附“新增/移除即时生效”轻量提示及审计日志跳转链接）；
     - 若排障确实需要查看 ETag 同步指纹，仅允许收进页面底部默认折叠的调试详情或 tooltip 中。
  3. **跨页面联动清理**：
     - 新版「策略生效总览」护栏条：仅显示黑名单生效条目数与即时生效状态，不展示 `gb-*` 版本串。
     - `OverviewWorkbenchPage.vue`（基于 `feb6177` L482–L509）：页面上方已有「未命中黑名单 / 已拦截」状态徽标，从紧凑摘要条中移除显眼展示的 `workbench-blocklist-version` 项（仅保留在 Tooltip 或折叠调试信息内，兼容相关单测更新）。
- **❌ 禁止反例**：
  - ❌ 禁止在前端把 `blocklist_version` 当成“待发版/可切换版本”暴露在首屏 KPI 或筛选栏中。
  - ❌ 禁止为了给黑名单加版本感而强行增加冗余的“黑名单发布审批”流程（紧急合规拦截必须即时生效）。
  - ❌ 禁止删掉后端或 Gateway 的 `blocklist_version` / `ETag` 机制导致网关缓存失效。
- **验收标准**：黑名单页、策略总览页、诊断工作台首屏均无误导性 `gb-*` 版本 KPI；Gateway 增删黑名单后 `ETag` 自动变更并即时生效的后端测试保持通过。

---

## 三、与 Round 2（`main` 提交 `feb6177`）及 Round 1 冲突审计

经逐文件核对 `main` 分支提交 **`feb6177`**（40 files changed, +1817 / -726）及 Round 1 `ux-walkthrough-rules` 规格，结论如下：**无根本架构冲突；Round 2 已先行合入 `main`，实施本需求时须直接基于 `feb6177` 开发，并对齐以下 2 处交叉点**：

| 需求项 | 涉及文件 / 状态（`feb6177`） | 冲突评估 | 协调与对齐方案 |
| :--- | :--- | :--- | :--- |
| `R2-01` | `shell.css` + 3 个 Cases 页（`PageHeader` 防挤压、移出 `TimeRangeFilter`） | **无冲突** | 沿用规则：新总览页/规则集页 `#actions` 仅放纯操作按钮。 |
| `R2-02` | `OverviewPage` / Cases 全家桶 / `ExperimentsDetailPage`（时间窗去重） | **无冲突** | 沿用「最近公共容器原则」与同屏去重红线。 |
| `R2-03` | `apps/api/src/workbench.ts`、`apps/web/src/api/ux/workbench.ts`、`apps/web/src/pages/OverviewWorkbenchPage.vue` | **⚠️ 直接交叉（2 处需对齐）** | 1. **双版本契约高度同向**：`feb6177` 已实现 `baseline`/`candidate` 双侧 `{ bare?, pipeline_profile_id?, pipeline_version?, ruleset_id?, ruleset_version? }`，本需求在此契约上向后兼容追加可选 `overlay_ruleset_version`；<br/>2. **黑名单摘要项收敛**：`feb6177` 的 `OverviewWorkbenchPage.vue` L506–L509 仍保留 `workbench-blocklist-version`，`RP-06` 实施时将其从显眼摘要条移除（仅留命中状态徽标与 tooltip/debug）。 |
| `R2-04` | `GradingWorkbenchCard.vue`（`⌘/Ctrl + Enter` 提交） | **无冲突** | 不涉及规则与管线域。 |
| `R2-05` | `apps/web/src/navigation.ts`、`router.ts`、`components/experiments/ExperimentCreateDialog.vue`、`ExperimentsCenterTabs.vue`、`ExperimentsListPage.vue` | **⚠️ 直接交叉（2 处需对齐）** | 1. **目标组件已迁址**：新建实验弹窗不再是 `ExperimentsNewPage.vue`，`RP-05` 必须在 **`ExperimentCreateDialog.vue`** 上改造，严禁回退成空白路由弹窗；<br/>2. **参数透传扩展**：`router.ts`（L252–L259）的 `/experiments/new → /experiments/list?create=1` 已透传全部 Query，只需在 `ExperimentCreateDialog.vue` 消费新增的 `overlay_ruleset_version` / `main_ruleset_version` 预填即可。 |
| `R2-06` | `CasesItemsPage.vue`、`CasesClustersPage.vue`（固定首末列） | **无冲突** | 不涉及规则与管线域。 |
| Round 1 `UX-RU-01/02` | 四大业务意图分组、三段式编辑器、实时预览、店铺与层级类目 Scope | **无冲突** | 在 `Main` 与 `Overlay` 两种规则集的编辑器中完整保留。 |

> **实施基线建议**：直接从 `main`（`feb6177` 或其后最新提交）拉取新特性分支立项实施，并在同步修订 `apps/web/src/navigation.ts` L407（`cases` 的 `loop.guidance.nextTo`）时兼容 `/rules/overview` 与旧链接 `/rules/pipeline`。

---

## 四、已确认产品决策（Confirmed Decisions）

以下 3 项产品决策已由产品负责人拍板定稿，实施 Agent 直接按此执行，无需再次确认：

1. **小规则集（Overlay）采用完整 Patch 模式**
   - 完整支持 `add`（新增规则）+ `override`（覆盖修改 `Main` 指定规则）+ `disable`（实验期临时屏蔽 `Main` 指定规则）。
2. **主规则集（Main）与小规则集（Overlay）双入口并存**
   - 小改动与紧急微调允许直接在 `Main` 上修改草稿并走标准门禁/审批发版；多人并行优化、新策略实验与专题调优走 `Overlay → 实验 → 吸收合入 Main`。
3. **支持短期活动包（`is_ephemeral`）生命周期**
   - 创建 `Overlay` 时支持勾选“短期活动包”（`is_ephemeral = true`，可选到期时间 `expires_at`）；到期或实验结束后默认引导直接「归档停用（`archived`）」，不默认勾选“吸收合入主规则集”，避免短期运营活动污染长期基线。

---

## 五、交付与验收自检清单（实施 Agent 完成后逐项确认）

- [ ] **OpenSpec 与基线**：基于 `main`（≥ `feb6177`）创建并完成对应 OpenSpec 变更（`openspec validate --specs` 通过）。
- [ ] **双数据库方言一致性**：`packages/rules` 的 5 处 Schema/迁移文件（去除 `rule_pipeline_ruleset_bindings`、增加 `rule_sets.kind`/生命周期字段、`rule_items` 补丁/溯源字段、`rule_merge_batches`）全部同步且 `pnpm build:pg` 通过。
- [ ] **RP-01（彻底解耦）**：管线定义与详情页零规则集绑定；内置 4 类业务模板可克隆；`runtime.ts` / `sandbox-context.ts` / `autopilot/pipeline.ts` / `eval-comparison-replay.ts` 均已去除绑定依赖与反向查表。
- [ ] **RP-02（Main + Overlay）**：每项目唯一 `main` 规则集；并行 `overlay` 支持实验叠加且保留完整 `source_ruleset_version` 溯源与跨包冲突提示；`absorbed`/`archived` 严格只读。
- [ ] **RP-03（吸收与动刀）**：推全/手动吸收合入前展示全量冲突检测与结构化 Diff；审批后生成 `Main v(N+1)` 并写入 `rule_merge_batches`；支持对历史批次做「整批回退」和「勾选抽离/编辑」生成新 `Main` 版本而不篡改历史快照。
- [ ] **RP-04（导航与总览）**：`SIDEBAR_NAV.rules` 按「策略生效总览 → 规则集管理 → 沙箱测试 → 发布与审批 → 全局黑名单 → 搜索管线」重排；旧路由 `/rules/pipeline` 兼容跳转；总览清晰表达默认管线+Main版本、实验规则策略、管线复用/差异标识。
- [ ] **RP-05（Round 2 对齐）**：基于 `ExperimentCreateDialog.vue` 与 `OverviewWorkbenchPage.vue`（`feb6177`）适配 `Main + Overlay` 自由组合，不破坏 `baseline`/`candidate`/`bare` 既有契约与 `/experiments/new` 重定向。
- [ ] **RP-06（黑名单去版本化）**：黑名单页、策略总览页、诊断工作台首屏无误导性 `gb-*` 版本 KPI；后端/Gateway `blocklist_version` + `ETag` 机制正常保留。
- [ ] **文案与测试**：所有新增/修改文案同步维护 `zh-CN` 与 `en-US` 且占位符一致；全量 `pnpm test`、`pnpm typecheck`、`pnpm build:pg` 通过。
