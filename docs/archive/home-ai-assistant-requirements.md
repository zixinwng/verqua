# 首页 AI 对话助手与开源 Agent 接入方案需求明细

> **适用范围**：`packages/mcp`、`packages/sdk`、`packages/platform`、`apps/api`、`apps/web`
> **基准提交**：`c04018e`（`feat(web): consolidate quality governance navigation with sidebar pending badges`）
> **配套文档**：
> - `docs/sidebar-and-page-title-alignment-requirements.md`（侧边栏与页面标题统一、`PT-01` ~ `PT-08`）
> - `docs/project-ai-capabilities-and-module-deprecation-requirements.md`（项目级 AI 能力开关与旧业务模块开关下线、`AC-01` ~ `AC-06`）
> **执行方式**：本文档用于后续通过 OpenSpec 流程（`propose → apply → archive`）分阶段实施；不直接修改业务代码，所有路径、工具清单与技术架构均基于当前代码库实测核对。

---

## 执行前置约束（实施 Agent 必读）

1. **禁止自研 Agent 循环引擎**：严禁从零手写多轮 Tool-Calling 状态机、SSE 流解析器或自定义聊天状态管理；必须基于本文档选定的成熟开源方案（**Vercel AI SDK**）做薄层装配。
2. **MCP 单一事实源原则**：内置 AI 助手与外部 Agent（Claude Code / Cursor / OpenCode 等）必须共用 `packages/mcp` 的工具定义与执行器，严禁在 `apps/api` 中为内置助手单独复制一套重复的业务工具层。
3. **双数据库同步铁律（5 处强一致）**：凡新增会话持久化表（`agent_conversations`、`agent_messages`），必须同步更新 `packages/platform` 下全部 5 处 Schema/SQL 文件并通过 `pnpm build:pg` 校验：
   - `packages/platform/src/db/schema.sqlite.ts`
   - `packages/platform/src/db/schema.pg.ts`
   - `packages/platform/drizzle/0001_init.sql`
   - `packages/platform/drizzle-pg/0001_init.sql`
   - `packages/platform/src/db/migrations.ts`
4. **安全与审批红线**：
   - 所有工具调用必须透传当前登录用户的 `Authorization` 会话令牌，天然受控于现有租户隔离、项目 RBAC 与项目级 AI 能力开关（`AC-01` / `AC-02`）；
   - 严禁 AI 助手绕过人工审批直接激活生产规则、批准变更单或放量生产实验（严格遵守 `ChangeRequestService.assertHumanApprover` 约束）。
5. **文案与 UI 规范**：
   - 严禁出现「驾驶舱」「工作台」「中心」（英文 `Cockpit` / `Workbench` / `Center`）；
   - 遵循 `i18n.test.ts`、`terminology.test.ts`、`global-ux-standards.test.ts`（零硬编码中文、无新 `ElDrawer`、无嵌套 `.sl-card`）。

---

## 0. 产品形态建议：首页 AI 对话框 vs. 搜索概览怎么摆？

### 0.1 现状分析

当前 `apps/web/src/pages/OverviewPage.vue` 是一个信息密度很高的 4 区块仪表盘：
1. **搜索健康指标条**（6 张 KPI 卡片：PV、CTR、CVR、零结果率、P95 延迟、离线 NDCG + 时间窗口切换）；
2. **待处理行动队列**（P0/P1 最高优先级行动 Hero + 其余待办列表）；
3. **搜索质量闭环漏斗**（4 阶段转化与瓶颈标注）；
4. **进行中实验概览**（流量覆盖、核心指标 Lift、护栏状态）。

如果把这 4 个重型仪表盘区块直接堆在「通用 Agent 对话输入框」下方，会产生明显的交互冲突：一旦用户发起多轮对话或让 AI 输出数据分析报告，对话流需要全高滚动区域与底部固定输入框，下方的仪表盘既会被顶出视口，又会造成双滚动条割裂体验。

### 0.2 推荐方案：「纯粹 AI 助手首页 + 轻量实时状态胶囊 + 独立搜索概览页」

| 维度 | 推荐设计 | 解决的核心痛点 |
| :--- | :--- | :--- |
| **默认首页（`/assistant`，顶栏「首页」默认入口）** | **空会话态**：居中通用 Agent 文本输入框 + 项目作用域标签 + 1 行极简「实时状态胶囊条」+ 4 个高频任务快捷入口。<br>**对话态**：输入框平滑沉底，主区域展开全高流式对话画布（支持 Markdown 报告、表格、工具调用折叠过程、确认卡片与站内深链）。 | 保持通用 Agent 首页的极简与聚焦，同时用户一进来就能通过 1 行状态胶囊感知当前有没有 P0 告警或待审批事项。 |
| **独立搜索概览页（`/overview`，保留原组件零破坏）** | 完整保留 `OverviewPage.vue`，作为顶栏「首页」区域下的第二个侧边栏菜单项「搜索概览」。状态胶囊右侧提供「查看完整概览 →」一键直达。 | 1）保留传统大盘巡检与汇报视角；2）所有既有 `/overview` 链接、书签与前端测试 100% 兼容零破坏。 |

**导航结构调整预览**：
- 顶栏一级菜单 `首页`（`overview` 区域）：默认跳转到 `/assistant`（登录后非标注员默认落地页同步切至 `/assistant`）
- `首页` 区域侧边栏（2 项）：
  1. `AI 助手`（`/assistant`，图标 `ChatDotRound`）
  2. `搜索概览`（`/overview`，图标 `Odometer`）

---

## 1. 开源 Agent 运行时选型与 MCP 复用架构

### 1.1 开源方案横向对比（基于 Verqua 技术栈实测）

Verqua 现有技术栈为 **TypeScript Monorepo + Hono (`apps/api`) + Vue 3 (`apps/web`) + SQLite/D1 & PostgreSQL + 自建 `@verqua/mcp`**。候选开源方案对比如下：

| 方案 | 类型 | MCP 原生支持 | Vue 3 流式 UI | 运维复杂度 | 与 Verqua 契合度评估 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Vercel AI SDK** (`ai` + `@ai-sdk/vue` + `@ai-sdk/openai-compatible` + `@ai-sdk/mcp`) | 开源 TS 库（Apache-2.0），嵌入现有 Hono 进程 | 原生支持（既可直接挂载 `@verqua/mcp` 内存工具，也可通过 `@ai-sdk/mcp` 接入外部 MCP Server） | 官方提供 `@ai-sdk/vue`（`useChat` 流式状态、打断 `stop()`、重试、Tool Call 渲染） | **极低**：零额外微服务、零额外数据库，兼容 Node 与 Cloudflare Workers | **强烈推荐（首选）**。无需自研 Agent 循环，直接复用现有鉴权、RBAC、`/admin/llm` 配置与 `@verqua/mcp` |
| **Mastra** (`@mastra/core` + `@mastra/mcp`) | 开源 TS Agent 框架 | 原生支持 `@mastra/mcp` | 需通过自建 HTTP/SSE 适配或搭配 AI SDK UI | **中等**：自带 Storage/Memory/Workflows 体系，与 Verqua 双库迁移与 Workers 运行时存在重叠 | 备选（适合后续演进长周期后台多 Agent 编排时再评估） |
| **Dify / LangGraph Server / OpenHands** | 独立部署的 Python/Docker Agent 平台 | 通过远程 MCP / HTTP Tool 接入 | 需 iframe 或重做前端对接 | **高**：需额外部署 Python 服务 + 独立 DB + 同步多租户账号体系；难以做单用户 RBAC 透传 | **不推荐**：违背轻量快速接入目标，且多租户权限透传与站内交互卡片集成成本过高 |

### 1.2 最终推荐架构：Vercel AI SDK + `@verqua/mcp` 进程内零跳复用

经核对 `packages/mcp/src/index.ts`，现有 `createMcpServer(options)` 已经具备**完全解耦的传输层与依赖注入能力**：
- `TOOL_DEFINITIONS` 已包含 16 个完整 JSON Schema 工具定义；
- `createMcpServer({ baseUrl, token, fetchImpl })` 支持注入自定义 `fetchImpl` 和请求级 `token`。

因此，在 `apps/api` 中接入内置 AI 助手，只需 **~150 行装配代码**，完全不需要另起 Agent 后端进程：

```
[Vue 3 首页 AI 助手 (@ai-sdk/vue useChat)]
        │  POST /v1/platform/assistant/chat (Bearer Session Token + SSE UIMessage Stream)
        ▼
[apps/api Hono 路由层]
  1. 校验用户会话 (requireAuth) + 项目上下文 + 项目级 AI 总开关 (ai_capabilities.enabled)
  2. 从 llm_providers 表解密读取租户默认 LLM 配置 → @ai-sdk/openai-compatible
  3. 用当前请求的 Bearer Token + 进程内 app.fetch 创建请求级 McpServer 实例：
       createMcpServer({
         baseUrl: "http://verqua.internal",
         token: currentUserBearerToken,
         fetchImpl: (req, init) => app.fetch(new Request(req, init))
       })
  4. 将 McpServer.toolDefinitions 动态映射为 Vercel AI SDK tools (jsonSchema + execute)
  5. 调用 streamText({ model, system, messages, tools, stopWhen: stepCountIs(10) })
  6. 返回 result.toUIMessageStreamResponse()，完成后异步落库 agent_messages
        │
        ▼ (进程内零网络开销调用，100% 复用既有 API + RBAC + AI 能力守卫 + 审计日志)
[Verqua 核心域路由：overview / telemetry / eval / cases / rules / experiments / inbox]
```

**该架构的 4 大核心优势**：
1. **零重复开发**：Agent 循环、多步工具调用、流式输出、前端状态与中断重发全部由 Vercel AI SDK 承接；所有业务读写能力全部复用 `@verqua/mcp`。
2. **一套 MCP 双向赋能**：为内置助手在 `packages/mcp` 补齐的新工具（如建测评、查概览、查待审批），外部 Agent（Claude Code / Cursor / CLI）立刻同步获得，无双份维护成本。
3. **天然零信任权限透传**：每次对话使用当前登录用户的 Session Token 执行进程内 `app.fetch`，`viewer` 角色永远无法通过提示词注入诱导 Agent 越权建实验或改规则；项目级 AI 能力开关（`AC-02`）自动生效。
4. **复用 `/admin/llm` 零额外配置**：直接读取租户在「大模型配置」中维护的默认 Provider（OpenAI 兼容接口 / Workers AI），无需在环境变量中重复配 Key。

---

## 2. MCP 工具盘点与补齐清单（支撑「全知 + 可操作 + 出报告」）

### 2.1 现有 `@verqua/mcp` 已可直接复用的 16 个工具

| 分类 | 已有工具名（`packages/mcp/src/index.ts`） | 能力说明 | 权限等级 |
| :--- | :--- | :--- | :--- |
| 项目与审批 | `list_projects`、`list_change_requests` | 查项目列表、查生产变更单 | 只读（自动执行） |
| 遥测与坏例 | `get_query_metrics`、`list_clusters` | 查查询指标（PV/CTR/CVR/零结果）、查坏例聚类 | 只读（自动执行） |
| 评估与规则 | `get_regression_gate`、`get_eligible_options`、`get_autopilot_run`、`preview_sandbox` | 查门禁结果、查可选发布版本、查 Autopilot 进度、沙箱预演 | 只读（自动执行） |
| 写操作 / 触发任务 | `create_regression_gate`、`ingest_badcases`、`handoff_cluster`、`suggest_rules`、`auto_diagnose_query`、`start_autopilot_run`、`create_experiment`、`conclude_experiment` | 建回归门禁、录入坏例、交接聚类、生成规则建议、诊断查询、启动 Autopilot、建实验、实验结论 | 写操作（受分级确认保护，见 `HA-03`） |

### 2.2 需在 `packages/mcp` 新增的 8 个核心工具（填补首页助手能力缺口）

为满足「掌握全局搜索现状、梳理待解决问题、帮用户建测评、生成数据报告」，需在 `packages/mcp/src/index.ts`（及 `@verqua/sdk` 如需要）补充以下 8 个工具：

| 新增工具名 | 映射现有 Verqua API | 解决的核心用户诉求 | 权限等级 |
| :--- | :--- | :--- | :--- |
| `get_overview_summary` | `GET /v1/platform/overview` | 一次性获取搜索健康 KPI（含环比）、待办队列（P0/P1）、闭环漏斗瓶颈与进行中实验，回答「现在搜索整体怎么样 / 有什么急需解决的问题」 | 只读 |
| `list_approval_inbox` | `GET /v1/platform/approvals/inbox` | 获取当前所有待审批规则发布、管线发布与生产变更单 | 只读 |
| `list_eval_rounds` | `GET /v1/eval/projects/:id/rounds` | 查看历史评估轮次列表、模式与得分趋势 | 只读 |
| `get_eval_round` | `GET /v1/eval/rounds/:id` | 查看单次评估轮次的详细指标、查询分布与 AI 洞察 | 只读 |
| `create_eval_round` | `POST /v1/eval/projects/:id/rounds` | **帮用户新建测评轮次**（支持指定 `name`、`mode`: `human`/`fast_llm`/`hybrid_async`、`query_set_id` 或 `queries` 列表） | 写操作（需对话内确认） |
| `list_query_sets` | `GET /v1/platform/query-sets` | 查询项目下已有查询集，供建测评或回归门禁时自动匹配 `query_set_id` | 只读 |
| `list_rulesets` | `GET /v1/rules/rulesets` | 查看项目下规则集列表及线上生效版本，用于定位规则问题与生成治理报告 | 只读 |
| `list_experiments` | `GET /v1/experiments/experiments` | 查看实验列表、分流比例、核心 Lift 与护栏告警状态，用于生成实验与搜索周报 | 只读 |

> **数据报告生成能力说明**：Agent 组合调用 `get_overview_summary`、`get_query_metrics`、`list_clusters`、`list_eval_rounds`、`list_experiments` 后，直接基于真实返回数据输出结构化 Markdown 报告（含对比表格、核心异常归因、按 P0/P1/P2 排序的行动建议，以及指向站内对应页面的可点击链接），并支持前端一键复制 Markdown 或导出 `.md` 文件。

---

## 3. 需求明细（模块化拆解）

### HA-01：首页信息架构、路由重构与实时状态胶囊

**目标**：将首页升级为以通用 Agent 输入框为核心的「AI 助手」，同时无损保留原「搜索概览」大盘为独立页面。

**改动点**：
1. **路由（`apps/web/src/router.ts`）**：
   - 新增 `/assistant`（`name: "assistant"`, `component: AssistantHomePage`）与 `/assistant/:conversationId`（支持刷新或分享回到指定历史会话）；
   - 保留 `/overview`（`name: "overview"`, `component: OverviewPage`）完全不变；
   - `resolveLandingPath()`：非 `annotator` 用户登录后默认跳转 `/assistant`（原为 `/overview`）。
2. **导航（`apps/web/src/navigation.ts`）**：
   - `TOP_NAV` 中 `overview` 项的 `to` 改为 `/assistant`（文案保持「首页」）；
   - `SIDEBAR_NAV.overview.items` 包含 2 项：
     1. `{ id: "overview-assistant", to: "/assistant", labelKey: "nav.sidebar.overview.assistant", icon: "ChatDotRound" }`（「AI 助手」）
     2. `{ id: "overview-health", to: "/overview", labelKey: "nav.sidebar.overview.health", icon: "Odometer" }`（「搜索概览」）
   - `resolveArea(path)` 与 `isTopNavActive(item, path)` 将 `/assistant` 及 `/assistant/*` 归属到 `overview` 区域。
3. **空会话态首页布局（`apps/web/src/pages/AssistantHomePage.vue`）**：
   - **居中对话输入区**：大尺寸圆角多行输入框（`Enter` 发送、`Shift+Enter` 换行）、当前项目作用域标签（读取 `projectStore.activeProject`，支持展示「当前项目：XXX」或「全部项目」）、发送/停止按钮；
   - **1 行极简「实时状态胶囊条」**（复用 `uxOverviewApi.getOverview` 轻量摘要）：展示核心 4 项实时脉冲（`近 7 天 CTR`、`零结果率`、`待处理告警数`、`待审批数`），点击任一异常胶囊直接填充对应提问并发送，右侧提供「查看完整概览 →」跳转 `/overview`；
   - **4 张快捷场景卡片**（2×2 网格，点击即发）：
     1. 「梳理当前最紧急的搜索问题」（调用 `get_overview_summary` + `list_clusters` + `list_approval_inbox`）
     2. 「帮我新建一轮搜索效果测评」（引导确认查询集与评估模式后调用 `create_eval_round`）
     3. 「生成近 7 天搜索质量数据报告」（聚合指标、坏例与实验输出结构化报告）
     4. 「诊断高频零结果查询并给出规则建议」（查询高零结果词并执行诊断/预演）
   - **项目 AI 关闭或未配 LLM 降级态**：若当前项目 `ai_capabilities.enabled === false` 或组织未配置 LLM，输入框置灰并展示清晰引导条（管理员可直达 `/admin/projects` 或 `/admin/llm`，同时保留「查看搜索概览 →」入口）。

**❌ 禁止反例**：
- 禁止把完整 `OverviewPage.vue` 的 4 大卡片直接堆在对话输入框下方导致双滚动冲突；
- 禁止删除或破坏 `/overview` 路由及其现有测试用例；
- 禁止在任何标题或按钮文案中使用「驾驶舱」「工作台」「中心」。

---

### HA-02：`packages/mcp` 工具补齐与进程内适配层

**目标**：扩展 `packages/mcp` 覆盖全量只读洞察与测评创建能力，并封装 `packages/mcp` 到 Vercel AI SDK 的通用桥接工具。

**改动点**：
1. **`packages/mcp/src/index.ts`**：
   - 在 `MCP_TOOLS`、`TOOL_DEFINITIONS` 与 `callTool()` 中新增 `HA` 第 2.2 节列出的 8 个工具（总数从 16 增至 24）；
   - 为每个工具补充 `riskLevel: "read" | "write_confirm" | "restricted"` 元数据字段（只读工具自动执行；写操作工具标记为需确认；生产审批/激活类不暴露自动执行）。
2. **`apps/api/src/assistant/mcp-bridge.ts`（薄桥接层）**：
   - 提供 `createVerquaAgentTools({ app, token, projectId, allowedCapabilities })`：
     - 使用 `createMcpServer({ baseUrl: "http://verqua.internal", token, fetchImpl: (input, init) => app.fetch(new Request(input, init)) })`；
     - 将 `TOOL_DEFINITIONS` 映射为 Vercel AI SDK `tool()` 对象（使用 `jsonSchema()` 转换 `inputSchema`）；
     - 自动向支持 `project_id` 的工具注入当前默认 `projectId`（用户明确指定其他项目时允许覆盖）；
     - 工具执行异常时捕获 HTTP 状态码（如 `403 ai_capability_disabled`、`403 insufficient_role`、`422`），返回结构化错误信息给模型，由模型向用户用中文/英文自然解释原因。

---

### HA-03：基于 Vercel AI SDK 的流式对话后端与分级安全确认

**目标**：在 `apps/api` 中挂载标准化流式对话端点，直接复用 Vercel AI SDK 处理多步推理、流式响应与工具确认。

**依赖引入**：
- `apps/api/package.json`：新增 `ai`、`@ai-sdk/openai-compatible`、`@verqua/mcp: "workspace:*"`；
- `apps/web/package.json`：新增 `ai`、`@ai-sdk/vue`（以及轻量 Markdown 渲染器如 `marked` + `dompurify` 或 `markdown-it` 防 XSS）。

**后端端点清单（挂载于 `/v1/platform/assistant/*` 与 `/api/platform/assistant/*`）**：
1. `POST /v1/platform/assistant/chat`：
   - 鉴权：`requireAuth`；
   - 入参：`{ conversation_id?: string, project_id?: string | null, messages: UIMessage[] }`；
   - 前置校验：
     - 若指定了单项目，调用 `getProjectAiCapabilities` 校验 `capabilities.enabled === true`，否则返回 `403 { error: "ai_capability_disabled", project_id, capability: "assistant", master_disabled: true }`；
     - 从 `llm_providers` 读取租户默认 Provider 并解密 `encrypted_api_key`（若未配置，回退 `deps.llmClient` 或返回 `503 { error: "llm_not_configured" }`）；
   - 执行：构建带当前项目上下文、日期时间、用户角色与安全守则的 System Prompt，调用 Vercel AI SDK `streamText({ model, system, messages, tools, stopWhen: stepCountIs(10) })`，返回 `toUIMessageStreamResponse()`；
   - 落库：在 `onFinish` 回调中持久化用户消息、助手回复与工具调用摘要到 `agent_conversations` / `agent_messages`。
2. `GET /v1/platform/assistant/conversations`：分页列出当前用户在当前租户下的历史对话列表（按 `updated_at DESC` 排序，支持按 `project_id` 筛选）。
3. `GET /v1/platform/assistant/conversations/:id`：获取单条会话的完整消息列表。
4. `DELETE /v1/platform/assistant/conversations/:id`：删除指定会话（仅限本人或管理员）。

**写操作分级确认机制（Human-in-the-Loop）**：
- **L0 只读查询工具**（15 个，如 `get_overview_summary`、`get_query_metrics`、`list_clusters`、`list_eval_rounds`、`list_experiments`、`preview_sandbox` 等）：在服务端 `streamText` 循环中自动执行，前端以可折叠「工具调用步骤条」展示执行进度与耗时。
- **L1 写操作工具**（`create_eval_round`、`create_regression_gate`、`auto_diagnose_query`、`start_autopilot_run`、`suggest_rules`、`ingest_badcases`、`handoff_cluster`、`create_experiment`）：
  - 利用 Vercel AI SDK 的工具审批机制（`needsApproval: true` 或前端拦截确认卡片）：模型生成工具调用参数后**暂停执行**，前端渲染结构化「操作确认卡片」（展示操作名称、目标项目、关键参数摘要、风险提示）；
  - 用户点击「确认执行」后才真正调用工具并继续流式总结；点击「取消」则向模型返回取消结果，由模型调整方案或结束。
- **L2 生产高风险变更**（规则集/管线生产激活、审批通过变更单、`conclude_experiment` 结项）：
  - 助手默认**不自动执行**；若用户要求发布/审批，助手引导至对应审批页（`/inbox` 或 `/rules/releases`）或说明需由项目管理员人工确认。

---

### HA-04：对话持久化表结构（双库 5 处强同步）

在 `packages/platform` 新增两张轻量表：

1. **`agent_conversations`**：
   - `id` (`text PRIMARY KEY`)
   - `tenant_id` (`text NOT NULL REFERENCES tenants(id)`)
   - `project_id` (`text REFERENCES projects(id)`) — 可空（全部项目视角）
   - `user_id` (`text NOT NULL REFERENCES users(id)`)
   - `title` (`text NOT NULL`) — 默认取首条用户消息前 40 字，支持后续重命名
   - `created_at` (`text NOT NULL`)
   - `updated_at` (`text NOT NULL`)
   - 索引：`(tenant_id, user_id, updated_at)`
2. **`agent_messages`**：
   - `id` (`text PRIMARY KEY`)
   - `tenant_id` (`text NOT NULL`)
   - `conversation_id` (`text NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE`)
   - `role` (`text NOT NULL`) — `'user' | 'assistant' | 'system'`
   - `parts_json` (`text NOT NULL DEFAULT '[]'`) — 完整保存 Vercel AI SDK `UIMessage.parts`（文本 + 工具调用 + 确认状态），刷新页面可 100% 还原渲染
   - `usage_json` (`text`) — 可选记录 prompt/completion tokens 便于后续成本统计
   - `created_at` (`text NOT NULL`)
   - 索引：`(conversation_id, created_at)`

> **强约束**：上述两张表必须同步写入 `schema.sqlite.ts`、`schema.pg.ts`、`drizzle/0001_init.sql`、`drizzle-pg/0001_init.sql`、`migrations.ts`，并通过 `pnpm build:pg`。

---

### HA-05：前端对话体验与富文本报告渲染（`@ai-sdk/vue`）

**涉及文件**：
- `apps/web/src/pages/AssistantHomePage.vue`（主页面）
- `apps/web/src/components/assistant/AssistantMessageList.vue`（消息流渲染）
- `apps/web/src/components/assistant/AssistantToolStepCard.vue`（折叠工具调用过程与 L1 操作确认卡片）
- `apps/web/src/components/assistant/AssistantHistoryPopover.vue`（顶部轻量历史会话切换，避免破坏现有全局侧边栏双层结构）

**关键体验要求**：
1. **流式状态完整覆盖**：基于 `@ai-sdk/vue` 的 `useChat`（自定义 `DefaultChatTransport` 注入 Bearer Token 与 `project_id`），支持 `submitted`（思考中）、`streaming`（逐字输出 + 停止生成按钮 `stop()`）、`error`（错误重试 `regenerate()`）。
2. **工具调用透明可观测**：每次只读工具调用显示紧凑状态行（例如「已查询近 7 天搜索指标 · 120ms」），默认折叠原始 JSON，点击可展开排查。
3. **报告展示与导出**：支持渲染完整 Markdown（标题、列表、对比表格、代码块、站内路由链接点击走 Vue Router 无刷新跳转），并在每条包含表格或长报告的助手消息底部提供「复制 Markdown」与「导出 `.md` 报告」按钮。
4. **新建对话与历史切换**：对话态顶部提供「新对话」按钮与「历史会话」下拉/弹窗列表，切换项目时在输入框上方清晰提示上下文已切换，不强行清空当前正在阅读的报告。

---

### HA-06：国际化（i18n）与测试验收标准

**i18n 核心 Key（`zh-CN.ts` / `en-US.ts` 严格镜像）**：
- `nav.sidebar.overview.assistant`：`AI 助手` / `AI Assistant`
- `nav.sidebar.overview.health`：`搜索概览` / `Search Overview`
- `assistant.title`：`AI 助手` / `AI Assistant`
- `assistant.placeholder`：`问我任何搜索数据、坏例问题，或让我帮你新建测评与生成报告…` / `Ask about search metrics, bad cases, or let me create an eval round or report...`
- `assistant.newChat`、`assistant.history`、`assistant.stop`、`assistant.regenerate`、`assistant.copyMarkdown`、`assistant.exportReport`
- `assistant.pulse.*`（实时状态胶囊：`ctr`、`zeroResult`、`alerts`、`approvals`、`viewFullOverview`）
- `assistant.prompts.*`（4 个快捷场景卡片标题与默认提问词）
- `assistant.toolApproval.*`（操作确认卡片：`title`、`confirm`、`cancel`、`cancelled`、`executed`）
- `assistant.errors.*`（`aiDisabled`、`llmNotConfigured`、`streamFailed`）

**测试与验收清单**：
1. **`packages/mcp/test/mcp.test.ts`**：补齐 8 个新增 MCP 工具的 schema 与 `callTool` 单元测试（24 个工具全覆盖）。
2. **`packages/platform/test/`**：验证 `agent_conversations` / `agent_messages` 双库建表与 `pnpm build:pg` 通过。
3. **`apps/api/test/assistant.test.ts`**（新增）：
   - 校验未配置 LLM 返回 `503 llm_not_configured`；
   - 校验项目关闭 `ai_capabilities.enabled` 返回 `403 ai_capability_disabled`；
   - 校验 `viewer` 用户无法通过助手执行 `create_eval_round`（权限透传返回 403）；
   - 使用 Mock LLM Provider 验证多步只读工具调用流式输出与会话落库 CRUD。
4. **`apps/web/src/`**：
   - 新增 `assistant.test.ts`：覆盖空态渲染、实时状态胶囊、快捷提问发送、L1 工具确认卡片（确认/取消）、AI 禁用降级提示与历史会话切换；
   - 回归更新 `navigation.test.ts`、`pages.test.ts`、`i18n.test.ts`、`terminology.test.ts`、`global-ux-standards.test.ts` 全绿。

---

## 4. OpenSpec 分阶段实施计划

建议按 2 个独立 OpenSpec Change 递进落地（降低单次变更风险）：

### Change 1：`expand-mcp-tools-and-assistant-backend`（后端与 MCP 底座）
- [ ] Phase 1.1：`packages/mcp` 新增 8 个工具与 `riskLevel` 元数据，补齐单元测试
- [ ] Phase 1.2：`packages/platform` 新增 `agent_conversations` / `agent_messages` 表（双库 5 处同步 + `pnpm build:pg`）
- [ ] Phase 1.3：`apps/api` 引入 `ai` + `@ai-sdk/openai-compatible`，实现 `mcp-bridge.ts` 与 `/v1/platform/assistant/*` 流式对话及会话 CRUD 路由，补齐后端单测

### Change 2：`home-ai-assistant-ui`（首页 AI 助手与导航升级）
- [ ] Phase 2.1：`apps/web` 引入 `ai` + `@ai-sdk/vue`，完成 `/assistant` 路由与「首页 → AI 助手 / 搜索概览」双项侧边栏调整
- [ ] Phase 2.2：实现 `AssistantHomePage.vue`（空态居中输入框 + 实时状态胶囊 + 4 快捷卡片 + 流式对话画布 + L1 工具确认卡片 + Markdown 报告导出）
- [ ] Phase 2.3：补齐 `zh-CN.ts` / `en-US.ts` 镜像文案并跑通前端全量单测与 UX 门禁
