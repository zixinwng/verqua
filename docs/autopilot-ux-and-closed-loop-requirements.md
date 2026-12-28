# AI 自动修复（Autopilot）体验重构、Bug 修复与闭环联动需求方案

> **状态**：待实施（Draft / Ready for OpenSpec）  
> **日期**：2026-12-27  
> **适用模块**：质量治理 → AI 自动修复（`AutopilotPage`）、问题簇详情（`CasesClusterDetailPage`）、后端 Autopilot 状态机与事件总线（`@verqua/rules`、`@verqua/cases`）  
> **参考文档**：`docs/archive/ux-walkthrough-issues-and-requirements.md`、`docs/archive/detail-pages-ia-eval-pipeline-and-ux-fixes-requirements.md`、`DESIGN.md`

---

## 1. 背景与设计原则

当前「质量治理 → AI 自动修复（Autopilot）」在底层已经具备完整的自动化分流与治理闭环能力（待处理 / 推进中 / 已完成三态管理、规则轨 / 算法模型轨 / 数据工程轨分流、沙箱预览、离线门禁、审批与 A/B 实验）。但从真实使用体验来看，非资深搜索同学（小白用户）上手门槛偏高，同时存在若干明确的交互 Bug 与跨模块断点：

1. **信息平铺、主次不分**：卡片同时堆叠业务结论、规则摘要、技术 ID、提供方、长列表对比与多步流水条，缺乏视觉层次，一眼抓不到重点。
2. **两类待处理卡片心智割裂**：`AutopilotDecisionCard`（决策包）与 `AutopilotSuggestionCard`（AI 规则建议）同框混排，后者缺少问题现场与改动原因，却把 `建议 ID`、`提供方` 等工程字段放在显眼位置。
3. **底层枚举与原始 JSON 裸露**：触发条件直接输出 `contains:Delonghi咖啡机`；同步到 Cases 问题簇时间线的算法优化单退化成一串折叠 JSON。
4. **跨模块链路断裂与状态卡死**：跳转到 Cases 时未定位到对应 Tab，非模型轨误导用户寻找不存在的「导出样本」按钮；`model_brief_created` 在后端被锁死为终态、前端却归在「推进中」，导致算法优化单永远无法变成「已完成」；所有轨道强制复用规则轨 6 步流程条。

### 核心设计原则

- **保留专业度，不做降智删减**：完整的自动化分流、离线门禁、发布审批、模型训练/实验验证与原始日志全部保留。
- **核心结论前置，专业细节按需展开（渐进披露）**：默认视图只回答「是什么问题、影响多大、怎么改、现在点什么、点完会发生什么」；完整 SERP 对比、步骤流水、技术 ID、原始 JSON 全部收进二级展开或详情弹窗。
- **语言「业务主标 + 专业保留」**：把内部状态码、匹配模式枚举转化为自然语言，专业参数留在次级说明或展开区。
- **跨模块闭环完整**：跳转落点精准、轨道步骤真实、外部推进中的算法单既能自动联动关闭也能手动标记完成。

---

## 2. 现有 Bug 与链路断点修复（P0 / P1）

### `AP-BUG-01`：规则触发条件自然语言化（修复 `contains:xxx` 裸露）

- **现状问题**：
  - `apps/web/src/components/autopilot/AutopilotSuggestionCard.vue` 与 `AutopilotDecisionCard.vue` 直接拼接 `` `${rule.match?.mode ?? ""}:${rule.match?.pattern ?? ""}` `` 渲染在规则摘要末尾。
  - `apps/web/src/locales/zh-CN.ts` 虽已定义 `rules.matchModes`（`exact` 精确匹配、`contains` 包含匹配、`regex` 正则匹配、`any` 任意匹配），但卡片组件未调用翻译，导致 `contains:Delonghi咖啡机`、`contains:高仿耳机` 像报错/代码片段一样裸露在界面上。
- **修复方案**：
  - 在 `apps/web/src/utils/ruleFormat.ts` 新增公共格式化函数 `formatRuleMatchCondition(match, t)`：
    - `contains` → `当搜索词包含「{pattern}」时`
    - `exact` → `当搜索词精确等于「{pattern}」时`
    - `regex` → `当搜索词匹配正则「{pattern}」时`
    - `any` → `对所有搜索词生效`
  - 在 `AutopilotSuggestionCard.vue` 与 `AutopilotDecisionCard.vue` 中统一调用该函数，将「触发条件」与「执行动作」做清晰的视觉分层，不再无前缀拼接在行尾。

### `AP-BUG-02`：「AI 规则建议」补齐改动原因与问题现场入口

- **现状问题**：
  - `RuleSuggestion` 后端返回的数据中已包含每条规则的 `reason`、`confidence`、`warnings`，外层也包含 `source_cluster_id`、`source_case_id`，但 `AutopilotSuggestionCard.vue` 完全未渲染 `rule.reason` 与 `warnings`，也未提供跳转到原问题簇或沙箱的入口；反而把 `建议 ID`、`提供方` 摆在卡片头部。
- **修复方案**：
  - **P0（前端立即可做）**：
    - 在每条建议规则下方展示 `rule.reason`（改动理由），若有 `warnings` 则以柔和提示标签展示。
    - 卡片提供「查看原问题现场」（跳转 `/cases/clusters/:source_cluster_id`）与「去沙箱预览效果」（跳转 `/rules/sandbox?cluster_id=...&ruleset_id=...`）两个轻量链接。
    - 将 `suggestion_id`、`provider`、`model` 从头部移除，收进弱化元信息或「查看技术详情」弹窗。
  - **P1（后端补齐上下文）**：
    - `GET /rules/ai/suggestions` 列表接口按 `source_cluster_id` 轻量聚合 `cluster_context`（`title`、`root_cause_category`、`root_cause_summary`、`affected_pv`、`case_count`），让「AI 规则建议」卡片与「Autopilot 决策包」拥有一致的问题现场信息。

### `AP-BUG-03`：Cases 问题簇时间线中「算法优化单」结构化展示

- **现状问题**：
  - `packages/rules/src/autopilot/triage.ts` 生成 `AutopilotTriageBrief` 后通过 `AUTOPILOT_TRIAGE_BRIEF_EVENT` 写入 Cases 问题簇 `case_history_events`（`kind: "brief"`）。
  - `apps/web/src/pages/cases/CasesClusterDetailPage.vue` 的「操作日志」Tab 仅输出一行事件摘要，随后把整个 `brief` 丢进 `<details><pre>{{ prettyJson(event.payload) }}</pre></details>`，导致用户在时间线里只看到一串原始 JSON。
- **修复方案**：
  - 在 `CasesClusterDetailPage.vue` 的「操作日志」Tab 中，为 `event.kind === "brief"` 渲染结构化可读卡片（参考 `AutopilotPage.vue` 详情弹窗 `autopilot-detail-brief` 的排版）：
    - 标题（`brief.title`）+ 轨道标签（模型优化轨 / 数据工程轨）+ 生成来源标签（AI 生成 / 规则兜底）
    - 摘要说明（`brief.summary`）
    - 问题模式要点（`brief.problem_patterns`）与建议行动清单（`brief.recommended_actions`）
    - 「查看原始 JSON」作为卡片最底部的次级折叠项保留。
  - **P1 进阶打通**：在 Cases「处置与溯源」Tab（`name="routing"`）顶部直接引用展示最新一条同步过来的 Autopilot `brief` 摘要（或在生成 `brief` 时同步关联/创建一条 `ActionTicket`），消除「操作日志」与「处置与溯源」两张皮的割裂感。

### `AP-BUG-04`：「前往 Cases 查看算法单与导出样本」跳转错位与分轨文案修正

- **现状问题**：
  - `AutopilotRunProgressCard.vue` 与 `AutopilotPage.vue` 中跳转到 Cases 的链接仅为 `/cases/clusters/:clusterId`（未带 `?tab=routing`），打开后默认停在「概览与归因」Tab，用户找不到藏在「处置与溯源」Tab 里的导出按钮。
  - `CasesClusterDetailPage.vue` 仅在 `effectiveTrack === "model"`（根因为 `ranking` / `recall`）时才渲染「导出样本 JSONL / CSV」；当问题簇属于 `data_engineering`（根因为 `data` / `frontend` / `other`）时，界面只有「导出排查单 Markdown」，导致 Autopilot 的统一文案「查看算法单与导出样本」在非模型轨下失真。
- **修复方案**：
  - Autopilot 侧所有指向 Cases 处理算法单/工程单的链接，统一改为 `/cases/clusters/:clusterId?tab=routing`（`CasesClusterDetailPage.vue` 已原生支持解析 `route.query.tab`）。
  - 按实际轨道（`run.triage?.track`）动态区分提示与按钮文案：
    - `track === "model"`：提示「已生成算法优化单并同步至 Cases，可前往查看算法单并导出训练样本（JSONL / CSV）」，按钮「前往 Cases 查看算法单与导出样本」。
    - `track === "engineering"`：提示「已生成工程排查单并同步至 Cases，可前往查看异常商品快照并导出排查报告」，按钮「前往 Cases 查看排查单与导出报告」。

---

## 3. 算法优化单状态闭环：保留「推进中」+ 自动联动 + 手动标记完成

### `AP-FLOW-01`：解决 `model_brief_created` 永久卡死在「推进中」

- **现状问题**：
  - 后端 `packages/rules/src/autopilot/store.ts` 将 `model_brief_created` 列入 `TERMINAL_RUN_STATUSES`，导致 `advanceAutopilotRun`、`cancelAutopilotRun` 直接跳过；且没有任何回写 `completed` 的事件监听。
  - 前端 `apps/web/src/utils/autopilot.ts` 将 `model_brief_created` 列入 `IN_PROGRESS_STATUSES`（「推进中」Tab）。
  - 结果：生成算法优化单后，卡片既不能取消、也永远不会进入「已完成」。
- **目标状态机设计**：
  1. **解除后端终态锁死**：
     - 将 `model_brief_created` 从 `TERMINAL_RUN_STATUSES` 中移除，定义为「外部协作推进中」状态，允许后续流转至 `completed` 或 `cancelled`。
     - `advanceAutopilotRun` 遇到 `model_brief_created` 依然保持等待（不自动跑规则流水线），但 `cancelAutopilotRun` 允许将其正常取消并移入「已完成」。
  2. **自动联动关闭（事件总线回流）**：
     - 沿 `source_cluster_id` 建立回流监听，满足以下任意条件时，自动将关联项目下处于 `model_brief_created` 状态的 Autopilot Run 更新为 `completed`（并在 `triage_json` 中写入 `completion_source`、`completion_ref`、`completed_at`）：
       - **算法模型 / 实验侧验证通过或上线**：在排序模型（Ranking Models）或实验（Experiments）模块中，针对同一 `cluster_id` 发起模型评测/线上 A/B 实验并达到验证通过或全量上线状态。
       - **Cases 问题簇确认闭环**：在 Cases 中执行「确认闭环」（触发 `cluster.closure_confirmed`）或问题簇状态更新为 `closed`。
       - **Cases 处置工单关闭**：关联的 `model_optimization` / `data_engineering` 工单状态变更为 `resolved` 或 `closed`。
     - 自动关闭后，卡片移入「已完成」Tab，并展示来源标签（如「已由模型实验验证通过自动完成」「已随问题簇闭环自动完成」）。
  3. **手动标记完成（兜底闭环）**：
     - 新增后端接口 `POST /rules/autopilot/runs/:runId/complete`（入参可选：`note?: string`、`external_ref?: string`），允许将 `model_brief_created` 状态的任务手动流转为 `completed`，记录 `completion_source: "manual"`、`completed_by`、`completed_at`、`completion_note`，并向对应 Cases 问题簇时间线同步一条结单记录。
     - 前端 `AutopilotRunProgressCard.vue` 在 `status === "model_brief_created"` 时：
       - 移除无意义的「恢复」按钮；
       - 主操作区提供：**「前往 Cases 处理」**（跳 `?tab=routing`）、**「标记已完成」**（弹出轻量确认弹窗，支持选填一句结单说明或外部单号，遵循 `Cmd/Ctrl + Enter` 提交规范）、**「取消」**（可正常生效）。

---

## 4. 分轨动态步骤条：告别全员硬编码 6 步

### `AP-FLOW-02`：按分流轨道动态渲染真实流程步骤

- **现状问题**：
  - `apps/web/src/utils/autopilot.ts` 中的 `autopilotPipelineStages` 对所有任务硬编码同一套 6 步（`诊断 → 生成规则 → 沙箱回放 → 离线门禁 → 发布审批 → 线上实验`），导致算法优化单和工程排查单也挂着一堆无意义的「生成规则：待执行」「沙箱回放：待执行」「发布审批：已跳过」。
- **重构方案**：
  - `autopilotPipelineStages(run)` 改为按 `track`（`rules` / `model` / `engineering`）动态生成步骤数组，只展示该轨道真实会经过的节点：

| 分流轨道 | 展示步骤（仅真实节点） | 说明 |
| :--- | :--- | :--- |
| **规则修复轨（`rules`）** | `① 问题诊断` → `② 规则方案与沙箱预览` → `③ 离线门禁验证` → `④ 发布审批`（按需追加 `⑤ 线上 A/B 实验`） | 将「生成规则」与「沙箱回放」合并为一个「规则方案与预览」阶段减少碎步；仅当关联实验或触发实验资格时展示第 5 步 |
| **算法模型轨（`model`）** | `① 问题诊断与分流` → `② 算法优化单已同步` → `③ 模型训练 / 实验验证` → `④ 闭环完成` | 彻底移除「生成规则」「沙箱回放」「发布审批」等无关步骤 |
| **数据/工程轨（`engineering`）** | `① 问题诊断与分流` → `② 工程排查单已同步` → `③ 工程修复与复测` → `④ 闭环完成` | 贴合数据/前端问题排查与 SERP 复测闭环 |

- **进度卡片减负（`AutopilotRunProgressCard.vue`）**：
  - 列表态优先用醒目的**「当前所处阶段 + 下一步将发生什么」状态条**承接视觉焦点，分轨步骤条以紧凑轻量样式展示；完整步骤耗时、重试次数、输出引用与原始 JSON 收进「查看详情」弹窗。

---

## 5. 面向小白的「专业但易懂」信息层次与排版重构

### `AP-UX-01`：卡片统一「三段式决策动线」（拒绝信息平铺）

将「待处理」列表中的卡片统一视觉语言与阅读顺序，用户自上而下 5 秒内完成判断：

1. **第一层：定性「是什么问题 + 值不值得管」（头部视觉焦点）**
   - 左侧：业务问题标题（如「咖啡机品牌别名召回不全」）+ 1 句白话根因结论（`root_cause_summary`）。
   - 右侧/副行：1 条紧凑的核心指标与轨道标签（**影响 PV**、**关联 Badcase 数**、**推荐轨道标签**）。
   - 头部彻底移除 `run_id`、`suggestion_id`、`provider`、`model` 等工程字段。
2. **第二层：看清「怎么改 + 改完会怎样」（核心证据区）**
   - **规则改动列表**：每条规则以「动作徽章 + 自然语言触发条件与动作 + 改动理由（`reason`）」呈现。
   - **效果预览（渐进披露）**：
     - 有 `preview_snapshot` 时，默认先展示 **1 行精简变化摘要**（如「沙箱预览：覆盖 3 个代表词，零结果 → 召回 12 条，Top 3 变化 3 处」），右侧提供「展开完整前后对比 ▾」按钮，点击后展开 `SerpDiffPanel`；
     - 无快照的轻量建议卡片，展示「尚未生成沙箱预览」提示 + 「去沙箱预览效果」快捷链接。
3. **第三层：明确「现在该点什么 + 点完有什么后果」（底部决策区）**
   - 左侧 **1 个主按钮** + 1 句安全预期说明（消除小白对误操作影响线上的恐惧）：
     - 待采纳规则：`采纳并验证` — *「提交后将自动运行离线回归门禁，通过后才会进入审批，不会直接影响线上流量」*
     - 门禁通过待审批：`提交发布审批` — *「将推送至发布审批队列，经审批通过后方可生效」*
     - 门禁通过可实验：`发起 A/B 实验` — *「将在小流量实验组验证线上指标，确认收益后再放量」*
     - 建议转模型/工程轨：`生成算法优化单` / `生成工程排查单` — *「将问题现场与样本线索同步至 Cases，规则仅作为临时止血手段」*
   - 次按钮固定为「暂不采纳」，其余低频专业操作（微调规则参数、改走临时止血规则、导出数据集、去模型训练、查看完整日志与原始 JSON）全部收进「更多专业操作 ▾」。

### `AP-UX-02`：统一「决策包」与「规则建议」两类卡片的心智模型

- 不再向用户暴露「Autopilot 决策包」与「AI 规则建议」这两套内部技术分类名称。
- 在「待处理」流中统一为「**待决策修复卡片**」，仅通过清晰的状态徽章区分成熟度：
  - 完整 Autopilot Run：`已生成预览` / `已通过回归验证` / `建议算法优化`
  - 轻量 RuleSuggestion：`规则草稿 · 待预览`

### `AP-UX-03`：专业术语「业务主标 + 专业副标」映射规范

| 当前展示 | 优化后主展示文案 | 专业细节归宿 |
| :--- | :--- | :--- |
| `contains:Delonghi咖啡机` | `当搜索词包含「Delonghi咖啡机」时` | 规则编辑弹窗 / 详情 JSON |
| `提供方: rule-fallback` | 降级时轻量提示 `规则引擎兜底生成`；正常时不占卡片版面 | 详情弹窗「技术元信息」 |
| `门禁通过 (gate_passed)` | `已通过回归验证 · 可提交审批`（或 `可发起 A/B 实验`） | 详情弹窗 / 门禁报告链接 |
| `建议转模型轨 (model_track_recommended)` | `建议算法优化（规则仅可临时止血）` | 详情弹窗 / 分流依据 |
| `建议单已同步 (model_brief_created)` | `已转算法优化单 · 跟进中`（工程轨：`已转工程排查单 · 跟进中`） | Cases 问题簇「处置与溯源」 |

### `AP-UX-04`：页面顶部减负与可关闭新手引导

- **顶部状态栏压缩**：将「当前巡检模式 + 上次巡检时间 + 模式说明」压缩为单行紧凑状态条，释放首屏空间。
- **操作按钮分清主次**：主按钮「一键巡检新问题」（原全量巡检），次按钮「针对单个问题发起」（原手动发起）与「自动化设置」。
- **首次使用 3 步闭环引导条（可关闭）**：在「待处理」顶部展示 1 条极简引导（点击「知道了」持久化折叠至 `localStorage`）：
  - `① 查看问题与改动方案` → `② 自动沙箱预览与离线门禁验证` → `③ 发布审批或 A/B 实验后上线`

---

## 6. 分阶段实施路线与涉及文件

| 阶段 | 范围与目标 | 核心涉及文件 |
| :--- | :--- | :--- |
| **P0（纯前端快速止血）** | 1. 修复 `AP-BUG-01`（触发条件自然语言化）<br>2. 修复 `AP-BUG-02` 前端部分（展示 `reason`/跳转入口/收起技术字段）<br>3. 修复 `AP-BUG-03`（Cases 时间线 `brief` 结构化卡片）<br>4. 修复 `AP-BUG-04`（跳转补 `?tab=routing` + 分轨文案）<br>5. 落地 `AP-FLOW-02`（分轨动态步骤条）<br>6. 落地 `AP-UX-01~04`（三段式排版、SERP 默认摘要态、安全预期文案、顶部降噪） | `apps/web/src/utils/ruleFormat.ts`<br>`apps/web/src/utils/autopilot.ts`<br>`apps/web/src/components/autopilot/AutopilotDecisionCard.vue`<br>`apps/web/src/components/autopilot/AutopilotSuggestionCard.vue`<br>`apps/web/src/components/autopilot/AutopilotRunProgressCard.vue`<br>`apps/web/src/pages/AutopilotPage.vue`<br>`apps/web/src/pages/cases/CasesClusterDetailPage.vue`<br>`apps/web/src/locales/ux/autopilot.zh-CN.ts` & `.en-US.ts` |
| **P1（前后端闭环打通）** | 1. 落地 `AP-FLOW-01`（解除 `model_brief_created` 终态锁死 + 新增手动完成接口 + 接入模型实验/问题簇闭环/工单关闭自动回流）<br>2. 落地 `AP-BUG-02` 后端部分（`RuleSuggestion` 列表附带轻量 `cluster_context`）<br>3. Cases「处置与溯源」Tab 直接联动展示 Autopilot 同步的 `brief` | `packages/rules/src/autopilot/store.ts`<br>`packages/rules/src/autopilot/pipeline.ts`<br>`packages/rules/src/autopilot/triage.ts`<br>`packages/rules/src/ai/suggest.ts`<br>`packages/cases/src/verification.ts`<br>`apps/api/src/routes/rules.ts` |
| **P2（体验深化）** | 1. 首次使用 3 步引导条持久化记忆<br>2. 记住用户对「SERP 对比展开/收起」的偏好设置 | `apps/web/src/pages/AutopilotPage.vue` |

---

## 7. 验收标准（Acceptance Criteria）

1. **无原始枚举与裸 JSON 泄漏**：在「AI 自动修复」待处理卡片中不再出现 `contains:xxx`、`exact:xxx` 格式文本；在 Cases 问题簇「操作日志」中，Autopilot 同步的 `brief` 事件默认以可读卡片呈现，原始 JSON 收在次级折叠内。
2. **「AI 规则建议」可见问题与理由**：每条建议规则均展示 `reason`，卡片可一键跳转到原问题簇或沙箱预览，头部不再堆叠 `建议 ID` 和 `提供方`。
3. **跨模块跳转落点与文案准确**：从 Autopilot 点击前往 Cases 后直接落在「处置与溯源」Tab；模型轨提示并可见「导出样本 JSONL / CSV」，工程轨提示并可见「导出排查单 Markdown」，无文不对题现象。
4. **算法优化单可闭环**：`model_brief_created` 任务停留在「推进中」Tab，支持手动点击「标记已完成」进入「已完成」Tab，也支持在关联问题簇闭环、工单关闭或关联模型实验验证通过后自动进入「已完成」，且支持正常取消。
5. **分轨步骤条准确**：规则轨、算法模型轨、数据/工程轨各自只显示本轨道真实步骤，算法优化单卡片不再出现「生成规则」「沙箱回放」「发布审批」节点。
6. **视觉层次与首屏可读性**：单张待处理卡片默认态核心结论、影响指标、改动摘要与主操作按钮清晰分层，完整 `SerpDiffPanel` 支持按需展开，主按钮旁均有 1 句明确的安全后果提示。
