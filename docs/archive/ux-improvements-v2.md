# Verqua 用户体验与工程交付优化需求文档（V2）

> 本文档基于 `feat/ux-improvements-integration`（含上一轮 P0–P2 改动）代码基线编写，聚焦**数据持久化、AI 连通性验证、实验决策能力、自托管交付与多角色协作**。
> 需求拆分为 3 个彼此独立的 OpenSpec 变更包，可分别在独立 Git 分支 / Worktree 中并行执行（遵循 `explore → propose → apply → archive` 流程）。

---

## 变更 1（P0）：`improve-dev-persistence-llm-test-and-safety`

**背景与目标**
当前 `pnpm dev:fullstack` 默认使用内存 SQLite，重启即清空所有配置数据；LLM Provider 页面缺少「测试连接」功能，用户无法确认模型密钥与地址是否正确；成员管理页删除操作缺少二次确认。本变更补齐这三处高频基础痛点。

### 需求明细

1. **本地全栈启动默认持久化 SQLite（`scripts/dev-fullstack.mjs`）**
   - 当环境变量未显式指定 `VERQUA_SQLITE_PATH`、`VERQUA_DATABASE_URL` 或 `VERQUA_PG_URL` 时，`scripts/dev-fullstack.mjs` 默认将 `VERQUA_SQLITE_PATH` 指向仓库内 `.local/verqua-dev.sqlite`（确保父目录自动创建且已加入 `.gitignore`），保证重启后用户创建的项目、连接器、规则、评测和实验保留。
   - 支持 `--reset` 参数（或 `VERQUA_RESET_DB=1`），启动前清理本地 SQLite 文件并重新执行迁移与 Demo Seed。
   - 终端启动信息中打印当前数据库路径及重置命令提示，同步更新 `README.md`。

2. **LLM Provider 连通性测试与未配置引导（`packages/platform` + `apps/web`）**
   - **后端（`packages/platform/src/routes.ts`）**：新增 `POST /llm-providers/:id/test`（`admin` 权限），调用已配置的 Provider 执行一次最小连通性探测（轻量模型请求或 `/models` / 最小 `max_tokens: 1` 探活，带合理超时），返回 `{ ok: boolean, latency_ms: number, model: string, error?: string, status?: number }`。
   - **前端（`apps/web/src/pages/admin/AdminLlmPage.vue`、`apps/web/src/api/client.ts`）**：在 LLM 列表操作列增加「测试连接」按钮（交互与 `AdminConnectorsPage.vue` 保持一致），反馈成功耗时或明确错误原因（如 401 密钥无效、404 模型不存在、超时等）。
   - **未配置引导**：在 `OverviewPage.vue` 或依赖 LLM 的入口（如 `AutopilotPage.vue`、智能诊断弹窗）检测到租户无可用默认 LLM 时，展示非阻塞提示条，说明当前将使用启发式兜底，并提供跳转 `/admin/llm` 的快捷入口（仅管理员显示配置按钮）。

3. **成员管理高危操作二次确认（`apps/web/src/pages/admin/AdminMembersPage.vue`）**
   - 为 `removeMember`（移除租户成员）与 `removeProjectMember`（移除项目成员）补充 `ElMessageBox.confirm` 二次确认弹窗，文案明确指出被移除成员名称/邮箱及影响范围，与 `AdminConnectorsPage.vue`、`AdminLlmPage.vue` 保持一致。

### 验收与门禁
- 不涉及数据库 Schema 变更。
- 补齐测试：
  - `packages/platform`：新增 `POST /llm-providers/:id/test` 成功、鉴权失败、超时/错误单测。
  - `apps/web`：补充 `AdminLlmPage` 测试连接、`AdminMembersPage` 删除二次确认（取消不调用删除、确认后调用删除）用例。
- 运行通过：
  - `pnpm --filter @verqua/platform test`
  - `pnpm --filter @verqua/web typecheck && pnpm --filter @verqua/web test && pnpm --filter @verqua/web build`
  - 实测 `pnpm dev:fullstack` 创建数据 → `Ctrl+C` 重启后数据保留；带 `--reset` 启动后恢复干净 Demo 状态。

---

## 变更 2（P1）：`enhance-experiments-decision-and-selfhost-docker`

**背景与目标**
线上实验详情页目前缺少运行中的暂停/恢复控制、相对对照组的提升幅度（Lift）与统计显著性、按天趋势图，且提交结论弹窗仍要求手写 JSON 与 `cluster_ids` 字符串；同时根目录 `Dockerfile` 仅运行 Gateway，缺少完整的自托管容器化方案。

### 需求明细

1. **实验运行态暂停/恢复控制（`packages/experiments` + `apps/web`）**
   - **后端（`packages/experiments`）**：确认/补齐实验状态流转接口（如 `POST /experiments/:id/pause` 与 `POST /experiments/:id/resume`，支持 `running ↔ paused` 合法流转并记录审计/事件，暂停后网关分流不再命中该实验）。
   - **前端（`apps/web/src/pages/experiments/ExperimentsDetailPage.vue`）**：
     - `status === 'running'` 时展示「暂停实验」按钮（需二次确认，说明将停止实验分流）；
     - `status === 'paused'` 时展示「恢复实验」按钮。

2. **实验报告增强：相对 Lift、统计显著性与分日趋势（`packages/experiments` + `apps/web`）**
   - **统计指标**：在实验报告接口与 `ExperimentsDetailPage.vue` 变体对比表中，为每个实验组相对对照组（`is_control = true`）计算并展示 CTR / CVR 的相对涨跌幅（如 `+3.4%` / `-1.2%`）及双样本 Z 检验 `p-value` / 显著性徽标（显著正向 / 显著负向 / 不显著 / 样本不足）。
   - **分日趋势图**：报告接口返回按天聚合的 `daily_series`（或基于现有实验事件按 UTC 日聚合曝光/点击/CTR/零结果率），前端在报告 Tab 中渲染轻量折线趋势图（区分对照组与实验组）。
   - **结论弹窗去研发化（`ExperimentsDetailPage.vue`）**：
     - 将手输逗号分隔的 `cluster_ids` 改为拉取当前项目问题簇列表的多选下拉框（展示问题簇标题 + ID）；
     - 将「补充证据 JSON」替换为可选的「关键指标/结论备注」结构化输入，原始 JSON 收进默认折叠的高级区（仍向后兼容既有 `evidence` 提交结构）。

3. **完整自托管 Docker 与 Compose 方案（`Dockerfile` + `docker-compose.yml` + `README.md`）**
   - 升级 `Dockerfile` 为多 target 构建：`gateway`（保留默认兼容）、`api`（运行 `@verqua/api`，支持 `VERQUA_SQLITE_PATH` 卷挂载或 PostgreSQL）、`web`（构建 `apps/web` 静态产物并由 Nginx/Caddy 反代 `/api` 与 `/v1` 至 `api`）。
   - 新增根目录 `docker-compose.yml`：一键拉起 `api`（持久化卷）、`web`、`gateway`（及可选 `demo-search` profile），并补充环境变量示例（`.env.example`）与 `README.md` 自托管章节。

### 验收与门禁
- `pnpm --filter @verqua/experiments test`
- `pnpm --filter @verqua/web typecheck && pnpm --filter @verqua/web test && pnpm --filter @verqua/web build`
- `pnpm test:e2e:fullstack`
- 验证 `Dockerfile` 各 target 语法及 `docker-compose.yml` 配置合法性，同步更新 `AGENTS.md` 与 `README.md`。

---

## 变更 3（P2）：`add-account-self-service-role-landing-and-i18n`

**背景与目标**
团队多人使用时，普通成员无法自助修改密码或查看自身项目权限，标注员（`annotator`）登录后默认落到偏管理视角的总览页，且控制台目前仅有简体中文单语言包。

### 需求明细

1. **个人中心与自助改密（`packages/platform` + `apps/web`）**
   - **后端（`packages/platform`）**：新增 `POST /auth/change-password`（校验当前密码、新密码强度，更新哈希并保留或轮换会话）以及在 `/auth/me` 中返回当前用户的项目级角色列表（如 `project_roles: Array<{ project_id, project_slug, project_name, role }>`）。
   - **前端（`apps/web/src/layout/AppLayout.vue`）**：点击顶栏用户名打开「个人设置」抽屉或弹窗，支持查看当前租户角色与各项目权限，以及自助修改登录密码。

2. **按角色优化默认落地页（`apps/web/src/pages/LoginPage.vue` & `apps/web/src/router.ts`）**
   - 登录后若无显式 `redirect` 参数：当用户角色为 `annotator` 且 `eval` 模块已启用时，默认跳转至 `/eval/tasks`（人工标注工作台），其余角色仍默认进入 `/overview`。

3. **补齐英文语言包与切换入口（`apps/web/src/locales/`）**
   - 新增 `apps/web/src/locales/en-US.ts`，覆盖 `zh-CN.ts` 全量键（补充单测校验 `zh-CN` 与 `en-US` key 集合完全一致，防止漏翻）。
   - 在 `apps/web/src/i18n.ts` 与顶栏 `AppLayout.vue`（及登录页/落地页）增加中/英文切换按钮，持久化至 `localStorage`（`verqua-locale`）。

### 验收与门禁
- `pnpm --filter @verqua/platform test`
- `pnpm --filter @verqua/web typecheck && pnpm --filter @verqua/web test && pnpm --filter @verqua/web build`
- 同步更新 `AGENTS.md` 与 `README.md`。
