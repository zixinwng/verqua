# Verqua MCP Skill — 外部 AI Agent 接入指南

本指南面向客户侧 AI Agent（Claude Desktop、Cursor、自研 Agent 等），说明如何通过 Verqua MCP Server（stdio JSON-RPC 2.0）完成「查指标 → 自动诊断 → 查问题簇 → 生成规则建议 → 沙箱验证 → 创建实验 / 提交变更单」的搜索质量优化闭环，并明确生产变更的安全边界。

## 1. 接入前置

1. 在仓库根目录构建 MCP Server（产物在 `packages/mcp/dist/index.js`）：

   ```bash
   pnpm install
   pnpm --filter @verqua/mcp build
   ```

2. 准备 Verqua API 地址与凭据：
   - `VERQUA_BASE_URL`（或别名 `VERQUA_API_URL`）：Verqua API 地址，本地默认 `http://127.0.0.1:8790`。
   - `VERQUA_TOKEN`（或别名 `VERQUA_API_TOKEN`）：用户会话 token 或 API Token（以 `Bearer` 方式发送）。API Token 受 scope 与模块开关限制，且不能审批生产变更。
   - 若要访问项目作用域工具，建议用 `list_projects` 取得项目 `id` 或 `slug`，后续显式传入 `project_id`。

MCP Server 协议版本为 `2024-11-05`，支持 `initialize`、`ping`、`tools/list`、`tools/call`，传输为换行分隔的 JSON-RPC 2.0（支持 `notifications/*`）。

## 2. MCP stdio 客户端配置

在 MCP 客户端配置文件中加入（将绝对路径与本机环境替换为实际值）：

```json
{
  "mcpServers": {
    "verqua": {
      "command": "node",
      "args": ["/absolute/path/to/Verqua/packages/mcp/dist/index.js"],
      "env": {
        "VERQUA_BASE_URL": "http://127.0.0.1:8790",
        "VERQUA_TOKEN": "vqt_your_token_here"
      }
    }
  }
}
```

若已在本地 `pnpm link --global` 或安装 `@verqua/mcp`，也可直接使用 bin：

```json
{
  "mcpServers": {
    "verqua": {
      "command": "verqua-mcp",
      "env": {
        "VERQUA_BASE_URL": "http://127.0.0.1:8790",
        "VERQUA_TOKEN": "vqt_your_token_here"
      }
    }
  }
}
```

## 3. 工具清单（共 37 个）

项目作用域工具均接受可选 `project_id`（项目 id 或 slug）；不传时由 API 按租户默认项目解析。

### 平台、总览与审批收件箱

| 工具 | 作用 | API |
| --- | --- | --- |
| `list_projects` | 列出项目，可用 `status: active \| archived` 过滤 | `GET /v1/platform/projects` |
| `get_overview_summary` | 读取项目或全部项目（`scope: project \| all`）的总览指挥中心摘要（`days`: 1–90，默认 7） | `GET /v1/overview` |
| `list_approval_inbox` | 列出统一审批收件箱（护栏、发布、变更单、Autopilot；支持 `scope`/`category`/`state`/`limit`/`offset`） | `GET /v1/inbox/items` |
| `list_change_requests` | 只读查看生产变更单队列（可按 `project_id`、`status`、`kind` 过滤） | `GET /v1/platform/change-requests` |

### 离线评测与查询集

| 工具 | 作用 | API |
| --- | --- | --- |
| `list_query_sets` | 列出平台查询集（可按 `project_id`、`kind`、`search` 过滤） | `GET /v1/platform/query-sets` |
| `list_eval_rounds` | 列出项目下可见的离线评测轮次（必填 `project_id`） | `GET /v1/eval/projects/:id/rounds` |
| `get_eval_round` | 获取评测轮次详情（必填 `round_id`） | `GET /v1/eval/rounds/:id` |
| `create_eval_round` | 创建离线评测轮次（必填 `project_id`、`name`；支持 `mode`/`source_mode`/`query_set_id`/`queries`/`env`/`top_k`/`reuse_gold_labels`/`config`） | `POST /v1/eval/projects/:id/rounds` |
| `create_regression_gate` | 创建离线回归门禁 | `POST /v1/eval/projects/:id/gates` |
| `get_regression_gate` | 查询离线回归门禁结果 | `GET /v1/eval/gates/:id` |

### 搜索个性化（Personalization）

| 工具 | 风险等级 | 作用 | API |
| --- | --- | --- | --- |
| `get_personalization_status` | read（L0） | 读取项目个性化模式、混合权重/护栏阈值、画像 Provider 数量与脱敏画像覆盖率/冷启占比（`profile_stats.known` 表示是否有画像数据） | `GET /v1/personalization/projects/:id/status` |
| `list_eval_personas` | read（L0） | 列出项目测试画像库中的 Persona（可选 `source`/`cohort` 过滤） | `GET /v1/eval/projects/:id/personas` |
| `generate_eval_personas` | write_confirm（L1，需确认） | 生成并保存测试画像（默认 8 个，范围 5–10；有 LLM 用 LLM，否则用确定性原型模板） | `POST /v1/eval/projects/:id/personas/generate` |
| `preview_personalized_serp` | read（L0） | 给定 `query` 及可选 `profile`/`persona_id`/`user_id_hash`/`blend_weight`/`top_k` 预览基线与内置个性化重排对比，返回精简 Top-K 与位次变化/原因（不含完整 trace） | `POST /v1/rules/sandbox/personalization-compare` |

### Badcase 治理与遥测指标

| 工具 | 作用 | API |
| --- | --- | --- |
| `list_clusters` | 按项目/状态/关注队列列出问题簇 | `GET /v1/cases/clusters?project_id=&status=&attention=&sort=&limit=&offset=` |
| `ingest_badcases` | 导入 Badcase 观测（body 可带 `project_id`） | `POST /v1/cases/ingest/badcases` |
| `auto_diagnose_query` | 仅需 `query`（可带 `project_id`、`env: primary \| staging`）：拉取实时连接器/规则快照与近 7 天遥测指标，LLM/启发式诊断并生成 Badcase | `POST /v1/cases/auto-diagnose` |
| `handoff_cluster` | 将问题簇交接给规则流程 | `POST /v1/cases/clusters/:id/handoff` |
| `get_query_metrics` | 查询 PV/CTR/转化/零结果率，返回 `source`/`updated_at` 溯源；必填 `project_id`、`from`、`to`，可选 `granularity`（`hour`/`day`）、`query`、`query_hash`、`env`、`source` | `GET /v1/telemetry/metrics/queries` |

### 规则、沙箱与 Autopilot

| 工具 | 作用 | API |
| --- | --- | --- |
| `list_rulesets` | 列出规则集（可按 `project_id`、`status` 过滤） | `GET /v1/rules/rulesets` |
| `suggest_rules` | 基于查询/问题簇生成 AI 规则建议（可带 `project_id`） | `POST /v1/rules/ai/suggestions` |
| `get_eligible_options` | 查询已审批可发布的规则集版本与管线 profile/version/tunables | `GET /v1/rules/eligible-options?project_id=` |
| `preview_sandbox` | 确定性沙箱回放：支持 `rules` / `ruleset_id` / `ruleset_ids`、`project_id`、`pipeline_id`（或 `pipeline_profile_id`）、`pipeline_version`、`pipeline_mode`、`top_k` | `POST /v1/rules/sandbox/preview` |
| `start_autopilot_run` | 启动 Autopilot 运行（可带 `project_id`、`ruleset_id`、`suggestion_id`、`source_cluster_id`、`query`、`request_gate`、`idempotency_key` 等） | `POST /v1/rules/autopilot/runs` |
| `get_autopilot_run` | 查看 Autopilot 运行状态与步骤（`run_id`） | `GET /v1/rules/autopilot/runs/:id` |

### 流量实验与指标库

| 工具 | 作用 | API |
| --- | --- | --- |
| `list_experiments` | 列出线上实验（可按 `project_id`、`status` 过滤） | `GET /v1/experiments/experiments` |
| `list_experiment_metrics` | 列出项目可用实验指标库与默认护栏配置（自动按 `search_ai_answer` 过滤 L2 AI 回答指标） | `GET /v1/experiments/metrics?project_id=` |
| `create_experiment` | 创建线上实验；支持 `experiment_profile`、`primary_metric_id`、`secondary_metric_ids`、结构化 `guardrail_configs`（指标来自 `list_experiment_metrics`）以及 variant 的 `ruleset_version` 与 `algorithm_params.pipeline { profile, version?, tunables? }` | `POST /v1/experiments/experiments` |
| `conclude_experiment` | 提交实验结论（需人工确认后传 `human_confirmed: true`） | `POST /v1/experiments/experiments/:id/conclusions` |

### Open LTR 排序模型

| 工具 | 作用 | API |
| --- | --- | --- |
| `list_ranking_models` | 列出已注册排序模型及最新离线指标（可选 `project_id`） | `GET /v1/platform/projects/:id/ranking/models` |
| `list_ranking_endpoints` | 列出已注册排序推理端点、健康状态、延迟与 `fail_open` 策略（可选 `project_id`） | `GET /v1/platform/projects/:id/ranking/endpoints` |
| `export_ranking_dataset` | 导出并汇总带 IPW 位置去偏的排序训练数据集（Parquet/JSONL；必填 `project_id`） | `POST /v1/platform/projects/:id/ranking/datasets/export` |
| `start_ranking_training` | 在数据集健康检查后启动 Auto-LTR 训练任务（LightGBM / CatBoost / XGBoost；必填 `project_id`，需用户确认） | `POST /v1/platform/projects/:id/ranking/training-jobs` |

### 搜索 AI 回答（Search AI Answer）

| 工具 | 作用 | API |
| --- | --- | --- |
| `get_ai_answer_resolution_metrics` | 查询 AI 回答会话解决率、重搜率、引用 CTR、显式点赞率与 TTFT/成本（必填 `project_id`，可选 `days` 1–90） | `GET /v1/telemetry/metrics/ai-answer` |
| `list_ai_answer_versions` | 列出 AI 回答 profile 与不可变 Prompt 版本（必填 `project_id`） | `GET /v1/ai-answer/projects/:id/profiles` |
| `compare_ai_answer_sandbox` | 批量 A/B 沙箱对比两个 AI 回答 Prompt 版本或模型（必填 `project_id`） | `POST /v1/ai-answer/projects/:id/sandbox/compare` |
| `run_ai_answer_eval_round` | 触发 5 维 AI 回答离线评测轮次（必填 `project_id`，需用户确认） | `POST /v1/ai-answer/projects/:id/eval/rounds` |

## 4. 标准 SOP：搜索质量优化闭环

1. **确认项目与范围**：调用 `list_projects`（`status: "active"`）找到目标项目 `id`，后续所有步骤传入 `project_id`。
2. **查指标**：调用 `get_query_metrics`（必填 `project_id`、`from`、`to`；建议 `granularity: "day"`，可加 `query` / `query_hash` / `env` / `source`）。关注低 CTR、低转化、高零结果率查询；`known: false` 表示无数据，不要当作 0 补零。
3. **自动诊断**：对问题查询调用 `auto_diagnose_query`（`query` 必填，建议带 `project_id` 与 `env`），获取实时检索快照、指标证据与诊断结论并生成 Badcase。
4. **查问题簇**：调用 `list_clusters`（带 `project_id`，可用 `status`、`attention`、`sort`、`limit`、`offset`）找到待治理问题簇；必要时 `handoff_cluster` 交接。
5. **生成规则建议**：调用 `suggest_rules`（带 `project_id`，使用 `source_cluster_id` 或 `source_case_id`，补充 `query`、`ruleset_id`、`cluster_context`、`anomalies`），获得确定性改写/同义词/屏蔽/兜底/加权/置顶等建议。
6. **查询可发布选项**：调用 `get_eligible_options`（`project_id`），只允许使用返回的已审批 `rulesets[].ruleset_version` 与 `pipelines[]` 的 `slug`/`profile_id`、`version`、`tunables_by_stage`。
7. **沙箱验证**：调用 `preview_sandbox`（`query` 必填）：
   - 验证显式规则：传 `rules` 或 `ruleset_id`；
   - 验证已发布管线：传 `pipeline_version`（如 `pl-default-v1`）或 `pipeline_id`（管线 profile id/slug，配合 `pipeline_mode`）；
   - 传 `project_id` 做归属校验，传 `top_k` 控制结果数量。
   对比 Before/After SERP 与 `stage_traces`，确认无回归后再进入下一步。
8. **创建实验 / 提交变更请求**：
   - 需要线上验证时先调用 `list_experiment_metrics`（带 `project_id`）确认可用 `primary_metric_id`、`secondary_metric_ids` 与默认护栏配置，再调用 `create_experiment`：传 `project_id`、`layer_id`、`name`、`variants`（至少一个 control），按需传 `experiment_profile`、`primary_metric_id`、`secondary_metric_ids`、`guardrail_configs`，variant 可按 `get_eligible_options` 填 `ruleset_version` 与 `algorithm_params.pipeline`；也可以创建草稿实验等待人工启动/发布。
   - 可用 `start_autopilot_run`（`ruleset_id` + `source_cluster_id` 或 `query`，按需 `request_gate: true`）自动串联建议、沙箱与门禁请求，并用 `get_autopilot_run` 轮询状态。
   - 涉及生产环境影响的发布/激活/遥测源变更等，必须由人工在控制台提交/审批 `change_requests`；Agent 可调用 `list_change_requests` 查看当前待审批单，但不得声称已获批。
9. **复验与复盘**：变更生效后用 `get_query_metrics` 对比窗口指标，必要时 `create_regression_gate` 固化离线回归门禁；实验结论必须经人工确认后才能调用 `conclude_experiment` 并传 `human_confirmed: true`。

> 命令行备用入口：`verqua project list`、`verqua case diagnose <query>`、`verqua metrics queries --project <id> --from <iso> --to <iso>`；全局 `--project <id>` 或 `VERQUA_PROJECT_ID` 会自动透传至项目作用域子命令。

## 5. 安全边界（必须遵守）

- **生产变更必须人工确认**：所有涉及生产环境影响的变更建议（遥测源启用/配置修改/停用/外部拉数、规则集/管线发布激活、实验上线与结论放量、生产配置变更等）必须通过 `change_requests` 审批流程，并由具备权限的人类用户确认；单人人审即可（租户 `owner`/`admin` 或对应 `project_admin`），不需要双人复核。
- **Agent 只能提交建议/请求**：Agent 可以生成规则建议、导入 Badcase、创建沙箱预览、创建实验草稿、发起 Autopilot/门禁请求、提交变更请求建议；**不得**直接激活生产规则/管线、执行审批或替代人工做放量决定。
- **审批主体限制**：API Token、系统、AI 和自动化不能审批（`approve`/`reject`/`apply` 仅限人类会话角色）。MCP 仅提供只读的 `list_change_requests`，不提供审批或执行工具；不要尝试绕过审批调用底层接口。
- **人工确认的真实性**：调用 `conclude_experiment` 的 `human_confirmed: true` 必须代表已获得真实人工确认；未确认前请先向用户展示证据（指标、沙箱 Diff、风险）并等待明确同意。
- **最小权限与归属校验**：始终显式传入正确的 `project_id`；跨项目引用会被 API 拒绝（`400 cross_project_operation_forbidden`）。组织级黑名单/管理操作需管理员角色，不在自动化建议范围内。
- **证据可追溯**：向用户汇报时附上 `query_hash`、指标窗口与来源（`source`/`updated_at`）、沙箱 `applied_rulesets`/`stage_traces`、实验/门禁/变更单 id，便于人工复核。
