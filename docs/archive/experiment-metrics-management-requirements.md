# Verqua 流量实验指标体系管理与统一遥测底座需求设计文档

> **状态**：待实施（Agent Handoff Ready）
> **基线代码版本**：已合并 `feat/search-core-es-pushdown-pagination-qu` (`3121fef`) 与 `feat/search-ai-answer` (`558f7b4` / `9232b3a`)
> **适用范围**：`@verqua/shared`、`@verqua/telemetry`、`@verqua/experiments`、`@verqua/mcp`、`apps/api`、`apps/web`
> **优先级**：P0（指标库 + 统一底座 + 核心指标闭环 + 解决 AI 回答冲突）→ P1（自定义指标 + 均值检验 + QU/AI 诊断切片）→ P2（CUPED / 多重检验 / 离线在线指标对照）

---

## 1. 背景与当前代码问题诊断

在最新合并 **ES 逻辑 Schema 映射 / 下推 / QU 查询理解** 与 **搜索 AI 回答（Search AI Answer）** 之后，Verqua 流量实验模块的指标体系暴露出以下结构性缺口，亟需统一收口与治理：

1. **缺少指标管理入口与资产表**：
   - `ExperimentsCenterTabs.vue` 仅包含「实验列表」「护栏告警与结题」「实验层管理」3 个 Tab，其中「护栏告警与结题」本质为 `exp_alerts` 告警处理表，无法管理指标定义或项目级默认护栏。
   - `packages/experiments/src/db/schema.*.ts` 中无 `exp_metrics` 表，`exp_experiments` 仅硬编码了 4 个护栏数值列（`guardrail_zero_result_max`、`guardrail_p95_latency_max_ms`、`guardrail_ctr_drop_max_rel`、`guardrail_error_rate_max`）。
2. **事件数据底座双轨分裂（`exp_events` vs `tel_events`）**：
   - 传统搜索实验指标（CTR、CVR、首击 MRR、改写率、零结果率、P95 延迟）从实验私表 `exp_events` 计算，该表缺少 `session_id`、`dwell_ms`、`value`（金额）。
   - 新合入的 AI 回答实验指标（`computeExperimentAiAnswerReport`）直接查全局遥测表 `tel_events`，包含会话解决率、30s 重搜率、GMV、TTFT、单次成本等。同一实验跨两张表计算，无法沉淀统一的自定义指标与统计引擎。
3. **核心指标（Primary Metric）未闭环，且与 AI 回答“防虹吸”逻辑冲突**：
   - 手动创建向导（`ExperimentCreateDialog.vue`）没有核心指标/辅助指标配置项；AI 创建模式仅提供自由文本输入，且采纳方案后未回填 `guardrail_metric_ids`。
   - `report.ts` 将 `primary_metric` 强行映射为 `"ctr" | "conversion_rate"` 且仅用于样本量估算；生成 `suggested_conclusion` 时硬编码按 `[conversionRate, ctr]` 遍历，忽略用户选择的核心指标。
   - AI 回答实验允许 SERP CTR 下降（零点击正收益），但主报告的 CTR 跌幅护栏和结题逻辑仍按纯搜索假设运行，极易导致**主报告建议回滚/自动暂停，而 AI 回答面板判定为 `net_positive_zero_click`** 的冲突。
4. **统计检验与诊断切片不完整**：
   - `stats.ts` 仅有两比例 Z 检验（`zTestTwoProps`），导致 `first_click_mrr`、`gmv`、`avg_ttft_ms`、`avg_cost_usd` 及 AI 回答防虹吸差值均缺乏显著性检验（p-value / 95% CI）。
   - 护栏缺少最小样本门槛，小流量初期波动易误触发 `auto_pause`。
   - 实验切片仅支持 `head / torso / tail`，尚未利用新合入的 QU 改写/过滤标记与 AI 回答触发状态做下钻诊断。

---

## 2. 核心架构原则

1. **单一事件事实源（Unified Telemetry Spine）**：
   - 以 `tel_events` 为流量实验指标计算的主数据源；保留 `POST /v1/experiments/events` 向后兼容，写入层自动归一化并同步写入 `tel_events`（幂等去重键 `event_id`），报告计算兼容读取历史 `exp_events`（若该实验在 `tel_events` 无记录则优雅回退）。
2. **能力感知与零侵入（Opt-In Zero-Intrusion）**：
   - 严格遵守 `openspec/specs/search-ai-answer/spec.md` 契约：当项目 `ai_capabilities.search_ai_answer = false` 时，指标管理页、实验创建向导、AI 规划器与实验报告**完全隐藏** L2 AI 回答专项指标包与 AI 回答实验模板，对纯搜索项目零侵入。
3. **场景自适应默认配置（Low-Friction for Small Teams）**：
   - 面向 1–2 人小团队高频迭代，创建实验时根据变体绑定内容自动匹配推荐指标组（纯搜索模板 vs AI 回答模板），无需每次手动从零勾选，同时允许随时微调。
4. **向后兼容与双数据库方言一致**：
   - 所有新增表与字段必须同时在 SQLite/D1（`schema.sqlite.ts`）与 PostgreSQL（`schema.pg.ts`）及迁移脚本（`migrations.ts`）中保持完全一致，并通过 `pnpm build:pg` 验证。
   - `ExperimentReport` 响应保留现有 `ctr`、`conversion_rate`、`guardrails`、`ai_answer_report` 字段，避免破坏既有测试和消费方；新增统一的 `metrics`、`primary_metric_id`、`guardrail_results`、`diagnostic_slices` 字段。

---

## 3. 数据模型与共享契约设计

### 3.1 `@verqua/shared` 遥测事件扩展（`packages/shared/src/telemetry.ts`）

在 `TELEMETRY_EVENT_NAMES` 中补充以下事件名（保持向后兼容）：
- 新增 `"error"`：用于统一记录检索/管线/AI 回答运行时错误（此前仅存在于 `exp_events`）。
- 新增 `"custom"`：用于业务自定义事件（如加购、收藏、客服转人工），约定通过 `props.custom_event_name`（必填非空字符串，≤64 字符）标识具体业务事件名，并通过 `value`（可选数值）记录金额/时长等度量。

同时在 `TelemetryEventV1.props` 约定以下标准诊断属性（均可选，不破坏既有校验）：
- `query_bucket?: "head" | "torso" | "tail"`
- `first_click_rank?: number`
- `rewritten?: boolean`
- `qu_filtered?: boolean`（QU 提取到结构化过滤条件时为 `true`）
- `policy_blocked?: boolean`
- `category?: string`（对齐 ES Connector 逻辑字段）

### 3.2 新增指标定义表：`exp_metrics`（双数据库方言）

路径：`packages/experiments/src/db/schema.sqlite.ts` & `schema.pg.ts` & `migrations.ts`

| 字段名（DB） | 类型（SQLite / PG） | 约束 / 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `text` | PK (`expm_...`) | 指标主键 ID |
| `tenant_id` | `text` | NOT NULL | 租户 ID |
| `project_id` | `text` | NOT NULL | 项目 ID |
| `metric_key` | `text` | NOT NULL | 项目内唯一标识（如 `ctr`、`session_resolution_rate`、`custom_add_to_cart_rate`） |
| `name` | `text` | NOT NULL | 展示名称（预置指标支持前端 i18n 映射，自定义指标直接展示） |
| `description` | `text` | NULL | 指标业务口径说明 |
| `source_kind` | `text` | NOT NULL (`builtin` \| `custom`) | 系统预置 or 项目自定义 |
| `capability_scope` | `text` | NOT NULL (`core_search` \| `ai_answer` \| `custom`) | 能力作用域；`ai_answer` 仅在开启 `search_ai_answer` 时可见 |
| `category` | `text` | NOT NULL (`north_star` \| `quality` \| `performance` \| `cost` \| `business`) | 指标分组 |
| `stat_type` | `text` | NOT NULL (`proportion` \| `mean` \| `percentile` \| `composite`) | 统计计算类型 |
| `unit_scope` | `text` | NOT NULL (`exposure` \| `session` \| `unit`) | 聚合分母粒度（PV/请求级、会话级、分流单元/用户级） |
| `direction` | `text` | NOT NULL (`higher_is_better` \| `lower_is_better` \| `neutral`) | 期望变化方向 |
| `value_format` | `text` | NOT NULL (`percent` \| `number` \| `currency_usd` \| `currency_cny` \| `ms` \| `score`) | 前端格式化展示类型 |
| `definition_json` | `text` | NOT NULL DEFAULT `'{}'` | 声明式计算定义（见 §4.3） |
| `is_default_guardrail` | `integer(bool)` / `boolean` | NOT NULL DEFAULT `false` | 是否作为项目默认护栏自动带入新建实验 |
| `default_guardrail_config_json` | `text` | NULL | 默认护栏规则（阈值类型、阈值、严重级别、最小样本量） |
| `is_archived` | `integer(bool)` / `boolean` | NOT NULL DEFAULT `false` | 归档软删除标记（预置指标不可删除/归档） |
| `created_by` | `text` | NULL | 创建人 |
| `created_at` | `text` | NOT NULL | ISO-8601 |
| `updated_at` | `text` | NOT NULL | ISO-8601 |

**索引与约束**：
- 唯一索引：`exp_metrics_tenant_project_key_unique (tenant_id, project_id, metric_key)`
- 查询索引：`exp_metrics_tenant_project_scope_idx (tenant_id, project_id, capability_scope, is_archived)`

### 3.3 `exp_experiments` 表扩展字段

保留既有 4 个 `guardrail_*` 列与 `analysis_params_json` 向后兼容，新增以下列：

| 字段名（DB） | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `experiment_profile` | `text` | `'pure_search'` | 实验场景画像：`pure_search` \| `ai_answer` \| `hybrid`（创建时自动识别或显式指定） |
| `primary_metric_id` | `text` | NULL | 绑定的核心指标 `metric_key`（如 `ctr`、`conversion_rate`、`session_resolution_rate`） |
| `secondary_metric_ids_json` | `text` | `'[]'` | 绑定的辅助观察指标 `metric_key[]` |
| `guardrail_configs_json` | `text` | `'[]'` | 结构化护栏配置数组 `ExperimentGuardrailRule[]`（见 §5.2） |

**兼容同步规则**：
- 若调用方通过旧 API 仅传了 `guardrail_zero_result_max` 等 4 个旧字段而未传 `guardrail_configs`，后端自动将其转换为对应的 `guardrail_configs_json` 条目写入；反之，若传了 `guardrail_configs` 且包含这 4 项预置护栏，也同步回填对应旧列以保证老接口与老测试兼容。
- 若未传 `primary_metric_id`，从 `analysis_params.primary_metric_id` 兼容读取；若仍为空，则按 `experiment_profile` 自动回填默认值（`pure_search` → `ctr`，`ai_answer` → `session_resolution_rate`）。

---

## 4. 指标库分层规范与自定义 DSL

项目首次访问指标接口或创建项目时，幂等初始化（ensure/upsert）系统预置指标。

### 4.1 L1 纯搜索基础包（`capability_scope = 'core_search'`，所有项目默认可见）

| `metric_key` | 中文名 | 分类 | `stat_type` | `unit_scope` | 方向 | 默认护栏配置 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `ctr` | 搜索点击率 (CTR) | `north_star` | `proportion` | `exposure` | `higher_is_better` | 默认护栏（仅纯搜索）：相对跌幅 > 5%，`critical`，`min_sample: 100` |
| `conversion_rate` | 全局转化率 (CVR) | `north_star` | `proportion` | `exposure` | `higher_is_better` | 否 |
| `first_click_mrr` | 首击 MRR | `north_star` | `mean` | `exposure` | `higher_is_better` | 否 |
| `gmv_per_search` | 搜索人均/次均 GMV | `business` | `mean` | `exposure` | `higher_is_better` | 否 |
| `zero_result_rate` | 零结果率 | `quality` | `proportion` | `exposure` | `lower_is_better` | 默认护栏：绝对上限 > 5%，`critical`，`min_sample: 50` |
| `no_click_rate` | 无点击率（弃搜率） | `quality` | `proportion` | `exposure` | `lower_is_better` | 否 |
| `rewrite_rate` | Query 改写率 | `quality` | `proportion` | `exposure` | `neutral` | 否 |
| `p95_latency_ms` | P95 检索延迟 | `performance` | `percentile` | `exposure` | `lower_is_better` | 默认护栏：绝对上限 > 300ms，`critical`，`min_sample: 50` |
| `error_rate` | 接口错误率 | `performance` | `proportion` | `exposure` | `lower_is_better` | 默认护栏：绝对上限 > 1%，`critical`，`min_sample: 50` |

### 4.2 L2 AI 回答专项包（`capability_scope = 'ai_answer'`，仅 `search_ai_answer = true` 可见）

| `metric_key` | 中文名 | 分类 | `stat_type` | `unit_scope` | 方向 | 默认护栏配置 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `session_resolution_rate` | 会话解决率 | `north_star` | `proportion` | `session` | `higher_is_better` | 否（AI 回答默认核心指标） |
| `anti_siphoning_health` | 防虹吸综合护栏 | `quality` | `composite` | `session` | `higher_is_better` | 默认护栏（仅 AI 回答）：防虹吸判定为 `siphoning_warning` 时触发，`critical`，`min_sample: 100` |
| `query_reformulation_rate` | 30s 重搜/改写率 | `quality` | `proportion` | `session` | `lower_is_better` | 默认护栏（仅 AI 回答）：相对上升 > 10%，`warning`，`min_sample: 100` |
| `ai_explicit_positive_rate` | AI 回答点赞率 | `quality` | `proportion` | `exposure` | `higher_is_better` | 否 |
| `ai_citation_ctr` | 引用链接点击率 | `quality` | `proportion` | `exposure` | `higher_is_better` | 否 |
| `ai_trigger_rate` | AI 回答触发率 | `quality` | `proportion` | `exposure` | `neutral` | 否 |
| `ai_abstain_rate` | AI 拒答率 | `quality` | `proportion` | `exposure` | `lower_is_better` | 否 |
| `ai_p95_ttft_ms` | P95 首字延迟 (TTFT) | `performance` | `percentile` | `exposure` | `lower_is_better` | 默认护栏（仅 AI 回答）：绝对上限 > 1500ms，`critical`，`min_sample: 50` |
| `ai_avg_cost_usd` | 单次生成平均成本 | `cost` | `mean` | `exposure` | `lower_is_better` | 默认护栏（仅 AI 回答）：绝对上限 > $0.02，`warning`，`min_sample: 50` |

### 4.3 L3 项目自定义指标声明式 DSL（`definition_json`）

禁止使用任意 JS/SQL 表达式，采用受控 JSON Schema 在后端安全解释执行：

```ts
export interface CustomMetricFilter {
  field: "rank" | "result_count" | "dwell_ms" | "latency_ms" | "value" | `props.${string}`;
  op: "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "in" | "exists";
  value: string | number | boolean | Array<string | number>;
}

export interface CustomMetricDefinition {
  /** 分子事件：标准 TelemetryEventName；若为 "custom"，需配合 custom_event_name */
  numerator_event: string;
  numerator_custom_event_name?: string;
  numerator_filters?: CustomMetricFilter[];
  /** 分子聚合方式：proportion 用 count/distinct_unit；mean/percentile 需指定 value_field */
  aggregation: "count" | "distinct_unit" | "distinct_session" | "sum" | "avg" | "p95" | "p99";
  value_field?: "value" | "dwell_ms" | "latency_ms" | "rank" | `props.${string}`;
  /** 分母口径（proportion 或 per-exposure mean 时生效） */
  denominator_mode: "exposures" | "sessions" | "units" | "event_count";
  denominator_event?: string;
  denominator_filters?: CustomMetricFilter[];
  /** 均值型可选异常值截断分位，如 0.99 表示 Winsorization */
  winsorize_percentile?: number | null;
}
```

**典型自定义指标示例**：
- **Top3 点击率**：`stat_type: "proportion"`, `numerator_event: "click"`, `numerator_filters: [{ field: "rank", op: "lte", value: 3 }]`, `denominator_mode: "exposures"`。
- **加购转化率**：`stat_type: "proportion"`, `numerator_event: "custom"`, `numerator_custom_event_name: "add_to_cart"`, `aggregation: "distinct_unit"`, `denominator_mode: "units"`。
- **客单价（AOV）**：`stat_type: "mean"`, `numerator_event: "conversion"`, `aggregation: "avg"`, `value_field: "value"`, `denominator_mode: "event_count"`。

---

## 5. 统计引擎、护栏评估与结题决策规范

### 5.1 统计检验引擎升级（`packages/experiments/src/stats.ts`）

在保留 `zTestTwoProps`、`proportionsDiffCi`、`requiredSamplePerArm` 的基础上，新增连续均值型检验能力：

1. **`welchTTest(mean1, var1, n1, mean2, var2, n2)`**：
   - 计算 Welch's t 统计量、Welch–Satterthwaite 自由度 `df` 与双尾 p-value（使用正则化不完全 Beta 函数或正态近似在 `df >= 30` 时收敛，小样本查 Student-t 近似）。
   - 返回 `{ t, df, p, diff, ci_low, ci_high, relative_lift, relative_lift_ci_low, relative_lift_ci_high }`。
2. **`requiredSamplePerArmMean(baselineMean, baselineStd, mdeRel, alpha, power)`**：
   - 支持当核心指标为均值型（如 `first_click_mrr`、`gmv_per_search`）时正确估算每组所需样本量。
3. **可选 Winsorization**：对 `gmv_per_search` 等长尾金额指标，支持在配置 `winsorize_percentile`（默认 `0.99`）时截断极端离群值后再做 Welch's t-test，防止单个大额订单扭曲显著性。

### 5.2 结构化护栏规则与最小样本门槛

```ts
export interface ExperimentGuardrailRule {
  metric_key: string;
  operator: "max" | "min" | "relative_drop_max" | "relative_rise_max" | "anti_siphoning";
  threshold: number | null; // anti_siphoning 时为 null
  severity: "critical" | "warning"; // critical = 硬护栏（阻断放量、可触发自动暂停）；warning = 软护栏（仅告警）
  min_sample_per_arm: number; // 默认 50，未达门槛前不触发告警与自动暂停
}
```

**防虹吸复合护栏判定升级（带统计严谨性）**：
- 样本量检查：对照组和实验组有效搜索数均需 `>= min_sample_per_arm`（单测兼容模式允许显式传入低门槛）；不足时返回 `insufficient_data`，不误报。
- 触发 `siphoning_warning` 条件：
  1. `overall_cvr` 相对对照组显著下降（`p < 0.05` 且跌幅超阈值，默认 `-0.5%` 绝对值或相对跌幅 `> 3%`）；或
  2. `serp_ctr` 显著下降（相对跌幅 `> 5%`）**且** `session_resolution_rate` 与 `gmv_per_search` 均无正向提升。
- 触发 `net_positive_zero_click` 条件：`overall_cvr` 无显著下降 **且**（`session_resolution_rate` 显著提升 或 `gmv_per_search` 显著提升 或 `overall_cvr` 显著提升）。

### 5.3 单一结题建议引擎（`suggested_conclusion`）

在 `packages/experiments/src/report.ts` 中，重构 `suggested_conclusion` 的判定优先级（彻底消除纯搜索与 AI 回答的左右互搏）：

1. **SRM 分流异常优先**：若 `srm.breached === true`（`p < 0.01`）→ `investigate`（原因：分流比例异常，需先排查分桶/埋点）。
2. **硬护栏（`severity === "critical"`）一票否决**：遍历实验绑定的全部 `guardrail_configs`（含零结果率、P95 延迟、错误率、纯搜索 CTR 跌幅、AI 回答防虹吸告警、P95 TTFT），任意硬护栏越界 → `rollback`，并指明具体越界指标与变体。
   - **关键约束**：AI 回答实验默认不挂载 `ctr` 跌幅硬护栏，因此零点击正收益场景不会触发 `rollback`。
3. **核心指标（`primary_metric_id`）裁决**：
   - 查找实验绑定的 `primary_metric_id` 对应的 `ExperimentMetricResult`（支持任意比例型或均值型指标，不再写死 `[conversionRate, ctr]`）。
   - 若核心指标处于 `insufficient_sample` → `extend`（附带当前样本量进度）。
   - 若存在实验组在核心指标上**按 `direction` 显著正向**（`p < alpha`）→ `rollout`（取最优变体，若有软护栏告警则在原因中附注风险提示）。
   - 若实验组在核心指标上**显著负向** → `rollback`。
   - 否则 → `extend`（暂未观察到核心指标显著变化，建议继续观察）。

### 5.4 诊断切片扩展（联动 ES / QU / AI 回答）

在 `ExperimentReport` 中保留原有 `segment_breakdown`（`head / torso / tail`），新增 `diagnostic_slices`：
- `query_bucket`：`head` / `torso` / `tail`
- `ai_answer_state`（仅当 `search_ai_answer = true` 或存在 `ai_answer_*` 事件时返回）：`triggered` / `abstained` / `none`
- `qu_state`（当事件 `props` 中存在 `rewritten` 或 `qu_filtered` 时返回）：`qu_rewritten_or_filtered` / `raw_query`

每个切片返回各变体的曝光数、核心指标值及 CTR / CVR / 首击 MRR / 零结果率。

---

## 6. 后端 API、AI Planner 与 MCP 契约

### 6.1 指标管理 REST API（挂载于 `/v1/experiments`，前端通过 `/api/v1/experiments/...` 调用）

| 方法与路径 | 权限 | 说明 |
| :--- | :--- | :--- |
| `GET /metrics` | `experiments:read` | 获取项目指标列表（query: `project_id`, `include_archived=false`）。自动按项目 `ai_capabilities.search_ai_answer` 过滤 L2 AI 回答指标；首次调用自动初始化预置指标 |
| `POST /metrics` | `experiments:write` | 创建项目自定义指标（校验 `metric_key` 唯一性与 `definition_json` 白名单 Schema） |
| `PATCH /metrics/:id` | `experiments:write` | 更新指标。预置指标仅允许修改 `is_default_guardrail`、`default_guardrail_config`、`description`；自定义指标允许修改全部定义字段 |
| `DELETE /metrics/:id` | `experiments:write` | 归档自定义指标（预置指标返回 `400 builtin_metric_protected`；正在被 `running` 实验作为核心指标引用时返回 `409 metric_in_use`） |
| `GET /metrics/templates` | `experiments:read` | 返回场景推荐模板：`pure_search`（以及开启开关时的 `ai_answer`），包含推荐的 `primary_metric_id`、`secondary_metric_ids`、`guardrail_configs`（继承项目默认护栏阈值） |

### 6.2 现有实验接口增强

- **`POST /experiments`**：支持接收 `experiment_profile`、`primary_metric_id`、`secondary_metric_ids`、`guardrail_configs`，保留旧 4 个护栏字段兼容；校验所选指标均属于当前项目且符合 `search_ai_answer` 开关。
- **`GET /experiments/:id/report`**：在保留既有顶层字段的同时，新增：
  - `experiment_profile`
  - `primary_metric_id`
  - `metrics`: `ExperimentMetricResult[]`（覆盖核心指标 + 辅助指标 + 护栏指标，每项含 `stat_type`、`direction`、`variants[]` 的 `value`、`lift`、`ci_low/ci_high`、`p_value`、`significance`）
  - `guardrail_results`: 基于 `guardrail_configs` 的统一评估结果数组（含 `min_sample_per_arm` 达成状态）
  - `diagnostic_slices`: 扩展诊断切片
- **`POST /events`（`packages/experiments/src/routes.ts`）**：写入 `exp_events` 的同时，将事件异步/同事务归一化写入 `tel_events`（`source = 'exp_api'`，`ON CONFLICT DO NOTHING`），逐步完成双表统一。
- **`POST /ai/plan`**：在调用 `planExperiment` 前，自动查询当前项目可用 `exp_metrics` 列表并传入 `PlanInput.metrics`；在 LLM system prompt 中约束 `primary_metric_id` 与 `guardrail_metric_ids` 必须从传入的 `metrics` 列表中选取。

### 6.3 MCP 工具契约（`packages/mcp`）

- 新增只读工具 **`list_experiment_metrics`**：入参 `{ project_id? }`，返回项目当前可用指标目录与默认护栏配置（自动遵循 `search_ai_answer` 零侵入过滤）。
- 更新 **`create_experiment`** 工具入参说明，支持传入 `primary_metric_id`、`secondary_metric_ids`、`guardrail_configs`。

---

## 7. 前端信息架构与交互规范（`apps/web`）

### 7.1 导航入口调整（`ExperimentsCenterTabs.vue`）

将流量实验中心顶栏从 3 个 Tab 扩展为 4 个 Tab：
1. **实验列表**（`/experiments/list`）
2. **指标管理**（`/experiments/metrics`）← **新增**
3. **护栏告警与结题**（`/experiments/guardrails`）
4. **实验层管理**（`/experiments/layers`）

### 7.2 新增页面：`ExperimentsMetricsPage.vue`（`/experiments/metrics`）

遵循 Verqua 的清晰层级与低噪音设计原则：
- **顶部区域**：`PageHeader`（标题「指标管理」+ 副标题说明指标库与默认护栏作用）+ `ExperimentsCenterTabs` + 右上角主按钮 **「+ 新建自定义指标」**。
- **分组展示（Tab 或清晰分组区块）**：
  - **基础搜索指标（预置）**：表格展示指标名称/标识、分类、统计类型、聚合口径、期望方向、**「项目默认护栏」开关与阈值摘要**、操作（仅「配置默认护栏」）。
  - **AI 回答专项指标（预置）**：**仅当 `projectStore.isSearchAiAnswerEnabled === true` 时渲染**，展示会话解决率、防虹吸综合护栏、30s 重搜率、P95 TTFT、单次成本等，支持配置默认护栏阈值与最小样本量。
  - **项目自定义指标**：展示业务自定义指标列表，支持编辑与归档（无数据时提供空态引导与 2 个一键模板示例，如「Top3 点击率」「加购率」）。
- **新建/编辑自定义指标弹窗**：
  - 基础信息：指标名称、`metric_key`（自动生成可改）、分类、期望方向、展示格式。
  - 口径定义（表单化配置，禁止手写 JSON）：统计类型（比例型 / 均值型 / 分位数型）、聚合分母口径（曝光 / 会话 / 用户）、分子事件选择（支持标准事件 + 自定义事件名）、数值字段（均值/分位数型展示）、过滤条件构建器（字段 + 操作符 + 值）。
  - **实时自然语言口径预览**：例如「计算方式：按曝光去重，统计 `click` 且 `rank <= 3` 的次数 ÷ 总曝光数，越高越好」。
  - 默认护栏配置（默认折叠开关）：开启后可设阈值类型、阈值、严重级别（硬护栏/软护栏）、最小生效样本量。

### 7.3 升级弹窗：`ExperimentCreateDialog.vue`

1. **AI 智能创建模式**：
   - 将原来的「核心指标」自由文本输入框改为 **指标库下拉选择器**（按 L1 / L2 / L3 分组，展示中文名与 `metric_key`），支持留空由 AI 自动推荐。
   - 点击「采纳并核对」时，除原有字段外，**完整回填** `primary_metric_id`、`secondary_metric_ids` 与 `guardrail_configs`（不再丢弃 `guardrail_metric_ids`）。
2. **手动创建向导（第 3 步升级为「指标与护栏」）**：
   - **场景模板自动识别提示条**：若第 2 步任意变体选择了 `ai_answer_version`，自动切换为「AI 回答实验指标组」（核心指标默认 `session_resolution_rate`，自动移除纯搜索 CTR 跌幅硬护栏并挂载防虹吸 + TTFT + 成本护栏），并在顶部用轻量提示条告知原因，允许用户一键切回或微调。
   - **核心指标（单选，必填）**：下拉选择项目指标库中的指标，并折叠/轻量展示样本量参数（`alpha`、`power`、`MDE`）。
   - **辅助观察指标（多选）**：Tag 选择器，默认预选与场景匹配的 3~4 个核心诊断指标。
   - **护栏规则列表**：自动继承项目默认护栏，支持增删、切换硬护栏（Critical）/软护栏（Warning）、编辑阈值与最小样本量，保留「硬护栏越界时自动暂停实验」总开关。
   - **目标查询集**：保留原位置，折叠于下方。

### 7.4 升级页面：`ExperimentsDetailPage.vue`

- **核心结论与核心指标卡片置顶**：明确高亮展示本实验绑定的 **核心指标** 名称、对照 vs 实验组数值、相对提升、95% 置信区间、p-value 与显著性徽章，以及样本量进度条（明确标注是基于哪个核心指标计算）。
- **指标明细对比表**：按「核心指标 → 辅助指标 → 护栏指标」分组展示所有绑定指标的统计结果（兼容比例型与均值型格式）。
- **AI 回答专项面板协调**：保留原有 `ai_answer_report` 防虹吸摘要，但 verdict 与显著性直接读取统一指标引擎结果，保证与顶部 `suggested_conclusion` 100% 一致。
- **诊断切片切换**：在切片表格上方增加维度切换（`词频分层 Head/Torso/Tail`、`QU 命中状态`、开启 AI 回答时显示 `AI 回答触发状态`）。

### 7.5 国际化要求

- 所有新增文案必须严格镜像补齐 `apps/web/src/locales/zh-CN.ts`、`apps/web/src/locales/en-US.ts`、`apps/web/src/locales/ux/experiments.zh-CN.ts`、`apps/web/src/locales/ux/experiments.en-US.ts`。
- 前端 API 调用一律走 `/api` 前缀（复用 `apps/web/src/api/client.ts` 中的 `experimentsApi`），禁止双层 `JSON.stringify`。

---

## 8. Demo Seed 数据与分阶段实施计划

### 8.1 Demo Seed 更新（`apps/api/src/seed/experiments.ts` & `ai-answer.ts`）

- 为 `proj_demo_main` 初始化 L1 纯搜索预置指标 + 1 个示例自定义指标（如 `top3_ctr`「Top3 点击率」）。
- 为历史纯搜索 demo 实验补全 `primary_metric_id`（如 `ctr` 或 `conversion_rate`）、`secondary_metric_ids_json` 与 `guardrail_configs_json`。
- 为 `exp_demo_ai_answer_v2` 绑定 `experiment_profile = 'ai_answer'`、`primary_metric_id = 'session_resolution_rate'` 以及防虹吸 + TTFT + 成本护栏，同时保持 `proj_demo_main.ai_capabilities.search_ai_answer = false` 的默认零侵入状态不变。

### 8.2 分阶段实施里程碑

- **Phase 1（P0 — 必做核心闭环）**：
  1. `@verqua/shared` 扩展 `error` 与 `custom` 遥测事件。
  2. `@verqua/experiments` 新增 `exp_metrics` 双数据库表 + `exp_experiments` 扩展列 + 预置指标初始化 + `GET/POST/PATCH/DELETE /metrics` & `/metrics/templates` 路由。
  3. 统一事件写入（`POST /v1/experiments/events` 同步写 `tel_events`）与报告读取（优先读 `tel_events`，无数据时回退 `exp_events`）。
  4. `stats.ts` 新增 Welch's t-test；`report.ts` 实现核心指标驱动 `suggested_conclusion`、结构化护栏评估（含 `min_sample_per_arm`）与 AI 回答防虹吸统一判定。
  5. `POST /ai/plan` 注入项目指标库；`ExperimentCreateDialog.vue` 升级 AI 指标选择器 + 手动第 3 步「指标与护栏」+ AI 采纳完整回填。
  6. 新增 `ExperimentsMetricsPage.vue` 与第 4 个 Tab 入口，更新 `ExperimentsDetailPage.vue` 动态展示核心/辅助/护栏指标。
- **Phase 2（P1 — 自定义指标深度能力与诊断切片）**：
  1. 实现 `CustomMetricDefinition` 动态计算引擎（含 `props.*` 过滤、UV/Session/PV 分母切换、Winsorization 截断）。
  2. 实验报告新增 `ai_answer_state` 与 `qu_state` 诊断切片及前端切片切换器。
  3. `@verqua/mcp` 新增 `list_experiment_metrics` 工具。
- **Phase 3（P2 — 后续演进，不在本次阻塞范围）**：
  1. 落地 CUPED 方差缩减与多重检验校正（Holm / BH）。
  2. 实验详情页接入离线测评（SERP NDCG / AI 回答 5 维得分）与线上核心指标的一致性对照面板。

---

## 9. 验收标准与必跑验证

实施完成后，Coding Agent 必须补充并跑通以下测试与构建检查：

1. **双数据库构建校验**：`pnpm build:pg` 与 `pnpm build` 全部通过（确保 `schema.sqlite.ts` 与 `schema.pg.ts` 无漂移）。
2. **后端核心单元测试（`packages/experiments/test/`）**：
   - 预置指标初始化与 `search_ai_answer = false` 零侵入过滤测试（关闭开关时 `GET /metrics` 与 `/metrics/templates` 不返回任何 L2 AI 回答指标）。
   - 自定义指标（比例型 Top3 点击率、均值型 AOV/GMV、custom 事件）CRUD、防删校验与报告计算准确性测试。
   - Welch's t-test 显著性与置信区间计算测试。
   - **防冲突核心测试**：AI 回答实验在 SERP CTR 下降 8% 但 `session_resolution_rate` 与 `overall_cvr` 显著提升时，`suggested_conclusion` 必须为 `rollout`（而非被纯搜索 CTR 护栏误判为 `rollback`），且 `ai_answer_report.anti_siphoning.verdict === 'net_positive_zero_click'`。
   - 护栏最小样本门槛测试：曝光数低于 `min_sample_per_arm` 时，即使错误率/零结果率高于阈值，也不触发 `exp_alerts` 或 `auto_pause`。
   - 核心指标驱动结题测试：当 `primary_metric_id = 'conversion_rate'` 不显著但 `ctr` 显著提升时，`suggested_conclusion` 必须为 `extend` 而非 `rollout`。
   - AI Planner 约束测试：`POST /ai/plan` 传入项目指标库后，返回并采纳的指标均属于项目指标库。
3. **前端组件与页面测试（`apps/web/src/`）**：
   - `ExperimentsCenterTabs` 渲染 4 个 Tab 且路由高亮正确。
   - `ExperimentsMetricsPage` 在 `search_ai_answer = false / true` 两种状态下的分组显示与新建自定义指标表单校验。
   - `ExperimentCreateDialog` 在选择 `ai_answer_version` 时自动切换至 AI 回答指标模板，且 AI 方案采纳后正确回填 `primary_metric_id` 与 `guardrail_configs`。
4. **既有回归测试全绿**：`packages/experiments`、`packages/telemetry`、`apps/api`、`apps/web` 相关测试无回归。
