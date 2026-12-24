# Proposal

## Why

「干预与规则」（`rules`）模块当前存在信息架构碎片化、治理流程不对称、交互形态不统一以及前后端能力脱节的问题：`RulesPipelinePage.vue` 将流量分流态势、管线列表、内联新建/编辑大表单、重复拓扑预览、版本历史、Hook 规则表与 Provider 说明全部堆叠在一页且无法点击下钻；`RulesRulesetsPage.vue` 在详情抽屉内叠加新增规则抽屉；`RulesSandboxPage.vue` 无法选择管线（草稿或已发布版本）进行回放；管线发布绕过审批直接生效，与规则集的双人审批流程不对称，且实验新建页允许手填未发布版本号。需要在领域模型、运行时内核、治理状态机与控制台信息架构四个层面做一次整体收敛。

## What Changes

- **管线与规则集多对多绑定（M:N）**：
  - 在 `packages/rules` 新增双数据库方言的绑定关系表 `rule_pipeline_ruleset_bindings`（按 `(tenant_id, project_id, profile_id, ruleset_id)` 唯一，含 `priority_order`），使一条管线可按顺序挂载多个规则集、一个规则集可复用于多条管线。
  - 运行时绑定采用「引用 `ruleset_id` 浮动到其 `active` 发布版本」模型，日常规则修改无需反复重审管线；发布管线版本时将该绑定列表快照写入不可变的 `rule_pipeline_versions.definition_json`。
  - 在 `@verqua/runtime` 为 `PipelineDefinition` 新增可选 `ruleset_bindings` 字段并提供确定性合并器 `mergeCompiledRulesets()`（按 `priority DESC, binding_order ASC, rule_id ASC` 排序并保留 `source_ruleset_version`）；未声明绑定时 100% 保持既有单规则集行为，现有 Golden Vectors 不受影响。
  - 实验变体指定 `ruleset_version` 时，若匹配已绑定规则集（同 `ruleset_slug` / `ruleset_id`）则替换该规则集版本，未匹配时追加合并，支持在多规则集管线内单点 A/B 实验。
  - 全局黑名单（组织合规级 + 项目业务级）继续独立于管线-规则集关系，在进入任何管线前及召回/置顶/广告混排阶段保持全局最高优先级熔断与拦截。
- **管线与规则集统一发布/审批与实验准入**：
  - **BREAKING** 扩展 `rule_pipeline_versions` 状态机与审计字段，使管线版本与规则集对齐为 `draft → pending_approval → published_experiment → active | superseded | rolled_back`，强制双人审批（`approverId !== requestedBy`），并支持回滚恢复上一生效版本、发布 `rules.pipeline.published` / `rules.pipeline.rolled_back` 内部事件及消费 `experiments.concluded`。
  - **BREAKING** 既有直发接口 `POST /pipeline/profiles/:id/publish` 迁移/替换为受控的版本草稿与审批发布路由（`/pipeline/profiles/:id/releases`、`/pipeline/releases`、`/pipeline/versions/:version/{submit-approval,approve,reject,activate,rollback}`）。
  - 扩展 `GET /v1/rules/delivery/pipelines/active` 同时下发 `active` 管线与 `experiment_versions`（`published_experiment` 快照），并扩展 `resolvePipelineForAssignment` 支持可选 `algorithm_params.pipeline.version`，使实验可以灰度验证新管线版本而不影响线上默认流量。
  - 在 `createExperimentRoutes` 注入可选跨模块准入校验器（由 `apps/api/src/app.ts` 装配），`POST /experiments` 拒绝未发布/未审批的 `ruleset_version`（`422 ruleset_not_published`）与 `algorithm_params.pipeline`（`422 pipeline_not_published`），允许系统预设 `default`。
- **沙箱支持选择管线回放**：
  - 扩展 `POST /rules/sandbox/preview` 支持 `pipeline_profile_id`、`pipeline_mode`（`draft | active`）、`pipeline_version` 与可选 `ruleset_ids[]`（未显式传入规则集或临时规则时默认加载该管线绑定的规则集），返回合并冲突、`applied_rulesets` 与完整 `stage_traces`。
- **「干预与规则」控制台信息架构重构与统一弹窗规范**：
  - **BREAKING** 顶部导航「干预与规则」默认入口从 `/rules/rulesets` 调整为 `/rules/pipeline`（「管线总览」）；侧边栏顺序调整为：`管线总览` → `规则集管理` → `沙箱测试` → `发布与审批` → `全局黑名单`。
  - 「管线总览」（`/rules/pipeline`）顶部增加全局护栏状态条（默认管线、生效规则集、全局黑名单），中间流量分流与分支链路图中的所有管线、阶段、规则集与规则节点支持点击下钻，下方提供管线目录表。
  - 新增独立详情页：`/rules/pipelines/:id`（Tab 化承载「基本信息与阶段编排」「关联规则集与 Hook 命中」「版本与发布记录」，顶部提供「去沙箱测试」直达按钮）和 `/rules/rulesets/:id`（替代原侧边抽屉叠抽屉，支持按 Hook 筛选、冲突诊断与查看被引用管线）。
  - 「发布与审批」（`/rules/releases`）升级为统一治理中心，提供「管线发布」「规则集发布」双 Tab，按当前状态仅展示合法操作按钮。
  - 「沙箱测试」（`/rules/sandbox`）升级为以「管线（草稿/版本）+ 规则集/临时规则 + 查询」为核心的回放工作台，AI 规则建议移入次级 Tab/弹窗并保留 `?cluster_id=` 深链。
  - **BREAKING** 实验新建页（`ExperimentsNewPage.vue`）将 `ruleset_version` 与 `pipeline.profile` 的自由文本输入框改为下拉选择器，仅列出合法的已发布/实验态版本及系统预设 `default`。
  - **统一弹窗规范**：「干预与规则」内所有新建/新增/发起操作表单（新建管线、新建规则集、新增规则、新增黑名单、创建版本、发起门禁/提交审批/审批/驳回/回滚）统一使用居中 `ElDialog`，消除页面内联大表单与抽屉叠抽屉。

## Capabilities

### New Capabilities
- `rules-pipeline-governance`: 覆盖管线与规则集的多对多绑定与快照、运行时确定性多规则集合并及实验覆盖、管线与规则集统一审批发布状态机、网关实验版本下发、实验创建准入校验以及沙箱按管线回放。
- `web-console/rules-ia`: 覆盖重构后的「干预与规则」信息架构（默认进入管线总览且可点击下钻、管线与规则集独立详情页、统一发布与审批中心、全局新建弹窗规范以及实验新建页已发布版本下拉选择）。

### Modified Capabilities
- `web-console/workspace-pages`: 修改 `规则沙箱并排工作台` 需求，使 `/rules/sandbox` 聚焦「管线 + 规则集 + 查询」回放测试与逐阶段轨迹展示，并将 AI 规则建议收口到次级 Tab/弹窗，同时保留 `?cluster_id=` 深链与窄屏单列响应式约束。

## Impact

- **数据层（双数据库方言）**：`packages/rules` 5 处 Schema/迁移文件（`src/db/schema.sqlite.ts`、`src/db/schema.pg.ts`、`drizzle/0001_init.sql`、`drizzle-pg/0001_init.sql`、`src/db/migrations.ts`），需通过 `pnpm build:pg`。
- **运行时与网关**：`packages/runtime`（`pipeline/definition.ts`、`pipeline/types.ts`、`pipeline/engine.ts`、`runtime.ts`、`sandbox-engine.ts`、`clients/rulepilot.ts`）及 `apps/gateway`（透传 `experiment_versions` 供实验分流按版本命中）。
- **后端服务与事件**：`packages/rules`（`pipelines.ts`、`pipeline-catalog.ts`、`sandbox.ts`、`releases.ts`、`routes.ts`、`events.ts`）、`packages/experiments`（`routes.ts` 准入校验回调注入）、`apps/api`（`app.ts` 装配、`pipeline-overview.ts`、`seed.ts` 演示数据）。
- **前端控制台**：`apps/web/src/{api/types.ts,api/client.ts,navigation.ts,router.ts,locales/zh-CN.ts}`、`apps/web/src/pages/rules/*`（新增管线/规则集详情页，精简重组总览/列表/沙箱/发布页）、`apps/web/src/pages/experiments/ExperimentsNewPage.vue` 及对应测试套件（`navigation.test.ts`、`pipeline-visibility.test.ts`、`cases-rules-flow.test.ts`、`experiments-flow.test.ts`）。
- **文档基线**：实现完成后同步更新 `openspec/specs/verqua-architecture.md` 与 `AGENTS.md`。
