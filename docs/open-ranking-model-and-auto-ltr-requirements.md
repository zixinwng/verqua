# 开放式排序模型接入与 Auto-LTR 自助训练部署需求明细

> **适用范围**：`packages/platform`、`packages/runtime`、`packages/rules`、`packages/telemetry`、`packages/mcp`、`apps/api`、`apps/gateway`、`apps/web`、新增独立容器镜像 `docker/verqua-ranker` & `docker/verqua-trainer`
> **基准提交**：`c04018e`（`feat(web): consolidate quality governance navigation with sidebar pending badges`）
> **配套文档**：
> - `docs/sidebar-and-page-title-alignment-requirements.md`（侧边栏与页面标题统一）
> - `docs/project-ai-capabilities-and-module-deprecation-requirements.md`（项目级 AI 能力开关与旧模块开关下线）
> - `docs/home-ai-assistant-requirements.md`（首页 AI 对话助手与开源 Agent 接入）
> **执行方式**：本文档用于后续通过 OpenSpec 流程（`propose → apply → archive`）分阶段实施；不直接修改业务代码，所有路径、协议与表结构均基于当前代码库实测核对。

---

## 执行前置约束（实施 Agent 必读）

1. **算法开放原则（核心红线）**：Verqua 必须保持**完全算法中立与开放**。既要为无算法研发团队提供「零门槛 Auto-LTR 训练与一键 Docker 部署」，也必须无条件支持有算法工程师的团队接入任意深度学习模型（DeepFM、DIN、Two-Tower、Cross-Encoder、BGE-Reranker、PyTorch / TensorFlow / ONNX / Triton Inference Server / TorchServe / KServe 或任意自定义 Go/Java/Python 推理微服务），**严禁把平台锁死在某一种模型框架或内置训练器上**。
2. **线上稳定性铁律（Fail-Open）**：所有外部或自托管排序模型服务接入 `rank` / `rerank` 阶段时，必须默认支持 `timeout_ms` 超时控制与 `failure_policy: "fail_open"`，任何模型服务故障、超时或返回异常分数均自动降级至基础排序（`baseline`），严禁阻塞线上搜索请求。
3. **双数据库同步铁律（5 处强一致）**：凡新增数据库表或字段，必须同步更新 `packages/platform`（或所属包）的 5 处 Schema/SQL 文件并跑通 `pnpm build:pg`：
   - `src/db/schema.sqlite.ts`、`src/db/schema.pg.ts`、`drizzle/0001_init.sql`、`drizzle-pg/0001_init.sql`、`src/db/migrations.ts`
4. **控制面轻量化原则**：Verqua 主控制面（`apps/api`）与网关（`apps/gateway`）保持纯 TypeScript/Node/Workers 轻量形态，**严禁在主 API 进程内直接执行 Python 训练或重型模型推理**；训练与推理统一通过独立无状态容器（`verqua-trainer` / `verqua-ranker`）或外部推理集群解耦完成。
5. **文案与前端规范**：严禁出现「驾驶舱」「工作台」「中心」（`Cockpit` / `Workbench` / `Center`）；遵循 `i18n.test.ts`、`terminology.test.ts`、`global-ux-standards.test.ts`（零硬编码中文、表单使用居中 `ElDialog`、严禁新增 `ElDrawer`、严禁嵌套 `.sl-card`）。

---

## 0. 代码基线盘点与双轨开放设计理念

### 0.1 现有底座实测（已就绪的 70%）

1. **运行时管线已原生支持外部 `rank` / `rerank` 阶段**：
   - `packages/runtime/src/pipeline/types.ts` 已定义 `RankProvider`、`RerankProvider`、`RankProviderInput`（含 `query`、`candidates: CandidateView[]`、`top_n`、`params`、`stage`）与 `RankOutput`（`{ order: Array<{ item_id, score }> }`），且 `CandidateView` 已携带 `item_id`、`title`、`score`、`category`、`brand`、`shop_id`、`price`、`attributes`、`origin`、`source_order`。
   - `packages/rules/src/pipeline-catalog.ts` 已声明 `rank`（内置 `baseline`，外部 `rest_json`）与 `rerank`（外部 `rest_json`）槽位。
   - `apps/gateway/src/config.ts`（L625–631）已支持从 YAML 加载 `rest_json` 类型的外部排序提供方。
2. **实验与沙箱已支持多管线对比**：`packages/experiments` 支持不同实验变体绑定不同 `pipeline.profile` / `pipeline.version` 与 `tunables`，可直接进行模型灰度与 CTR/CVR/GMV 指标验证。
3. **行为遥测底座已采集核心训练信号**：`packages/telemetry/src/model.ts` 中 `tel_events` 已记录 `query`、`item_id`、`rank`（曝光位次，位置纠偏必备）、`dwell_ms`、`value`（GMV/客单价金额）、`event_name`（曝光/点击/转化）、`props_json` 与 `context_json`。
4. **坏例归因已分流至模型轨道**：`packages/cases/src/funnel.ts` 与 `packages/rules/src/autopilot/pipeline.ts` 已支持 `model_track_recommended`，本方案将其从「只能出需求简报」升级为「真正可训练、可接入、可验证的模型治理闭环」。

### 0.2 双轨开放架构（兼顾产品经理与算法工程师）

| 用户画像 | 使用路径 | 算法选择 | 部署方式 | 核心价值 |
| :--- | :--- | :--- | :--- | :--- |
| **无算法研发团队（产品经理 / 业务运营）** | **内置 Auto-LTR 傻瓜式向导** | 内置 LightGBM（LambdaMART）/ CatBoost / XGBoost，自动特征工程 + 多目标权重（CTR/CVR/GMV/客单价） | 一键复制 `docker run` / `docker compose` 命令拉起官方 `verqua-ranker`，自动拉取权重并热更新 | 零代码、纯 CPU 几分钟训练完成、附带保姆级图文向导与特征可解释性报告 |
| **有算法工程师的团队（深度学习 / 自定义架构）** | **开放接入（BYO-Endpoint / BYO-ONNX）+ 开放数据集导出** | **完全不限**：DeepFM、DIN、Two-Tower、Cross-Encoder、BGE-Reranker、PyTorch、TensorFlow、Triton、TorchServe、KServe 或任意自研微服务 | 1）直接注册已有内部推理服务 URL；<br>2）上传标准 ONNX 模型由 `verqua-ranker`（CPU/GPU）托管；<br>3）基于 `verqua-ranker-sdk` 打包自有 Docker / K8s 集群 | Verqua 提供标准化样本导出（含位置纠偏）、统一沙箱 SERP Diff、离线门禁、在线 A/B 实验与 `fail_open` 保护，不束缚任何模型创新 |

---

## 1. 总体技术架构

```
                        ┌──────────────────────────────────────────────┐
                        │        Verqua 控制面 (apps/api + web)         │
                        │  · 排序模型与端点注册表 (Model Registry)       │
                        │  · 开放样本构建与导出 (Dataset Builder)        │
                        │  · Auto-LTR 训练调度与离线指标报告             │
                        │  · 排序管线 / 规则沙箱 / A/B 实验 / 审批上线    │
                        └───────┬──────────────────────────┬───────────┘
                                │ (1) 导出 Parquet/JSONL    │ (2) 下发模型端点/版本配置
                                ▼                          ▼
        ┌───────────────────────────────────┐    ┌─────────────────────────────┐
        │         训练层（完全解耦）          │    │   在线网关 (apps/gateway)    │
        │  A. 内置 verqua-trainer 容器       │    │  Pipeline:                  │
        │     (LightGBM / CatBoost / XGB)   │    │   recall → rule_hook        │
        │  B. 外部算法团队 GPU 集群          │    │   → [rank / rerank 槽位]    │
        │     (PyTorch / TF / DeepFM / DIN) │    │   → finalize (fail_open)    │
        └───────────────┬───────────────────┘    └──────────────┬──────────────┘
                        │ 产出 ONNX / 模型包 / 服务地址           │ Verqua Scoring Protocol v1 (HTTP JSON)
                        ▼                                       ▼
        ┌──────────────────────────────────────────────────────────────────────┐
        │                      推理层（3 种开放接入形态）                         │
        │  1. 官方 verqua-ranker 容器（Docker 单机 / K8s 分布式 HPA，CPU/GPU）    │
        │     · 自动拉取 ONNX / LightGBM 权重热更新，零代码开箱即用               │
        │  2. 算法团队自定义容器（基于开源 verqua-ranker-sdk 模板快速封装）        │
        │  3. 任意已有外部推理服务（Triton / TorchServe / KServe / 自研微服务）    │
        └──────────────────────────────────────────────────────────────────────┘
```

---

## 2. 需求明细（模块化拆解）

### RM-01：开放式打分协议（Verqua Scoring Protocol v1）与特征透传

**目标**：在完全向后兼容现有 `packages/runtime/src/pipeline/types.ts` 中 `RankProviderInput` / `RankOutput` 的基础上，定义公开、版本化、语言无关的 HTTP JSON 打分契约，让任意框架的模型都能无缝接入。

**标准请求体（`POST <endpoint>/v1/score` 或兼容自定义路径）**：
```json
{
  "protocol_version": "1.0",
  "trace_id": "trc_xxx",
  "project_id": "proj_xxx",
  "stage_kind": "rank",
  "model_version": "mdl_v3",
  "query": "无线降噪耳机",
  "top_n": 50,
  "params": { "blend_weight": 0.7 },
  "user_context": {
    "user_id_hash": "u_8f3a...",
    "session_id": "s_123",
    "device": "mobile",
    "locale": "zh-CN",
    "extra": {}
  },
  "candidates": [
    {
      "item_id": "sku_1001",
      "title": "Sony WH-1000XM5 降噪耳机",
      "base_score": 12.45,
      "source_order": 0,
      "category": "headphones",
      "brand": "Sony",
      "price": 2199,
      "attributes": { "sales_30d": 1820, "ctr_7d": 0.142, "cvr_7d": 0.038, "in_stock": true }
    }
  ]
}
```

**标准响应体**：
```json
{
  "model_version": "mdl_v3",
  "took_ms": 8.4,
  "order": [
    { "item_id": "sku_1001", "score": 0.912, "sub_scores": { "ctr": 0.18, "cvr": 0.05, "gmv": 109.9 } }
  ]
}
```

**开放兼容扩展能力**：
- **健康检查接口**：标准服务实现 `GET /healthz`（返回 `{ ok: true, runtime: "onnx|lightgbm|custom", loaded_models: [...] }`），控制台一键测试连通性与端到端 P95 延迟。
- **自定义字段映射（Adapter Transform）**：针对算法团队已有的存量推理服务（若其接口字段名与 Verqua 默认契约略有差异），端点配置支持轻量请求/响应字段映射或选择兼容适配器预设（`verqua_v1`、`cohere_rerank_compatible`、`triton_http_v2`），避免强迫已有微服务大改代码。
- **特征透传白名单**：在项目/模型配置中可指定需要随 `candidates[].attributes` 透传的特征字段列表，避免把无关大文本（如商品长详情 HTML）打给推理服务拖慢网络延迟。

---

### RM-02：排序模型、推理端点与训练任务注册表（控制面持久化）

**目标**：将原先隐藏在 `gateway_yaml` 中的外部排序服务升级为控制面一等公民，支持多版本管理、审计追踪与 Gateway 增量同步。

**数据库表设计（新增于 `packages/platform` 或独立 `@verqua/ranking` 包，严格遵守 5 处双库同步）**：
1. **`ranking_endpoints`（推理服务注册表）**：
   - `id`、`tenant_id`、`project_id`、`name`、`slug`
   - `stage_kind`（`'rank' | 'rerank'`）
   - `provider_mode`（`'verqua_ranker' | 'external_http' | 'triton_v2' | 'cohere_compatible'`）
   - `endpoint_url`、`encrypted_auth_header`（支持 Bearer Token / API Key / 自定义 Header，复用 `encryptSecret`）
   - `timeout_ms`（默认 `150`ms，上限可配）、`failure_policy`（默认 `'fail_open'`）
   - `feature_fields_json`（透传特征白名单）、`status`（`'active' | 'inactive'`）
   - `last_health_status`、`last_latency_ms`、`last_checked_at`、`created_at`、`updated_at`
2. **`ranking_models`（模型逻辑实体）**：
   - `id`、`tenant_id`、`project_id`、`name`、`slug`、`description`
   - `source_type`（`'auto_ltr' | 'byo_artifact' | 'external_service'`）
   - `framework`（`'lightgbm' | 'catboost' | 'xgboost' | 'onnx' | 'pytorch' | 'tensorflow' | 'custom'`）
   - `objective_preset`（`'ctr' | 'cvr' | 'gmv' | 'aov' | 'custom_multi_objective'`）
   - `active_version_id`、`created_at`、`updated_at`
3. **`ranking_model_versions`（不可变模型版本）**：
   - `id`、`tenant_id`、`model_id`、`version`（如 `v1`、`v2`）
   - `artifact_format`（`'onnx' | 'lightgbm_txt' | 'catboost_cbm' | 'xgboost_json' | 'external_ref'`）
   - `artifact_uri`、`artifact_sha256`、`feature_schema_json`
   - `metrics_json`（离线评估指标：`ndcg_10`、`mrr`、`auc_ctr`、`auc_cvr`、`expected_gmv_lift`、特征重要性 Top-N）
   - `training_job_id`、`status`（`'ready' | 'archived'`）、`created_by`、`created_at`
4. **`ranking_training_jobs`（Auto-LTR 训练任务记录）**：
   - `id`、`tenant_id`、`project_id`、`model_id`
   - `config_json`（时间窗、样本过滤、目标权重、框架选择、位置纠偏开关）
   - `dataset_stats_json`（总曝光数、有效点击数、转化数、查询覆盖数、体检告警）
   - `status`（`'queued' | 'exporting' | 'training' | 'evaluating' | 'succeeded' | 'failed' | 'cancelled'`）
   - `progress_pct`、`logs_tail`、`result_version_id`、`error_message`、`created_at`、`finished_at`

**Gateway 热同步机制**：
- 扩展 `apps/gateway` 控制面同步接口，使 Gateway 自动拉取已激活的 `ranking_endpoints`，在 `ProviderRegistry.rank` / `ProviderRegistry.rerank` 中按 `endpoint.slug` 动态注册 `rest_json` Provider；**无需重启网关或手改 `gateway_yaml`**，同时保持对存量 `gateway_yaml` 配置的向后兼容。

---

### RM-03：开放式训练数据集构建与导出（赋能内外两套训练）

**目标**：基于 `packages/telemetry` 的 `tel_events` 与项目 `field_mapping`（以及可选的 `eval` 金标标注数据），自动构建去偏、干净的排序训练样本；既可直接喂给内置 Auto-LTR，也可一键导出供外部算法团队自由使用。

**核心能力**：
1. **自动样本拼接与位置纠偏（Position Debiasing）**：
   - 按 `(trace_id, query_hash, item_id)` 关联曝光、点击、停留时长与转化/金额（`value`）；
   - 利用 `rank` 字段自动计算逆倾向权重（IPW, Inverse Propensity Weighting）并写入 `position_weight` 列，缓解搜索首位偏差；
   - 支持混入 `eval` 模块的人工金标相关性分数（Gold Labels），解决冷启动或低流量项目点击样本稀疏问题。
2. **多目标标签合成（业务目标直译）**：
   - 内置 4 套预设 + 自定义权重滑块：
     - **提升点击率（CTR）**：二元/分级点击标签；
     - **提升转化率（CVR）**：曝光(0) < 点击(1) < 转化(3)；
     - **提升 GMV**：按转化金额 `log1p(value)` 连续加权；
     - **提升客单价（AOV）**：对高客单价转化样本赋予更高收益权重，并支持设置「最低相关度护栏」避免为了高客单价把不相关贵价商品顶到前面。
3. **数据体检门禁**：
   - 训练或导出前自动检查：有效 Query 数、点击样本数、正负样本比、特征缺失率、`rank` 字段完整率；若样本量偏低（如 < 2,000 条点击），明确给出黄色警告与建议（拉长天数或混入人工金标），不盲目产出过拟合模型。
4. **开放导出接口（面向算法工程师）**：
   - `POST /v1/platform/projects/:id/ranking/datasets/export`：支持导出 **Parquet** 或 **JSONL** 格式（含 `query`、`item_id`、`rank`、`position_weight`、`clicked`、`converted`、`gmv`、`dwell_ms`、`gold_grade`、`features`），支持控制台下载及 CLI / API 拉取，方便算法团队直接导入 PyTorch / TensorFlow / Spark 训深度学习模型。

---

### RM-04：内置 Auto-LTR 傻瓜式训练容器（`verqua-trainer`）

**目标**：让没有算法工程师的团队，通过极简向导即可在普通 CPU 服务器上几分钟内训练出高质量排序模型。

**技术实现**：
- 独立开源镜像 `docker/verqua-trainer`（Python 3.11 + `lightgbm` + `catboost` + `xgboost` + `onnxmltools` / `skl2onnx` + `polars`）；
- **自动特征提取（零手工写代码）**：根据项目 `field_mapping` 自动生成通用搜索特征：
  - 文本与召回特征：基础召回分（`base_score`）、归一化召回分、Query-Title 词项覆盖率与精确匹配度；
  - 统计与行为特征：商品近 7/30 天历史 CTR、CVR、点击数、转化数（带平滑防冷启动）；
  - 业务属性特征：价格、价格与类目均价比值、销量、评分、库存状态、类目/品牌匹配特征。
- **自动训练与统一导出 ONNX**：
  - 按 `query_hash` 分组切分训练集/验证集（严防同一 Query 跨集泄漏）；
  - 自动 3 折/5 折交叉验证与轻量超参搜索，对比当前基线（`base_score` 排序）输出 **NDCG@5 / NDCG@10、MRR、预期 CTR / GMV 提升**；
  - 输出 **Top-15 特征重要性（中文可读名称）** 供产品经理审查；
  - 统一导出标准 **ONNX** 制品（同时保留原生格式），自动回传至 Verqua 模型仓库并注册为新版本。

---

### RM-05：官方开放推理容器（`verqua-ranker`）与多形态部署教程

**目标**：无论模型来自内置 Auto-LTR 还是外部算法团队导出的 ONNX / 自定义 Python 模型，都能通过一套标准化、极简的容器方案实现单机或分布式部署。

**官方镜像 `docker/verqua-ranker` 特性**：
- 技术栈：Python + FastAPI + Uvicorn + **ONNX Runtime**（同时提供 `verqua-ranker:cpu` 与 `verqua-ranker:gpu` 两个标签，支持深度学习 ONNX 模型跑 GPU！）+ LightGBM 原生运行时；
- **零配置自动拉模与热更新**：启动时仅需传入 `VERQUA_API_URL`、`VERQUA_TOKEN`、`VERQUA_ENDPOINT_SLUG`，容器自动拉取该端点绑定的最新模型版本，并按轮询/Webhook 触发无缝热切换（无请求中断）；
- **开放自定义 Hook（`verqua-ranker-sdk`）**：提供 30 行极简 Python SDK 模板，算法工程师只需继承 `BaseRanker` 实现 `score(query, candidates, user_context)` 方法，即可用同一套镜像框架直接加载任意 PyTorch / HuggingFace Cross-Encoder / BGE-Reranker 模型并自动符合 Verqua Scoring Protocol v1。

**控制台内置「保姆级部署向导」**：
在创建/部署模型端点时，提供 3 个切换标签页，自动填充当前项目的 Token、URL 与模型版本号，支持一键复制与实时连通性自检：
1. **单机 Docker 一键部署（适合产品经理 / 中小团队）**：
   - 自动生成可直接执行的 `docker run` 与 `docker-compose.yml`（内含一步步图文提示：安装 Docker → 复制运行命令 → 点击下方「测试连接」验证成功）。
2. **分布式 / Kubernetes 部署（适合高 QPS 生产业务）**：
   - 自动生成无状态 `Deployment` + `Service` + `HorizontalPodAutoscaler (HPA)` YAML（含 `/healthz` 就绪探针与资源配额建议），支持按 CPU/QPS 自动扩缩容。
3. **接入已有模型服务（适合算法团队 BYOM）**：
   - 填写已有推理服务 URL、鉴权 Header、超时阈值（默认 150ms）与协议类型（`Verqua v1` / `Triton v2` / `Cohere Rerank 兼容`），提供 cURL 调试示例与在线连通性 + 样本试跑测试面板。

---

### RM-06：前端页面与闭环集成（`apps/web`）

**导航位置**：
- 挂载于顶栏「质量治理」→ 侧边栏「策略与规则」或「模型与基础能力」下新增 **`排序模型`**（`/rules/models`，图标 `Cpu` / `Histogram`，页面 `eyebrow` 为「质量治理」，`title` 为「排序模型」；命名不含「驾驶舱/工作台/中心」）。

**核心页面视图（`RulesRankingModelsPage.vue` + 详情页 `RulesRankingModelDetailPage.vue`）**：
1. **顶部双入口工具栏**：
   - 主按钮「向导训练模型（Auto-LTR）」（居中 `ElDialog` 3 步向导：选数据与目标 → 数据体检与特征预览 → 启动训练）；
   - 次按钮「接入外部模型服务 / 上传 ONNX」（居中 `ElDialog`，面向算法团队，支持注册外部 HTTP 端点或上传 `.onnx` 模型文件）；
   - 辅助按钮「导出训练数据集」（一键导出带位置纠偏的 Parquet/JSONL）。
2. **模型与推理端点双 Tab 视图**：
   - **Tab 1「排序模型」**：列表展示模型名称、来源标签（`Auto-LTR` / `上传 ONNX` / `外部服务`）、框架标签（`LightGBM` / `PyTorch` / `ONNX` / `Custom`）、优化目标、最新离线 NDCG 对比、当前绑定状态；点击进入详情页可查看各版本离线指标趋势、特征重要性柱状图与「一键部署」。
   - **Tab 2「推理服务」**：列表展示已注册推理端点、部署形态（`verqua-ranker` / `外部 HTTP` / `Triton`）、健康状态绿/红灯、P95 延迟、`fail_open` 策略与当前绑定管线；提供「部署向导」和「测试连接」按钮。
3. **与现有闭环无缝打通**：
   - **排序管线（`RulesPipelineDetailPage.vue`）**：在 `rank` / `rerank` 阶段配置中，下拉直接选择已注册的推理服务端点（不再提示只能去 `gateway_yaml` 手配）；
   - **规则沙箱（`RulesSandboxPage.vue`）**：支持左右分栏对比「当前线上排序 vs 候选模型排序」，直观查看任意 Query 的前 20 条商品排位变化与模型子打分（`sub_scores`）；
   - **A/B 实验（`ExperimentsListPage.vue`）**：在模型详情页提供「发起 A/B 实验」快捷入口，自动预填绑定该模型管线版本的实验变体配置；
   - **Autopilot 模型轨道联动**：当 Autopilot 判定坏例聚类属于 `model_track_recommended`（排序模型问题）时，除原有「生成优化简报」外，新增「导出该类目样本」与「使用最新日志训练/迭代排序模型」快捷引导。

---

### RM-07：MCP 与首页 AI 助手联动

在 `packages/mcp/src/index.ts` 中新增 4 个标准工具，使首页 AI 助手与外部 Agent（Claude Code / Cursor）同样可以协同操作排序模型：
- `list_ranking_models` / `list_ranking_endpoints`（只读）：查询当前项目已接入的排序模型、离线指标与推理服务健康状态；
- `export_ranking_dataset`（只读/生成导出任务）：按项目与时间窗生成带位置纠偏的训练数据集下载链接；
- `start_ranking_training`（L1 需确认操作）：根据用户自然语言诉求（如「用近 30 天数据训一个偏重 GMV 的 LightGBM 模型」）填充训练配置，经对话内确认卡片批准后发起 Auto-LTR 训练。

---

### RM-08：国际化（i18n）、安全与测试验收标准

- **i18n**：`apps/web/src/locales/zh-CN.ts` 与 `en-US.ts` 完整镜像 `rankingModels.*` 与 `nav.sidebar.rules.models`（`排序模型` / `Ranking Models`），零硬编码中文。
- **安全与权限**：
  - 推理端点鉴权凭据统一使用 `encryptSecret` 加密存储，接口响应仅返回 `has_auth_secret: boolean`；
  - 注册/修改推理端点、上传模型、启动训练需 `project_admin` 或 `editor` 权限；将模型发布至生产管线仍严格走现有审批流与 `ChangeRequest` 门禁；
  - SSRF 防护：外部端点连通性测试（`POST /ranking/endpoints/:id/test`）限制协议为 `http`/`https` 并支持私有网段白名单配置。
- **核心验收标准**：
  1. 外部任意 HTTP 服务（模拟 PyTorch/DeepFM 微服务）按 Verqua Scoring Protocol v1 接入后，可在「规则沙箱」看到实时重排前后 Diff，且断网/超时时 100% 触发 `fail_open` 降级不影响搜索响应；
  2. 产品经理通过 3 步向导完成一次 Auto-LTR 训练并复制 `docker run` 命令启动 `verqua-ranker`，连通性测试通过后成功发起 A/B 实验；
  3. 导出的 Parquet/JSONL 数据集包含完整 `rank`、`position_weight`、`clicked`、`converted`、`gmv` 与 `features` 字段，可直接被外部 Python 脚本读取；
  4. `pnpm build:pg` 及全量前后端测试（含 `i18n.test.ts`、`terminology.test.ts`、`global-ux-standards.test.ts`）全绿。

---

## 3. 与当前基线及配套文档的协同排查

| 协同点 | 说明与处理策略 |
| :--- | :--- |
| 与 `apps/gateway` 既有 `gateway_yaml` 配置 | 保留 `gateway_yaml` 静态 Provider 解析能力；控制面下发的 `ranking_endpoints` 与之合并（同名时以控制面激活配置为准），平滑过渡零破坏 |
| 与 `project-ai-capabilities-and-module-deprecation-requirements.md` | 传统排序模型（LightGBM / ONNX / 深度学习推理）属于搜索核心排序能力，**不受**「大模型 LLM AI 能力开关（`ai_capabilities`）」拦截，避免关闭大模型后误伤线上排序模型 |
| 与 `home-ai-assistant-requirements.md` | 首页 AI 助手可通过 `RM-07` 的 MCP 工具查询模型指标、导出样本、发起训练，但生产切换依然走人工审批 |

---

## 4. OpenSpec 分阶段实施路线图

建议拆分为 **3 个独立 OpenSpec Change** 渐进交付，每个阶段都可独立上线产生业务价值：

### Change 1：`open-ranking-endpoint-registry`（开放模型接入产品化 — 优先落地）
- [ ] `RM-01`：定稿并扩展 `packages/runtime` 的 Verqua Scoring Protocol v1 与特征透传白名单
- [ ] `RM-02`：新增 `ranking_endpoints`、`ranking_models`、`ranking_model_versions` 表（5 处双库同步 + `pnpm build:pg`）与控制面 CRUD + 健康检查 API
- [ ] `apps/gateway`：接入控制面 `ranking_endpoints` 热同步
- [ ] `RM-05`（第一部分）：发布官方 `docker/verqua-ranker`（支持 ONNX + `verqua-ranker-sdk` 自定义 Python Hook）及单机 Docker / K8s 部署模板
- [ ] `RM-06`（第一部分）：落地「排序模型」页面（接入外部模型、上传 ONNX、保姆级部署向导、连通性测试、管线与沙箱下拉选择）

### Change 2：`open-dataset-and-auto-ltr-trainer`（开放数据导出 + PM 傻瓜式训练闭环）
- [ ] `RM-03`：实现基于 `tel_events` + `field_mapping` + `eval` 金标的样本拼接、IPW 位置纠偏、数据体检与 Parquet/JSONL 导出 API
- [ ] `RM-04`：新增 `ranking_training_jobs` 表与独立 `docker/verqua-trainer` 容器（LightGBM / CatBoost / XGBoost 多目标自动训练 + ONNX 导出 + 特征重要性与离线 NDCG 对比）
- [ ] `RM-06`（第二部分）：落地 3 步 Auto-LTR 训练向导、离线对比报告、一键发起 A/B 实验与 Autopilot 模型轨道快捷引导

### Change 3：`ranking-mcp-and-gpu-scale`（AI 助手联动与高并发增强）
- [ ] `RM-07`：`packages/mcp` 新增 4 个排序模型工具，打通首页 AI 助手自然语言查模型、导数据、发起训练
- [ ] 完善 `verqua-ranker:gpu` 镜像、Triton v2 适配器预设与大流量批处理优化
