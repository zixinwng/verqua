# 项目级 AI 能力开关与旧业务模块开关下线需求明细

> **适用范围**：`packages/platform`、`packages/eval`、`packages/cases`、`packages/rules`、`packages/experiments`、`apps/api`、`apps/web`
> **基准提交**：`c04018e`（`feat(web): consolidate quality governance navigation with sidebar pending badges`）
> **配套前置/并行文档**：`docs/sidebar-and-page-title-alignment-requirements.md`（侧边栏与页面标题统一、`PT-01` ~ `PT-08`）
> **执行方式**：本文档用于后续通过 OpenSpec 流程（`propose → apply → archive`）分阶段实施；本文档不直接修改业务代码，所有路径、表结构、接口端点与测试基线均基于 `c04018e` 实测核对。

---

## 执行前置约束（实施 Agent 必读）

1. **双数据库同步铁律（5 处强一致）**：凡在 `packages/platform` 新增或修改字段（本次涉及 `projects.ai_capabilities_json`），必须同步更新以下 5 处，且在 `applyMigrations` 中为已初始化的存量库补齐幂等列迁移，完成后必须通过 `pnpm build:pg` 校验：
   - `packages/platform/src/db/schema.sqlite.ts`
   - `packages/platform/src/db/schema.pg.ts`
   - `packages/platform/drizzle/0001_init.sql`
   - `packages/platform/drizzle-pg/0001_init.sql`
   - `packages/platform/src/db/migrations.ts`（`SQLITE_BASELINE_SQL` 与 `PG_BASELINE_SQL` 必须与上方两份 `.sql` 文件去除首尾空白后逐字节一致）
2. **文案命名红线**：所有新增与修改的导航项、页面标题、表单分组、按钮及提示文案中，**严禁出现**「驾驶舱」「工作台」「中心」（英文对应 `Cockpit`、`Workbench`、`Center`）。
3. **i18n 守卫铁律**：`.vue` 与 `.ts` 业务源码中零硬编码中文；`apps/web/src/locales/zh-CN.ts` 与 `apps/web/src/locales/en-US.ts` 的 Key 与插值占位符必须严格镜像，`en-US.ts` 中严禁包含中文字符（受 `apps/web/src/i18n.test.ts` 与 `apps/web/src/terminology.test.ts` 门禁保护）。
4. **前端容器规范**：表单配置与编辑统一使用居中 `ElDialog`（复用 `AdminProjectsPage.vue` 现有 `ElDialog` + `FormSection`），严禁新增 `ElDrawer`，严禁 `.sl-card` 嵌套 `.sl-card`（受 `apps/web/src/global-ux-standards.test.ts` 门禁保护）。
5. **向后兼容原则**：
   - 数据库**不删除** `tenants.enabled_modules` 列（避免破坏性 DDL 与历史迁移回放失败）。
   - `projects.ai_capabilities_json` 默认值为 `'{}'`，解析时默认全开启（`enabled: true` 及全部子项 `true`），确保现有项目、演示种子数据与存量自动化测试默认行为不变。

---

## 0. 现状盘点与演进动机

### 0.1 为什么下线租户级「4 大业务模块开关」

当前系统在 `tenants.enabled_modules`（默认 `["eval","cases","rules","experiments"]`）与 `/admin/modules`（`AdminModulesPage.vue`）提供了租户级 4 模块独立开关，并配套了：
- 后端：`packages/platform/src/auth.ts` L148 `requireModule(module)`（挂载于 `eval`/`cases`/`rules`/`experiments` 路由入口），`PATCH /v1/platform/modules`（`packages/platform/src/routes.ts` L400），以及 `apps/api/src/app.ts` L375、`overview-command-center.ts` L791、`workbench.ts` L2106、`approval-inbox.ts` L695、`packages/platform/src/events/bus.ts` L103。
- 前端：`apps/web/src/pages/admin/AdminModulesPage.vue`（模块开关卡片 + 组织基础设置卡片）、`apps/web/src/router.ts` L385 `createModuleGuard()`、`apps/web/src/pages/ModuleDisabledPage.vue`、`apps/web/src/navigation.ts` 中的 `isModuleEnabled` 过滤与 `apps/web/src/stores/tenant.ts`。

随着 Verqua 演进为统一的「效果评估 → 质量治理（诊断 / 坏例 / 规则 / 发布）→ 实验验证」闭环平台：
1. **核心闭环不可拆分**：4 个业务模块在数据流上高度联动（评估门禁推坏例、坏例聚类触发 Autopilot 规则建议、规则版本绑定实验验证、实验结论回写聚类闭环），单独关闭任一模块只会造成跨页跳转断裂和大量空状态/禁用页，不具备实际业务价值。
2. **真实管控需求在「项目级能力层级」**：不同搜索项目（如核心主搜、高合规敏感业务、灰度新业务）的差异不在于「要不要坏例或规则」，而在于**是否允许该项目启用 AI 自动化能力**（如 AI 自动巡检与修复、AI 坏例归因、LLM 辅助评估、AI 实验解读），以及控制大模型调用成本与数据出域边界。

### 0.2 现状 AI 能力端点全景核对（基于 `c04018e`）

经检索 `apps/api/src` 与 `packages/*/src`，系统当前已落地的 AI / LLM 能力端点明确归属 4 大业务场景：

| 能力域 Key | 中文名称 | 对应后端端点（已核对源码位置） | 涉及前端主要入口 |
| :--- | :--- | :--- | :--- |
| `autopilot` | AI 巡检与修复建议 | `POST /rules/autopilot/patrol`（`packages/rules/src/routes.ts` L879）<br>`POST /rules/autopilot/runs`（L897）<br>`POST /rules/autopilot/runs/:id/resume`（L950）<br>`POST /rules/autopilot/runs/:id/tune`（L987）<br>`POST /rules/ai/suggestions`（L784） | `AutopilotPage.vue`、`RulesRulesetDetailPage.vue` |
| `diagnosis` | AI 诊断与坏例归因 | `POST /platform/workbench/ai-diagnose`（`apps/api/src/workbench.ts` L2489）<br>`POST /cases/auto-diagnose`（`packages/cases/src/routes.ts` L124）<br>`POST /cases/clusters/:id/attribute`（L459） | `OverviewWorkbenchPage.vue`、`CasesClusterDetailPage.vue`、`CasesClustersPage.vue` |
| `eval_assist` | AI 评估辅助 | `POST /eval/rounds/:id/preannotate`（`packages/eval/src/routes.ts` L599）<br>`POST /eval/rounds/:id/ai-insights`（L676）<br>`POST /eval/projects/:id/calibrations`（L1545）<br>`POST /eval/projects/:id/rounds`（L450，仅当 `mode` 为 `fast_llm` 或 `hybrid_async` 时） | `EvalRoundsPage.vue`、`EvalRoundDetailPage.vue`、`EvalCalibrationPage.vue` |
| `experiment_assist` | AI 实验辅助 | `POST /experiments/ai/plan`（`packages/experiments/src/routes.ts` L903）<br>`POST /experiments/ai/interpret`（L925） | `ExperimentsListPage.vue`、`ExperimentsDetailPage.vue` |

> **与 `/admin/llm`（大模型配置）的职责边界**：
> - `/admin/llm` 是**组织级基础设施配置**，决定租户接入了哪些 LLM Provider、Model 与 API Key；
> - `projects.ai_capabilities` 是**项目级功能授权开关**，决定某个搜索项目是否允许调用上述 AI 能力（即便组织已配好 LLM，关闭某项目的 AI 开关后，该项目仍禁止发起 LLM 调用；反之，开启项目开关但组织未配 LLM 时，继续沿用现有 `not_configured` 优雅降级逻辑）。

---

## 1. 目标架构与数据模型设计

### 1.1 项目级 AI 能力配置模型（完全复用 `approval_policy_json` 范式）

在 `projects` 表中新增 `ai_capabilities_json` 字段（`text NOT NULL DEFAULT '{}'`），与现有 `approval_policy_json`（`packages/platform/src/projects.ts`）保持同一建模与校验风格：

```ts
export const PROJECT_AI_CAPABILITY_KEYS = [
  "autopilot",
  "diagnosis",
  "eval_assist",
  "experiment_assist",
] as const;

export type ProjectAiCapabilityKey = (typeof PROJECT_AI_CAPABILITY_KEYS)[number];

export interface ProjectAiCapabilities {
  /** 项目级 AI 能力总开关；为 false 时拦截该项目下所有 AI 能力调用 */
  enabled: boolean;
  /** AI 自动巡检、Autopilot 运行与规则修复建议 */
  autopilot: boolean;
  /** AI 查询诊断与坏例聚类自动归因 */
  diagnosis: boolean;
  /** LLM 评估轮次（fast_llm / hybrid_async）、AI 预标注、轮次洞察与裁判校准 */
  eval_assist: boolean;
  /** AI 实验规划与实验结论解读 */
  experiment_assist: boolean;
}

export const DEFAULT_PROJECT_AI_CAPABILITIES: ProjectAiCapabilities = {
  enabled: true,
  autopilot: true,
  diagnosis: true,
  eval_assist: true,
  experiment_assist: true,
};
```

**判定语义**：
- 任意子能力 `key` 是否生效，统一由纯函数判定：
  ```ts
  export function isProjectAiCapabilityEnabled(
    capabilities: ProjectAiCapabilities,
    key: ProjectAiCapabilityKey,
  ): boolean {
    return capabilities.enabled && capabilities[key];
  }
  ```
- **局部更新合并策略（PATCH 友好）**：`PATCH /v1/platform/projects/:id` 传入 `ai_capabilities` 时，允许传完整对象或部分字段（如 `{ enabled: false }` 或 `{ autopilot: false }`），服务端以当前已保存配置为基底做字段级校验与合并，避免调用方误覆盖未传子项；若传入非布尔值或未知 Key，返回 `400 { error: "invalid_request", field: "ai_capabilities" }`。
- **只读与人工闭环不受影响原则**：关闭 AI 开关**仅拦截新的 AI 计算/生成请求**，严禁阻断以下操作：
  - 查看历史上已生成的 Autopilot 运行记录、归因结论、评估洞察或实验解读；
  - 采纳/忽略/审批/回滚已生成的建议或规则版本；
  - 纯人工评估轮次（`mode: "human"`）、人工标注、仲裁、门禁执行、人工坏例录入/聚类确认、人工实验创建与放量。

### 1.2 旧业务模块开关下线策略（平滑退场）

| 层级 | 退场方案 | 兼容性保障 |
| :--- | :--- | :--- |
| 数据库（`tenants.enabled_modules`） | 保留列定义与默认值 `'["eval","cases","rules","experiments"]'`，不做 `DROP COLUMN` | 零破坏性迁移，支持回滚与历史备份恢复 |
| 后端 `PATCH /v1/platform/modules` | 返回 `410 Gone`：`{ error: "module_switches_deprecated", replacement: "/v1/platform/projects/:id" }` | 明确告知调用方已下线，指向项目级能力配置 |
| 后端 `requireModule()` 中间件 | 保留导出签名避免子包编译破坏，内部改为直接 `await next()`（核心 4 模块常开） | 保持 `@verqua/platform` 导出兼容，彻底消除核心闭环 403 割裂 |
| 后端聚合接口中的 `enabled_modules` 分支 | `apps/api/src/app.ts` L375、`overview-command-center.ts` L791、`workbench.ts` L2106、`approval-inbox.ts` L695 移去模块禁用拦截，统一按全闭环可用处理 | 消除 `cases → eval` 跨模块建轮次等偶发 403 |
| 前端 `/admin/modules` 页面与路由 | 重构为 `/admin/organization`（页面组件 `AdminOrganizationPage.vue`，标题「组织设置」）；`/admin/modules` 配置路由重定向至 `/admin/organization`；`TOP_NAV` `admin` 默认入口改为 `/admin/organization` | 旧书签与外部链接无缝跳转，不 404 |
| 前端 `createModuleGuard()` 与 `ModuleDisabledPage.vue` | 移除路由守卫中的核心模块拦截；`/module-disabled/:module` 路由重定向至 `/overview`；删除 `AdminModulesPage.vue` 中的 4 模块开关卡片 | 用户不再因旧租户缓存被误挡在禁用页 |

---

## 2. 需求明细（模块化拆解）

### AC-01：项目表 Schema、双库迁移与 Platform 服务层

**目标**：参照 `approval_policy_json` 的完整实现路径，为 `projects` 表落地 `ai_capabilities_json` 存储、序列化、校验与审计日志。

**涉及文件**：
1. **双库 5 处同步**：
   - `packages/platform/src/db/schema.sqlite.ts`：`projects` 表新增 `aiCapabilitiesJson: text("ai_capabilities_json").notNull().default("{}")`
   - `packages/platform/src/db/schema.pg.ts`：`projects` 表新增 `aiCapabilitiesJson: text("ai_capabilities_json").notNull().default("{}")`
   - `packages/platform/drizzle/0001_init.sql`：`projects` 表 `CREATE TABLE` 补齐 `"ai_capabilities_json" text NOT NULL DEFAULT '{}'`
   - `packages/platform/drizzle-pg/0001_init.sql`：`projects` 表 `CREATE TABLE` 补齐 `"ai_capabilities_json" text NOT NULL DEFAULT '{}'`
   - `packages/platform/src/db/migrations.ts`：同步更新 `SQLITE_BASELINE_SQL` 与 `PG_BASELINE_SQL`；并在 `applyMigrations(db)` 中补充幂等升级逻辑，确保已存在的存量 SQLite/PG 数据库在启动时自动补齐该列（SQLite 检查 `PRAGMA table_info(projects)` 后条件执行 `ALTER TABLE "projects" ADD COLUMN "ai_capabilities_json" text NOT NULL DEFAULT '{}'`；PG 执行 `ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "ai_capabilities_json" text NOT NULL DEFAULT '{}'`）。
2. **类型与服务函数**：
   - `packages/platform/src/types.ts`：新增 `PROJECT_AI_CAPABILITY_KEYS`、`ProjectAiCapabilityKey`、`ProjectAiCapabilities`、`DEFAULT_PROJECT_AI_CAPABILITIES`；在 `ProjectRow` 新增 `ai_capabilities_json?: string | null`，在 `Project` 新增 `ai_capabilities: ProjectAiCapabilities`。
   - `packages/platform/src/projects.ts`：
     - 更新 `PROJECT_COLUMNS` 包含 `ai_capabilities_json`；
     - 新增 `normalizeProjectAiCapabilities(raw: unknown): ProjectAiCapabilities`；
     - 新增 `parseProjectAiCapabilitiesInput(raw: unknown, base?: ProjectAiCapabilities): ProjectAiCapabilities | null`；
     - 新增 `isProjectAiCapabilityEnabled(capabilities: ProjectAiCapabilities, key: ProjectAiCapabilityKey): boolean`；
     - 新增 `getProjectAiCapabilities(db: PlatformDatabase, tenantId: string, projectId: string): Promise<ProjectAiCapabilities>`；
     - 在 `serializeProject(row)` 中输出 `ai_capabilities: normalizeProjectAiCapabilities(row.ai_capabilities_json)`。
3. **Platform 路由与审计**：
   - `packages/platform/src/routes.ts`：
     - `GET /projects`、`POST /projects`、`GET /projects/:id`、`PATCH /projects/:id`、`DELETE /projects/:id` 的 `SELECT` 均包含 `ai_capabilities_json`；
     - `POST /projects` 支持可选 `ai_capabilities` 入参（校验失败返回 `400 { error: "invalid_request", field: "ai_capabilities" }`）；
     - `PATCH /projects/:id` 支持 `ai_capabilities` 局部或全量更新；若变更前后存在差异，写入审计日志 `project.ai_capabilities_updated`（`detail: { project_id, before, after }`），与现有 `project.approval_policy_updated` 保持一致。
   - `packages/platform/src/index.ts`：导出新增类型与 helper 函数，供 `eval`、`cases`、`rules`、`experiments`、`apps/api` 调用。

**❌ 禁止反例**：
- 禁止只改 `schema.sqlite.ts` 而遗漏 `schema.pg.ts`、`0001_init.sql` 或 `migrations.ts`；
- 禁止把 `ai_capabilities` 存进 `tenants.settings` 或 `projects.field_mapping_json` 导致语义混杂；
- 禁止在未传 `ai_capabilities` 时把老项目默认设为关闭（破坏向后兼容）。

**验收标准**：
- `pnpm build:pg` 通过，SQLite 与 PostgreSQL 迁移一致性测试通过；
- 对已存在的旧 SQLite 数据库重复调用 `applyMigrations(db)` 无报错且自动补齐 `ai_capabilities_json`；
- `POST /projects` 未传 `ai_capabilities` 时返回全 `true` 默认对象；
- `PATCH /projects/:id` 仅传 `{ ai_capabilities: { autopilot: false } }` 时，其余 4 个布尔值保持原值不变，并在 `audit_logs` 中记录 `project.ai_capabilities_updated`。

---

### AC-02：后端 AI 能力统一守卫与 4 大业务域拦截

**目标**：在所有已核对的 AI / LLM 调用入口处执行统一的项目级能力校验，返回标准化的 `403` 错误响应，杜绝绕过前端直调接口产生未授权 LLM 消耗。

**统一错误响应契约（HTTP 403）**：
```json
{
  "error": "ai_capability_disabled",
  "project_id": "proj_xxx",
  "capability": "autopilot",
  "master_disabled": false
}
```
- `master_disabled: true` 表示因项目级 AI 总开关 `enabled: false` 被拦截；`false` 表示总开关开启但该子能力关闭。
- 在 `packages/platform/src/projects.ts`（或 `packages/platform/src/auth.ts`）提供统一 helper：
  ```ts
  export async function checkProjectAiCapability(
    db: PlatformDatabase,
    tenantId: string,
    projectId: string,
    capability: ProjectAiCapabilityKey,
  ): Promise<
    | { allowed: true; capabilities: ProjectAiCapabilities }
    | { allowed: false; capabilities: ProjectAiCapabilities; master_disabled: boolean }
  >
  ```

**必须接入拦截的端点清单（全量覆盖）**：
1. **`autopilot` 能力（`packages/rules/src/routes.ts`）**：
   - `POST /autopilot/patrol`
   - `POST /autopilot/runs`
   - `POST /autopilot/runs/:id/resume`
   - `POST /autopilot/runs/:id/tune`
   - `POST /ai/suggestions`
2. **`diagnosis` 能力（`apps/api/src/workbench.ts`、`packages/cases/src/routes.ts`）**：
   - `POST /v1/platform/workbench/ai-diagnose`（及 `/api/platform/workbench/ai-diagnose`）
   - `POST /cases/auto-diagnose`
   - `POST /cases/clusters/:id/attribute`
3. **`eval_assist` 能力（`packages/eval/src/routes.ts`）**：
   - `POST /projects/:id/rounds`：仅当请求体 `mode === "fast_llm" || mode === "hybrid_async"` 时校验；`mode === "human"` 或未指定（默认人工）直接放行
   - `POST /rounds/:id/preannotate`
   - `POST /rounds/:id/ai-insights`
   - `POST /projects/:id/calibrations`
4. **`experiment_assist` 能力（`packages/experiments/src/routes.ts`）**：
   - `POST /ai/plan`
   - `POST /ai/interpret`

**项目 ID 解析要求**：
- 路由中已有 `:id` 对应 `round_id` / `cluster_id` / `run_id` 时，必须先查出所属 `project_id` 再做能力校验；
- 路由参数中支持 `project_id` / `project_slug` 时，统一通过 `resolveTenantProject(db, tenant.id, projectKey)` 解析到真实 `project.id` 后再校验，禁止用未解析的 slug 直接查表。

**❌ 禁止反例**：
- 禁止在关闭 `eval_assist` 后拦截人工评估轮次（`mode: "human"`）或 `POST /judgments`；
- 禁止在关闭 `autopilot` 后拦截 `GET /autopilot/runs`、`POST /autopilot/runs/:id/adopt` 或 `POST /autopilot/runs/:id/dismiss`；
- 禁止拦截已入库 AI 结论的只读展示接口。

**验收标准**：
- 上述 14 个 AI 端点在对应项目子能力关闭或总开关关闭时，均在触发任何 LLM 请求前返回 HTTP `403` 与上述标准 JSON 结构；
- `llmClient.generateStructured` 在拦截路径上调用次数为 `0`（由单元测试 spy 验证）；
- 同一租户下，项目 A 关闭 `autopilot`、项目 B 开启 `autopilot` 时，两项目完全隔离、互不影响。

---

### AC-03：旧业务模块开关下线与「组织设置」页面重构

**目标**：移除租户级 4 模块开关 UI 与核心闭环路由拦截，将原 `/admin/modules` 重构为清晰聚焦的「组织设置」页面。

**后端改动**：
1. `packages/platform/src/routes.ts`：
   - `PATCH /modules` 改为返回 `410 Gone`：
     ```json
     {
       "error": "module_switches_deprecated",
       "replacement": "/v1/platform/projects/:id"
     }
     ```
2. `packages/platform/src/auth.ts`：
   - `requireModule(_module: EnabledModule)` 保留函数签名与导出，内部简化为直通（`await next()`），不再返回 `403 module_disabled`。
3. `apps/api/src/app.ts`（L375–386）、`apps/api/src/overview-command-center.ts`（L791）、`apps/api/src/workbench.ts`（L2106）、`apps/api/src/approval-inbox.ts`（L695）：
   - 移除对 `tenant.enabled_modules` 的业务拦截与裁剪，统一按核心 4 模块常开处理。

**前端改动**：
1. **页面重构**：
   - 新增 `apps/web/src/pages/admin/AdminOrganizationPage.vue`（或将 `AdminModulesPage.vue` 重命名并精简），仅保留：
     - **组织基础信息卡片**（`组织名称`、`组织标识`，调用现有 `platformApi.updateTenant` 保存）；
     - **能力管理说明提示卡片**（轻量 `ElAlert` / 说明卡，说明「AI 能力开关已按项目粒度配置」，附带「前往项目管理」按钮跳转 `/admin/projects`）。
   - 彻底移除原有的 `modules-list`（4 个业务模块 `ElSwitch`）以及 `tenant.setEnabledModules` / `tenant.toggleModule` 调用。
2. **路由与导航调整**：
   - `apps/web/src/router.ts`：
     - 新增 `/admin/organization`（`name: "admin-organization"`, `component: AdminOrganizationPage`, `meta: { admin: true }`）；
     - 原 `/admin/modules` 改为 `redirect: "/admin/organization"`；
     - 原 `/module-disabled/:module` 改为 `redirect: "/overview"`；
     - `createModuleGuard()` 从 `installGuards` 移除（或改为直通），不再因 `meta.module` 拦截核心页面。
   - `apps/web/src/navigation.ts`：
     - `TOP_NAV` 中 `admin` 的默认 `to` 从 `/admin/modules` 改为 `/admin/organization`；
     - `SIDEBAR_NAV.admin.groups[0]`（`admin-org`）首项改为 `{ id: "admin-organization", to: "/admin/organization", labelKey: "nav.sidebar.admin.organization", icon: "Setting" }`；
     - 简化 `isTopNavVisible` / `resolveTopNavTo` / `buildSidebarSections` 中对 4 大业务模块的禁用过滤，默认全部核心闭环入口可见（保留 `adminOnly` 与 `requiresArbitration` 角色权限过滤不变）。
   - `apps/web/src/stores/tenant.ts`：
     - `isModuleEnabled()` 恒返回 `true`；移除 `setEnabledModules`、`toggleModule` 与 `localStorage` 中的模块缓存读写逻辑（保留 `tenant` 基础信息加载与更新）。
   - 清理不再使用的 `apps/web/src/pages/ModuleDisabledPage.vue` 与 `apps/web/src/pages/admin/AdminModulesPage.vue`。

**与 `docs/sidebar-and-page-title-alignment-requirements.md` 的协同口径**：
- 原文档中「业务模块（`/admin/modules`）」在本次变更落地后统一演进为「组织设置（`/admin/organization`）」，页面 `eyebrow` 仍为「系统设置」，`title` 为「组织设置」，侧边栏文案与 H1 保持 100% 一致，完全符合 `PT-01` ~ `PT-04` 规范。

**❌ 禁止反例**：
- 禁止在「组织设置」页面标题或卡片中使用「设置中心」「组织中心」等含禁用词的命名；
- 禁止删除 `/admin/modules` 的兼容重定向导致旧书签出现 404；
- 禁止误删 `adminOnly` 或 `requiresArbitration` 的角色权限守卫。

**验收标准**：
- 访问 `/admin/modules` 自动跳转至 `/admin/organization`，页面仅展示组织基础信息编辑与项目 AI 能力配置引导，无 4 模块开关；
- 顶部导航「系统设置」点击后进入 `/admin/organization` 且侧边栏首项高亮「组织设置」；
- 访问 `/module-disabled/eval` 自动跳转至 `/overview`；
- 组织名称与组织标识修改保存与刷新回显正常。

---

### AC-04：项目管理页（`AdminProjectsPage.vue`）AI 能力配置界面

**目标**：让管理员在创建/编辑项目时，可直观配置项目级 AI 总开关与 4 项子能力开关，并在项目列表中一眼识别各项目的 AI 启用状态。

**涉及文件**：
- `apps/web/src/api/client.ts`：在 `SearchProject`、`CreateSearchProjectBody`、`UpdateSearchProjectBody` 中补充 `ai_capabilities?: ProjectAiCapabilities`。
- `apps/web/src/stores/project.ts`：新增便捷 getter `activeProjectAiCapabilities` 与辅助函数 `isAiCapabilityEnabled(key: ProjectAiCapabilityKey): boolean`（多项目汇总模式 `isAllProjects` 下默认返回 `true`，交由具体操作选择目标项目后再校验）。
- `apps/web/src/pages/admin/AdminProjectsPage.vue`：
  1. **项目列表新增「AI 能力」列**：
     - 全开启：`ElTag(type="success")` 显示「已开启（4/4）」；
     - 部分开启：`ElTag(type="warning")` 显示「部分开启（N/4）」，悬浮 `ElTooltip` 列出已开启与已关闭的能力名；
     - 总开关关闭或全部关闭：`ElTag(type="info")` 显示「已关闭」。
  2. **创建/编辑项目居中 `ElDialog` 新增 `FormSection`（「AI 能力」）**：
     - 放置于现有 `policy`（审批策略）分组之后；
     - 顶部为一个高亮的**主开关行**：`启用项目 AI 能力`（`ai_capabilities.enabled`）+ 简短说明（「关闭后将禁用该项目下所有大模型自动分析与生成功能，人工评估与规则管理不受影响」）；
     - 下方为 4 个子能力开关列表（每项含简短标题 + 一句话功能说明），当总开关为 `false` 时，4 个子开关呈 `disabled` 禁用态并降低视觉强调度（保留其勾选状态，便于重新打开总开关时恢复记忆）：
       - `AI 巡检与修复建议`（`autopilot`）：Autopilot 自动巡检、修复方案生成与规则 AI 建议
       - `AI 诊断与坏例归因`（`diagnosis`）：查询诊断 AI 分析与坏例聚类自动归因
       - `AI 评估辅助`（`eval_assist`）：LLM 快速/混合评估、AI 预标注、轮次洞察与裁判校准
       - `AI 实验辅助`（`experiment_assist`）：AI 实验方案规划与实验结论自动解读
     - 若组织尚未在 `/admin/llm` 配置任何可用大模型，在分组底部展示一条轻量提示（`info` 提示 + 跳转 `/admin/llm` 的文字链接），不阻塞保存项目开关。
     - 适当放宽弹窗宽度（如 `width="620px"`）确保双栏/列表开关排布宽松不拥挤。

**❌ 禁止反例**：
- 禁止使用 `ElDrawer` 承载项目编辑表单；
- 禁止在 `ElDialog` 内嵌套 `.sl-card`；
- 禁止关闭总开关时清空子开关的勾选值（破坏管理员重新开启时的体验）。

**验收标准**：
- 创建项目时可勾选/取消 AI 能力开关，提交后列表立即展示正确状态标签；
- 编辑现有项目时准确回显后端返回的 `ai_capabilities`，修改保存后 `projectStore.activeProject` 同步刷新；
- 关闭总开关时 4 个子开关立即置灰不可点，重新打开总开关后恢复原勾选状态。

---

### AC-05：前端 AI 入口状态感知与优雅引导

**目标**：当当前激活项目关闭了某项 AI 能力时，前端在对应入口提前给出清晰的禁用态或引导提示（而不是让用户点完按钮才弹出晦涩报错），同时保证历史数据和人工操作完全可用。

**涉及页面与行为约定**：
1. **统一提示文案与组件能力**：
   - 新增轻量公共提示组件（如 `apps/web/src/components/AiCapabilityNotice.vue`）或复用统一内联提示条，接收 `capability: ProjectAiCapabilityKey` 与 `compact?: boolean`；
   - 文案区分管理员与普通成员：
     - 管理员（`owner`/`admin`）：显示「当前项目未开启「{capability}」能力」+ 按钮「前往项目设置」（跳转 `/admin/projects`）；
     - 非管理员：显示「当前项目未开启「{capability}」能力，请联系管理员在项目管理中启用」。
2. **各业务页接入清单**：
   - **`AutopilotPage.vue`**（`autopilot`）：关闭时顶部展示 `AiCapabilityNotice`，禁用「开始巡检 / 新建任务 / 调优重试」按钮；历史巡检记录列表、详情查看、采纳/忽略操作保持可用。
   - **`RulesRulesetDetailPage.vue`**（`autopilot`）：关闭时禁用「AI 生成建议」触发按钮并附带 `ElTooltip` 说明。
   - **`OverviewWorkbenchPage.vue`**（`diagnosis`）：关闭时禁用「AI 诊断」按钮并附带 `ElTooltip` 说明，查询检索、结果对比与人工调试保持可用。
   - **`CasesClustersPage.vue` & `CasesClusterDetailPage.vue`**（`diagnosis`）：关闭时禁用「AI 自动归因」「AI 自动诊断」按钮并附带 `ElTooltip` 说明，人工归因确认、状态流转、坏例导入保持可用。
   - **`EvalRoundsPage.vue`**（`eval_assist`）：新建评估轮次弹窗中，关闭 `eval_assist` 时禁用 `fast_llm` 与 `hybrid_async` 选项并附带说明，默认选中 `human` 人工评估。
   - **`EvalRoundDetailPage.vue`**（`eval_assist`）：关闭时禁用「AI 预标注」「生成 AI 洞察」按钮并附带 `ElTooltip` 说明。
   - **`EvalCalibrationPage.vue`**（`eval_assist`）：关闭时顶部展示 `AiCapabilityNotice` 并禁用「发起校准」按钮，历史校准记录只读可见。
   - **`ExperimentsListPage.vue` & `ExperimentsDetailPage.vue`**（`experiment_assist`）：关闭时禁用「AI 规划实验」「AI 解读结论」按钮并附带 `ElTooltip` 说明，人工创建、放量与人工结论保持可用。
3. **API 错误兜底（`apps/web/src/api/client.ts`）**：
   - 拦截到后端返回 `403` 且 `error === "ai_capability_disabled"` 时，统一映射为可读的本地化错误提示（区分总开关关闭与子能力关闭），避免直接透出英文错误码。

**验收标准**：
- 在「项目管理」关闭当前项目的任意 AI 子能力后，切回对应业务页无需刷新即可立即感知状态变化；
- 所有涉及页面的人工操作与历史只读视图均无报错、无白屏。

---

### AC-06：国际化（i18n）与测试套件更新

**i18n 键清单（`apps/web/src/locales/zh-CN.ts` 与 `apps/web/src/locales/en-US.ts` 严格镜像）**：

| Key | `zh-CN` | `en-US` |
| :--- | :--- | :--- |
| `nav.sidebar.admin.organization` | `组织设置` | `Organization Settings` |
| `admin.organization.title` | `组织设置` | `Organization Settings` |
| `admin.organization.subtitle` | `管理组织名称与基础标识信息` | `Manage organization name and workspace identifier` |
| `admin.organization.aiMigrationTitle` | `能力开关已升级为项目级管理` | `Capability controls now live at the project level` |
| `admin.organization.aiMigrationDesc` | `评估、坏例、规则与实验作为核心质量闭环默认全部启用；各项目的 AI 能力开关请前往「项目管理」按需配置。` | `Evaluation, bad cases, rules, and experiments are always enabled as the core loop. Configure per-project AI capabilities in Projects.` |
| `admin.organization.goProjects` | `前往项目管理` | `Go to Projects` |
| `admin.projects.columns.aiCapabilities` | `AI 能力` | `AI Capabilities` |
| `admin.projects.aiStatus.allEnabled` | `已开启（{enabled}/{total}）` | `Enabled ({enabled}/{total})` |
| `admin.projects.aiStatus.partial` | `部分开启（{enabled}/{total}）` | `Partial ({enabled}/{total})` |
| `admin.projects.aiStatus.disabled` | `已关闭` | `Disabled` |
| `admin.projects.form.aiSection` | `AI 能力` | `AI Capabilities` |
| `admin.projects.form.aiEnabled` | `启用项目 AI 能力` | `Enable Project AI Capabilities` |
| `admin.projects.form.aiEnabledHint` | `关闭后将禁用该项目下所有大模型分析与生成功能，人工评估与规则管理不受影响。` | `When off, all LLM analysis and generation features are disabled for this project while manual workflows remain available.` |
| `admin.projects.form.aiAutopilot` | `AI 巡检与修复建议` | `AI Patrol & Fix Suggestions` |
| `admin.projects.form.aiAutopilotHint` | `Autopilot 自动巡检、修复方案生成与规则 AI 建议` | `Autopilot patrols, automated fix runs, and AI rule suggestions` |
| `admin.projects.form.aiDiagnosis` | `AI 诊断与坏例归因` | `AI Diagnosis & Attribution` |
| `admin.projects.form.aiDiagnosisHint` | `查询诊断 AI 分析与坏例聚类自动归因` | `AI query diagnosis and automated cluster root-cause attribution` |
| `admin.projects.form.aiEvalAssist` | `AI 评估辅助` | `AI Evaluation Assist` |
| `admin.projects.form.aiEvalAssistHint` | `LLM 快速/混合评估、AI 预标注、轮次洞察与裁判校准` | `LLM/hybrid evaluation rounds, AI pre-annotation, round insights, and judge calibration` |
| `admin.projects.form.aiExperimentAssist` | `AI 实验辅助` | `AI Experiment Assist` |
| `admin.projects.form.aiExperimentAssistHint` | `AI 实验方案规划与实验结论解读` | `AI experiment planning and automated result interpretation` |
| `admin.projects.form.aiNoLlmWarning` | `当前组织尚未配置可用大模型，开启后需先在「大模型配置」完成接入方可生效。` | `No LLM provider is configured for this organization yet. Configure one in LLM Providers for AI features to run.` |
| `aiCapability.disabledNotice` | `当前项目未开启「{capability}」能力` | `"{capability}" is disabled for the current project` |
| `aiCapability.disabledMasterNotice` | `当前项目已关闭 AI 能力总开关` | `AI capabilities are disabled for the current project` |
| `aiCapability.contactAdmin` | `请联系管理员在项目管理中启用` | `Contact an administrator to enable it in Projects` |
| `aiCapability.goProjectSettings` | `前往项目设置` | `Go to Project Settings` |

**受影响的既有测试文件更新清单**：
1. `packages/platform/test/crypto-auth.test.ts`（L214 `requireModule` 测试）：更新为断言 `requireModule` 直通行为（向后兼容导出不拦截）。
2. `packages/platform/test/routes.test.ts`：
   - 原 `PATCH /modules` 测试更新为断言返回 `410 module_switches_deprecated`；
   - 新增 `POST /projects` & `PATCH /projects/:id` 的 `ai_capabilities` 默认值、局部更新、非法参数 `400` 与 `project.ai_capabilities_updated` 审计日志测试。
3. 各业务包路由测试新增 AI 能力拦截用例：
   - `packages/rules/test/`：`autopilot` 关闭时 `POST /autopilot/patrol`、`POST /autopilot/runs`、`POST /ai/suggestions` 返回 `403 ai_capability_disabled`，且历史只读与 `adopt` 仍返回 `200`；
   - `packages/cases/test/`：`diagnosis` 关闭时 `POST /cases/auto-diagnose`、`POST /cases/clusters/:id/attribute` 返回 `403 ai_capability_disabled`；
   - `packages/eval/test/`：`eval_assist` 关闭时 `fast_llm`/`hybrid_async` 建轮次、`preannotate`、`ai-insights`、`calibrations` 返回 `403`，`human` 建轮次正常返回 `201`；
   - `packages/experiments/test/`：`experiment_assist` 关闭时 `POST /ai/plan`、`POST /ai/interpret` 返回 `403`。
4. `apps/web/src/module-guard.test.ts`、`apps/web/src/navigation.test.ts`（L485–504）、`apps/web/src/pages.test.ts`（L608）、`apps/web/src/account-i18n.test.ts`：
   - 更新或替换为「组织设置页重定向与基础信息保存」及「项目级 AI 能力 UI 开关与业务页禁用态感知」测试；
   - 确保 `apps/web/src/i18n.test.ts`、`terminology.test.ts`、`global-ux-standards.test.ts` 全部通过。

---

## 3. 与当前代码基线（`c04018e`）及配套文档的冲突排查

| 检查项 | 现状与潜在冲突 | 处理方式 |
| :--- | :--- | :--- |
| 与 `docs/sidebar-and-page-title-alignment-requirements.md`（`PT-02`/`PT-03`） | 前置文档按现状保留了 `/admin/modules`（`业务模块`）；本文档将其重构为 `/admin/organization`（`组织设置`） | 建议先合入 `PT-01` ~ `PT-08`，再实施本文档；若并行实施，以本文档 `/admin/organization` 为最终状态，`/admin/modules` 保留重定向 |
| 存量本地 SQLite / Docker PG 数据库 | 已有数据库中的 `projects` 表缺少 `ai_capabilities_json` 列 | `applyMigrations` 中内置幂等 `ADD COLUMN` 检查，确保平滑升级无需删库重建 |
| `apps/api/src/workbench.ts` 与 `overview-command-center.ts` | 现状读取 `tenant.enabled_modules` 决定聚合区块可见性 | 移除 `enabled_modules` 裁剪逻辑，所有核心闭环区块默认展示 |
| `packages/platform/src/events/bus.ts`（L103–109） | 现状查询 `tenants.enabled_modules` 过滤模块事件 | 改为默认返回 `ENABLED_MODULES`（或保留读取但不再阻断核心模块事件） |
| 多项目汇总视角（`isAllProjects === true`） | 全局视图下无单一激活项目 | 前端 `isAiCapabilityEnabled` 在汇总视角下默认放行，具体弹窗/操作选中目标项目后由该项目的 `ai_capabilities` 与后端守卫共同校验 |

---

## 4. OpenSpec 分阶段实施计划与验收清单

建议拆分为 1 个独立的 OpenSpec Change（如 `project-ai-capabilities-and-retire-module-switches`），按以下 3 个阶段顺序推进：

### Phase 1：Platform Schema、项目 AI 能力模型与旧模块接口退场
- [ ] 完成 `projects.ai_capabilities_json` 5 处双库定义同步 + `applyMigrations` 幂等补列
- [ ] 完成 `packages/platform/src/types.ts`、`projects.ts`、`routes.ts`、`auth.ts`、`index.ts` 实现
- [ ] `PATCH /v1/platform/modules` 返回 `410 Gone`，`requireModule` 改为直通
- [ ] 运行 `pnpm build:pg` 与 `packages/platform` 单测全绿

### Phase 2：4 大业务域与 API 入口 AI 守卫接入
- [ ] `packages/rules/src/routes.ts` 接入 `autopilot` 守卫（5 个端点）
- [ ] `apps/api/src/workbench.ts` 与 `packages/cases/src/routes.ts` 接入 `diagnosis` 守卫（3 个端点）
- [ ] `packages/eval/src/routes.ts` 接入 `eval_assist` 守卫（4 个端点，放行 `human` 模式）
- [ ] `packages/experiments/src/routes.ts` 接入 `experiment_assist` 守卫（2 个端点）
- [ ] 清理 `apps/api/src/app.ts`、`overview-command-center.ts`、`workbench.ts`、`approval-inbox.ts` 中的旧 `enabled_modules` 禁用拦截
- [ ] 运行全量后端包测试全绿

### Phase 3：前端组织设置重构、项目管理 AI 配置与业务页状态感知
- [ ] 重构 `/admin/organization`（`AdminOrganizationPage.vue`），配置 `/admin/modules` 与 `/module-disabled/:module` 重定向，移除旧 4 模块开关 UI 与 `createModuleGuard` 拦截
- [ ] 在 `AdminProjectsPage.vue` 表格与居中 `ElDialog` 中落地 AI 能力状态列与总开关 + 4 子开关表单分组
- [ ] 在 `projectStore`、`api/client.ts` 与 8 个业务页面接入 `AiCapabilityNotice` 及按钮禁用态/引导
- [ ] 补齐 `zh-CN.ts` / `en-US.ts` 镜像文案，更新并跑通前端全量测试（含 `i18n.test.ts`、`terminology.test.ts`、`global-ux-standards.test.ts`、`navigation.test.ts`）
