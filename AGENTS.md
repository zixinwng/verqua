# Verqua — AGENTS.md

## 项目概览与技术栈
- **定位**：Verqua 是将 SearchLab 体系下的 5 个独立项目（`QueryJudge`、`CaseLoop`、`RulePilot`、`TrafficLab`、`SearchGateway`）整合为单一产品的一体化搜索质量平台，覆盖「离线评估 → Badcase 治理 → 规则生成与沙箱回放 → 线上实验分流 → 线上搜索接管」闭环。
  - **模块边界**：`eval`（继承 QueryJudge：评估、质检、LLM 预标注、回归门禁）、`cases`（继承 CaseLoop：Badcase 收集/分诊/闭环）、`rules`（继承 RulePilot：规则生成/编译/校验/交付）、`experiments`（继承 TrafficLab：实验分流/遥测/分析）、`gateway`（继承 SearchGateway：运行时内核/适配器/演示搜索/在线 HTTP 接管层，作为平台数据面基础设施而非租户可开关模块）。
  - **架构基线**：详见 [`openspec/specs/verqua-architecture.md`](./openspec/specs/verqua-architecture.md)。
- **已锁定架构决策**：
  1. **数据库方言**：同时支持 **SQLite / Cloudflare D1** 与 **PostgreSQL**，继承 QueryJudge 的 `drizzle/` + `drizzle-pg/` 与 `pnpm build:pg` 校验机制。
  2. **前端 UI 与导航**：Wave 6A 起采用双层 UI 架构 —— Verqua 搜索域 `ui-kit`（`AppShell`、设计 Tokens、`MetricTile`/`CoverageBar`/`CascadeFunnel`/`DiffPanel`/`AiInsightCard` 等搜索域组件） + Element Plus（`element-plus`、`@element-plus/icons-vue`，`ui-kit/el-overrides.css` 将 Element Plus CSS 变量映射至 `tokens.css` 与 `html.dark`）；采用「顶部 Nav 一级菜单（模块切换）+ 左侧 Sidebar 二级菜单（模块内页面）」，Admin 入口仅对 owner/admin 角色可见并由 `meta.admin` 路由守卫强制校验。
  3. **模块化开关**：租户级 `enabled_modules`（`eval | cases | rules | experiments`）同时作用于顶部 Nav 显示、前端路由守卫、后端 API 中间件与内部事件总线（含订阅者所属模块校验）。
  4. **历史数据与 Demo**：不迁移旧库历史数据，采用全新基线 Schema（`0001_init`）；Demo 数据后续单独策划。
- **技术栈**：pnpm `10.30.3` Monorepo、TypeScript `5.9`（`strict` + project references，`ES2022` / `NodeNext`）、Hono `5.x` + `@hono/node-server`、`yaml`、Drizzle ORM（SQLite/D1 与 PostgreSQL 双方言）、Vue 3 + Pinia + Vue I18n + 双层 UI（`ui-kit` + Element Plus）、Vitest `3.x`、Node.js `>=22.12`。数据面（`@verqua/shared` / `@verqua/runtime` / `@verqua/adapters` / `@verqua/demo-search` / `@verqua/gateway`）为纯 TS 零 Node 专属依赖内核，兼容 Node 22、Cloudflare Workers 与浏览器沙箱。
- **当前状态**（2026-12-16）：**Wave 6E 完成（Wave 0–6D 基线之上）**：完成 Experiments AI 闭环与全栈验证 UI —— 实验列表页新增实验层管理抽屉（`GET/POST /layers`，名称/描述/盐值）与实验层筛选下拉；实验表格展示状态徽标、所属实验层、流量区间（`range_start-range_end`）、结题结论徽标、草稿实验「启动」操作（`POST /experiments/:id/start`）与 `/experiments/:id` 行链接。AI 建实验向导支持 `ruleset_version` / `query_set` / `cluster_id` 路由参数预填与上下文提示、AI 实验规划（`POST /ai/plan`，可选规则版本与主指标，使用 `AiInsightCard` 展示假设/分流单元/流量占比/分组/零结果护栏阈值/分析参数/理由/风险/来源）、「将 AI 方案填入表单」一键回填、强校验创建表单（`POST /experiments`：实验层下拉必填、名称/描述/分流单元/流量区间/零结果护栏/查询集 JSON 与标签、动态 `variants[]` 编辑器默认 `control`/`treatment` 各 50% 并校验非空且恰好 1 个对照组，支持分组级规则版本）。新增实验详情页 `/experiments/:id`（`meta.module = "experiments"`）：状态徽标、启动与刷新操作、`GET /report` 指标卡（曝光/CTR/转化率/零结果护栏）与分组对比表（曝光、点击、CTR、转化、转化率、零结果护栏状态）及系统建议结论、`GET /alerts` 护栏告警明细（`alert_type`/`severity`/`variant_key`/`message`/`suggested_conclusion`）、AI 结题解读 `AiInsightCard`（`POST /ai/interpret` 携带确定性报告标识与护栏/SRM/样本量标记，展示建议、置信度、来源与理由，支持「采纳建议」预填人工确认结题弹窗）、人工确认结题弹窗（`POST /conclusions`：结论/分组/必填原因/`human_confirmed: true`、可选证据 JSON 与 `cluster_ids` 写入 evidence 并透传顶层，驱动 Cases 状态更新）以及「发送到评测验证」入口（携带实验/护栏/查询上下文跳转 `/eval/rounds` 并预填验证轮次向导）。修复护栏页 `alert_type` 字段渲染并展示实验名称、严重程度徽标、分组、消息、建议结论与实验详情链接；`RoundCreateWizard` 新增 `defaultName` 与 `prefillQueries` 支持以承接实验异常上下文。保留 Wave 6D Cases + Rules + Autopilot AI 闭环与跨模块流 UI、Wave 6A–6C 评估闭环、跨模块数据流修复、Element Plus + 搜索域 UI Kit、Admin 全量 CRUD、幂等 Demo 数据与真实总览 KPI。
  - `@verqua/shared`：`queryHash` / `normalizeQuery` 纯 TS SHA-256 与 HMAC-SHA256 签名/验签纯函数；CONTRACTS v2.0.1 共享类型与枚举（`EnabledModule`、`SearchRequest/Response/ResultItem`、`CompiledRulesetEnvelope`、`CompiledGlobalBlocklistEnvelope`、7 原语类型）。
  - `@verqua/runtime`：合并 SearchGateway 在线 8 步管线（含四类分桶、`query_match`、Control Plane 客户端、Fail-Open）与 RulePilot 沙箱执行内核（`executeRuleset`），统一纯 TS 运行时；Control Plane 客户端支持 `apiBasePath` 以适配统一 API 的模块路径前缀（默认仍兼容 `/v1` 与 `/v1/delivery`）；黄金向量与沙箱向量全绿。
  - `@verqua/adapters`：`protocol` / `errors` / `paths` / `rest-json` / `search-engine`（ES & OpenSearch）/ `demo` 全部适配器与单测。
  - `@verqua/demo-search`：`demo-v1` 214 条商品目录、确定性内存引擎、`./server` 子路径 `node:http` 服务与 `cli.ts`。
  - `@verqua/platform`：统一平台底座。SQLite/D1 + PostgreSQL 双方言 Schema（9 张平台公共表）与 `drizzle/` + `drizzle-pg/` 基线迁移 `0001_init`；统一数据库客户端（better-sqlite3 / D1 / pg）；AES-256-GCM 凭证加解密、PBKDF2 密码哈希、HMAC Session Token、Scoped API Token 与 Hono 中间件；`ai/` LLM 抽象；`DomainEventBus` 与 Outbound Webhook 签名投递；平台 HTTP 子路由（auth / tenant / modules / api-tokens / connectors / llm-providers / outbound-webhooks / audit-logs）。
  - `@verqua/eval`：评估项目/轮次/人工标注/黄金标签、校准运行、LLM 前序标注（`POST /rounds/:id/preannotate`，默认 provider/`llm_config_id` + 确定性降级）、结构化 AI 洞察（`POST /rounds/:id/ai-insights`，LLM/启发式降级）、显式推送低分查询至 Cases（`POST /rounds/:id/push-to-cases`）、`fast_llm` 与 `hybrid_async` 回归门禁（`eval_gate_runs`；Gate 合成轮次完成不自动发布 `eval.round.completed`）及 `rules.gate.requested` 事件消费者；`GET /rounds/:id` 返回轮次详情与判定列表，并提供 `GET /rounds/:id/judgments` 读模型。
  - `@verqua/cases`：Badcase 收集/CSV & JSONL 导入、语义聚类、归因（LLM + 规则降级）、handoff 至 RulePilot、关注队列过滤（pending_attribution/merge_suggestion/handoff_sent/to_verify）、生命周期事件与规则集/实验结论闭环联动（回滚不回退 attributed/verified/closed，规则发布/回滚事件支持 `source_cluster_id` 关联，实验结论回写 `linked_experiment_id` 并按 rollout/rollback 更新状态）。
  - `@verqua/rules`：规则集与 7 类规则（`filter` 作为 `block` 属性过滤别名）、编译沙箱预览、冲突检测、`rp-<slug>-v<n>` 发布版本、门禁与双人审批、发布/回滚/交付（ETag/304，支持 `ruleset_id`/`ruleset_slug`；发布/回滚事件透传 `source_cluster_id`）、全局黑名单、AI 建议与 Autopilot、事件消费者。
  - `@verqua/experiments`：分层实验、流量区间与定向、`/assignment/config`（支持 `local_resolve`）与 `/assignment/resolve`（返回 `variant_key` + `assignment`，支持 trigger 类实验服务端解析）、遥测事件入库（`ruleset_version` 顶层或 props 落库）、报告/告警、结题确认与 `experiments.concluded` 事件发布（透传 evidence 中的 `cluster_ids`/`case_ids`）。
  - `@verqua/gateway`（`apps/gateway`）：Hono `app.ts`、`bootstrap.ts`、`config.ts`（YAML + env + Workers binding，支持 `trafficlab/rulepilot.apiBasePath` 指向统一 API 的 `/v1/experiments`、`/v1/rules/delivery`）、Node/Workers 入口、`cli.ts`；`POST /v1/search`、点击/转化事件转发、内部黑名单失效、`/healthz` + `/readyz`；`examples/` 三套模板、根 `Dockerfile`、`scripts/e2e-smoke.mjs`、`scripts/e2e-fullstack.mjs` 与 `scripts/demo.mjs`。
  - `@verqua/api`（`apps/api`）：统一 Hono HTTP 宿主，挂载 `/v1` 与 `/api` 双前缀的 platform/eval/cases/rules/experiments 路由，启动时按序执行 5 包迁移并注入 `DomainEventBus`；提供 Node HTTP 与 Cloudflare Workers/D1 入口。Node 启动时自动幂等初始化默认 Demo 数据（`tenants.slug=demo`、管理员 `admin@verqua.dev` / `verqua123`（owner）、评审员 `reviewer@verqua.dev` / `verqua123`（editor）、指向 `DEMO_SEARCH_URL ?? http://127.0.0.1:7801` 的 demo 连接器）以及 Eval / Cases / Rules / Experiments 全模块演示业务数据（`src/seed.ts` 按模块存在性检查去重，重复启动不会重复插入），设置 `VERQUA_AUTO_SEED=false` 可禁用，启动日志会输出 Demo 账号提示。
  - `@verqua/sdk` / `@verqua/cli` / `@verqua/mcp`：公共 TypeScript API SDK、命令行客户端与 MCP 服务端，覆盖核心 API 能力并带单测。
  - `@verqua/web`（`apps/web`）：Vue 3 + Pinia + Vue Router + Vue I18n 控制台；双层 UI —— `src/ui-kit/`（`AppShell`、tokens、`MetricTile`/`CoverageBar`/`CascadeFunnel`/`DiffPanel`/`AiInsightCard` 等搜索域组件） + Element Plus（`element-plus` + `@element-plus/icons-vue`，`ui-kit/el-overrides.css` 映射 `tokens.css` 与 `html.dark`）；顶部 Nav + 左侧 Sidebar、模块开关/Admin 角色路由守卫（`meta.admin` 仅 owner/admin，`/overview/autopilot` 绑定 `module: rules`）；Admin 管理后台全量 CRUD 界面（`pages/admin/*.vue`：连接器、LLM 提供方、API Token、外部 Webhook、审计日志、模块开关与租户基础设置，使用 `ElTable`/`ElDialog`/`ElDrawer`/`ElForm`/`ElPagination`/`ElMessage`/`ElMessageBox` 等 Element Plus 组件与 `ui-kit` 组合）；Eval 闭环页面（`pages/eval/EvalProjectsPage.vue`、`EvalRoundsPage.vue` + `components/eval/RoundCreateWizard.vue`、`EvalRoundDetailPage.vue`（路由 `/eval/rounds/:id`，`meta.module = "eval"`）、`EvalGatesPage.vue`，指标计算与导出工具 `utils/evalMetrics.ts`）；`src/api/types.ts` 精确后端 DTO 与 `src/api/client.ts` 全模块端点客户端；总览页真实 KPI（open Badcase/active 规则集/running 实验/最新评测 NDCG+门禁）与 AI 行动收件箱；`/` 为公开落地页（5 大能力卡片 + Demo 一键登录 + 账号登录），`/login` 提供 Demo 账号提示与快捷登录；Wave 6D Cases/Rules/Autopilot 闭环页面（`pages/cases/CasesClustersPage.vue`、`CasesClusterDetailPage.vue`（路由 `/cases/clusters/:id`，`meta.module = "cases"`）、`CasesItemsPage.vue`、`CasesImportPage.vue`；`pages/rules/RulesRulesetsPage.vue`、`RulesSandboxPage.vue`、`RulesBlocklistPage.vue`、`RulesReleasesPage.vue`；`pages/AutopilotPage.vue`）与 `RoundCreateWizard` 的 `cluster_id` 查询预填；Wave 6E Experiments AI 闭环页面（`pages/experiments/ExperimentsListPage.vue` 含实验层抽屉与筛选、`ExperimentsNewPage.vue` 含 AI 规划器与强校验动态分组表单、`ExperimentsDetailPage.vue`（路由 `/experiments/:id`，`meta.module = "experiments"`）含报告/告警/AI 解读/人工确认结题/评测验证跳转、`ExperimentsGuardrailsPage.vue`）与 `experiments-flow.test.ts` 全链路测试；Vite 开发代理将 `/api` 与 `/v1` 转发至 `VERQUA_API_URL ?? http://127.0.0.1:8790`；支持 `vite build`。
  - 验证（Wave 6E 后）：`pnpm test`（490 用例：shared 11、platform 39、runtime 138、adapters 45、demo-search 26、eval 21、cases 25、rules 24、experiments 20、sdk 6、cli 5、mcp 4、api 13、gateway 55、web 58）、`pnpm typecheck`（15 包）、`pnpm build`、`pnpm --filter @verqua/web build` 全部通过；`pnpm build:pg`（5 包 33 张表 PostgreSQL/SQLite 等价及迁移一致）、`pnpm test:e2e`（18 检查）、`pnpm test:e2e:fullstack`（34 检查，真实 3 服务 HTTP 闭环）为既有门禁。
- **目录结构**：
  - 根配置：`.gitignore`、`package.json`、`pnpm-workspace.yaml`、`tsconfig.base.json`（严格模式 / project references 支持 / `ES2022` + `NodeNext`）、`tsconfig.json`（15 个包 references）
  - `packages/shared` (`@verqua/shared`)：跨模块共享契约类型与枚举、`queryHash`/`normalizeQuery`（纯 TS SHA-256）、HMAC-SHA256 签名/验签
  - `packages/runtime` (`@verqua/runtime`)：确定性搜索运行时内核（8 步管线、四类分桶、`query_match`、Fail-Open、Control Plane 客户端、`executeRuleset` 沙箱引擎；`src/sandbox-engine.ts` + `test/fixtures/runtime-golden-vectors.json`）
  - `packages/adapters` (`@verqua/adapters`)：统一搜索引擎适配层（`protocol.ts`、`errors.ts`、`paths.ts`、`rest-json.ts`、`search-engine.ts`、`demo.ts`）
  - `packages/demo-search` (`@verqua/demo-search`)：内置演示搜索引擎（`catalog.ts` 214 条 `demo-v1`、`engine.ts`、`server.ts` 经 `./server` 子路径导出、`cli.ts`）
  - `packages/platform` (`@verqua/platform`)：平台底座（`src/db/schema.sqlite.ts` / `schema.pg.ts`、`database.ts` 统一客户端、`migrations.ts`、`drizzle/` + `drizzle-pg/` 基线迁移、`crypto.ts` / `password.ts` / `session.ts` / `tokens.ts` / `auth.ts`、`ai/` LLM 抽象、`events/` 事件总线（含订阅者模块校验）与 Outbound Webhook、`routes.ts` 平台 HTTP 路由、`test/` 39 用例）
  - `packages/eval` (`@verqua/eval`)：评估模块（项目/轮次/标注/校准/LLM 预标注/回归门禁/事件消费者）
  - `packages/cases` (`@verqua/cases`)：Badcase 治理模块（收集/导入/聚类/归因/handoff/生命周期闭环）
  - `packages/rules` (`@verqua/rules`)：规则模块（规则生成/编译/沙箱回放/门禁审批/交付/黑名单/Autopilot）
  - `packages/experiments` (`@verqua/experiments`)：实验模块（分层实验/分流/遥测/报告/结论事件）
  - `packages/sdk` (`@verqua/sdk`)：TypeScript 公共 API SDK
  - `packages/cli` (`@verqua/cli`)：Verqua 命令行客户端
  - `packages/mcp` (`@verqua/mcp`)：MCP 服务端（暴露 Verqua 能力）
  - `apps/api` (`@verqua/api`)：Verqua HTTP API 宿主（Hono，`/v1` 与 `/api` 双前缀，SQLite/D1 + PostgreSQL 双方言，Node/Workers 入口；`src/seed.ts` 幂等初始化默认 Demo 租户/账号/连接器与四模块演示业务数据）
  - `apps/gateway` (`@verqua/gateway`)：在线搜索接管网关（Hono `app.ts`、`bootstrap.ts`、`config.ts`、`node.ts`、`worker.ts`、`cli.ts`；Node 22 与 Cloudflare Workers 双运行时）
  - `apps/web` (`@verqua/web`)：Vue 3 控制台（Pinia + Vue Router + Vue I18n + 双层 UI：`ui-kit` + Element Plus；顶部 Nav + 左侧 Sidebar；Admin 角色守卫；Admin 全量 CRUD 页面 `pages/admin/*.vue`；Eval 闭环页面 `pages/eval/*.vue` 与 `components/eval/RoundCreateWizard.vue`（含 `/eval/rounds/:id` 详情路由）；`api/types.ts` + `api/client.ts` 全端点精确 DTO；Wave 6D Cases/Rules/Autopilot 闭环页面（`pages/cases/*.vue` 含 `/cases/clusters/:id` 详情、`pages/rules/*.vue`、`pages/AutopilotPage.vue`）；Wave 6E Experiments AI 闭环页面（`pages/experiments/*.vue` 含 `/experiments/:id` 详情、实验层抽屉、AI 规划与人工确认结题）；`pages/LandingPage.vue` 公开落地页与 Demo 一键登录）
  - `scripts/build-pg.mjs`：PostgreSQL 门禁，独立编译 `schema.pg.ts` 并校验 5 包 33 张表的 PG/SQLite Schema、`drizzle-pg/` 与 `drizzle/` 迁移表/列/索引一致及双方言等价
  - `contracts/vectors/`：`query-hash.json`、`bucketing.json`、`pipeline.json`、`fail-open.json` 与覆盖矩阵 `README.md`（黄金向量契约基线）
  - `examples/`：`ruleset-only.yaml`、`trafficlab-only.yaml`、`full-stack.yaml` 网关配置模板；根 `Dockerfile` 与 `.dockerignore`
  - `scripts/`：`build-pg.mjs`、`generate-vectors.mjs`、`demo.mjs`、`e2e-smoke.mjs`、`e2e-fullstack.mjs`
  - `openspec/specs/verqua-architecture.md`：Verqua 架构基线（5 合 1 边界、表命名空间、事件总线、模块开关）
- **常用构建与测试命令**：
  - `pnpm install`：安装 workspace 依赖（16 个 workspace 项目：根 + 15 包/应用）
  - `pnpm -r typecheck`：逐包类型检查（`tsc -b` / `vue-tsc`，当前 15 个包全部通过）
  - `pnpm test`：逐包运行 Vitest（15 个包/应用共 490 用例）
  - `pnpm build`：根 `tsc -b` 按 project references 构建全部 15 个包到各自 `dist/`
  - `pnpm --filter @verqua/web build`：构建 Vue 3 控制台生产包（`vite build`）
  - `pnpm build:pg`：PostgreSQL 双方言门禁（独立编译 `schema.pg.ts`、校验 5 包 33 张表 Schema 与迁移一致）
  - `pnpm test:e2e`：构建后运行 `scripts/e2e-smoke.mjs`（demo-search + gateway + 本地控制面 mock Smoke，18 检查）
  - `pnpm test:e2e:fullstack`：构建后运行 `scripts/e2e-fullstack.mjs`，随机端口启动 demo-search + @verqua/api（临时 SQLite + 5 包迁移 + DomainEventBus）+ @verqua/gateway，真实 HTTP 跑通 Badcase 归簇 → handoff 草案 → 规则集 `rp-*-v1` → Eval 门禁 → 双人审批 → 实验分流 → Gateway 拉取 `/v1/experiments/assignment/config` 与 `/v1/rules/delivery/rulesets/:version` → 查询修复 → rollout 晋升 active + CaseLoop verified 闭环（34 检查）
  - `pnpm demo`：一键拉起 demo-search 与 gateway 本地演示
  - `pnpm --filter @verqua/demo-search start`：单独启动 demo-search（默认 `127.0.0.1:7801`）
  - `pnpm --filter @verqua/api start`：启动统一 API（默认 `127.0.0.1:8790`，自动 seed 默认 Demo 账号；`VERQUA_AUTO_SEED=false` 可关闭，`DEMO_SEARCH_URL` 可覆盖 demo 连接器地址）
  - `pnpm --filter @verqua/web dev`：启动前端开发服务器（Vite 代理 `/api` 与 `/v1` 到 `VERQUA_API_URL ?? http://127.0.0.1:8790`）
  - `pnpm --filter @verqua/gateway start` / `GATEWAY_CONFIG=examples/full-stack.yaml node apps/gateway/dist/cli.js`：启动 Node 网关
  - `node scripts/generate-vectors.mjs`：重新生成 `query-hash.json` 与 `bucketing.json` 黄金向量
  - `pnpm clean`：清理 `dist` 与 `*.tsbuildinfo`

---

## 1. 事实来源与上下文边界（Source of Truth）
- 本项目的**唯一事实来源**是 `openspec/specs/` 与当前实际源码及测试用例。
- `openspec/changes/archive/` 及历史归档目录仅供追溯，**严禁作为新功能开发的依据**。
- 参考源仓库（`SearchLab/{QueryJudge,CaseLoop,RulePilot,TrafficLab,SearchGateway}`）仅作只读参考，**严禁修改原仓库**。

## 2. 知识库检索规范（Codebase Memory MCP First）
- 探索不熟悉的模块、追踪调用链（callers/callees）、分析跨模块影响面时，**必须优先调用 `codebase-memory-mcp`**（`get_architecture`、`search_graph`、`trace_path`、`get_code_snippet`）进行图谱结构化查询，禁止一上来就全仓库盲目 `grep` 或整文件通读以节省上下文配额。
- 得出结论后，再用精确源码片段做最终核验再动手修改。

## 3. 迭代工作流（OpenSpec Workflow）
- 所有新需求与架构变更统一走 OpenSpec 增量流程：
  1. 方案探索（`/opsx:explore` / `openspec-explore`）
  2. 生成提案与增量规格（`/opsx:propose` / `openspec-propose`）
  3. 按任务清单实施（`/opsx:apply` / `openspec-apply-change`）
  4. 验收后合并规格并归档（`/opsx:archive` / `openspec-archive-change`）
- **实施阶段 TDD 纪律（Red-Green-Refactor）**：执行 `apply` 阶段修改代码时，必须先编写失败测试（Red）并确认失败原因，再编写最小实现使测试通过（Green），最后做必要局部重构（Refactor）并复跑测试；遇到复杂 Bug 或高风险模块时，可按需触发独立 TDD / 调试技能。
- **证据优先（Evidence over claims）**：任何改动完成前，必须附上真实跑通的测试、类型检查或构建日志输出作为完成证据。

## 4. Andrej Karpathy LLM 编码行为准则（Karpathy Guidelines）
- **先想后写（Think Before Coding）**：不要默默猜测需求或隐藏假设；遇到需求歧义、多解方案或潜在冲突时，先停下来说明假设与权衡并向用户确认。
- **简洁优先（Simplicity First）**：只写满足当前需求所需的最小代码；绝不过度设计、不提前搞不必要的抽象，不添加未被要求的功能或配置开关。
- **外科手术式修改（Surgical Changes）**：只修改与当前任务直接相关的代码行；不要顺手重构无关代码、不乱改已有风格或注释；仅清理自己本次修改产生的无用导入或死代码。
- **目标驱动验证（Goal-Driven Execution）**：动手改代码前，先把需求转化为可验证的完成标准（如先写复现问题的测试或检查脚本），持续迭代直到全部验证通过。

## 5. 执行纪律与文档自维护
- **隔离分支与现场保护**：在独立特性分支或 Git Worktree 中执行变更；严禁直接修改主分支或跨出本仓库目录修改外部文件；任务失败或验证未通过时，严禁执行 `git reset --hard` 销毁现场。
- **自维护项目地图**：首个脚手架落地及后续每次新增/变更核心目录、技术栈、常用构建/测试命令或职责边界时，**必须顺手更新本文件顶部「项目概览与技术栈」**，保持文档与代码一致。
- **文档同步**：架构边界、表命名空间、事件总线或模块开关变更时，必须同步更新 `openspec/specs/verqua-architecture.md`。
- **精简结构化回执**：任务结束时，请按以下精简格式汇报：
  - **改动摘要**：列出关键变更点与涉及模块（1-5 条）。
  - **验证结果**：列出实际运行的测试/类型检查/构建命令及通过情况。
  - **文档同步**：说明是否更新了本仓库 `AGENTS.md` 或相关 `openspec/specs/`。
