# Verqua — AGENTS.md

## 项目概览

Verqua 将 SearchLab 的 5 个独立项目（`QueryJudge`、`CaseLoop`、`RulePilot`、`TrafficLab`、`SearchGateway`）整合为单一搜索质量平台，覆盖「离线评估 → Badcase 治理 → 规则生成与沙箱回放 → 线上实验分流 → 线上搜索接管」闭环。

- **数据面（平台基础设施，不受租户模块开关控制）**：`packages/shared`（契约/类型/哈希/签名，含 `TelemetryEventV1`/`MetricsReader` 契约）、`packages/runtime`（可插拔阶段管线引擎：`recall`/`rank`/`rerank`/`ad_mix`/`rule_hook`，在线与 `executeRuleset` 沙箱共用，内置 8 步兼容 `default` pipeline）、`packages/adapters`（ES/OpenSearch/REST/Demo 适配器与 rank/rerank/ad-mix HTTP providers）、`packages/demo-search`（`demo-v1` 214 条目录与 HTTP 演示引擎）、`packages/telemetry`（第一方埋点存储/查询指标聚合/`MetricsReader`/可插拔驱动与只读 `http_pull` 拉数，表前缀 `tel_*`）、`apps/gateway`（Node/Workers 网关，YAML+env 配置，支持 per-project `pipeline` profiles/providers、实验 `algorithm_params.pipeline` 覆盖与 `meta.stage_traces`）。
  - 核心内核必须保持纯 TS、零 Node 专属依赖以兼容 Node 22 / Cloudflare Workers / 浏览器；Node 入口隔离在 `cli.ts`、`./server` 子路径、`node.ts` 等文件中。
- **平台底座**：`packages/platform` —— 租户/用户/会话、搜索项目 `projects`、租户模块开关、API Token、连接器、LLM 抽象、`DomainEventBus` + Outbound Webhook、生产变更审批队列 `change_requests`/`ChangeRequestService`、双数据库客户端与迁移。
- **业务模块**：`packages/eval`（`eval`，`eval_project_configs`）、`packages/cases`（`cases`）、`packages/rules`（`rules`，两级黑名单 `project_id IS NULL` 组织合规 + 项目级合并，版本 `rp-<project_slug>-<ruleset_slug>-v<n>`）、`packages/experiments`（`experiments`）。模块间不直接导入彼此内部实现，通过 `@verqua/shared` 契约或内部事件协作；可使用 `runtime`/`adapters` 基础内核。
- **应用与客户端**：`apps/api`（Hono 统一宿主，同时挂载 `/v1` 与 `/api` 前缀，含 `/telemetry` 与 `/platform/change-requests`）、`apps/web`（Vue 3 + Pinia + Vue I18n + `ui-kit` + Element Plus 控制台，含 `/admin/approvals` 审批队列）、`packages/{sdk,cli,mcp}`（`@verqua/sdk` 提供通用埋点客户端 `createTelemetryClient`）。
- **架构基线**：[`openspec/specs/verqua-architecture.md`](./openspec/specs/verqua-architecture.md) 与当前源码/测试为事实来源。`openspec/changes/archive/` 与 SearchLab 下的兄弟仓库只读，不能作为新需求依据。
- **OpenSpec 变更状态**：用 `openspec list` 查看进行中的变更；已完成变更归档至 `openspec/changes/archive/`，主规格同步至 `openspec/specs/`（可用 `openspec validate --specs` 校验）。新增需求按 explore → propose → apply → archive 流程创建新变更。

## 关键约束与易踩点

- **双数据库方言（SQLite/D1 + PostgreSQL）**：涉及 Schema 修改必须同步更新每个所属包的 5 处：`src/db/schema.sqlite.ts`、`src/db/schema.pg.ts`、`drizzle/0001_init.sql`、`drizzle-pg/0001_init.sql`、`src/db/migrations.ts` 中的内联 SQL 常量；随后必须跑 `pnpm build:pg`（逐包独立编译 PG Schema，校验表/列/类型/索引、双方言等价、内联 SQL 与迁移文件一致、跨包表名唯一）。
  - 当前没有历史数据迁移包袱：Schema 基线直接重置 `0001_init`，不新增 `0002` 增量迁移。
  - 数据库迁移顺序固定为 `platform → telemetry → eval → cases → rules → experiments`（`apps/api/src/bootstrap.ts`）。
  - 域表带模块前缀（`eval_*` / `case_*` / `rule_*` / `exp_*`），遥测数据面表带 `tel_*` 前缀，平台表不带前缀（含 `change_requests`）；业务包不导入其他业务包的 Drizzle Schema，跨包引用用索引化 `TEXT` id 并在 service/route 边界校验归属。
- **遥测与生产变更审批**：
  - 通用埋点 SDK 走项目只写 ingest key（`vtk_<secret>`，`x-verqua-ingest-key`）调用 `POST /v1/telemetry/events`；允许上报原始 `query` 文本，服务端派生 `query_hash`；`event_id` 幂等，重复投递计入 `duplicates` 不重复累计。写入 `tel_events` 并按 UTC 小时/天 UPSERT 到 `tel_query_metrics_hourly`/`tel_query_metrics_daily`；原始事件按保留期用 `POST /v1/telemetry/retention/prune` 清理，汇总保留。
  - `GET /v1/telemetry/metrics/queries` 与 `MetricsReader` 返回带 `source`/`updated_at` 溯源的指标；无数据时 `known: false` 且不补零。默认内嵌 provider；重分布式驱动只留接口。`http_pull` 外部源用加密密钥配置，经审批后执行只读拉数并把窗口内快照替换写入 `pull:<source_id>` 汇总，记录 `tel_metrics_sync_runs` 与水印。
  - 所有涉及生产环境影响的变更建议（遥测源启用/配置修改/停用/外部拉数等）必须通过 `change_requests` 提交并由人工确认后 `apply`；单人人审即可（租户 `owner`/`admin` 或对应 `project_admin`），不需要双人复核；API Token、系统、AI 和自动化不能审批。激活后的遥测源不可直接 PATCH/删除（`409 change_request_required`），执行端幂等；内嵌事件写入/汇总与指标读取不设审批门禁。
- **问题治理自动流程**：`POST /api/cases/import/eval` 从离线评测轮次导入所选低分查询（`source=queryjudge`，携带 `top_k_items` 快照、`daily_pv`、`round_id`），导入后自动调用 AI 语义归簇（`organize.ts`，复用已有开放簇或新建簇，LLM 不可用/解析失败回退确定性归簇并写入历史/重算簇聚合）；`POST /api/cases/organize` 支持手动重新整理。`POST /api/cases/auto-diagnose` 仅需查询词：由 `apps/api/src/auto-diagnosis.ts` 拉取实时连接器/规则快照并接入遥测近 7 天 PV/CTR/转化/零结果率（保留 `known` 与来源，缺失不补零），再走 LLM/启发式诊断生成 Badcase；`/cases/items` 提供智能新增、结构化证据详情（原始 JSON 折叠调试区）与多源导入弹窗（离线评测/文件导入页签，`/cases/import` 重定向到 `/cases/items?import=1`）。`GET /api/cases/overview?project_id=&days=`（注入 `MetricsReader` 实时读取查询指标）返回 KPI、问题类型 PV 占比、生命周期进度和 Top 在线问题簇（实时 PV 优先，缺失回退存量 PV 并标注 `pv_source`）；独立首页 `/cases/overview` 用气泡大小表达 PV、颜色深浅表达严重程度，顶部「问题治理」默认进入该页。导航为「问题概览 → 发现问题 → 问题簇（归纳与治理合并）」，侧边栏仅问题概览(`/cases/overview`)、发现问题(`/cases/items`)、问题簇(`/cases/clusters`)；`/cases/governance` 重定向到 `/cases/clusters?queue=pending_attribution`，`CasesStageNav` 展示两段阶段指引。
- **租户模块开关**：`enabled_modules`（`eval | cases | rules | experiments`）同时约束顶部导航、前端路由 `meta.module`、后端中间件（`requireModule` → `403 module_disabled`）和 `DomainEventBus` 订阅者所属模块。`meta.admin` 仅 `owner/admin` 可见；当前 `admin@verqua.dev` 为 owner、`reviewer@verqua.dev` 为 editor。Gateway 与 telemetry 是数据面基础设施，不做模块开关。
- **内部事件总线**：事件类型 `<module>.<aggregate>.<action>`；业务模块事件（`eval.*`/`cases.*`/`rules.*`/`experiments.*`）发布时必须带非空 `projectId`，`platform.*` 可选；消费者订阅时声明所属模块。合成门禁轮次不得自动发布 `eval.round.completed`。事件投递至少一次，消费者需幂等。
- **API 宿主与 Demo Seed**：Node 启动时先执行 6 包迁移，再幂等 seed `demo` 租户；设置 `VERQUA_AUTO_SEED=false` 可禁用，`DEMO_SEARCH_URL` 覆盖 demo 连接器地址。默认端口 `8790`（`VERQUA_PORT`/`PORT`），默认 SQLite 内存库，可用 `VERQUA_SQLITE_PATH`、`VERQUA_DATABASE_URL` 或 `VERQUA_PG_URL` 切换。Demo 账号：`admin@verqua.dev / verqua123`、`reviewer@verqua.dev / verqua123`。
- **Web 控制台**：双层 UI —— `src/ui-kit/`（Field Instrument tokens/组件，纯 props/slots/emits）+ Element Plus；样式变量统一从 `tokens.css` 与 `ui-kit/el-overrides.css` 桥接，避免页面级内联布局样式。后端 DTO/客户端是手写的，改接口时同步 `src/api/types.ts`、`src/api/client.ts` 及测试。重构页面时保留既有 `data-test` 选择器与流程测试依赖的 DOM/行为。「干预与规则」包含阶段管线只读页（`/rules/pipeline`，消费 `GET /rules/pipeline/catalog`）、规则集 Hook/条件标签、沙箱 `stage_traces` 轨迹；实验新建页支持结构化 `pipeline.profile` + `tunables` 编辑；问题治理支持评测低分导入 + AI 归簇、智能新增（实时快照 + 遥测指标 + AI 诊断）与结构化证据详情。
- **规则集与管线关系**：规则集是按版本发布的确定性规则包，规则类型固定落到管线 Hook（改写/同义词→`pre_recall`、屏蔽/兜底→`post_recall`、加权/降权→`score_adjust`、置顶→`finalize`）；管线 profile 定义阶段骨架、Provider 绑定与可调参数，实验 variant 可分别绑定 `ruleset_version` 与 `algorithm_params.pipeline`。管线 profile 通过控制面 `rule_pipeline_profiles`/`rule_pipeline_versions` 持久化（草稿→发布不可变版本→启用旧版本回滚），经 `GET /v1/rules/delivery/pipelines/active` 由网关拉取并覆盖 YAML/内置 profile（失败 fail-open）。`GET /api/rules/pipeline/overview` 聚合运行中实验流量分支、变体分组、生效管线/版本与各 Hook 规则分布，`/rules/pipeline` 顶部以流量分流条+分支→管线阶段流程图呈现，并区分系统预设/自定义/覆盖默认/草稿未生效；占比为配置计划流量。
- **Golden Vectors**：`contracts/vectors/` 是 shared/runtime/gateway 的契约基线。修改哈希或分桶逻辑后运行 `node scripts/generate-vectors.mjs`（只重新生成 `query-hash.json`/`bucketing.json` 并规范化其余文件；`pipeline.json`/`fail-open.json`/`stage-pipeline.json` 为人工维护）。可插拔管线新增语义覆盖在 `stage-pipeline.json`，旧向量期望不变。

## 常用命令

```bash
pnpm install

# 测试（workspace 共 16 个包/应用）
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
