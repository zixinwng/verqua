# Verqua 用户体验与生态优化需求文档

> 本文档基于 2026-12-24 代码基线，从**业务用户（搜索运营/产品/算法）**与**接入开发者/AI Agent**两个视角整理当前项目的体验断点与改造需求。
> 需求拆分为 3 个彼此独立的 OpenSpec 变更包，可分别在独立 Git 分支 / Worktree 中并行执行（遵循 `explore → propose → apply → archive` 流程）。

---

## 变更 1（P0）：`improve-console-ux-and-telemetry-ui`

**背景与目标**
后端遥测数据面（`packages/telemetry`）已完备，但 Web 控制台完全缺少管理入口；首页「待审 AI 建议」跳转到 `AutopilotPage.vue` 后缺少可读摘要与采纳/驳回入口；新建实验页存在明显的中文分隔符乱码（`·` 显示为 `路`）且流量配置偏底层。本变更仅修改 `apps/web`，不涉及数据库 Schema 改动。

### 需求明细

1. **新增系统管理 → 遥测与埋点管理页（`/admin/telemetry`）**
   - 在 `apps/web/src/navigation.ts`（`SIDEBAR_NAV.admin`）与 `apps/web/src/router.ts`（`meta: { admin: true }`）新增路由与侧边栏入口。
   - 在 `apps/web/src/api/client.ts` 与 `apps/web/src/api/types.ts` 补齐 `/api/telemetry/*` 接口封装（对接 `packages/telemetry/src/routes.ts`）。
   - 页面包含 3 个 Tab：
     - **Ingest Keys（埋点密钥）**：对接 `GET/POST/DELETE /api/telemetry/ingest-keys`（按当前项目过滤）；新建成功后弹窗一次性展示明文 `vtk_` Key 与一键复制按钮，并附 `@verqua/sdk` `createTelemetryClient` 最小接入代码片段。
     - **外部拉数源（HTTP Pull）**：对接 `GET/POST/PATCH/DELETE /api/telemetry/sources` 与 `GET /api/telemetry/sources/:id/sync-runs`；草稿态支持直接编辑/删除；对激活、修改、停用、触发同步分别调用 `POST /api/telemetry/sources/:id/{activate,update,disable,sync}`，成功后提示已提交生产变更审批单并提供直达 `/admin/approvals` 的按钮；支持查看每次同步的水印、状态与结果。
     - **查询指标探查**：按当前项目 + Query（或 `query_hash`）+ 时间范围 + 粒度（hour/day）调用 `GET /api/telemetry/metrics/queries`，展示 PV、CTR、CVR、零结果率以及 `source`、`known`、`updated_at` 溯源（`known: false` 明确显示「无数据」，禁止补零）。

2. **打通 Autopilot 建议审阅闭环（`apps/web/src/pages/AutopilotPage.vue`）**
   - 建议列表补充业务可读信息：目标问题簇标题或 Query、目标规则集名称、建议的规则类型与可读载荷摘要，不再仅展示原始 ID。
   - 为待处理建议增加「采纳」与「驳回」操作（调用已有 `rulesApi` 对应 `/api/rules/ai/suggestions/:id/accept` 与 `/dismiss`），支持选择/确认目标规则集，打通从 `OverviewPage.vue`「待审 AI 建议」进入后的完整操作闭环。
   - Run 列表将 `ruleset_id` 映射为规则集名称，并以可读中文标签展示当前步骤与状态。
   - Run 详情抽屉将 `source`、`preview_snapshot`、`error` 改为结构化可读卡片（风格对齐 `CaseDetailDialog.vue`），原始 JSON 收进默认折叠的「原始调试数据」区。

3. **修复新建实验页乱码并优化流量配置（`apps/web/src/pages/experiments/ExperimentsNewPage.vue`）**
   - 修复模板中多处分隔符 `·` 乱码为 `路` 的问题（含 `planResult.source`、`plan.assignment_unit`、`plan.variants`、`querySets` 下拉选项等）。
   - 流量范围支持按百分比输入/滑块（`0%–100%`），自动双向换算并提交 `range_start` / `range_end`（`0–10000`）；原始桶号区间保留在可折叠的高级设置或只读换算提示中。

### 验收与门禁
- 保留既有 `data-test` 选择器及已有流程测试行为不回归。
- 补齐单测/组件测试：`/admin/telemetry` 三个 Tab 交互、Autopilot 建议采纳/驳回、实验页百分比换算与无乱码校验。
- 运行通过：
  - `pnpm --filter @verqua/web typecheck`
  - `pnpm --filter @verqua/web test`
  - `pnpm --filter @verqua/web build`

---

## 变更 2（P1）：`improve-admin-forms-and-onboarding`

**背景与目标**
连接器配置目前要求手写 JSON，生产变更审批页直接展示原始 JSON 且与规则发布审批割裂；仓库缺少面向用户的 `README.md` 与一键启动全栈 Demo 脚本，新用户从 0 启动体验成本过高。

### 需求明细

1. **连接器配置表单结构化（`apps/web/src/pages/admin/AdminConnectorsPage.vue`）**
   - 按 `type`（`demo` / `elasticsearch` / `opensearch` / `rest_json`）动态渲染结构化表单字段（如 Endpoint/Base URL、Index/Path、超时时间、认证方式与 Header/API Key）。
   - 新建状态下切换 `type` 时自动填充对应类型的默认配置模板。
   - 保留「高级 JSON 模式」开关，确保自定义复杂配置完全向后兼容。

2. **审批详情可读化与首页待办聚合**
   - `apps/web/src/pages/admin/AdminApprovalsPage.vue`：展开详情优先渲染结构化变更摘要（变更类型、目标资源、关键字段 Before/After 对比、执行状态摘要），将 `diff` / `payload` / `apply_result` 原始 JSON 折叠到调试区。
   - `apps/web/src/pages/OverviewPage.vue`：在首页待办区新增「待审批发布与变更」聚合项，合并展示 `/rules/releases` 待审项与（管理员可见的）`/admin/approvals` 待审项计数，并提供清晰跳转入口。

3. **用户侧文档与一键全栈启动**
   - 新增根目录 `README.md`：包含产品定位、五步闭环说明、5 分钟本地快速启动步骤、Demo 账号（`admin@verqua.dev` 与 `reviewer@verqua.dev`，并说明双人审批如何切换账号体验）、搜索引擎连接器与 `@verqua/sdk` 埋点接入最小示例、常用环境变量与 Docker 部署方式。
   - 新增一键全栈启动脚本（例如 `package.json` 增加 `dev:fullstack` 脚本）：一条命令同时拉起 `demo-search`（7801）、`api`（8790）与 `web`（Vite），并在终端打印访问 URL 与演示账号信息。

### 验收与门禁
- `pnpm --filter @verqua/web typecheck`
- `pnpm --filter @verqua/web test`
- `pnpm --filter @verqua/web build`
- 本地实测一键全栈启动脚本可拉起控制台并成功登录体验。

---

## 变更 3（P2）：`upgrade-mcp-cli-agent-ecosystem`

**背景与目标**
`packages/mcp` 与 `packages/cli` 仍停留在早期接口集合，普遍缺少多项目 `project_id` 参数，也未覆盖自动诊断、遥测指标查询、管线/可发布选项、Autopilot 与生产变更审批，导致外部 AI Agent 无法走完当前版本的完整闭环。

### 需求明细

1. **升级 MCP Server（`packages/mcp/src/index.ts`）**
   - 为项目作用域工具补齐可选/必填 `project_id` 参数：`list_clusters`、`ingest_badcases`、`suggest_rules`、`preview_sandbox`、`create_experiment`。
   - 新增核心闭环工具：
     - `list_projects`（`GET /v1/platform/projects`）
     - `auto_diagnose_query`（`POST /v1/cases/auto-diagnose`）
     - `get_query_metrics`（`GET /v1/telemetry/metrics/queries`）
     - `get_eligible_options`（`GET /v1/rules/eligible-options`）
     - `start_autopilot_run` / `get_autopilot_run`（`/v1/rules/autopilot/runs`）
     - `list_change_requests`（`GET /v1/platform/change-requests`）
   - 升级 `preview_sandbox` 支持 `pipeline_id` / `pipeline_version` 参数。
   - 完善 `create_experiment` 的 `inputSchema`，明确描述 `ruleset_version` 与 `algorithm_params.pipeline` 结构。

2. **新增客户侧 AI Agent 接入指南 `SKILL.md`**
   - 在 `packages/mcp/SKILL.md`（或根目录 `SKILL.md`）提供标准接入说明：MCP stdio 配置方式、外部 Agent 执行搜索质量优化的标准 SOP（查指标 → 自动诊断 → 查问题簇 → 生成规则建议 → 沙箱验证 → 创建实验/提交变更单），以及安全边界说明（所有涉及生产环境的变更审批必须由人工确认，Agent 仅提交建议）。

3. **对齐 CLI（`packages/cli/src/index.ts`）**
   - 支持全局 `--project <id>` 与环境变量 `VERQUA_PROJECT_ID`，自动透传至支持项目作用域的子命令。
   - 新增高频命令：`project list`、`case diagnose <query>`、`metrics queries --project <id> --from <iso> --to <iso>`。

### 验收与门禁
- `pnpm --filter @verqua/mcp test`
- `pnpm --filter @verqua/cli test`
- `pnpm typecheck`
- `pnpm test:e2e:fullstack`
- 同步更新 `AGENTS.md` 与 `openspec/specs/verqua-architecture.md`。
