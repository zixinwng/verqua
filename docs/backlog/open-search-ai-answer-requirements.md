# 开放式搜索顶部 AI 回答（Search AI Answer）全链路治理需求明细

> [!IMPORTANT]
> **状态：`BACKLOG（暂缓实施）`**
> 本需求横跨网关主搜链路、触发策略、开放多源检索、Prompt 版本资产、多维离线评估、会话解决率埋点、坏例四轨归因与 A/B 防虹吸实验，对现有产品体系影响面较大。**当前仅做架构与全链路需求沉淀，不立即实施。**
> 待现有核心搜索质量闭环充分稳定，且轻量先行项 [open-search-autocomplete-requirements.md](../open-search-autocomplete-requirements.md) 验证完成后，再按第 4 节拆解为 4 个独立 OpenSpec Change 顺序立项推进。

> **适用范围（规划）**：`packages/shared`、`packages/runtime`、`packages/platform`、`packages/telemetry`、`packages/eval`、`packages/cases`、`packages/rules`、`packages/experiments`、`packages/sdk`、`packages/mcp`、`apps/api`、`apps/gateway`、`apps/web`
> **基准提交**：`eaaaeb3`
> **配套文档**：
> - [backlog.md](../backlog.md)（演进总览、防需求爆炸原则与启动门禁）
> - [open-search-autocomplete-requirements.md](../open-search-autocomplete-requirements.md)（P1 轻量先行验证项）
> **UI 与文案红线**：拟议的所有页面标题、菜单与按钮文案严禁出现「驾驶舱」「工作台」「中心」（英文 `Cockpit` / `Workbench` / `Center`）；表单统一居中 `ElDialog`，严禁新增 `ElDrawer`，严禁嵌套 `.sl-card`，双语文案严格镜像。

---

## 0. 核心设计铁律（用户拍板的 4 条红线）

1. **可选插件化 / 零侵入（Opt-in）**
   - **不要 AI 回答时**：项目默认关闭（`search_ai_answer: false`），产品保持当前纯搜索形态——前端不出现多余 Tab、菜单项或指标列；主搜 `/v1/search` 不执行任何触发判定；不产生额外 LLM 费用；不污染传统搜索评估与实验报表。
   - **要 AI 回答时**：项目开启开关后，完整解锁「开放接入 / 触发接管 → Prompt 版本治理 → 回答质量多维评估（答得对不对）→ 会话解决率度量（到底有没有解决用户问题）→ 坏例归因与持续优化」闭环。
2. **完全开放的数据源与生成引擎（Open & Unbounded）**
   - **严禁限制 AI 回答只能引用本次搜索结果（SERP）！** 上下文证据层抽象为可插拔的 **`KnowledgeSourceProvider`（多源检索拼装）**，支持自由组合：
     1. 本次搜索召回的 Top-K 商品 / 文档（SERP Context）；
     2. **外部知识库 / FAQ / 帮助文档 / 品牌手册 / 向量检索服务**（HTTP Retriever / OpenSearch / 自定义 RAG API）；
     3. 业务实时结构化工具源（如政策说明、售后规则、活动细则）。
   - **生成引擎双轨开放**：
     1. **内置托管生成**：复用 `/admin/llm` 模型配置 + Verqua Prompt 版本管理 + 多源上下文拼装；
     2. **接管外部自研 AI 问答 / RAG / Agent 服务**：只需对接 `Verqua AI Answer Protocol v1`（支持 SSE 与 JSON），即可统一纳入 Verqua 的触发分流、版本追踪、护栏、质量评估、用户解决率度量与 A/B 实验体系。
3. **主搜零阻塞与 Fail-Open**
   - AI 回答生成耗时天然在 1–4s，**绝不能阻塞主搜索结果返回**。网关主搜 `/v1/search` 仅在毫秒级完成触发判定并附带轻量 `ai_answer_ticket`，前端同步拿到 SERP 后异步通过独立 SSE 端点 `POST /v1/ai-answer/stream` 流式渲染。超时、拒答、低置信度、护栏命中或预算超限时静默降级隐藏卡片。
4. **分期严控复杂度**
   - 严禁一次性打包实施，未来立项时必须拆分为 **4 个可独立验收、独立回滚的小 Change**，避免需求爆炸与实施 Agent 出错。

---

## 1. 端到端全链路架构

```text
[搜中：零阻塞并行双通道]                                     [搜后：解决度量与治理闭环]
用户发起搜索
  └─ POST /v1/search (主通道，同步低延迟)
       · 召回 → 规则 → 排序模型 → SERP
       · 毫秒级触发判定 (仅 Opt-in 项目执行)
       · 返回 meta.ai_answer = { eligible, answer_token, ... }
                │ (若 eligible: true)
                ▼
     POST /v1/ai-answer/stream (异步 SSE，fail-open)
       ├─ 形态 A：内置多源 RAG 生成
       │    ├─ 多源证据拼装 (SERP Top-K + 外部知识库/FAQ + 工具源)
       │    └─ Prompt 不可变版本执行 (绑定 /admin/llm 模型与超参)
       ├─ 形态 B：外部 AI 问答服务接管 (Verqua AI Answer Protocol v1)
       └─ 在线输出护栏 (拒答识别 / 引文合法性校验 / 合规敏感词 / 首字超时熔断)
                │
                ▼
  ┌─────────────────────────────────────────────────────────────────────────┐
  │                       统一质量治理闭环（复用 Verqua 底座）                │
  │ 1. 遥测度量 (tel_*)：曝光 / 展开 / 复制 / 引文点击 / 赞踩 / 会话重搜率    │
  │ 2. 离线评估 (eval)：5 维评分卡 (忠实度/引用/相关/触发/安全) + 门禁卡点     │
  │ 3. 实验护栏 (experiments)：会话解决率 vs 大盘 CVR/GMV/SERP 点击净效应     │
  │ 4. 坏例归因 (cases)：四轨分流 (证据不足/触发误判/Prompt缺陷/模型瓶颈)      │
  │ 5. 版本审批 (rules)：Prompt 沙箱 Diff → 审批流 → 灰度 → 一键回滚          │
  └─────────────────────────────────────────────────────────────────────────┘
```

---

## 2. 六大核心能力模块规划（`AA-01` ~ `AA-06`）

### AA-01：多维触发决策层（Trigger Policy）

并非所有搜索都适合出 AI 回答（如精准品牌/SKU/导航词出 AI 回答往往是打扰，而攻略、对比、售后排障、开放问答则是高价值场景）。网关需提供可编排、可实验、可灰度的触发策略：

- **规则快筛（毫秒级）**：
  - 强制屏蔽名单：合规敏感词、精准型号/SKU 词、纯导航词、极短低价值词；
  - 强制放行名单：高频问答词、对比词、售后排障词及指定类目；
  - 查询形态特征：字数/词数区间、疑问词/对比词正则模式。
- **意图与置信度门控**：
  - 支持内置规则打分或对接外部轻量意图分类服务，判定意图类型（`informational | comparison | troubleshooting | navigational | transactional`）；
  - **多源证据充足度门控**：若来自 SERP 及外部知识库的有效证据过少或相关度过低，直接拒答（宁缺毋滥，从源头减少幻觉）。
- **流量与成本闸门**：
  - 按概率或实验分桶灰度放量；
  - 项目级 QPS 限流与日 Token / 费用预算熔断，超限自动 `fail_open` 降级。

### AA-02：开放多源检索与双轨流式生成（Open RAG & BYO Service + 输出护栏）

- **两段式零阻塞协议**：
  1. `POST /v1/search` 在 `meta.ai_answer` 返回轻量票据：
     ```json
     {
       "eligible": true,
       "trigger_reason": "intent:comparison",
       "answer_token": "aat_xxx",
       "profile_slug": "main-answer",
       "prompt_version": "ap-main-v4",
       "experiment_variant": "B"
     }
     ```
  2. 前端异步调用 `POST /v1/ai-answer/stream`（携带 `answer_token` 或 `trace_id`），以 SSE 流式渲染正文、结构化结论与带编号引文 `[1][2]`。
- **可插拔多知识源注册（`ai_answer_knowledge_sources`）**：
  - 支持自由启用与组合以下源类型：
    - `serp_top_k`：本次搜索召回的商品/文档（支持字段白名单裁剪，避免无关大字段拖慢生成）；
    - `external_http_retriever`：外部知识库、FAQ、帮助文档、品牌手册或向量数据库检索微服务（加密鉴权 Header、超时阈值、最大召回数与权重配置）；
    - `structured_tool_source`：实时业务说明/政策/售后等只读结构化数据源。
  - **统一引文结构**：每条证据无论来自 SERP 还是外部知识库，均归一化为：
    ```json
    {
      "index": 1,
      "source_type": "external_kb | serp_item | tool",
      "source_id": "kb_doc_204",
      "title": "降噪耳机佩戴与配对指南",
      "url": "https://help.example.test/docs/204",
      "snippet": "..."
    }
    ```
- **外部 AI 问答服务接管协议（`Verqua AI Answer Protocol v1`）**：
  - 算法/AI 团队已有自研 RAG、多跳 Agent 或知识库问答服务时，可按统一契约（支持 SSE 与 JSON 两种响应模式）接入，由 Verqua 负责触发分流、版本追踪、护栏、评估、埋点与实验。
- **在线输出护栏（Output Guardrails）**：
  - 拒答识别：证据不足时返回 `abstained: true`，前端静默隐藏卡片；
  - 引文合法性校验：严格校验模型输出的引用编号与实体 ID 是否真实存在于本次多源上下文中；
  - 合规与敏感词实时过滤；
  - 首字超时（TTFT 阈值）自动中断并降级。

### AA-03：Prompt 资产版本化治理与沙箱对比

将 AI 回答的 Prompt 升级为**一等不可变治理资产**（复用现有 Ruleset / Pipeline 治理心智）：

- **不可变版本快照（`ai_answer_profiles` & `ai_answer_versions`）**，单版本同时锁定 5 要素，避免归因混乱：
  1. **Prompt 模板**：System Prompt + User Template + 变量槽位（`{{query}}`、`{{serp_context}}`、`{{external_kb_context}}`、`{{user_locale}}`、`{{constraints}}`）；
  2. **多源上下文组装策略**：启用的知识源列表、各源 Top-K、字段裁剪规则、单条字符截断与总上下文预算；
  3. **生成模型与超参**：绑定的 LLM Provider/Model（或外部服务引用）、`temperature`、`max_tokens`、输出结构约束；
  4. **触发策略快照**：关联的触发规则版本与阈值；
  5. **安全护栏配置**：拒答阈值、禁词表与引文校验开关。
- **批量沙箱对比**：
  - 支持单条 Query、问题簇或查询集，并排对比 **版本 A vs 版本 B**（或 **Prompt 固定、模型 A vs 模型 B**）；
  - 直观展示：是否触发、回答正文 Diff、引用来源对比（含 SERP 与外部知识库来源标签）、TTFT / 总耗时、Token 成本与自动初评分数。
- **发布与审批闭环**：
  - `draft → 离线质量门禁（gate_runs）→ 人工审批（复用项目级 approval_policy：dual_review / self_review）→ published_experiment → active → 一键回滚`。

### AA-04：回答质量多维离线评估体系（「答得对不对」）

扩展 `packages/eval` 支持 `eval_target = "ai_answer"`（仅开启 AI 回答的项目可见），完全复用查询集、人工标注、盲评仲裁、LLM 裁判校准锁定与门禁机制，采用 **5 维结构化评分卡**：

| 评估维度 | 核心评估问题 | 评估方式 |
| :--- | :--- | :--- |
| **1. 忠实度 / 抗幻觉（Faithfulness）** | 回答中的事实、参数、步骤与结论是否严格基于多源证据（SERP + 外部知识库），有无编造信息？ | LLM 逐句声明核验（对照多源上下文）+ 人工抽检 |
| **2. 引用准确度（Citation Accuracy）** | 标注的 `[1][2]` 引文是否真实支撑对应语句？是否存在错引、漏引或引用失效？ | 规则校验引文 ID 合法性 + LLM / 人工核验支撑关系 |
| **3. 相关性与完整度（Relevance & Completeness）** | 是否正面回应用户核心诉求？有无答非所问、冗余废话或遗漏关键约束条件？ | LLM-as-a-Judge（经人工校准锁定）+ 人工盲评 |
| **4. 触发合理性（Trigger Precision / Recall）** | 该触发的问答词是否触发？不该触发的精准找货/导航词是否误触发？ | 混合查询集联合评测 Precision / Recall |
| **5. 安全合规与风格（Safety & Tone）** | 有无违规承诺、夸大宣传、竞品贬损、泄露 Prompt 或偏离品牌口吻？ | 规则护栏 + 合规裁判 |

- **回归门禁卡点**：变更上线前在回归查询集执行门禁（例如：忠实度 ≥ 0.95、零严重幻觉、相关度无显著退化、TTFT 与单次 Token 成本不超预算）；失败 Query 支持一键推送至 `cases` 问题管理。

### AA-05：端到端意图满足度量与防虹吸实验（「用户到底有没有解决问题」）

AI 搜索评估最大的陷阱是 **Zero-Click Satisfaction（零点击满意）**：AI 回答越好，用户直接看完得到答案而不点击下方 SERP 的比例越高，若沿用单一 SERP CTR 会误杀优质策略。因此规划三层度量：

1. **新增埋点事件**（扩展 `TelemetryEventV1`）：
   - `ai_answer_impression`（曝光、触发原因、`prompt_version`、耗时、`abstained`）
   - `ai_answer_expand` / `ai_answer_copy`（展开阅读、复制答案）
   - `ai_answer_citation_click`（点击引用，带引文位次、`source_type`、`source_id`）
   - `ai_answer_feedback`（点赞 / 点踩 + 可选原因标签：*事实错误 / 答非所问 / 信息过时 / 没解决我的问题*）
   - `ai_answer_followup`（预留字段，用于未来支持卡片内多轮追问时扩展）
2. **核心指标：会话级解决率（Session Resolution Rate）**：
   - 依托 `tel_events` 中的 `session_id`、`occurred_at`、`query`、`dwell_ms` 计算搜后行为序列：
     - **正向解决（Solved）**：合理阅读停留（如 `dwell_ms >= 5s`）、点击引文、点赞、复制或直接转化，且无短期重复改写重搜；
     - **负向未解决（Unsolved）**：点踩、曝光后极短时间（如 `< 3s`）立刻**改写重搜（Query Reformulation Rate）**、快速跳过或立即求助人工客服；
     - **综合导出指标**：`AI 回答触发率`、`显式好评率`、`引文点击率`、`会话重搜率`、`估算会话解决率`。
3. **A/B 实验大盘防虹吸护栏**：
   - 在 `packages/experiments` 报告中并行展示：
     - **AI 卡片本身表现**：触发率、好评率、引文点击、会话解决率、重搜率、TTFT、单次成本；
     - **全局搜索大盘净效应**：整体转化率 CVR、GMV、自然 SERP 点击变化，确认 AI 回答带来业务净增益而非单纯虹吸点击。

### AA-06：坏例自动巡检、四轨根因归因与持续优化闭环

打通 `packages/cases` 问题聚类与归因体系：

- **自动巡检入簇**：定期抓取高频点踩、高重搜率、门禁幻觉/低忠实度、高频误触发/漏触发 Query，自动语义聚类。
- **四轨根因精准分流**（明确到底是谁的问题）：
  1. **多源证据不足（`retrieval_context_missing`）**：底层 SERP 召回不够好或外部知识库缺少对应文档 → 分流至召回/规则/排序轨或外部知识库补全；
  2. **触发策略误判（`trigger_mismatch`）**：不该出出了或该出没出 → 分流至触发策略调整；
  3. **Prompt 指令缺陷或幻觉（`prompt_defect` / `hallucination`）**：证据已在上下文中，但模型未遵循指令或编造事实 → 生成 Prompt 修订建议 Diff，一键带入沙箱对比；
  4. **模型能力瓶颈（`model_capability_gap`）**：复杂推理/多对象对比超出当前模型能力 → 建议切换模型或对比外部专有问答服务。
- **首页 AI 助手联动（`@verqua/mcp`）**：未来补充只读与诊断工具（查 AI 回答解决率与重搜率、查幻觉坏例、对比 Prompt 版本、触发 AI 回答评测轮次）。

---

## 3. 前端信息架构与渐进显隐设计

- **保持 4 顶栏不变**：`首页 / 效果评估 / 质量治理 / 系统设置`。
- **严格 Opt-in 显隐**：
  - 在 `projects.ai_capabilities_json` 中扩展 `search_ai_answer` 开关（默认 `false`）；
  - **未开启的项目**：侧栏、效果评估、在线实验、问题管理中均不出现 AI 回答相关入口、Tab 与指标列，100% 保持现有纯搜索产品形态。
  - **已开启的项目**：
    - 在 `质量治理` 下展示 **`AI 回答`**（路由 `/rules/ai-answers`，页面标题「AI 回答」；如同时启用排序模型与搜索补全，可将策略区平滑拆分为「规则干预」与「搜索能力（排序模型 / 搜索补全 / AI 回答）」两个分组）；
    - 在 `效果评估`、`在线实验`、`问题管理` 中解锁 `AI 回答` 类型筛选、5 维评分卡与防虹吸指标面板。
- **审批统一收口**：触发策略、知识源配置变更与 Prompt 版本发布统一走现有发布审批流与 `/inbox` 通知收件箱。

---

## 4. 未来启动前置条件与 4 期渐进 OpenSpec 路线图

### 启动前置条件（全部满足后方可立项）
1. 现有核心搜索质量闭环（评估、问题治理、规则与管线、排序模型、实验、首页助手）进入稳定期。
2. [open-search-autocomplete-requirements.md](../open-search-autocomplete-requirements.md) 已落地并完成对现有产品影响的验证。
3. 遥测链路（含 `session_id` 与延迟采集）稳定可靠，可支撑会话重搜率与成本观测。

### 4 个独立小 Change（严禁合并实施）

- **Change A：`ai-answer-protocol-and-opt-in-gateway`**
  - 项目级 `search_ai_answer` Opt-in 开关（默认 `false`）
  - `AA-01` 触发决策层（规则快筛 + 意图门控 + 证据充足度 + 预算熔断）
  - `AA-02` 多源知识源注册（SERP + 外部知识库/FAQ/工具源）+ 双轨两段式 SSE 流式通道（内置生成 & 外部接管）+ 基础输出护栏
- **Change B：`ai-answer-prompt-registry-and-sandbox`**
  - `AA-03` Prompt 不可变版本资产（锁定 5 要素）+ 批量沙箱 A/B Diff + 审批发布与回滚
- **Change C：`ai-answer-eval-and-resolution-telemetry`**
  - `AA-04` `packages/eval` 5 维评估卡、裁判校准与回归门禁
  - `AA-05` 埋点事件扩展、会话级解决率聚合与 A/B 实验大盘防虹吸护栏报告
- **Change D：`ai-answer-cases-loop-and-mcp`**
  - `AA-06` 自动坏例巡检、四轨根因分流、Prompt 修订建议与首页 AI 助手 MCP 工具联动

---

## 5. 待启动前再细化的开放问题

在未来真正立项 Change A 时再拍板即可，当前无需提前锁死：
1. **外部知识库协议细节**：优先兼容哪些现成检索接口（如标准 HTTP JSON Retriever、OpenSearch Hybrid Search、Dify/RAGFlow 知识库 API）？
2. **多轮追问（Follow-up）范围**：Change A 是否仅聚焦搜索顶部单轮直出回答（含引文卡片、赞/踩、展开），将追问留到更后续独立迭代？
3. **默认成本与延迟护栏值**：首期默认的 TTFT 超时阈值、日 Token 预算上限与单次上下文最大字符预算默认值。
