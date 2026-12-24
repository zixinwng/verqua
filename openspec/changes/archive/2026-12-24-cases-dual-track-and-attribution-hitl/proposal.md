# Proposal: Cases Dual-Track Disposition and Attribution HITL (`cases-dual-track-and-attribution-hitl`)

## Why

问题治理模块目前存在几处阻断闭环的断层：

- `CasesItemsPage` 与 `CasesClustersPage` 的搜索、信号、严重程度、根因筛选都在前端对当前页 10 条数据过滤，分页总数是伪估算，筛选结果严重漏数；
- 缺少从线上 Telemetry 自动发现异常 Query 的入口，也缺少 Badcase 批量处置（归簇、关闭/忽略、建评测）；
- 问题簇的 5 个队列没有数量角标，`merge_suggestion` 只有平铺表格，无法直观对比簇 A/B 并一键确认或忽略 AI 合并建议；
- AI 归因结果没有人工确认与覆盖入口（根因分类、严重度、诊断摘要、责任人），也无法审计人工修正；
- 处置区对所有根因都只给「移交至规则 / 沙箱 / Autopilot」，排序/召回模型问题和数据/前端工程问题没有对应的结构化任务单与样本导出，造成「什么问题都往规则集里塞」；
- 处于修复中/待验证阶段的问题簇没有关联规则/实验、近 7 日指标趋势、代表 Query 最新 SERP 抽检和确认闭环流程，只能盲目改状态。

本变更补齐「多源自动汇集 → 人工确认归因 → 按根因三轨分流 → 修复效果验证闭环」，是审计路线图 Phase 1 的核心治理能力。

## What Changes

- **服务端筛选与精确分页（REQ-CA-01）**：`GET /cases` 与 `GET /clusters` 支持服务端 `search`、`signal_type`/`signal`、`severity`、`root_cause`、`status`、`queue` 等筛选并返回精确 `total`（分页基于全量过滤结果）；保留现有参数语义，前端移除当前页前端过滤和伪估算。
- **Telemetry 异常扫描与 Badcase 批量操作（REQ-CA-02）**：
  - 新增项目级 `POST /cases/scan/telemetry`：通过共享 `MetricsReader` 读取窗口内指标，按可配置阈值（零结果率、相对大盘低 CTR、高改写率、最小 PV）筛选异常 Query，支持 dry-run、幂等去重、`known:false` 显式无数据与快照元数据/来源记录；成功后写入 `source=online_signal` Badcase。
  - 为 Telemetry 查询指标补充可选改写计数/改写率（`rewrite_count`/`rewrite_rate`，由 `search` 事件 `props.rewritten=true` 约定汇总），扩展 `MetricsReader` 契约并在 telemetry 双数据库 Schema 中同步落盘。
  - 新增 `POST /cases/batch/assign-cluster`、`POST /cases/batch/close`（含忽略标记/原因）、`POST /cases/batch/eval`（通过注入的 eval bridge 创建评测轮次），并在 `CasesItemsPage` 增加行勾选与批量操作确认弹窗。
- **队列实时计数与 AI 合并建议卡片（REQ-CA-03）**：`GET /clusters` 返回 5 个队列的实时 `queue_counts`；新增合并建议生成/列表/确认/忽略接口，返回成对簇信息、相似度、理由、代表查询；`CasesClustersPage` 页签展示计数角标，`merge_suggestion` 队列渲染成对卡片并支持确认合并/忽略弹窗。
- **人工归因确认与覆盖（REQ-CA-04）**：新增 `POST /cases/clusters/:id/attribution/confirm`，支持确认 AI 归因或人工修改根因分类、严重度、诊断摘要、建议、责任人；保留 AI 原始归因记录不覆盖，新增人类归因记录（`proposed_by=human`）、历史事件与字段变更快照，问题簇表新增 `severity`/`severity_source` 并保留人工覆盖；详情页增加确认/修正弹窗与时间线可读摘要。
- **根因驱动三轨处置（REQ-CA-05）**：新增 `GET /cases/clusters/:id/routing` 以及任务单/QuerySet/导出接口：
  - `synonym`/`tokenization` → 规则轨（Autopilot / 批量 Sandbox，保留 `POST /clusters/:id/handoff`）；
  - `ranking`/`recall` → 算法模型优化轨（结构化 Brief：代表 Query、正负样本对、特征/分数证据、预计影响 PV；导出 JSONL/CSV 样本集；保存为项目 QuerySet；指派负责人并通过 `cases.routing.ticket_created` 事件经平台 outbound webhook 推送外部工单；保留可选临时止血规则入口）；
  - `data`/`frontend`/`other` → 数据/工程修复轨（异常商品/ SERP 快照/复现 Query/影响 PV 的结构化排查单、Markdown 导出、负责人与外部工单）。
  - 新增 `case_action_tickets` 表与工单读取/更新接口；处置路由面板在 `CasesClusterDetailPage` 按根因切换主推荐动作与交接物，模块间保持通过 shared 契约 / apps/api 注入 / 平台 webhook 解耦。
- **修复效果验证与确认闭环（REQ-CA-06）**：新增 `GET /cases/clusters/:id/verification`、`POST /cases/clusters/:id/verification/serp`、`POST /cases/clusters/:id/confirm-closure`；为 `fixing`/`to_verify`/`verified` 问题簇展示关联规则/实验 ID（含可读标签）、近 7 日受影响 PV/零结果率/CTR 趋势（逐日 `known` 语义、明确来源，不补零）、代表 Query 最新在线 SERP 抽检样本及确认闭环弹窗。
- **跨切面**：所有新增文案/状态/根因/轨道标签进入 i18n 词典；保留既有 `data-test` 选择器、路由与 API 兼容；新增确认/编辑表单使用居中 `ElDialog`；API 类型与客户端同步；事件带 `projectId`；项目隔离、RBAC 与模块开关一致；Schema 变更同步双数据库方言 5 处并通过 `pnpm build:pg`。

## Capabilities

### New Capabilities

- `cases-governance`: 问题治理的服务端筛选/分页、Telemetry 异常扫描与批量操作、队列计数与 AI 合并建议、人工归因确认/覆盖、根因驱动三轨处置与任务单/样本导出、修复验证与闭环确认，以及对应控制台交互与 i18n/兼容约束。

### Modified Capabilities

- `web-console/closed-loop-guidance`: 问题簇详情页的下一步导航由统一「移交至规则/沙箱」改为按根因驱动的规则/算法/数据工程三轨处置与修复闭环验证入口，同时保留评测回归与规则交接路径。

## Impact

- `packages/cases`：服务端筛选与分页、Telemetry 扫描、批量操作、队列计数与合并建议、人工归因、处置路由/任务单/导出/QuerySet、验证与闭环；新增 `case_action_tickets` 表与 `case_clusters.severity` 列；DTO/服务/路由/测试。
- `packages/telemetry` 与 `packages/shared`：查询指标补充改写计数/改写率（`QueryMetricsBucket` 可选字段 + `tel_query_metrics_*` 列 + ingest/rollup/metrics）；Schema 5 处同步与测试。
- `packages/platform`：`CORE_DOMAIN_EVENTS` 增加 `cases.routing.ticket_created`；复用现有 `query-sets` 与 outbound webhook。
- `apps/api`：注入 `CaseEvalRoundCreator`、`MetricsReader`、`CaseAutoDiagnoser` 与可选验证链接解析器；集成测试覆盖批量建评测、QuerySet 持久化与 webhook 工单推送。
- `apps/web`：`CasesItemsPage`、`CasesClustersPage`、`CasesClusterDetailPage`（及新增弹窗/组件）、`api/types.ts`、`api/client.ts`、i18n 词典与测试（保留 `data-test` 选择器）。
- 文档：`openspec/specs/verqua-architecture.md`、`AGENTS.md` 同步新表/事件/契约/流程。
