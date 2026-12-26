# Verqua 对外搜索服务接入与开放接口对接需求文档

- **文档状态**：正式需求（Agent 可直接按阶段实施）
- **适用范围**：`apps/gateway`、`apps/api`、`apps/web`、`packages/sdk`
- **关联文档**：
  - `apps/gateway/src/app.ts`（现有网关对外路由实现）
  - `packages/sdk/src/client.ts`（现有 `@verqua/sdk` 客户端）
  - `docs/ui-consistency-and-style-polish-requirements.md`（前端组件与样式统一规范）

---

## 1. 背景与现状断层

Verqua 的搜索网关（`apps/gateway/src/app.ts`）已经实现了完整的对外服务接口，支持单项目默认路由与多项目隔离路由（`/v1/projects/:projectSlug/...`），覆盖主搜索、搜索补全、AI 回答（JSON / SSE）与点击转化行为回传。但在当前产品闭环中，**缺少面向业务研发方的“服务接入与对接中心”**，具体存在 4 处断层：

1. **控制台零展示**：全站前端 `apps/web/src` 中没有任何页面列出 Verqua 对外提供的搜索接口地址、请求/响应结构或接入示例（`/v1/search` 仅在配置上游连接器的占位符中出现过）。
2. **管理入口割裂**：
   - `AdminGatewaysPage.vue` 仅展示网关在线节点、心跳、Fail-Open 率与清缓存按钮；
   - `AdminProjectsPage.vue` 仅管理项目 `slug`、连接器与 AI 能力开关，没有“查看本项目接入方式”的入口；
   - `AdminTokensPage.vue` 仅管理控制面 API Token（`delivery:read`、`experiments:read` 等），与搜索数据面调用脱节；
   - `AdminTelemetryPage.vue` 仅在创建 Ingest Key 的一次性弹窗里闪现过一段遥测 SDK 代码，关闭后无法再次查看。
3. **网关数据面缺少业务侧鉴权**：`apps/gateway/src/app.ts` 目前仅在 `/internal/*` 校验了 `internalToken`，而 `/v1/search`、`/v1/suggest`、`/v1/ai-answer(/stream)`、`/v1/events/*` 尚无项目级 API Key 鉴权机制，难以直接交付给多业务线或跨网段调用。
4. **SDK 能力滞后于网关**：`packages/sdk/src/client.ts` 已封装 `search()` 与实验事件上报，但尚未支持 `projectSlug` 自动拼接多项目路径，也未封装新增的 `suggest()`、`aiAnswer()` 与 `streamAiAnswer()`。

**建设目标**：让业务方在 Verqua 控制台打开一个页面，5 分钟内就能拿到当前项目的**完整接口地址、鉴权 Key、可复制的多语言对接代码、核心字段契约**，并能当场发一条测试请求验证联通。

---

## 2. 现有网关对外接口盘点（事实基准）

以下接口均已在 `apps/gateway/src/app.ts` 实现，接入中心直接以此为唯一权威契约：

| 能力 | 默认项目路径 | 多项目路径（推荐对外展示） | 方法 | 核心输入 / 输出特点 |
| :--- | :--- | :--- | :--- | :--- |
| **主搜索（SERP）** | `/v1/search` | `/v1/projects/:slug/search` | `POST` | 必填 `query`；可选 `top_k` (1–100)、`offset`、`cursor`、`session_id`、`filters`、`boost_clauses`、`exclude_item_ids`、`user_context`、`extra`。响应头返回 `x-searchlab-trace-id`，响应体返回 `items`、`total`、`meta`（含 `took_ms`、`ruleset_version`、实验归因、`ai_answer` 票据、`warnings`） |
| **搜索补全** | `/v1/suggest` | `/v1/projects/:slug/suggest` | `POST` | 必填 `prefix`；可选 `limit` (1–20)、`locale`、`user_context`。独立低延迟通道，不阻塞主搜 |
| **AI 回答（流式 SSE）** | `/v1/ai-answer/stream` | `/v1/projects/:slug/ai-answer/stream` | `POST` | 必填 `answer_token`（来自主搜 `meta.ai_answer`）或非空 `query`；返回 `text/event-stream`，依次推送 `meta` / `delta` / `citation` / `abstain` / `done` 事件 |
| **AI 回答（同步 JSON）** | `/v1/ai-answer` | `/v1/projects/:slug/ai-answer` | `POST` | 同上，返回完整 JSON（含 `answer_text`、`citations`、`abstained`、`ttft_ms`、`total_ms`） |
| **点击回传** | `/v1/events/click` | `/v1/projects/:slug/events/click` | `POST` | 传主搜返回的 `trace_id`（或 `experiment_id + variant_key + rank + item_id`）及 `item_id`、`rank`（≥1），返回 `202` 并自动归因到实验桶 |
| **转化回传** | `/v1/events/conversion` | `/v1/projects/:slug/events/conversion` | `POST` | 同点击回传，可选 `value`、`props` |
| **健康 / 就绪探针** | `/healthz`、`/readyz` | — | `GET` | `/readyz` 返回适配器健康状态及生效中的 `config_version` / `ruleset_version` / `blocklist_version` |

---

## 3. 产品信息架构与页面入口

遵循精简导航原则，**不新增一级顶部导航**，复用现有「系统管理 → 基础设施」结构：

1. **升级 `AdminGatewaysPage.vue`（`/admin/gateways`）为双 Tab 结构**（菜单文案更新为 `网关与服务接入`）：
   - **Tab 1：`服务接入（Integration）`**（默认 Tab，面向业务研发与管理员）：展示当前选定项目的完整接口清单、Search API Key 管理、分场景对接代码示例、字段与错误码说明、在线连通性试调。
   - **Tab 2：`网关节点（Nodes）`**（原页面内容）：展示已注册的在线网关节点、心跳、版本分布、Fail-Open 率与手动清理缓存。
2. **项目列表快捷入口（`AdminProjectsPage.vue`）**：
   - 在项目表格的操作列新增「接入指南」按钮，点击跳转 `/admin/gateways?tab=integration&project=<slug>`，自动定位到该项目的接入配置。
3. **组件可复用设计**：
   - 接入指南核心内容封装为独立组件 `apps/web/src/components/admin/GatewayIntegrationPanel.vue`，便于后续在「效果沙盒（`RulesSandboxPage.vue`）」右上角以抽屉方式复用，方便非管理员角色（`editor` / `viewer`）查看接入文档。

---

## 4. 功能详细设计

### M1：网关 Base URL 配置与项目级接口清单（Endpoint Directory）

#### 4.1 Base URL 解析优先级
1. **组织/项目级配置的统一入口地址**：新增可选配置字段 `gateway_public_url`（支持在接入页顶部行内编辑并保存至项目或组织设置，如内网负载均衡域名或公网网关入口）。
2. **自动回退**：若未手动配置，则从 `platformApi.listGateways()` 返回的在线节点中，优先匹配包含当前 `project.slug` 的在线节点 `host`；若无在线节点，回退本地默认端口 `127.0.0.1:8787` 并显示轻提示“尚未检测到在线网关节点，当前展示本地默认地址”。
3. **临时覆盖预览**：接入页允许用户输入临时 `<GATEWAY_BASE_URL>`（不污染持久化配置），下方所有端点与代码示例实时联动刷新。

#### 4.2 动态接口清单卡片
按当前选中的项目 `slug`（来自顶栏项目切换器或 URL `?project=<slug>`）动态渲染接口列表，每条包含：Method 标签、完整可复制 URL、一句话用途、一键复制按钮。
- **必显项**：主搜索 `POST {baseUrl}/v1/projects/{slug}/search`、点击回传 `POST {baseUrl}/v1/projects/{slug}/events/click`、转化回传 `POST {baseUrl}/v1/projects/{slug}/events/conversion`、就绪检查 `GET {baseUrl}/readyz`。
- **按能力开关条件显隐**：
  - **搜索补全**：默认展示 `POST {baseUrl}/v1/projects/{slug}/suggest`；若该项目未启用补全，旁注轻标签「未启用（前往配置）」并链接 `/rules/suggest`。
  - **AI 回答**：仅当项目 `ai_capabilities.enabled && ai_capabilities.search_ai_answer` 为 `true` 时展示 `POST .../ai-answer/stream` 与 `POST .../ai-answer`；未开启时**完全隐藏**，遵循 AI 回答零干扰原则。
- 提供「单项目默认路由说明」折叠提示：说明当网关仅挂载默认项目时，也可使用简写路径 `/v1/search`（无需 `projects/:slug` 前缀）。

---

### M2：分场景对接代码示例与契约速查

#### 4.3 场景化代码标签页
提供 4 个场景 Tab（未开启 AI 回答时隐藏场景 3），每个场景支持 **`cURL` / `TypeScript (@verqua/sdk)` / `Python (requests/httpx)`** 三语言切换与一键复制：

1. **场景 1：主搜索（SERP）**
   - 展示传参：`query`、`top_k`、`offset`、`filters`、`user_context: { user_id, session_id }` 及请求头 `X-SearchLab-Trace-Id`（可选透传）、`Authorization: Bearer <SEARCH_API_KEY>`（启用鉴权时自动带出，未启用时以注释提示）。
   - 展示关键返回字段注释：`items[]`、`total`、`meta.took_ms`、`meta.ruleset_version`、`meta.experiment`、`meta.ai_answer.answer_token`、`meta.warnings`。
2. **场景 2：点击与转化回传（自动实验归因）**
   - 强调**业务方无需自行计算实验分桶**：只需把主搜索响应头 `x-searchlab-trace-id`（或响应体中的 `trace_id`）连同 `item_id`、`rank` 回传至 `/v1/projects/{slug}/events/click`（转化同理传 `value` 至 `/events/conversion`），网关会自动关联对应实验与变体。
3. **场景 3：AI 回答异步流式渲染（仅开启 `search_ai_answer` 时显示）**
   - 完整演示两步法：先同步调用 `/v1/projects/{slug}/search` 渲染 SERP 并检查 `meta.ai_answer?.eligible` 与 `answer_token`，再异步 POST `/v1/projects/{slug}/ai-answer/stream` 消费 SSE 事件（`meta` → `delta` → `citation` → `done` / `abstain`）。
4. **场景 4：搜索补全（Suggest）**
   - 演示输入框防抖（150–250ms）调用 `/v1/projects/{slug}/suggest`（`prefix`、`limit: 8`）。

#### 4.4 精简契约与容错约定折叠区
- **请求/响应核心字段表**：列出主搜索最常用的 8–10 个字段、类型、是否必填与示例值。
- **状态码与 Fail-Open 行为说明**：
  - `200`：成功（即使规则服务/实验服务异常，网关也会 Fail-Open 放行上游主搜并在 `meta.warnings` 中记录，不阻塞业务）。
  - `400 INVALID_REQUEST`：参数校验失败。
  - `401 UNAUTHORIZED` / `403 PROJECT_FORBIDDEN`：Search API Key 缺失、失效或无权访问该项目。
  - `404 PROJECT_NOT_FOUND`：项目 `slug` 未挂载到当前网关。
  - `502 / 504`：上游搜索引擎连接异常或超时。

---

### M3：在线连通性试调（Quick Try-It）

在接入页内提供轻量试调面板（让业务方不切终端就能验证接口通畅）：
- 输入项：`query`（默认给一个示例词）、`top_k`（默认 `5`）、可选 `Search API Key`（开启鉴权时）。
- **执行链路**：由控制面后端提供代理接口 `POST /v1/platform/gateways/test-search`（避免浏览器跨域 CORS 与内网网关不可直连问题），由 `apps/api` 转发至目标网关的 `/v1/projects/:slug/search`。必须做 SSRF 防护：仅允许转发至已注册的在线网关节点 `host` 或项目/组织已保存的 `gateway_public_url`。
- **返回展示**：
  - 顶部状态条：HTTP Status、`took_ms`、`x-searchlab-trace-id`、`ruleset_version`、命中实验变体（若有）、是否触发 `ai_answer_ticket`。
  - 下方折叠展示格式化后的原始 JSON 响应，支持一键复制，并提供「在效果沙盒中深度调试 →」链接跳转 `/rules/sandbox`。

---

### M4：网关项目级 Search API Key 鉴权（向后兼容、可配置开关）

#### 4.5 为什么独立于控制面 API Token
现有 `AdminTokensPage.vue` 签发的 `api_tokens` 面向控制面管理接口（`delivery:read`、`experiments:write`、`admin` 等），属于平台运维凭证。对外给业务方调用搜索网关的凭证应与控制面隔离，做到**最小权限 + 项目级隔离 + 独立轮换吊销**。

#### 4.6 数据模型与控制面 API（`apps/api`）
1. **新增数据表 `search_api_keys`**（SQLite / Postgres 同步迁移）：
   - `id` (TEXT PK)
   - `org_id` (TEXT NOT NULL)
   - `project_id` (TEXT NOT NULL，绑定单个项目)
   - `name` (TEXT NOT NULL，例如「App 端主搜线上 Key」)
   - `key_prefix` (TEXT NOT NULL，如 `vq_live_xxxx`)
   - `key_hash` (TEXT NOT NULL，SHA-256 哈希，不存明文)
   - `scopes` (TEXT JSON，默认 `["search", "suggest", "ai_answer", "events"]`)
   - `expires_at` (TEXT NULL)
   - `revoked_at` (TEXT NULL)
   - `last_used_at` (TEXT NULL)
   - `created_by` (TEXT)
   - `created_at` (TEXT NOT NULL)
2. **控制面管理接口**（需 `admin` 或该项目 `project_admin` 权限）：
   - `GET /v1/platform/projects/:projectId/search-keys`：列出当前项目的 Key（仅返回前缀、状态、权限、过期时间）。
   - `POST /v1/platform/projects/:projectId/search-keys`：签发新 Key，仅本次响应返回明文 `vq_live_<32字节随机串>`。
   - `DELETE /v1/platform/projects/:projectId/search-keys/:keyId`：吊销 Key，并触发已注册在线网关缓存失效。
3. **网关热拉取下发接口**（供网关携带 `deliveryToken` 轮询）：
   - `GET /v1/rules/delivery/search-keys/active?project_id=...`（或 `/v1/platform/delivery/search-keys/active`）：返回未吊销且未过期的 `{ key_hash, project_slug, scopes, expires_at }[]` 及 `etag` / `version`，支持轻量轮询。

#### 4.7 网关鉴权中间件（`apps/gateway`）
1. **配置项（`apps/gateway/src/config.ts`）**：
   - `server.authMode`: `"none" | "optional" | "required"`，**默认值 `"none"`**（确保现有无鉴权内网部署 100% 向后兼容）。
   - 支持环境变量 `GATEWAY_AUTH_MODE` 以及静态配置 `projects.<slug>.apiKeys?: string[]`（方便无控制面独立部署模式）。
2. **请求校验规则（`apps/gateway/src/app.ts`）**：
   - 保护路由：`/v1/search`、`/v1/suggest`、`/v1/ai-answer`、`/v1/ai-answer/stream`、`/v1/events/click`、`/v1/events/conversion` 及其 `/v1/projects/:projectSlug/*` 变体。
   - 放行路由：`/healthz`、`/readyz`（探针免鉴权）；`/internal/*` 继续沿用 `internalToken`。
   - 提取顺序：`Authorization: Bearer <key>` → `X-Verqua-Api-Key: <key>`。
   - 校验逻辑：计算 SHA-256 并在内存中做常量时间比对；若 Key 存在但归属其他项目返回 `403 PROJECT_FORBIDDEN`；若 `authMode === "required"` 且缺失/无效/已过期返回 `401 UNAUTHORIZED`；若 `authMode === "optional"` 且无效则记录 `warn` 日志并按策略放行（便于灰度切流）。
   - **Fail-Open 原则**：网关启动后若控制面短暂不可达，继续使用本地已缓存的 Key 哈希集合进行校验，不因控制面抖动中断线上搜索。

---

### M5：`@verqua/sdk` 对齐补全（`packages/sdk`）

在 `packages/sdk/src/client.ts` 中补齐与网关一致的调用能力，保持现有方法签名 100% 向后兼容：

1. **构造参数扩展（`VerquaClientOptions`）**：
   - 新增 `projectSlug?: string`：配置后，`search()`、`suggest()`、`aiAnswer()`、`streamAiAnswer()`、`trackGatewayClick()`、`trackGatewayConversion()` 自动路由至 `/v1/projects/${projectSlug}/...`；未配置时沿用默认路径 `/v1/...`。
   - 新增 `apiKey?: string`：若未传 `token`，自动注入 `X-Verqua-Api-Key` 或 `Authorization: Bearer` 请求头。
2. **新增方法**：
   - `suggest(request: SuggestRequest): Promise<SuggestResponse>` → `POST /v1/(projects/:slug/)suggest`
   - `aiAnswer(request: AiAnswerRequest): Promise<AiAnswerResponse>` → `POST /v1/(projects/:slug/)ai-answer`
   - `streamAiAnswer(request: AiAnswerRequest): AsyncGenerator<AiAnswerSseEvent>` → `POST /v1/(projects/:slug/)ai-answer/stream`，内置 SSE 行解析与超时取消支持。
   - `trackGatewayClick(input: { trace_id: string; item_id: string; rank: number; props?: Record<string, unknown> })` → `POST /v1/(projects/:slug/)events/click`
   - `trackGatewayConversion(input: { trace_id: string; item_id?: string; rank?: number; value?: number; props?: Record<string, unknown> })` → `POST /v1/(projects/:slug/)events/conversion`

---

## 5. 分阶段实施计划与验收标准

| 阶段 | 交付范围 | 核心改动文件 | 验收标准 |
| :--- | :--- | :--- | :--- |
| **Phase 1：前端服务接入中心 + 在线试调** | 升级 `AdminGatewaysPage` 为双 Tab；新增 `GatewayIntegrationPanel.vue`（接口清单、3 语言代码示例、字段与错误码速查、在线试调）；`AdminProjectsPage` 增加「接入指南」快捷跳转；支持项目级 `gateway_public_url` 配置与后端试调代理 | `apps/web/src/pages/admin/AdminGatewaysPage.vue`、`apps/web/src/components/admin/GatewayIntegrationPanel.vue`、`apps/web/src/pages/admin/AdminProjectsPage.vue`、`apps/api` 项目设置与试调路由 | 1. 切换项目时所有 URL 和示例代码中的 `:slug` 自动更新；2. 关闭 `search_ai_answer` 的项目不显示 AI 回答区块；3. 在接入页输入 query 点击测试可返回真实 SERP JSON 与 `x-searchlab-trace-id`；4. 全部使用 `<ElSelect>` / `<ElInput>` / `<ElButton>` |
| **Phase 2：`@verqua/sdk` 能力对齐** | 补齐 `projectSlug`、`apiKey`、`suggest()`、`aiAnswer()`、`streamAiAnswer()`、`trackGatewayClick/Conversion()` 及单测 | `packages/sdk/src/client.ts`、`packages/sdk/src/index.ts`、`packages/sdk/test/sdk.test.ts` | 1. 接入页展示的 TS SDK 示例代码可直接运行通过；2. SSE 流式解析覆盖 `meta` / `delta` / `citation` / `abstain` / `done` 全部事件单测 |
| **Phase 3：网关项目级 Search API Key 鉴权** | `search_api_keys` 数据表与 CRUD API；下发端点与网关热轮询缓存；网关 `authMode` 中间件；前端接入页内置 Key 签发/复制/吊销卡片 | `apps/api`（DB 迁移 + 路由）、`apps/gateway/src/config.ts`、`apps/gateway/src/app.ts`、`apps/gateway/src/bootstrap.ts`、`GatewayIntegrationPanel.vue` | 1. `authMode=none`（默认）时现有全部集成测试零回归；2. `authMode=required` 时无 Key 返回 `401`、跨项目 Key 返回 `403`、合法 Key 返回 `200`；3. 吊销 Key 后在缓存刷新周期内或手动失效后立即拒绝请求 |

---

## 6. 回归与验证命令

每个阶段完成后执行：

```bash
# 网关单测（含新增鉴权与路由测试）
pnpm --filter @verqua/gateway test

# SDK 单测（含多项目路由、suggest、aiAnswer SSE 测试）
pnpm --filter @verqua/sdk test

# 控制面 API 与前端类型检查/构建
pnpm --filter @verqua/api test
pnpm --filter web typecheck && pnpm --filter web build
```
