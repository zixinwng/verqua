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
- **问题治理自动流程**：`POST /api/cases/import/eval` 从离线评测轮次导入所选低分查询（`source=queryjudge`，携带 `top_k_items` 快照、`daily_pv`、`round_id`），导入后自动调用 AI 语义归簇（`organize.ts`，复用已有开放簇或新建簇，LLM 不可用/解析失败回退确定性归簇并写入历史/重算簇聚合）；`POST /api/cases/organize` 支持手动重新整理。`POST /api/cases/auto-diagnose` 仅需查询词：由 `apps/api/src/auto-diagnosis.ts` 拉取实时连接器/规则快照并接入遥测近 7 天 PV/CTR/转化/零结果率（保留 `known` 与来源，缺失不补零），再走 LLM/启发式诊断生成 Badcase；`/cases/items`（标题「发现问题」）提供智能新增、AI 归簇整理、宽居中详情弹窗（`CaseDetailDialog`，支持上/下一条与原始 JSON 折叠调试区）与多源导入弹窗（离线评测/文件导入页签，`/cases/import` 重定向到 `/cases/items?import=1`）。`GET /api/cases/overview?project_id=&days=`（注入 `MetricsReader` 实时读取查询指标）返回 KPI、问题类型 PV 占比、生命周期进度和 Top 在线问题簇（实时 PV 优先，缺失回退存量 PV 并标注 `pv_source`）；独立首页 `/cases/overview` 用气泡大小表达 PV、颜色深浅表达严重程度，顶部「问题治理」默认进入该页。侧边栏仅问题概览(`/cases/overview`)、发现问题(`/cases/items`)、问题簇(`/cases/clusters`，标题「问题簇」，合并/拆分/重聚类/状态变更均通过 `ElDialog` 确认，时间线事件展示可读摘要并折叠原始 JSON)；`/cases/governance` 重定向到 `/cases/clusters?queue=pending_attribution`。
- **租户模块开关**：`enabled_modules`（`eval | cases | rules | experiments`）同时约束顶部导航、前端路由 `meta.module`、后端中间件（`requireModule` → `403 module_disabled`）和 `DomainEventBus` 订阅者所属模块。`meta.admin` 仅 `owner/admin` 可见；当前 `admin@verqua.dev` 为 owner、`reviewer@verqua.dev` 为 editor。Gateway 与 telemetry 是数据面基础设施，不做模块开关。
- **内部事件总线**：事件类型 `<module>.<aggregate>.<action>`；业务模块事件（`eval.*`/`cases.*`/`rules.*`/`experiments.*`）发布时必须带非空 `projectId`，`platform.*` 可选；消费者订阅时声明所属模块。合成门禁轮次不得自动发布 `eval.round.completed`。事件投递至少一次，消费者需幂等。
- **API 宿主与 Demo Seed**：Node 启动时先执行 6 包迁移，再幂等 seed `demo` 租户；设置 `VERQUA_AUTO_SEED=false` 可禁用，`DEMO_SEARCH_URL` 覆盖 demo 连接器地址。默认端口 `8790`（`VERQUA_PORT`/`PORT`），独立启动 API 默认 SQLite 内存库，可用 `VERQUA_SQLITE_PATH`、`VERQUA_DATABASE_URL` 或 `VERQUA_PG_URL` 切换；`pnpm dev:fullstack` 在未显式指定数据库环境变量时默认注入 `VERQUA_SQLITE_PATH=<repo>/.local/verqua-dev.sqlite`（父目录自动创建、`.local/` 已 gitignore），支持 `--reset` 或 `VERQUA_RESET_DB=1` 在启动前清理本地 SQLite（含 `-wal`/`-shm`/`-journal`）后重新迁移/seed，并打印数据库路径与重置提示（PostgreSQL 配置不会被文件删除）。Demo 账号：`admin@verqua.dev / verqua123`、`reviewer@verqua.dev / verqua123`。
- **Web 控制台**：双层 UI —— `src/ui-kit/`（对齐根目录 [`DESIGN.md`](./DESIGN.md) 的 Vercel 设计体系 tokens/组件，Light-first 并支持 Dark 切换，纯 props/slots/emits）+ Element Plus；样式变量统一从 `tokens.css`（`Geist Variable` + `Geist Mono Variable`、极简黑白灰 `#fafafa`/`#ffffff` 与 `#000000`/`#0a0a0a` 双主题、单色高对比主按钮 `#171717`/`#ededed` + Geist Blue `#0070f3`/`#52a8ff` 链接与控件强调色）与 `ui-kit/el-overrides.css` 桥接，避免页面级内联布局样式。后端 DTO/客户端是手写的，改接口时同步 `src/api/types.ts`、`src/api/client.ts` 及测试。重构页面时保留既有 `data-test` 选择器与流程测试依赖的 DOM/行为。「干预与规则」默认入口为 `/rules/pipeline`（管线总览，流量卡片折叠展示 Hook 规则计数），侧栏顺序为 `管线总览 → 规则集管理 → 沙箱测试 → 发布与审批 → 全局黑名单`；包含独立详情页 `/rules/pipelines/:id`（3 Tab：可折叠阶段编排与脏状态提醒/M:N 绑定与 Hook 命中/版本发布）与 `/rules/rulesets/:id`（Hook 筛选/规则编辑与启停开关 `PATCH /rulesets/:id/rules/:ruleId`/可读载荷摘要/诊断定位/被引用管线）、双 Tab 发布审批中心 `/rules/releases`（管线发布/规则集发布，宽评审 `ElDialog` 展示相对 `active` 版本 Diff 与就地审批，含状态筛选与本人提交禁自批前置校验）、管线中心沙箱 `/rules/sandbox`（基于 `before_items` 的真 SERP Before/After 对比，AI 规则建议移至次级 Tab，保留 `?cluster_id=`）、全局黑名单（`GET/DELETE /blocklist/entries` 展示原因并支持确认移除，非 query 维度锁定 `exact`，非管理员禁用组织级新增）；所有新建、评审与高危确认表单统一使用居中 `ElDialog` 弹窗。切换顶栏项目时 `rules-pipeline-detail` 与 `rules-ruleset-detail` 自动跳回各自列表页。实验新建页消费 `GET /rules/eligible-options`，仅允许选择已审批通过的 `ruleset_version` 与 `pipeline.profile`/`version`（含系统预设 `default`），并支持动态 `pipeline.tunables` 编辑。
- **遥测管理台与 UX 优化**：系统设置新增 `/admin/telemetry`（`meta.admin` 与侧栏「遥测与埋点」），三 Tab：埋点密钥（`GET/POST/DELETE /api/telemetry/ingest-keys` 按当前项目过滤，创建后一次性 `ElDialog` 展示明文 `vtk_` Key + 复制 + `@verqua/sdk` `createTelemetryClient` 接入片段）、外部拉数源 HTTP Pull（`GET/POST/PATCH/DELETE /api/telemetry/sources`；草稿态直接编辑/删除，激活/修改/停用/触发同步分别调用 `POST /api/telemetry/sources/:id/{activate,update,disable,sync}` 生成 `change_requests` 并提示跳转 `/admin/approvals`，`GET .../sync-runs` 查看水印/状态/结果）、查询指标探查（`GET /api/telemetry/metrics/queries`，按当前项目 + query/query_hash + 时间 + hour/day 展示 PV/CTR/CVR/零结果率与 `source`/`known`/`updated_at`，`known: false` 显式「无数据」不补零）。Autopilot 页建议列表展示目标簇标题/Query、目标规则集名称、规则类型与可读载荷摘要，待处理建议支持「采纳」（居中 `ElDialog` 选择/确认目标规则集，调用 `POST /api/rules/ai/suggestions/:id/accept`）与「驳回」（确认后调用 `/dismiss`）；Run 列表映射规则集名称并中文化步骤/状态；详情抽屉将 `source`/`preview_snapshot`/`error` 渲染为结构化卡片，原始 JSON 默认折叠在「原始调试数据」。新建实验页流量范围以百分比输入/滑块（0–100%）与 `range_start`/`range_end`（0–10000）双向换算，原始桶号输入保留在折叠高级设置；统一 `utils/separator.ts` 生成 ` · ` 分隔符避免乱码。对应规格 `web-console/telemetry-and-autopilot`。
- **管理表单、审批可读化与接入引导**：连接器管理按 `type`（`demo`/`elasticsearch`/`opensearch`/`rest_json`）动态渲染结构化字段（Endpoint/Base URL、Index/Path/Method、Timeout、认证方式与 Header/API Key/账密），新建切换类型自动填充默认模板，保留「高级 JSON 模式」兼容自定义配置；LLM 提供方新建弹窗内置常用提供方预设（OpenAI/DeepSeek/Kimi/OpenCode/通义千问/智谱 GLM/硅基流动，均为 `openai_compatible`，选择后快速填充名称、基础地址与默认模型且可手动修改）；`POST /llm-providers/:id/test`（`admin`，8s 超时）对已配置 OpenAI 兼容提供方执行 `max_tokens: 1` 最小探活并返回 `{ ok, latency_ms, model, error?, status? }`（401 密钥无效、404 模型不存在、超时/连接失败/配置不完整；Workers AI 返回绑定未配置），`/admin/llm` 操作列「测试连接」展示成功耗时或明确失败原因；租户无可用默认 LLM 时总览首页、Autopilot 页与「发现问题 → 智能新增」弹窗展示非阻塞启发式兜底提示条，仅管理员显示 `/admin/llm` 配置按钮；`/admin/members` 移除租户成员与项目成员均通过 `ElMessageBox.confirm` 二次确认并展示成员名称/邮箱及影响范围（取消不调用删除）；`/admin/approvals` 展开详情优先展示结构化摘要（变更类型、目标资源、字段 Before→After、执行状态/结果），原始 `diff`/`payload`/`apply_result` 折叠进调试区；总览首页待办新增「待审批发布与变更」聚合规则/管线发布 `pending_approval` 与管理员可见的 `change_requests` `pending`，提供 `/rules/releases` 与 `/admin/approvals` 入口（非管理员不请求变更单 API）。根目录 `README.md` 提供产品定位、五步闭环、5 分钟启动、Demo 账号与双人审批切换、连接器与 SDK 埋点示例、环境变量与 Docker 部署；`pnpm dev:fullstack`（`scripts/dev-fullstack.mjs`）一键拉起 demo-search（7801）、api（8790）与 web Vite（5173），默认持久化 SQLite `.local/verqua-dev.sqlite`、支持 `--reset`/`VERQUA_RESET_DB=1`，打印 URL、数据库路径/重置提示与 Demo 账号并在 SIGINT/SIGTERM 清理子进程。对应规格 `web-console/admin-forms-and-onboarding`。
- **实验决策与自托管部署**：`POST /api/experiments/experiments/:id/{pause,resume}` 仅允许 `running ↔ paused`（非法流转 `409 invalid_state_transition`），保留 `started_at`、追加审计（`experiment.paused`/`experiment.resumed`）并发布带 `projectId` 的 `experiments.experiment.{paused,resumed}` 事件；暂停的实验不出现在 `GET /assignment/config` 与网关本地分流中。`GET .../report` 增加每变体 `significance`（`control`/`significant_positive`/`significant_negative`/`not_significant`/`insufficient_sample`，每组最少 20 曝光，样本不足时 `z`/`p_value` 为 null）与按 UTC 日聚合 `daily_series`（排除 `policy_blocked` 零结果）。实验详情页提供暂停（二次确认说明停止分流）/恢复按钮、实验组相对 CTR/CVR Lift + p-value + 显著性徽标（对照显示基准）、轻量 SVG 分日趋势图（CTR/CVR/零结果率切换与对照组/实验组图例），结论弹窗使用项目问题簇多选（标题+ID，加载失败可降级）、结构化「关键指标/结论备注」输入与默认折叠的原始证据 JSON，仍提交 `human_confirmed`、顶层 `cluster_ids` 与 `evidence.cluster_ids`。根目录 `Dockerfile` 多 target：`gateway`（最终默认 target，兼容既有网关）、`api`（`VERQUA_HOST=0.0.0.0`、默认 SQLite `/app/data/verqua.sqlite` 卷、可用 `VERQUA_PG_URL` 切 PostgreSQL）、`web`（Nginx 托管静态产物并反代 `/api`、`/v1` 至 `API_UPSTREAM`）、`demo-search`；`docker-compose.yml` 一键拉起 api（`verqua-data` 卷）、web、gateway 与 `demo` profile 的可选 demo-search，变量见 `.env.example`；`pnpm check:selfhost`（`scripts/validate-selfhost.mjs`）无 Docker 静态校验 Dockerfile/Compose/`.env.example`/Nginx 模板，真实镜像构建需在安装 Docker 的环境执行。
- **账号自助、角色落地与双语控制台**：`POST /api/platform/auth/change-password` 允许用户会话校验当前密码与新密码强度（8–128 位，含字母与数字）后更新哈希、写审计并轮换会话令牌（API Token 返回 `403 user_session_required`；当前密码错误返回 `400 invalid_current_password`，不触发 401 清会话）；`GET /api/platform/auth/me` 返回 `project_roles: Array<{ project_id, project_slug, project_name, role }>`（租户 `owner`/`admin` 隐式 `project_admin`，显式 `project_memberships` 覆盖，其余按租户角色映射；Token 调用返回空数组）。控制台顶栏用户名（`data-test="user-name"`）打开居中「账号设置」`ElDialog`，展示账号/租户角色/项目权限并支持自助改密（改密成功后持久化轮换 Token 并清空表单）。登录后无显式内部 `redirect` 时，`annotator` 且租户启用 `eval` 默认落地 `/eval/tasks`，其余角色/配置保持 `/overview`（`resolveLandingPath`，拒绝 `//` 与外部 URL 重定向）；Demo 一键登录复用同一逻辑。Web 支持 `zh-CN` / `en-US` 双语：`src/i18n.ts` 管理 `verqua-locale` 持久化与 `<html lang>`，顶栏/登录页/落地页提供 `LocaleToggle`；`locales/en-US.ts` 必须与 `zh-CN.ts` 键集合及插值占位符完全一致（`src/i18n.test.ts` 强制校验且 en-US 不得残留中文字符），并行分支新增 `zh-CN` 键时必须同步补齐 `en-US`。对应规格 `account-self-service` 与 `web-console/account-and-i18n`。
- **规则集与管线关系**：规则集是按版本发布的确定性规则包，规则类型固定落到管线 Hook（改写/同义词→`pre_recall`、屏蔽/兜底→`post_recall`、加权/降权→`score_adjust`、置顶→`finalize`）。管线与规则集通过 `rule_pipeline_ruleset_bindings` 建立有序多对多绑定（引用 `ruleset_id`，运行时浮动到各自 `active_ruleset_version`；创建不可变管线版本时快照 `ruleset_bindings`），运行时经 `mergeCompiledRulesets()` 按 `priority DESC, binding_order ASC, rule_id ASC` 确定性合并并标记 `source_ruleset_version`；实验 variant `ruleset_version` 可替换同名绑定或追加未绑定规则集，全局黑名单无条件绕过绑定优先生效。管线版本与规则集统一审批发布状态机（`draft → pending_approval → published_experiment → active | superseded | rolled_back`，双人审批 `409 dual_approval_required`，已移除直发 `/pipeline/profiles/:id/publish`），并触发 `rules.pipeline.{published,rolled_back}` 事件与 `experiments.concluded` 自动激活/回滚。`GET /v1/rules/delivery/pipelines/active` 同时下发 `profiles`（active）与 `experiment_versions`（`published_experiment`），网关 `RulePilotClient` 缓存覆盖（失败 fail-open）。`apps/api/src/app.ts` 向 `packages/experiments` 注入 `validateVariantBindings` 准入校验，拒绝未发布/草稿/跨项目引用（`422 ruleset_not_published` / `422 pipeline_not_published` / `400 cross_project_operation_forbidden`）。`GET /api/rules/pipeline/overview` 聚合运行中实验流量分支、变体分组、生效管线/版本、绑定规则集与各 Hook 规则分布（占比为配置计划流量）。
- **AI Agent 接入面（MCP / CLI）**：`packages/mcp` 为 stdio JSON-RPC 服务，项目作用域工具 `list_clusters`/`ingest_badcases`/`suggest_rules`/`preview_sandbox`/`create_experiment` 接受 `project_id` 并按路由透传（query/body）；新增 `list_projects`、`auto_diagnose_query`、`get_query_metrics`、`get_eligible_options`、`start_autopilot_run`、`get_autopilot_run`、只读 `list_change_requests`；`preview_sandbox` 支持 `pipeline_id`/`pipeline_version`（`POST /v1/rules/sandbox/preview` 接受 `body.pipeline_id` 作为 `pipeline_profile_id` 的别名，支持 profile id 或按 `project_id` 限定的 slug），`create_experiment` 的 `inputSchema` 明确 `ruleset_version` 与 variant `algorithm_params.pipeline { profile, version?, tunables? }`。`packages/mcp/SKILL.md` 是客户侧 Agent 接入指南（MCP stdio 配置、标准闭环 SOP 与安全边界：生产影响变更必须人工通过 `change_requests` 确认，Agent 仅提交建议/请求，API Token/AI/自动化不能审批）。`packages/cli` 支持全局 `--project <id>`（优先于环境变量）与 `VERQUA_PROJECT_ID` 自动透传至项目作用域子命令，并新增 `project list [--status active|archived]`、`case diagnose <query> [--env primary|staging]`、`metrics queries --project <id> --from <iso> --to <iso> [--granularity hour|day] [--query] [--query-hash] [--env] [--source]`。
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

# 自托管部署资产静态校验（无需 Docker daemon）
pnpm check:selfhost

# 本地开发/演示
pnpm demo                                              # demo-search 7801 + gateway 8787（不含 api/web）
pnpm dev:fullstack                                     # 一键拉起 demo-search 7801 + api 8790 + web Vite 5173（打印 URL/账号）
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
