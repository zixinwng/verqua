# Verqua — AGENTS.md

## 项目概览

Verqua 将 SearchLab 的 5 个独立项目（`QueryJudge`、`CaseLoop`、`RulePilot`、`TrafficLab`、`SearchGateway`）整合为单一搜索质量平台，覆盖「离线评估 → Badcase 治理 → 规则生成与沙箱回放 → 线上实验分流 → 线上搜索接管」闭环。

- **数据面（平台基础设施，不受租户模块开关控制）**：`packages/shared`（契约/类型/哈希/签名）、`packages/runtime`（8 步在线管线 + `executeRuleset` 沙箱内核）、`packages/adapters`（ES/OpenSearch/REST/Demo 适配器）、`packages/demo-search`（`demo-v1` 214 条目录与 HTTP 演示引擎）、`apps/gateway`（Node/Workers 网关，YAML+env 配置）。
  - 核心内核必须保持纯 TS、零 Node 专属依赖以兼容 Node 22 / Cloudflare Workers / 浏览器；Node 入口隔离在 `cli.ts`、`./server` 子路径、`node.ts` 等文件中。
- **平台底座**：`packages/platform` —— 租户/用户/会话、搜索项目 `projects`、租户模块开关、API Token、连接器、LLM 抽象、`DomainEventBus` + Outbound Webhook、双数据库客户端与迁移。
- **业务模块**：`packages/eval`（`eval`，`eval_project_configs`）、`packages/cases`（`cases`）、`packages/rules`（`rules`，两级黑名单 `project_id IS NULL` 组织合规 + 项目级合并，版本 `rp-<project_slug>-<ruleset_slug>-v<n>`）、`packages/experiments`（`experiments`）。模块间不直接导入彼此内部实现，通过 `@verqua/shared` 契约或内部事件协作；可使用 `runtime`/`adapters` 基础内核。
- **应用与客户端**：`apps/api`（Hono 统一宿主，同时挂载 `/v1` 与 `/api` 前缀）、`apps/web`（Vue 3 + Pinia + Vue I18n + `ui-kit` + Element Plus 控制台）、`packages/{sdk,cli,mcp}`。
- **架构基线**：[`openspec/specs/verqua-architecture.md`](./openspec/specs/verqua-architecture.md) 与当前源码/测试为事实来源。`openspec/changes/archive/` 与 SearchLab 下的兄弟仓库只读，不能作为新需求依据。
- **当前进行中的变更**（以 `openspec/changes/*/tasks.md` 勾选状态为准，不要假设已完成）：
  - `p0-1-system-projects-schema`：已完成（平台 `projects` 表与 `/v1/platform/projects`、`eval_project_configs`、Cases/Rules/Experiments 全量 `project_id` 隔离、两级黑名单 `project_id IS NULL` + 项目合并、`rp-<project_slug>-<ruleset_slug>-v<n>`、业务事件强制 `projectId`、双项目 demo seed）。
  - `p0-2-connector-and-gateway`：已完成（`createProjectAdapterResolver`、`rules` 沙箱真实引擎+两级黑名单、`eval` `source_mode: "connector"` 自动拉取 SERP、`gateway` `projects` 多项目配置与 `/v1/projects/:projectSlug/*` 路由）。
  - `p0-3-web-project-switcher`：已完成（`useProjectStore`、顶栏 Project Switcher、`/admin/projects`、`/eval/settings`、Eval 连接器拉数向导、沙箱连接器标识、双层黑名单范围切换与全模块 `activeProjectId` 联动）。
  - `redesign-frontend-closed-loop-ux`：已完成（闭环导航引导 `WorkflowGuide` + 侧栏下一步出口、`OverviewPage` 优先级下一步建议、`ExperimentsNewPage` 摘要侧栏、`ExperimentsDetailPage` 任务标签页、`RulesSandboxPage` 并排工作台、`utils/labels.ts` 中文标签映射）。
  - `optimize-offline-eval`：已完成（查询集抽样建集与项目查询库子 tab、`eval_gold_labels.is_standard` 标准题库与复用标签分离、标注员准入考试/任务内标准题混检/熔断、`GateReplayResolver` 回归门禁自动 SERP 回放、独立 `/eval/tasks` 标注台、`/eval/arbitration` 仲裁台、`/eval/exam` 准入考试及结构化评测设置/轮次向导/门禁页）。

## 关键约束与易踩点

- **双数据库方言（SQLite/D1 + PostgreSQL）**：涉及 Schema 修改必须同步更新每个所属包的 5 处：`src/db/schema.sqlite.ts`、`src/db/schema.pg.ts`、`drizzle/0001_init.sql`、`drizzle-pg/0001_init.sql`、`src/db/migrations.ts` 中的内联 SQL 常量；随后必须跑 `pnpm build:pg`（逐包独立编译 PG Schema，校验表/列/类型/索引、双方言等价、内联 SQL 与迁移文件一致、跨包表名唯一）。
  - 当前没有历史数据迁移包袱：Schema 基线直接重置 `0001_init`，不新增 `0002` 增量迁移。
  - 数据库迁移顺序固定为 `platform → eval → cases → rules → experiments`（`apps/api/src/bootstrap.ts`）。
  - 域表带模块前缀（`eval_*` / `case_*` / `rule_*` / `exp_*`），平台表不带前缀；业务包不导入其他业务包的 Drizzle Schema，跨包引用用索引化 `TEXT` id 并在 service/route 边界校验归属。
- **租户模块开关**：`enabled_modules`（`eval | cases | rules | experiments`）同时约束顶部导航、前端路由 `meta.module`、后端中间件（`requireModule` → `403 module_disabled`）和 `DomainEventBus` 订阅者所属模块。`meta.admin` 仅 `owner/admin` 可见；当前 `admin@verqua.dev` 为 owner、`reviewer@verqua.dev` 为 editor。Gateway 是数据面基础设施，不做模块开关。
- **内部事件总线**：事件类型 `<module>.<aggregate>.<action>`；业务模块事件（`eval.*`/`cases.*`/`rules.*`/`experiments.*`）发布时必须带非空 `projectId`，`platform.*` 可选；消费者订阅时声明所属模块。合成门禁轮次不得自动发布 `eval.round.completed`。事件投递至少一次，消费者需幂等。
- **API 宿主与 Demo Seed**：Node 启动时先执行 5 包迁移，再幂等 seed `demo` 租户；设置 `VERQUA_AUTO_SEED=false` 可禁用，`DEMO_SEARCH_URL` 覆盖 demo 连接器地址。默认端口 `8790`（`VERQUA_PORT`/`PORT`），默认 SQLite 内存库，可用 `VERQUA_SQLITE_PATH`、`VERQUA_DATABASE_URL` 或 `VERQUA_PG_URL` 切换。Demo 账号：`admin@verqua.dev / verqua123`、`reviewer@verqua.dev / verqua123`。
- **Web 控制台**：双层 UI —— `src/ui-kit/`（Field Instrument tokens/组件，纯 props/slots/emits）+ Element Plus；样式变量统一从 `tokens.css` 与 `ui-kit/el-overrides.css` 桥接，避免页面级内联布局样式。后端 DTO/客户端是手写的，改接口时同步 `src/api/types.ts`、`src/api/client.ts` 及测试。重构页面时保留既有 `data-test` 选择器与流程测试依赖的 DOM/行为。
- **Golden Vectors**：`contracts/vectors/` 是 shared/runtime/gateway 的契约基线。修改哈希或分桶逻辑后运行 `node scripts/generate-vectors.mjs`（只重新生成 `query-hash.json`/`bucketing.json` 并规范化其余文件；`pipeline.json`/`fail-open.json` 为人工维护）。

## 常用命令

```bash
pnpm install

# 测试（workspace 共 15 个包/应用）
pnpm test
pnpm --filter @verqua/<pkg> test <file-or-pattern>   # 聚焦运行；不要加 `--`，否则 Vitest 会跑全量
pnpm --filter @verqua/<pkg> exec vitest run test/foo.test.ts

# 类型检查与构建
pnpm typecheck                                         # 全包（web 使用 vue-tsc）
pnpm --filter @verqua/web typecheck
pnpm build                                             # tsc -b 全部 project references
pnpm --filter @verqua/web build                        # 根 build 不生成 Vite 前端产物，需单独执行

# 数据库方言门禁（每次改 Schema/迁移必跑）
pnpm build:pg

# 端到端（脚本自带 `pnpm build`；无需外部服务，随机端口/临时 SQLite）
pnpm test:e2e                                          # demo-search + gateway + 本地控制面 mock
pnpm test:e2e:fullstack                                # demo-search + @verqua/api + gateway 真实 HTTP 闭环

# 本地开发/演示
pnpm demo                                              # demo-search 7801 + gateway 8787（不含 api/web）
pnpm --filter @verqua/demo-search start                # 默认 127.0.0.1:7801
pnpm --filter @verqua/api start                        # 默认 127.0.0.1:8790，自动迁移+seed
pnpm --filter @verqua/web dev                          # Vite，代理 /api 与 /v1 → VERQUA_API_URL ?? http://127.0.0.1:8790
GATEWAY_CONFIG=examples/full-stack.yaml pnpm --filter @verqua/gateway start
```

- 修改普通测试后跑对应包聚焦用例即可；合并/交付前运行相关门禁：Schema 改动加 `pnpm build:pg`，前端改动加 `pnpm --filter @verqua/web typecheck` + `build`，跨模块改动加 `pnpm test:e2e:fullstack`。

## 工作流与纪律

- **OpenSpec 流程**：新需求/架构变更走 explore → propose → apply → archive；apply 遵循 TDD（先写失败测试并确认原因，再最小实现，最后局部重构并复验）。归档变更不是事实来源。
- **证据优先**：完成前提供真实跑通的测试/类型检查/构建输出，不凭推测声称通过。
- **代码修改范围**：外科手术式修改，只动与任务相关的代码；不顺手重构无关代码。需求歧义或方案冲突先确认。
- **隔离与现场保护**：在独立特性分支或 Git Worktree 中工作，不直接改主分支，不跨出仓库修改外部文件；失败时严禁 `git reset --hard`。
- **探索顺序**：结构性查询（符号、调用链、影响面）优先用 `codebase-memory-mcp` 图谱工具，再读精确源码核验；配置、字面量、非代码文件用 grep/read。
- **文档自维护**：目录/命令/栈变更同步更新本文件；架构边界、表命名空间、事件总线、模块开关变更同步更新 `openspec/specs/verqua-architecture.md`。
- **收尾回执**：按「改动摘要 / 验证结果 / 文档同步」精简汇报。
