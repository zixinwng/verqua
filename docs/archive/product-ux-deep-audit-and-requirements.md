# Verqua 全链路产品体验深度审计与演进需求文档（Product & UX Deep Audit）

> **审计范围**：基于 `feat/ux-improvements-integration` 分支（最新提交 `869029f`），逐页深度走查 `Overview`、`Autopilot`、`Eval`、`Cases`、`Rules & Pipeline`、`Experiments` 六大核心模块的全部前端页面与交互链路。
> **文档目标**：从真实搜索业务用户（搜索产品经理 / 搜索运营 / 算法工程师 / 评测标注员）的端到端使用路径出发，系统梳理现状断点、定义理想的人机协同体验，并输出可直接交由 Antigravity / OpenCode 按 OpenSpec 流程落地的结构化需求规格。

---

## 一、全局心智模型与人机分工矩阵（Human vs. AI）

### 1.1 理想端到端用户旅程（End-to-End Loop）

用户在 Verqua 中的核心工作不是“在各个后台菜单里配数据”，而是完成一个**持续提升搜索质量与业务转化的数据闭环**：

```text
[1. 线上健康感知] Overview 发现异常波动（零结果率↑ / CTR↓ / 某类词体验恶化）
        ↓
[2. 离线量化评测] Eval 抽样评估（Telemetry 自动抽样 + LLM 预标 + 人工仲裁），量化 NDCG 与问题分布
        ↓
[3. 问题聚合归因] Cases 将线上异常 + 离线低分 + 用户反馈聚合为问题簇（Cluster），AI 初判根因，人工复核定性
        ↓
[4. 双轨分流处置]
   ├─ 轨道 A（策略规则/管线可解：同义词/改写/加权/置顶/拦截）
   │    → Autopilot / RulePilot 生成候选规则 → 批量 Cluster SERP 回放 → 离线门禁（Gate）验收
   ├─ 轨道 B（算法模型/召回可解：排序模型/向量召回/特征权重）
   │    → 生成结构化「算法优化任务单」+ 导出训练/评测样本集 → 人工调模上线 → 绑定回归验证
   └─ 轨道 C（数据/索引/前端工程可解：类目错挂/缺属性/前端筛选 Bug）
        → 生成「数据/工程排查单」（附异常商品与快照）→ 责任人修复 → 回归验证
        ↓
[5. 线上流量实验] Experiments 创建灰度实验（自动避让桶位冲突 + 多维护栏）→ 5%→20%→50% 扩量 → 统计学显著性判定
        ↓
[6. 结论闭环复盘] 胜出方案一键全量发布 → 自动回写关联 Badcase 簇为「待验证/已闭环」→ 回流 Overview 趋势监控
```

### 1.2 核心人机分工矩阵（什么该 AI 做，什么必须人做）

当前系统最大的结构性问题之一，是**人机边界模糊**：要么过度依赖人工手填（如手动选 Query Set、手动填 JSON、手动填 Cluster ID），要么把 AI 结果直接当终态（如 AI 归因无法被人工修正、Autopilot 只能盲目生成规则）。理想分工如下：

| 阶段 | AI 应该做什么（自动化与提效） | 人类应该做什么（判断、拍板与兜底） | 关键人机交接点（HITL Checkpoint） |
| :--- | :--- | :--- | :--- |
| **1. 巡检与发现** | 7×24 监控线上 Telemetry 指标与评测趋势，自动聚类异常 Query、估算影响 PV，生成每日简报与优先级排序 | 浏览首页指挥台，决定本周优先投入精力的 Top 3 业务问题 | 首页「待决策/高优异常队列」 |
| **2. 离线评测** | 按流量分层自动抽样 Query；LLM 批量预标注打分并输出理由与症状标签；自动识别低置信度与分歧样本 | 制定业务打分口径与标准题库（Calibration）；仅对 AI 置信度低或双评冲突的样本进行**人工仲裁** | `EvalTasks` / `EvalArbitration` 仅推需人工介入样本 |
| **3. 聚合与归因** | 将分散的线上零结果/低CTR/离线低分自动语义聚类；给出初步根因分类、置信度、证据快照与处置轨道建议 | **审核并修正**合并/拆分建议；**确认或覆盖（Override）AI 的根因分类**；判断是“打规则补丁”还是“改排序模型” | `CasesClusterDetail` 归因确认卡片（支持人工修改根因与处置轨道） |
| **4. 方案制定** | **规则轨**：自动生成候选规则并在 Cluster 全量 Query 上跑批量 SERP 对比与冲突检测；<br>**模型/工程轨**：自动打包错误样本集、特征差异分析与工单摘要 | **规则轨**：审阅可视化 SERP Before/After，勾选采纳规则；<br>**模型/工程轨**：评估算法排期、分配负责人、在线下训练模型或修数据 | `Autopilot` / `Sandbox` 批量对比视图；`Cases` 算法/工程任务单 |
| **5. 线上实验** | 自动计算最小样本量（MDE/Power）、推荐分流比例与空余桶位；持续监控 SRM 与多维护栏；生成统计学解读与结论建议 | 审批高风险策略上线；控制灰度扩量节奏（5%→20%→50%）；出现异常时一键暂停/回滚；**最终拍板全量发布或回滚** | `ExperimentsDetail` 扩量控制条 + 结论确认弹窗 |

---

## 二、模块一：全局概览（Overview）深度审计与需求

### 2.1 现状问题诊断（基于 `OverviewPage.vue`、`nextAction.ts`）

1. **缺失「线上搜索健康度」视角**：
   - 首屏 4 个 KPI 卡片（`openCases`、`activeRulesets`、`runningExperiments`、`latestNdcg`）全部是内部流程计数或离线指标。尽管 `packages/telemetry` 已接通真实流量数据，但用户在首页完全看不到**线上搜索的核心健康指标**（总 PV、CTR、CVR、零结果率、P95 延迟及 7 日环比变化）。
2. **右侧栏严重浪费空间且与顶部导航重复**：
   - `.overview__side`（占近 40% 视口宽度）目前只放了「已启用模块（01–04）」和「快捷入口（Eval / Cases / Rules / Experiments）」，与顶部主导航栏完全重复，属于典型的信息平铺、缺乏视觉层次。
3. **下一步推荐逻辑（`recommendNextAction`）存在多处缺陷**：
   - 文案在 `apps/web/src/utils/nextAction.ts` 中硬编码为中文，未接入 `vue-i18n`；
   - 未纳入 `pendingReleaseChanges`（待审批发布单）和「实验护栏告警（Experiment Alerts）」，导致高优线上风险被低优先级建议掩盖；
   - 路由跳转不一致：`suggestions` 跳 `/rules/sandbox`，而 `inbox-suggestions` 跳 `/overview/autopilot`。
4. **缺少端到端闭环进度与近期变更脉络**：
   - 用户进入首页后，无法一眼看出「过去 7 天发现了多少问题 → 归因了多少 → 正在实验多少 → 已验证修复了多少 PV」。

### 2.2 理想首页信息架构（视觉层次设计）

遵循**“核心健康指标 → 紧急待办/AI 推荐主卡 → 闭环漏斗与进行中实验 → 近期动态”**的非对称主次布局（拒绝均匀四宫格平铺）：

- **第一层（顶部主视觉带 — 搜索健康总览 Strip）**：
  - 展示近 7 天核心线上搜索指标（PV、CTR、CVR、零结果率、P95 延迟）+ 最新离线评测 NDCG，均附**环比箭头与红绿状态色**；若尚未接入 Telemetry，则展示清晰的「接入埋点引导条」而非空白 `—`。
- **第二层（主次双栏 65% / 35%）**：
  - **左主栏（65% — 指挥与行动区）**：
    1. **焦点行动卡（Hero Next Action Card）**：按严格优先级动态高亮当前最该做的一件事（P0：线上实验护栏告警 → P1：待审批发布单 → P2：Autopilot 待采纳方案 → P3：高 PV 未归因 Badcase 簇 → P4：待完成评测仲裁 → P5：发起例行评测）。
    2. **搜索治理闭环漏斗（Loop Funnel Bar）**：可视化横向阶段流：`待治理 Badcase 簇 → 已归因待处置（规则轨 / 模型轨）→ 门禁/审批中 → 线上实验中 → 近 7 日已闭环（挽回 PV）`，每个节点可点击下钻对应筛选视图。
    3. **进行中的线上实验速览（Active Experiments Strip）**：仅展示正在 `running` 的实验卡片（实验名、流量占比、核心指标 Lift、护栏状态灯），无需跳去实验页即可掌握线上动态。
  - **右辅栏（35% — 待我处理收件箱 Action Inbox）**：
    - 彻底移除重复的「模块列表」和「快捷链接」，改为**按角色聚合的「待我审批/决策清单」**（合并待审批 Release、Autopilot 待采纳建议、高危实验告警、待人工仲裁评测数），支持直接点击处理。

### 2.3 具体改造需求（REQ-OV）

- **REQ-OV-01**：在 `OverviewPage.vue` 首屏接入 Telemetry 聚合接口，展示近 7 日线上 PV、CTR、CVR、零结果率、P95 延迟及环比变化，与离线最新 NDCG 同屏对比。
- **REQ-OV-02**：重构 `OverviewPage.vue` 布局，移除右侧重复的「Enabled Modules」和「Quick Links」卡片；替换为「治理闭环漏斗 + 运行中实验速览 + 待我处理收件箱」。
- **REQ-OV-03**：重构 `apps/web/src/utils/nextAction.ts`，接入 `vue-i18n`，并将优先级扩展为「实验护栏告警 > 待审批发布 > Autopilot 待采纳 > 高 PV 未归因簇 > 评测仲裁 > 例行评测」，统一所有建议路由指向。

---

## 三、模块二：AI 自动驾驶舱（Autopilot）深度审计与需求

### 3.1 现状问题诊断（基于 `AutopilotPage.vue`）

1. **本质仍是「手动触发的任务日志表」，而非 AI 驾驶舱**：
   - 用户必须手动点击「Start Run」，手动选择 `ruleset_id` 和单个 `cluster_id` 或 `query`，AI 不会主动巡检、也不会主动提出端到端优化提案。
2. **人工审阅方案时缺乏「可视化 SERP 对比」**：
   - 当前在审阅 `awaiting_adoption` 的运行记录或 AI 建议时，`preview_snapshot` 仅展示扁平的键值摘要（如 `beforeItems: 10 items`），**没有直观的 Before vs. After 搜索结果排序对比**，用户根本不敢点「采纳」。
3. **只覆盖了半条链路（止步于 `version_created` / `waiting_gate`）**：
   - 用户采纳规则并生成版本、甚至门禁通过后，驾驶舱内**没有一键「提交审批」或「发起线上 A/B 实验」的流转按钮**，用户被迫手动切去 `Rules → Releases` 和 `Experiments → New`。
4. **“唯规则论”盲区**：
   - Autopilot 默认所有问题都通过“往某个 Ruleset 里加规则”解决，对排序模型、召回、数据问题完全无感知，既不会拒绝不适合用规则修的问题，也不会给出替代行动建议。
5. **待决策项与历史记录混杂**：
   - 需要人工拍板的活跃 Run 与已完成/已失败的历史 Run 混在同一张以 `run_id` 开头的平铺表格里，视觉重心不突出。

### 3.2 理想 AI 自动驾驶舱体验设计

将 `Autopilot` 定位为**「L2/L3 级搜索优化副驾驶（Human-on-the-Loop Cockpit）」**，按三大区域重构：

1. **顶部模式与巡检状态栏（Autopilot Mode & Patrol Bar）**：
   - 展示自动驾驶运行模式（`仅建议 Suggest` / `自动生成+跑门禁 Semi-Auto` / `低风险自动推灰度 Guarded Auto`）与最近一次巡检时间；提供「立即全局巡检（Scan All Active Clusters）」按钮，不再强制用户先选单个规则集。
2. **主视觉焦点区：「待你拍板（Needs Your Decision）」卡片流**：
   - 仅置顶展示需要人类介入的提案卡片，每张卡片是一个**完整的决策包（Decision Package）**，包含：
     - **问题背景**：来源 Badcase 簇名、影响 PV、AI 根因诊断与置信度；
     - **AI 分诊结论**：明确标注「适合规则修复（规则轨）」或「不建议用规则强行兜底，建议转算法模型优化（模型轨）」；
     - **可视化方案预览（核心）**：对于规则轨，直接在卡片/抽屉内展示**变更规则摘要 + 典型 Query 的 Before/After SERP 排名变化（↑上升 / ↓下降 / +新增 / ✕拦截）+ 冲突检测结果**；
     - **一键推进按钮（State-Driven CTA）**：
       - `awaiting_adoption` → 「采纳并自动跑离线门禁」 / 「微调规则」 / 「驳回并说明原因」；
       - `gate_passed` → 「一键提交审批 / 发起线上 A/B 实验」；
       - `model_track_recommended` → 「生成算法优化任务单并同步至 Cases」。
3. **底部折叠区：「全链路流水线追踪与历史记录（Pipeline Runs）」**：
   - 用可视化步骤条（`诊断 → 生成规则 → 沙箱回放 → 离线门禁 → 审批 → 线上实验`）替代原始状态码，将 `run_id` 与原始调试 JSON 折叠至二级详情。

### 3.3 具体改造需求（REQ-AP）

- **REQ-AP-01**：重构 `AutopilotPage.vue` 布局，拆分为「巡检控制栏 + 待人工决策卡片流（主视觉区）+ 历史流水线记录（折叠/下沉区）」，移除以 `run_id` 为首列的纯日志表展示方式。
- **REQ-AP-02**：在 Autopilot 决策详情中嵌入**可视化 SERP Before/After 对比组件**（复用/升级 `RulesSandbox` 的对比能力，支持切换查看簇内 Top 5 代表 Query 的排序变化与命中规则高亮），取代 `beforeItems: 10 items` 键值摘要。
- **REQ-AP-03**：补全 Autopilot 后半段状态流转操作：门禁通过后提供一键「提交审批」及「带参创建 A/B 实验（自动带入 `ruleset_version`、`cluster_id`、`query_set`）」。
- **REQ-AP-04**：为 Autopilot 增加**根因分诊守门逻辑**：当关联 Cluster 的根因属于 `ranking` / `recall` / `data` / `frontend` 时，明确提示“规则仅可作临时止血，建议走模型/工程优化轨”，并提供「生成算法/工程优化建议单」或「仅生成临时兜底规则」双选项。

---

## 四、模块三：离线评测体系（Eval）深度审计与需求

### 4.1 现状逐页诊断（覆盖全部 7 个子页面）

1. **信息架构过重，新手无从下手**：
   - 左侧导航一次性展开 7 个并列子菜单（`Rounds`、`Tasks`、`Arbitration`、`Query Sets`、`Calibration`、`Gates`、`Settings`）外加隐藏路由 `/eval/exam`。首次使用的用户无法直观理解它们之间的先后顺序（实际上应分为：**日常评测执行** vs **评测资产与校准** vs **上线门禁**）。
2. **Query Set 准备链路割裂（`EvalQuerySetsPage.vue`）**：
   - 拆分为「Query Sets」和「Project Query Library」两个 Tab，要求用户先理解「词库 → 分层抽样 → Query Set → 评测轮次」的概念链，**缺少最刚需的「从线上 Telemetry 一键导入 Top 高频词 / 零结果词 / 低 CTR 词」入口**。
3. **创建评测轮次向导存在冗余与信息不透明（`RoundCreateWizard.vue`）**：
   - Step 3（Review）与 Step 4（Submit，仅有一个 `preannotate` 开关）被人为拆成两步，多出一次无效点击；
   - 评测模式卡片（`llm_cascade`、`llm_panel`、`llm_human`、`human`）只展示英文枚举或简短标题，未向用户说明各模式的**耗时、Token 成本、人工参与比例与适用场景**；
   - **关键能力缺失**：当 `sourceMode === 'connector'` 时，用户只能选 `env: primary | staging`，**无法选择指定的 `Pipeline Profile / Version` 或 `Ruleset Version` 进行离线对比评测**！这意味着用户无法在上线前直接离线对比“线上基线 vs 新策略管线”。
4. **轮次详情页操作过载且状态流不清晰（`EvalRoundDetailPage.vue`）**：
   - 顶部 Header 同时平铺 **7 个操作按钮**（`backList`、`startRating`、`goTasks`、`goArbitration`、`resample`、`preannotate`、`complete`），缺乏状态驱动的主按钮引导，用户不知道新建后应该先点 `preannotate` 还是 `startRating`，也不知道点 `complete` 后是否会自动推送 Badcase；
   - `EvalRoundDetailPage` 内的 `qc` Tab 与侧边栏独立的 `/eval/arbitration` 页面职责高度重叠；
   - `insights` Tab 的「导出 Query Set 到实验」功能通过**在 URL Query String 里拼接原始 JSON（`/experiments/new?query_set=...`）**实现，Query 稍多就会超长截断且体验简陋。
5. **标准题库校准与打分规范断链（`EvalCalibrationPage.vue`）**：
   - 校准不通过（`kappa < threshold`）时能筛选出不一致样本（`onlyMismatch`），但**没有快捷入口引导用户去调整 LLM Judge Prompt / 评分指南（`EvalSettingsPage`）**，也没有一键将“校准通过的 Prompt 版本”锁定用于后续评测。
6. **质量门禁页缺乏前后闭环（`EvalGatesPage.vue`）**：
   - 门禁详情抽屉在 `verdict === 'pass'` 时**没有任何下一步操作**（不能一键提交发布审批，不能一键发起线上实验）；
   - 在 `verdict === 'fail'` 时列出了 `regressed_queries`（退化 Query 列表），但**不能点击某条退化 Query 查看其 SERP 对比，也不能一键把退化 Query 推送到 Cases 或 Rules Sandbox 排查**。

### 4.2 理想离线评测一步步体验流程

1. **导航分组瘦身**：侧边栏收拢为清晰的 3 组视觉层次：
   - **执行**：评测轮次（Rounds）、我的标注/仲裁任务（合并 Tasks 与 Arbitration 入口，带角标计数）
   - **门禁**：发布质量门禁（Gates）
   - **基础配置（折叠/次级）**：评测词集（Query Sets）、标准题库与校准（Calibration）、评测设置（Settings）
2. **3 步极速建评测**：
   - Step 1（选词集）：支持直接选已有 Query Set，或**一键从 Telemetry 拉取（Top 热门 / 零结果 / 低 CTR / 指定 Badcase 簇）**；
   - Step 2（选对比对象与模式）：支持选 `基线环境 vs 指定 Ruleset / Pipeline 版本`；模式选择附带**人机分工与成本说明卡片**（如“LLM 预标 + 低置信度人工复核：推荐，省 80% 人工”）；
   - Step 3（确认并启动）：合并原 Step 3 与 Step 4，默认勾选自动预标，一键启动。
3. **状态驱动的轮次详情页**：
   - 顶部增加**线性进度条（`草稿 → LLM 预标中 → 人工复核/仲裁 → 已完成`）**，Header 仅突出 **1 个当前阶段主按钮**（其余次要动作收入「更多操作」下拉菜单）；
   - 轮次完成后，在 `Insights` 页自动呈现「一键将低分 Query 聚合推送至 Cases」与「保存为标准 Query Set（通过 ID 引用，禁止 URL 传 JSON）」。

### 4.3 具体改造需求（REQ-EV）

- **REQ-EV-01**：在 `EvalQuerySetsPage.vue` 和 `RoundCreateWizard.vue` 中新增「从线上 Telemetry 一键生成评测词集」能力（支持按时间窗口筛选 Top PV / 零结果 / 低 CTR 词）。
- **REQ-EV-02**：精简 `RoundCreateWizard.vue` 为 3 步（合并 Review 与 Submit）；为评测模式补充人机占比、成本与适用场景说明；支持在创建评测时直接指定目标 `Ruleset Version` / `Pipeline Profile` 与线上基线做离线 A/B 对比。
- **REQ-EV-03**：重构 `EvalRoundDetailPage.vue` 顶部操作区为状态驱动的单主按钮 + 阶段进度条；修复「导出到实验」机制，改为保存/引用 `query_set_id` 而非在 URL 中传递原始 JSON。
- **REQ-EV-04**：在 `EvalCalibrationPage.vue` 校准失败视图中增加「前往调整评分规范与 Prompt」直达入口；在 `EvalGatesPage.vue` 抽屉中补全门禁通过后的「提交发布审批 / 创建实验」按钮，以及门禁失败时的「查看退化 Query SERP Diff / 推送至 Cases」操作。

---

## 五、模块四：Badcase 治理与归因（Cases）深度审计与需求

> **本模块重点回应核心业务诉求**：分散的 Badcase 怎么集合？怎么归因？人与 AI 各自做什么？**归纳出的问题如何不只是往规则集里硬塞，而是根据根因告诉用户该调规则、调排序模型还是推给工程团队？**

### 5.1 现状逐页诊断（覆盖 `CasesOverview`、`CasesItems`、`CasesClusters`、`CasesClusterDetail`、`CaseDetailDialog`）

1. **分散 Badcase 的汇集入口不完整（`CasesOverviewPage.vue`、`CasesItemsPage.vue`）**：
   - 目前只能手动录入、单条 Smart Add、文件导入，或从评测轮次手动推送。**缺少「从线上 Telemetry 自动发现/定时拉取异常 Badcase」的一键扫描与自动汇集机制**（例如自动捕获近 7 天零结果率 > 30%、CTR 低于大盘 50% 或高改写率的高 PV Query）。
   - `CasesItemsPage.vue` 缺少批量勾选操作（无法批量指派簇、批量忽略/关闭、批量转评测）。
2. **筛选与分页存在前端逻辑 Bug（`CasesItemsPage.vue` & `CasesClustersPage.vue`）**：
   - 两页的分页总数均为前端伪估算（`(page - 1) * pageSize + count + (count === pageSize ? pageSize : 0)`）；
   - 更严重的是：`search`、`signal_type`、`severity`、`rootCause` 筛选**仅在前端对当前页的 10 条数据做过滤**，而非传给后端 API 查询，导致用户筛选结果严重漏数！
3. **聚合队列缺乏工作流引导（`CasesClustersPage.vue`）**：
   - 5 个队列 Tab（`all`、`merge_suggestion`、`pending_attribution`、`handoff_sent`、`to_verify`）概念很好，但**全部没有未处理数量角标**；
   - `merge_suggestion` 队列仅展示平铺表格，**没有直观的「AI 建议将簇 A 与簇 B 合并（相似度/合并理由）+ 一键确认合并 / 忽略」成对卡片**。
4. **【核心断层】归因环节缺乏人类修正权（`CasesClusterDetailPage.vue`）**：
   - AI 执行 `attributeCluster` 后输出 `root_cause_category`（7 类：`tokenization`、`synonym`、`recall`、`ranking`、`data`、`frontend`、`other`）、`root_cause_summary` 与单条 `recommendation`。
   - **人类完全无法编辑、覆盖或确认 AI 的归因结果！** 如果 AI 把一个「排序模型特征缺失（`ranking`）」误判为「同义词问题（`synonym`）」，用户没有任何界面入口可以手动修正根因分类或补充人工诊断结论。
5. **【最关键的结构性盲区】处置流转“一刀切”，非规则类问题无处可去（`CasesClusterDetailPage.vue`）**：
   - 无论 `root_cause_category` 是 `synonym` 还是 `ranking` / `recall` / `data` / `frontend`，页面顶部主按钮永远只有一个 `handoff()`，卡片下方永远硬编码两个规则链接（`/rules/sandbox` 和 `/overview/autopilot`）。
   - **当问题根本不是加一条规则能解决的时候**（例如：排序模型过度偏重销量导致相关性差、向量召回未覆盖长尾语义、商品类目数据大面积错挂、前端筛选参数传错），系统没有告诉用户「你现在不应该写规则，而应该去调排序模型 / 补索引数据 / 提工程单」，也没有提供对应的产出物与跟踪闭环！
6. **缺少「修复效果验证」闭环视图**：
   - 虽然状态流有 `verified` 和 `closed`，也有 `to_verify` 队列，但 `CasesClusterDetailPage.vue` 内没有任何「关联策略/实验上线前后的指标对比（该簇 Affected PV 变化、零结果率/CTR 变化、代表词最新 SERP 抽检）」，用户只能盲目手动把状态改成 `verified`。

### 5.2 理想 Badcase 聚合、归因与「双轨处置」设计

#### （1）聚合层：多源自动汇集 + 人机协同聚类
- **多源自动汇集**：支持 4 大来源自动入池——① Telemetry 线上异常自动巡检（零结果/低CTR/高改写）、② Eval 离线低分自动沉淀、③ 线上实验退化词回流、④ 人工/客诉导入。
- **AI 聚类 + 人工微调**：AI 定期执行语义+症状聚类并产出「合并建议对（Cluster A + Cluster B + 合并理由）」；人类在 `待合并建议` 队列中一键「同意合并」或「保持独立」，在簇详情中可勾选离群词「拆分」或「移出」。

#### （2）归因层：AI 证据链诊断 + 人工确认/覆盖（Human-in-the-Loop）
- AI 归因时不仅给结论，还必须展示**诊断依据**（如：改写/分词日志、召回候选数、排序打分分布、命中规则记录、商品属性完整性）。
- 归因卡片提供**人类操作栏**：
  - 「✅ 确认归因」（锁定归因并推进状态至 `attributed`）
  - 「✏️ 修正根因」（允许人工改选 `root_cause_category`、编辑诊断说明与责任人，并将人工修正记录沉淀为后续 AI 归因的 Few-shot 反馈）

#### （3）处置层：按根因智能分流为「三大处置轨道（Action Routing）」

系统根据确认后的 `root_cause_category`，**动态切换主推荐行动方案与交接物**，彻底告别“什么问题都往规则集里塞”：

| 根因分类 | 判定处置轨道 | 系统应告诉用户做什么 | 平台提供的直接行动与交接物 |
| :--- | :--- | :--- | :--- |
| **`synonym`（同义词）<br>`tokenization`（分词/改写）<br>局部运营干预** | **轨道 A：策略规则与管线轨**（平台内全闭环） | 「可通过规则/管线配置快速解决，预计影响 X PV」 | ① 一键推送至 **Autopilot** 自动生成候选规则并跑门禁；<br>② 或进入 **Rule Sandbox** 进行簇内全量 Query 批量回放预览。 |
| **`ranking`（排序模型）<br>`recall`（召回算法）** | **轨道 B：算法模型优化轨**（人机协同 + 外部研发联动） | 「属于底层排序/召回模型能力问题，**不建议仅用规则硬兜底**（可选择加临时止血规则，但主方案应优化模型）」 | ① **一键生成「算法优化任务单（Model Optimization Brief）」**：自动汇总问题模式、代表 Query、错误排序样本（正负样本对）、特征/分数异常证据、预期收益 PV；<br>② **一键导出训练/离线评测样本集**（JSONL/CSV 或直接保存为 Verqua `QuerySet`）；<br>③ 指派算法负责人 / 推送外部工单（Webhook/Jira/Linear）；<br>④ 预绑定**「模型上线回归验证」**：算法发版后一键拉起离线 Eval 对比或线上 A/B 实验验证。 |
| **`data`（数据/索引缺失）<br>`frontend`（前端/交互）<br>`other`** | **轨道 C：数据与工程修复轨** | 「属于商品索引数据或前端传参异常，需工程/数据团队排查修复」 | ① **一键生成「数据/工程排查单」**：附带异常 `item_id` 列表、SERP 快照、复现 Query 与影响 PV；<br>② 指派责任人 / 导出 Markdown 或推外部工单；<br>③ 修复完成后触发「一键重测快照」确认恢复。 |

### 5.3 具体改造需求（REQ-CA）

- **REQ-CA-01（修复筛选与分页 Bug）**：将 `CasesItemsPage.vue` 与 `CasesClustersPage.vue` 的关键词搜索、信号类型、严重度、根因筛选全部改为服务端参数过滤，并由后端返回精确 `total` 总数。
- **REQ-CA-02（多源自动汇集与批量操作）**：在 `CasesOverviewPage.vue` 和 `CasesItemsPage.vue` 增加「从 Telemetry 扫描异常 Badcase」触发入口（支持配置零结果/低 CTR 阈值）；为 `CasesItemsPage` 增加批量勾选（批量归簇、批量关闭、批量建评测）。
- **REQ-CA-03（工作流队列增强）**：为 `CasesClustersPage.vue` 的 5 个队列 Tab 增加实时计数角标；在 `merge_suggestion` 队列下提供成对的「AI 合并建议卡片（含相似度与代表词对比 + 一键合并/忽略）」。
- **REQ-CA-04（人工归因确认与覆盖）**：在 `CasesClusterDetailPage.vue` 的归因卡片中增加「确认归因」与「人工修正归因（修改根因分类、严重度、诊断摘要、责任人）」弹窗/内联编辑能力，并记入事件时间线。
- **REQ-CA-05（多轨处置分流与非规则任务单）**：重构 `CasesClusterDetailPage.vue` 的处置区为**根因驱动的处置路由面板**：
  - `synonym` / `tokenization` 主推规则轨（Autopilot / 批量 Sandbox）；
  - `ranking` / `recall` 主推**算法模型优化单**（结构化 Brief 预览 + 一键导出训练/评测集 + 绑定外部工单/负责人 + 可选“先加临时止血规则”）；
  - `data` / `frontend` 主推**数据/工程排查单**（异常商品与快照打包 + 复测入口）。
- **REQ-CA-06（修复效果验证面板）**：在 `CasesClusterDetailPage.vue` 中为处于 `fixing` / `to_verify` / `verified` 状态的簇展示「修复前后对比卡」（关联规则版本/实验 ID、该簇近 7 日 Affected PV 趋势、代表 Query 最新在线 SERP 抽检结果），支持一键确认闭环。

---

## 六、模块五：策略管线与规则集（Rules & Pipeline）深度审计与需求

### 6.1 现状逐页诊断（覆盖全部 7 个子页面）

1. **策略发布链路过长（跨 5 页往返跳转）**：
   - 从采纳 AI 规则到发起线上实验，用户需依次经过：`Sandbox (AI)` → `Sandbox (Replay)` → `RulesetDetail (创建草稿)` → `Releases (发起门禁 → 审批)` → `ExperimentsNew`。缺乏贯穿始终的「策略发布向导/状态条」。
2. **沙箱仅支持单条 Query 回放，无法验证问题簇（`RulesSandboxPage.vue`）**：
   - 一次只能输入一条 `liveQuery` 进行预览。当规则是针对一个包含 15 个代表 Query 的 Badcase Cluster 生成时，用户无法一键批量回放整个簇的 Query，难以评估**修复覆盖率**与**副作用（误伤）**；
   - `DiffPanel` 仅渲染纯文本行（`#1 标题\n#2 标题`），缺乏结构化的 SERP 卡片对比（排名变化徽标 `↑3 / ↓2 / NEW / BLOCKED`、分数变化、命中规则溯源）。
3. **规则编辑表单残留开发者原始输入（`RulesRulesetDetailPage.vue`）**：
   - 生效条件（`conditionsText`）要求手写 JSON（`{"device":["mobile"]}`）；
   - 生效/过期时间（`startsAt` / `expiresAt`）要求手写 ISO-8601 字符串（`2026-12-01T00:00:00Z`）；
   - `sourceClusterId` 为纯文本框而非可搜索的 Cluster 下拉框；`pin` 规则要求手写 `item_id:position` 多行文本。
4. **自审互锁导致小团队/测试场景卡死（`RulesReleasesPage.vue`）**：
   - `isSelfRequested(row)` 强制禁用提交者本人的审批按钮。在单人开发、小团队或低风险策略（如离线门禁已通过且影响 PV < 1%）场景下，流程会完全卡死在 `pending_approval`。
5. **审批入口重复**：
   - `RulesReleasesPage.vue` 与 `AdminApprovalsPage.vue` 均提供发布单审批，缺少清晰的定位区分（建议将 `AdminApprovalsPage` 定位为组织级统一审批中心，或在 `RulesReleasesPage` 中明确复用同一审批组件）。

### 6.2 理想策略验证与发布体验

- **Sandbox 升级为「单词精调 + 簇级批量回放」双模式**：
  - 从 Badcase Cluster 跳转进 Sandbox 时，自动载入该簇 Top 10 代表 Query；一键点击「批量回放」，输出汇总条（`改进 X 条 / 无变化 Y 条 / 疑似退化 Z 条 / 冲突 N 条`），点击任意 Query 展开可视化 SERP 对比卡片。
- **规则编辑全面表单化**：
  - 条件构建器（键值对选择器）、日期时间选择器（`ElDatePicker`）、Pin 拖拽/键值对行编辑器、Cluster 搜索选择器。
- **可配置的发布审批策略**：
  - 在项目设置中支持配置审批模式：`双人复核（生产默认）` / `门禁通过自动准入（低风险）` / `允许自审（单人/测试项目）`。

### 6.3 具体改造需求（REQ-RU）

- **REQ-RU-01（Sandbox 簇级批量回放与可视化 SERP Diff）**：在 `RulesSandboxPage.vue` 中增加「批量回放（Cluster / Query Set）」模式，统计改进/无变化/退化/冲突分布；升级 `DiffPanel` 为结构化 SERP 对比视图（展示排名变化 `↑/↓`、新增/拦截标签、命中规则溯源）。
- **REQ-RU-02（Sandbox → 发布 → 门禁一键衔接）**：在 `RulesSandboxPage.vue` 采纳 AI 规则并回放满意后，提供直达按钮「保存并生成发布草稿 + 触发离线门禁」，减少跨页跳转。
- **REQ-RU-03（规则表单去 JSON 化）**：重构 `RulesRulesetDetailPage.vue` 的规则弹窗：将 `conditions` 改为结构化 Key-Value 条件行、`startsAt/expiresAt` 改为日期时间选择器、`pins` 改为商品 ID + 坑位结构化行、`sourceClusterId` 改为可搜索下拉框。
- **REQ-RU-04（弹性审批策略）**：支持项目级配置审批规则（允许管理员在单人/测试模式下开启自审，或在 Eval Gate 全绿且冲突为 0 时允许一键推进至实验态）。

---

## 七、模块六：线上流量实验（Experiments）深度审计与需求

> **本模块重点回应核心业务诉求**：策略方案推到线上做流量实验，现在的整个实验链路有没有问题？经过逐行代码审阅，**当前实验模块存在 6 个非常关键的生产级缺陷**，必须补齐才能支撑真实线上放量。

### 7.1 现状 6 大关键缺陷诊断（基于 `ExperimentsList`、`ExperimentsNew`、`ExperimentsDetail`、`ExperimentsGuardrails`）

1. **【严重缺陷】缺少实验运行中的控制能力：不能暂停、不能紧急止血、不能分阶段扩量（`ExperimentsDetailPage.vue`）**：
   - 当前实验详情页在运行中（`running`）只有「刷新」和「确认结论」两个动作，**没有任何「暂停实验（Pause / 紧急止血）」按钮**，也**不支持灰度阶梯扩量（如 5% → 20% → 50% → 100%）**！一旦线上实验出现异常，用户只能直接草草下结论结束实验，无法先暂停排查再恢复。
2. **【严重缺陷】实验报告缺少统计学严谨性与时间趋势（`ExperimentsDetailPage.vue`）**：
   - 变体对比表只展示了原始数值（曝光、点击、CTR、转化、CVR、MRR、改写率、P95），**完全没有相对对照组的变化幅度（Relative Lift `Δ%`）、95% 置信区间（CI）、p-value 和统计学显著性标记（显著正向 / 显著负向 / 样本不足不显著）**！
   - 讽刺的是，`ExperimentsNewPage.vue` 的 AI 实验规划器明明输出了 `alpha`、`power`、`mde_rel`，但实验跑起来后详情页完全没用上这些统计参数，也看不到「当前样本量达成进度（如 3,200 / 12,000，预计还需 3 天显著）」。
   - 缺少**按天/小时的指标趋势折线图**，用户无法区分“首日新奇效应”与“稳定收益”，也无法看出异常是从哪天开始的。
   - 细节 Bug：`overallMrr` 使用了各变体简单算术平均，而 `overallRewriteRate` 使用了曝光加权平均，汇总口径不一致。
3. **【功能 Bug + 体验断点】创建实验时的参数衔接与桶位盲区（`ExperimentsNewPage.vue`）**：
   - **真实 Bug**：从 `RulesReleasesPage` 点击「创建实验」跳转至 `/experiments/new?ruleset_version=xxx` 时，代码只把 `routeRulesetVersion` 填到了顶部的 AI Planner 输入框，**忘记预填到实验组 `variants[1].ruleset_version` 中**（而 `pipeline_profile` + `pipeline_version` 在 `onMounted` 中却做了预填）！
   - **桶位冲突盲区**：用户选择实验层（Layer）并拖动流量区间（0%–100%）时，**页面不展示该 Layer 当前已被其他运行中实验占用的桶位区间**，用户只能盲填，提交报错后才知道撞桶。
   - **原始 JSON 暴露**：`querySetText` 和每个变体的 `algorithmParams` 均为原始 JSON 文本框；且当项目仅有一个默认 Layer 时未自动预选。
4. **【闭环断裂】实验结论确认后未联动发布与 Badcase 闭环（`ExperimentsDetailPage.vue`）**：
   - 当用户确认结论为 `rollout`（全量发布）时，系统**只是记录了一条结论，既没有自动激活胜出的规则/管线版本，也没有提供「一键将胜出版本全量上线」的衔接按钮**；
   - 确认结论弹窗竟然要求用户**手动输入逗号分隔的 `cluster_ids` 和原始 JSON 格式的 `evidence`**！这些明明是实验创建时就关联好的上下文，却让用户手抄 ID；
   - 结论为 `rollback` / `investigate_relevance` 后点击「发往评测（`sendToEval`）」，再次通过 URL Query String 传递 `queries`，存在超长截断风险。
5. **【风控不足】护栏维度单一且告警页为被动只读表（`ExperimentsGuardrailsPage.vue`）**：
   - 创建实验时仅支持配置一个护栏指标（`guardrail_zero_result_max`），缺少线上最核心的 **P95 延迟上限、CTR 跌幅红线、错误率/超时率护栏**，也不支持配置「触发 Critical 护栏时自动暂停实验（Auto-Kill Switch）」；
   - `ExperimentsGuardrailsPage.vue` 是一张纯只读表，没有筛选条件、没有「确认/忽略告警」、更不能在严重告警行直接点击「一键暂停实验」。
6. **实验列表缺少核心实时信息（`ExperimentsListPage.vue`）**：
   - 列表只展示名称、状态、Layer、原始桶号（如 `0-5000` 而非 `50%`）、结论和创建时间，缺少**当前绑定策略版本、运行天数、核心指标 Lift 预览与护栏健康状态灯**。

### 7.2 理想线上流量实验全生命周期体验

1. **创建阶段（防错与自动化）**：
   - 从 Rules / Autopilot / Cases 跳转而来时，自动预选默认 Layer、自动分配空闲流量桶（并展示 **Layer 桶位占用可视化条**）、自动预填实验组 `ruleset_version` / `pipeline_version` 与关联 `cluster_id`；
   - 默认配置**标准护栏模板**（零结果率上限 + P95 延迟上限 + CTR 最大容忍跌幅 + 可选「严重越界自动熔断暂停」）。
2. **运行阶段（可观测 + 可控）**：
   - 详情页顶部提供清晰控制组：`暂停（紧急止血）`、`调整流量扩量（5% → 20% → 50%）`、`提前结束/下结论`；
   - 统计看板包含：**样本量达成进度条**、**相对对照组 Lift (`Δ%`) + 95% CI + 显著性徽标**、**核心指标日级趋势图**、**分桶（头/腰/尾词）下钻对比**。
3. **结项与闭环阶段（一键收口）**：
   - 确认 `rollout` 时，弹窗自动带出关联的 `ruleset_version` / `pipeline_version` 与 `cluster_id`，勾选「同时将胜出版本全量生效」与「将关联 Badcase 簇推进至待验证/已闭环」，实现真正的端到端闭环；
   - 确认 `rollback` / `investigate` 时，自动将表现退化的查询桶回写至 `Cases` 或创建关联的离线 `Eval` 轮次（通过后端实体 ID 关联，不再 URL 拼 JSON）。

### 7.3 具体改造需求（REQ-EX）

- **REQ-EX-01（修复预填 Bug 与 Layer 桶位可视化）**：修复 `ExperimentsNewPage.vue` 中 `routeRulesetVersion` 未预填到实验组 `variants[1].ruleset_version` 的问题；自动预选唯一/默认 Layer；在流量区间滑块上方增加 **Layer 桶位占用条** 并支持「自动分配空闲区间」；隐藏 `querySetText` 与 `algorithmParams` 的原始 JSON 到折叠高级区。
- **REQ-EX-02（运行态控制：暂停/恢复与阶梯扩量）**：在 `ExperimentsDetailPage.vue` 中补齐「暂停实验 / 恢复运行」按钮与「调整流量比例（5% / 20% / 50% / 自定义）」弹窗（附操作原因与审计日志）。
- **REQ-EX-03（统计学显著性与趋势图）**：在 `ExperimentsDetailPage.vue` 变体对比表中增加相对对照组的 **Lift (`Δ%`)、95% 置信区间、p-value 与显著性标签**；新增**样本量进度条**（对比 MDE/Power 所需最小样本量）与**核心指标日趋势折线图**；统一汇总 KPI 的曝光加权计算口径。
- **REQ-EX-04（多维护栏与自动熔断）**：扩展实验护栏配置支持零结果率、P95 延迟、CTR 跌幅与错误率，支持勾选「严重告警自动暂停实验」；升级 `ExperimentsGuardrailsPage.vue` 支持按状态/严重度筛选、标记已处理及在告警行一键暂停对应实验。
- **REQ-EX-05（结论自动联动发布与 Badcase 闭环）**：在 `ExperimentsDetailPage.vue` 结论弹窗中自动关联来源 `cluster_id` 与实验组版本（移除手填 Cluster ID 与 JSON Evidence）；当结论为 `rollout` 时提供「一键激活胜出版本并标记关联簇为待验证」联动动作；实验列表页将桶号 `0-5000` 格式化为 `50% (0-5000)` 并展示护栏状态与核心 Lift。

---

## 八、OpenSpec 分阶段实施路线图（供执行 Agent 直接拆包）

建议按业务价值与依赖顺序，拆分为 **5 个独立的 OpenSpec Change**（使用 Git worktree 并行或分批推进，严禁直接修改 `main`）：

### Phase 1（P0 — 打通核心闭环与修复阻断性断点）

1. **`change-1: cases-dual-track-and-attribution-hitl`**（Badcase 治理与双轨分流）
   - **涵盖需求**：`REQ-CA-01` ~ `REQ-CA-06`
   - **核心交付**：修复服务端筛选/分页；新增人工归因确认与覆盖；落地「规则轨 vs 算法模型轨 vs 数据/工程轨」处置路由与结构化任务单/样本导出；补充修复前后验证面板。
   - **主要涉及**：`apps/web/src/pages/cases/*`、`packages/cases/*`（归因人工覆盖 API、行动单/样本导出 API、服务端筛选参数）。

2. **`change-2: experiments-lifecycle-stats-and-closure`**（线上流量实验工业级闭环）
   - **涵盖需求**：`REQ-EX-01` ~ `REQ-EX-05`
   - **核心交付**：修复 `ruleset_version` 预填 Bug；新增 Layer 桶位占用可视化；补齐暂停/恢复/阶梯扩量；报告增加 Lift/p-value/显著性/趋势图；结论联动全量发布与 Badcase 闭环；护栏扩展与快捷止血。
   - **主要涉及**：`apps/web/src/pages/experiments/*`、`packages/experiments/*`（暂停/扩量 API、统计显著性与日趋势计算、多维护栏与自动联动）。

### Phase 2（P1 — 升级核心指挥台与人机协同驾驶舱）

3. **`change-3: overview-command-center-and-autopilot-cockpit`**（首页指挥台 + AI 驾驶舱重构）
   - **涵盖需求**：`REQ-OV-01` ~ `REQ-OV-03`、`REQ-AP-01` ~ `REQ-AP-04`
   - **核心交付**：首页接入 Telemetry 线上健康指标、移除重复右侧栏、上线闭环漏斗与待办收件箱、`nextAction.ts` 国际化与优先级重构；Autopilot 升级为「待决策卡片流 + 可视化 SERP Diff + 根因分诊守门 + 一键推门禁/实验」。
   - **主要涉及**：`apps/web/src/pages/OverviewPage.vue`、`apps/web/src/pages/AutopilotPage.vue`、`apps/web/src/utils/nextAction.ts`、`packages/autopilot/*`。

4. **`change-4: rules-batch-sandbox-and-form-ux`**（策略批量沙箱与无 JSON 表单）
   - **涵盖需求**：`REQ-RU-01` ~ `REQ-RU-04`
   - **核心交付**：Sandbox 支持 Cluster 级批量回放与可视化 SERP 对比卡片；规则编辑器全面去 JSON 化；支持项目级弹性审批策略（解决小团队自审卡死）。
   - **主要涉及**：`apps/web/src/pages/rules/*`、`packages/rules/*`。

### Phase 3（P2 — 评测流程降噪与端到端衔接）

5. **`change-5: eval-streamlined-workflow-and-gate-closure`**（评测流程简化与门禁闭环）
   - **涵盖需求**：`REQ-EV-01` ~ `REQ-EV-04`
   - **核心交付**：导航分层瘦身；支持从 Telemetry 一键生成评测词集；创建向导精简为 3 步并支持指定 Ruleset/Pipeline 版本对比；轮次详情状态驱动单主按钮；移除 URL 传 JSON 改为 `query_set_id`；校准与门禁补全后置跳转闭环。
   - **主要涉及**：`apps/web/src/pages/eval/*`、`apps/web/src/components/eval/RoundCreateWizard.vue`、`apps/web/src/navigation.ts`、`packages/eval/*`。

---

### 附：通用非功能与设计验收红线（所有 Change 必须遵守）
1. **视觉层次**：禁止信息平铺和均匀等权卡片墙；每个核心页面必须有 1 个明确的视觉主焦点（Hero Metric / Primary Decision Card / Primary CTA）。
2. **零原始开发态泄露**：业务主路径中禁止出现需要手写 JSON 的输入框、禁止把原始 UUID/Run ID 作为表格首列、禁止在 URL 参数中拼接原始 JSON。
3. **完整国际化**：所有新增文案（含 `nextAction.ts`、状态徽标、告警类型、根因分类）必须同步写入中英文 i18n 字典，零硬编码中文。
4. **端到端上下文穿透**：在 `Eval → Cases → Autopilot / Rules → Experiments → Cases` 任意跳转环节中，必须自动携带并预填 `project_id`、`cluster_id`、`query_set_id`、`ruleset_version` / `pipeline_version`，绝不让用户手抄 ID。
