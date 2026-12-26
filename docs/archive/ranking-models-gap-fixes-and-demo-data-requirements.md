# 排序模型遗漏补齐与 Demo 数据美化需求明细

> **适用范围**：`packages/demo-search`、`apps/api`、`apps/web`
> **基准提交**：`eaaaeb34`（`chore(ranking,assistant): add ranking MCP tool labels, compact projections, and locale guards`）
> **前置文档**：
> - `docs/open-ranking-model-and-auto-ltr-requirements.md`（开放排序模型与 Auto-LTR 原需求）
> - `docs/demo-data-redesign-plan.md`（Verqua 14 天 Demo 数据体系设计方案）
> **执行方式**：本文档用于直接指导实施 Agent 补齐已提交排序模型功能的遗漏项并全面升级 Demo 数据体验；所有文件路径、表结构、行号与缺陷均基于当前仓库代码实测核对。

---

## 执行约束（实施 Agent 必读）

1. **零破坏平滑演进**：不改动现有 4 张排序表（`ranking_endpoints`、`ranking_models`、`ranking_model_versions`、`ranking_training_jobs`）的既有列名与对外 API 兼容性；新增返回字段保持向后兼容。
2. **双库与幂等铁律**：新增/修改的 Seed 逻辑必须同时兼容 SQLite 与 PostgreSQL，保持严格幂等（重复调用 `seedDemoData` 返回 `{ seeded: false }` 且行数不变），且全部 `item_id` 必须来自 `@verqua/demo-search` 的 `getDemoCatalog()`。
3. **文案与前端规范**：严禁出现「驾驶舱」「工作台」「中心」（`Cockpit` / `Workbench` / `Center`）；零硬编码中文，所有新增文案必须同步写入 `apps/web/src/locales/zh-CN.ts` 与 `en-US.ts`；表单使用居中 `ElDialog`，严禁新增 `ElDrawer` 或嵌套 `.sl-card`。
4. **验证门禁**：实施完成后须通过 `pnpm --filter @verqua/demo-search test`、`pnpm --filter @verqua/api test`、`pnpm --filter @verqua/web test`、`pnpm typecheck` 与 `pnpm dev:fullstack --reset` 实测。

---

## 第一部分：已提交代码遗漏与缺陷清单（Track A）

经逐项核对 `docs/open-ranking-model-and-auto-ltr-requirements.md` 与当前仓库代码（提交 `36dfae16` ~ `eaaaeb34`），发现以下 **7 项明确遗漏/缺陷**，按优先级排序如下：

### GAP-01（P0 阻断体验）：Demo 种子数据完全缺失，导致控制台仅见侧边栏入口、闭环不可见

- **代码实证**：
  - `apps/api/src/seed.ts` 仅调用了 `platform / telemetry / eval / cases / rules / experiments`，**缺少 `seedRankingData`**，`apps/api/src/seed/ranking.ts` 文件不存在。
  - `apps/web/src/pages/rules/RulesSandboxPage.vue`（L1106）使用 `v-if="rankingEndpointsState.data.value.length > 0"` 渲染候选模型对比下拉框；由于种子库无推理端点，沙箱模型对比入口被整体隐藏。
  - `apps/api/src/seed/rules.ts` 中 `rule_autopilot_runs` 没有 `status = 'model_track_recommended'` 的示例记录，导致 `AutopilotDecisionCard.vue` 新增的「导出该类目样本」「训练排序模型」快捷菜单在 Demo 环境中无法看到。
- **修复要求**：
  - 按本文档「第二部分」新增 `apps/api/src/seed/ranking.ts` 并接入 `apps/api/src/seed.ts`，同时在 `seed/rules.ts` 补齐管线端点绑定与 `model_track_recommended` 示例记录。
  - `RulesSandboxPage.vue` 在当前项目暂无活跃推理端点时，**不再直接 `v-if` 隐藏整块区域**，改为展示紧凑的只读提示与「前往配置排序模型」链接（跳转 `/rules/models?tab=endpoints`），让用户直观感知沙箱具备模型重排对比能力。

---

### GAP-02（P0 数据 Bug）：`buildRankingDataset` 查询了不存在的 `eval_annotations` 表，人工金标混入永远为 0

- **代码实证**：
  - `apps/api/src/ranking/datasets.ts`（L306–L346）写了如下 SQL：
    ```sql
    SELECT q.query, q.query_hash, a.item_id, a.score AS grade
    FROM eval_annotations a
    INNER JOIN eval_queries q ON q.id = a.query_id
    INNER JOIN eval_rounds r ON r.id = q.round_id
    ```
  - 核对 `packages/eval/src/db/schema.sqlite.ts`：仓库中**不存在 `eval_annotations` 表**；`eval_queries` 也没有 `round_id` 列且查询文本列名为 `text`（不是 `query`）。真实的人工金标表为 `eval_gold_labels`（列：`tenant_id`, `project_id`, `query_id`, `item_id`, `grade`, `active`, `title`, `category`, `price`）。
  - 由于该段 SQL 被 `try { ... } catch {}` 静默吞错，导致 `include_gold_labels: true` 在生产和 Demo 中永远返回 `gold_label_count: 0`。
- **修复要求**：
  - 修改 `apps/api/src/ranking/datasets.ts` 中的金标查询，改为关联 `eval_gold_labels` 与 `eval_queries`：
    ```sql
    SELECT q.text AS query, q.query_hash, g.item_id, g.grade, g.category, g.price
    FROM eval_gold_labels g
    INNER JOIN eval_queries q ON q.id = g.query_id
    WHERE g.tenant_id = ? AND g.project_id = ? AND g.active = ?
      AND g.item_id IS NOT NULL AND g.grade IS NOT NULL
    LIMIT 5000
    ```
    （注意兼容 SQLite `1` / PostgreSQL `true`，可用 `db.dialect === "pg" ? true : 1` 或 Drizzle 参数规范，同时若 `buckets` 中已存在同 `(query_hash, item_id)` 的遥测样本，可同步补充其 `gold_grade` 字段，并将 `price` / `category` 写入 `features`）。
  - 在 `apps/api/test/ranking.test.ts` 新增单测：插入 `eval_queries` + `eval_gold_labels` 后调用 `/ranking/datasets/health` 与 `/export`，断言 `gold_label_count > 0` 且导出行携带正确 `gold_grade`。

---

### GAP-03（P1 闭环断链）：模型详情页「发起 A/B 实验」跳转参数未被实验弹窗接收

- **代码实证**：
  - `apps/web/src/pages/rules/RulesRankingModelDetailPage.vue`（L76–L85）点击「发起 A/B 实验」时跳转：
    ```ts
    router.push({
      path: "/experiments/list",
      query: { create: "1", model_id: modelId.value, model_slug: model.value?.slug ?? "" },
    });
    ```
  - `apps/web/src/pages/experiments/ExperimentsListPage.vue`（L53–L65）的 `extractQueryContext()` **未解析** `model_id`、`model_slug`、`model_name`、`endpoint_slug`。
  - `apps/web/src/components/experiments/ExperimentCreateDialog.vue` 的 `ExperimentCreateContext` 不含模型上下文字段，打开后弹窗完全空白，未预填实验名称、假设或绑定管线。
- **修复要求**：
  1. **详情页传参补全**（`RulesRankingModelDetailPage.vue`）：
     - 跳转 `/experiments/list` 时传入：`create: "1"`、`project_id: model.value.project_id`、`model_id: model.value.id`、`model_name: model.value.name`、`model_slug: model.value.slug`；
     - 若存在已绑定端点（`boundEndpoints[0]`），额外传入 `endpoint_slug: boundEndpoints[0].slug`；若后端详情接口返回了引用该端点的已发布管线版本（见下方说明），一并传入 `pipeline_profile` 与 `pipeline_version`。
  2. **实验列表与弹窗接参**（`ExperimentsListPage.vue` + `ExperimentCreateDialog.vue`）：
     - 扩展 `ExperimentCreateContext` 增加 `modelId?: string`、`modelName?: string`、`modelSlug?: string`、`endpointSlug?: string`；
     - 当存在 `modelId` 时，在弹窗顶部展示「关联排序模型」上下文提示卡（与现有 `clusterContext` 风格一致，展示模型名称、Slug、关联推理端点）；
     - 自动预填：`name` 为 `排序模型实验：${modelName}`（或 i18n 模板），AI 规划 `goal` 预填模型对比目标（如对比当前线上基线与该排序模型的 CTR/CVR/GMV 表现）；若传入了 `pipeline_profile` + `pipeline_version`，自动为实验组（`treatment`）勾选覆盖管线并预选该管线版本。

---

### GAP-04（P1 核心交互缺失）：UI 无法将「推理端点」绑定到「排序模型/版本」，也无法切换活跃版本或下载制品

- **代码实证**：
  - 后端 `POST/PATCH /ranking/endpoints` 已支持 `bound_model_id`、`bound_version_id`，`PATCH /ranking/models/:id` 已支持 `active_version_id`，`GET /ranking/versions/:id/artifact` 已支持下载模型制品。
  - 但 `apps/web/src/components/ranking/RankingEndpointOrOnnxDialog.vue` **没有模型/版本绑定选择器**！用户在 UI 创建推理端点时无法关联模型，导致 `RulesRankingModelDetailPage.vue` 的 `boundEndpoints` 永远为空，页面顶部的「部署向导」按钮（`v-if="boundEndpoints.length > 0"`）永远不可见。
  - `RulesRankingModelDetailPage.vue` 的「模型版本」表格没有任何操作列（无法将历史版本设为活跃版本、无法下载制品），且在无绑定端点时没有「一键创建/绑定推理端点」按钮。
- **修复要求**：
  1. **端点表单支持绑定模型与版本**（`RankingEndpointOrOnnxDialog.vue`）：
     - 打开端点 Tab 时拉取当前项目的模型列表（`rankingApi.listModels(projectId)`），新增「绑定排序模型（可选）」下拉框；选中模型后可选绑定「跟随当前活跃版本（默认）」或指定具体版本（`bound_version_id`）；
     - 保存时将 `bound_model_id` 与 `bound_version_id` 提交给 `createEndpoint` / `updateEndpoint`。
  2. **模型详情页补全版本治理与部署闭环**（`RulesRankingModelDetailPage.vue`）：
     - 顶部动作区：若 `boundEndpoints.length > 0` 显示「部署向导」；若为 `0`，显示「绑定/部署推理端点」按钮，点击后打开 `RankingEndpointOrOnnxDialog` 并预填 `initialModelId`；
     - 「模型版本」表格新增：
       - **状态徽标**：当前 `row.id === model.active_version_id` 显示「当前生效」绿标；
       - **操作列**：非当前版本提供「设为当前版本」按钮（调用 `rankingApi.updateModel(model.id, { active_version_id: row.id })`）；`row.has_artifact_blob` 为 `true` 时提供「下载制品」按钮；
     - 指标卡片区补齐 **`AUC-CVR`**（`metrics.auc_cvr`）展示，与原需求及 `verqua-trainer` 输出对齐。

---

### GAP-05（P1 体验缺陷）：未配置 `VERQUA_TRAINER_URL` 时训练任务永久卡在 `queued 0%`，且任务状态未国际化

- **代码实证**：
  - `apps/api/src/ranking/service.ts`（L471–L489）：当环境变量 `VERQUA_TRAINER_URL` 未配置时，任务落库为 `status: 'queued', progress_pct: 0` 后无任何消费方，API 响应也不告知前端训练容器未配置。
  - `apps/web/src/pages/rules/RulesRankingModelDetailPage.vue`（L203）：任务状态直接渲染英文原文 `row.status`（如 `queued`、`succeeded`、`failed`），且无自动轮询刷新。
- **修复要求**：
  1. **后端状态透出**（`apps/api/src/ranking/routes.ts`）：
     - `POST /ranking/training-jobs` 返回结构中增加 `trainer_configured: boolean`（`Boolean((deps.trainerUrl ?? process.env.VERQUA_TRAINER_URL)?.trim())`）；
     - `GET /ranking/models/:id` 一并返回 `trainer_configured: boolean`，以及 `bound_pipelines`（引用了该模型绑定端点的管线版本摘要，供 GAP-03 预填 A/B 实验）。
  2. **前端清晰引导与轮询**（`RankingTrainWizardDialog.vue` + `RulesRankingModelDetailPage.vue`）：
     - 当 `trainer_configured === false` 时，在训练向导第 3 步确认页与详情页「训练任务」卡片上方展示 `ElAlert (type="info")`：说明当前控制面未连接独立训练容器，任务提交后会进入排队等待拉取，并提供一键复制的 `docker run ghcr.io/verqua/verqua-trainer:latest` 启动命令片段；
     - 将所有任务状态（`queued / exporting / training / evaluating / succeeded / failed / cancelled`）映射为中英文 i18n 文案；
     - 详情页检测到存在运行中/排队任务时，启用 5 秒轮询（组件卸载时清理定时器）。

---

### GAP-06（P2 细节完善）：列表页信息密度、部署向导本地化与数据导出体检

1. **排序模型列表页增强**（`apps/web/src/pages/rules/RulesRankingModelsPage.vue`）：
   - 在顶部 `PageHeader` 下方增加一行 4 卡 KPI 概览条（复用 `MetricTile`）：`已注册模型数`、`活跃推理端点`、`健康端点数`、`平均推理延迟（ms）`；
   - **排序模型 Tab**：补充「部署状态」列（展示已绑定的端点名称/健康灯，或「未部署」+ 一键部署快捷动作）；
   - **推理服务 Tab**：补充「绑定模型」列（展示关联模型名称与当前版本，点击可跳转模型详情页），并展示「超时与容错」信息（如 `120ms · 失败自动降级`）。
2. **部署向导优化**（`apps/web/src/components/ranking/RankingDeployWizardDialog.vue`）：
   - `probeQuery` 默认值改为按当前语言自动取 i18n 键（中文默认 `"无线降噪耳机"`，英文默认 `"wireless noise cancelling headphones"`）；
   - 单机 Docker / K8s Tab 增加「运行环境切换」（`CPU` / `GPU`），动态切换镜像标签 `verqua-ranker:cpu` ↔ `verqua-ranker:gpu`；
   - 「接入已有服务」Tab 补充可折叠的 `verqua-ranker-sdk`（Python `BaseRanker` 30 行自定义 PyTorch / DeepFM Hook 模板）示例与一键复制按钮。
3. **数据集导出弹窗增强**（`apps/web/src/components/ranking/RankingDatasetExportDialog.vue`）：
   - 目标预设下拉补齐 `custom_multi_objective`；
   - 增加「预览数据体检」按钮或打开时轻量拉取 `checkDatasetHealth`，展示当前时间窗的样本行数、有效 Query 数与体检警告，避免用户盲导空文件。

---

### GAP-07（P2 沙箱降级与本地可演示闭环）：Demo 环境打分端点开箱可用 + 沙箱降级提示

- **现状问题**：
  - 即使补齐了 Seed 推理端点，若本地启动 `pnpm dev:fullstack` 时未额外起 Docker 容器，在 `/rules/models` 点击「测试连接」或在 `/rules/sandbox` 选择候选模型对比时，请求外部 URL 会连接失败并触发 `fail_open`，用户无法在本地直观看到真实的模型重排 Diff 和 `sub_scores`（`ctr / cvr / gmv` 子分标签）。
- **修复要求**：
  1. 在 `@verqua/demo-search` HTTP 服务（默认 `http://127.0.0.1:7801`）新增 3 个轻量级内置演示路由（纯 TypeScript 确定性打分，零外部依赖）：
     - `GET /ranking/healthz`：返回 `{ ok: true, runtime: "verqua-demo-ranker", loaded_models: ["main-gmv-ltr:v3", "bge-semantic-reranker:v2", "shop-flagship-ltr:v1"] }`；
     - `POST /ranking/v1/score`：遵循 Verqua Scoring Protocol v1，结合候选商品的 `base_score`、`price`、`attributes.sales_30d`、`attributes.ctr_7d`、`attributes.cvr_7d`、`attributes.rating`、`attributes.shop_type` 与 Query-Title 词项覆盖率计算重排分数，返回按新分降序排列的 `order`，每项附带真实可读的 `sub_scores: { ctr, cvr, gmv }` 与 `took_ms`（如 `11.4`）；
     - `POST /ranking/v1/rerank`：模拟语义交叉重排（对语义/意图高度匹配的头部主品提权、压制配件噪声），同样返回 `order` + `sub_scores: { semantic, ctr, cvr }` 与 `took_ms`（如 `29.6`）。
  2. 在 `apps/web/src/pages/rules/RulesSandboxPage.vue`：当候选模型执行发生 `fail_open` 降级时，在对比区顶部明确显示黄色提示条（说明模型超时/不可用，已安全降级至基础排序），直观验证线上稳定性铁律。

---

## 第二部分：Demo 数据全面美化与故事线升级方案（Track B）

为了让用户执行 `pnpm dev:fullstack --reset` 登录控制台后，从「排序模型」「规则沙箱」「排序管线」「Autopilot」「A/B 实验」到「Auto-LTR 数据体检」全部呈现**饱满、真实、指标有说服力、前后端可交互**的演示效果，设计以下 4 项 Demo 数据升级：

### B1. 新增 `apps/api/src/seed/ranking.ts`（并接入 `apps/api/src/seed.ts`）

在 `apps/api/src/seed/constants.ts` 中新增稳定 ID 常量，并在 `apps/api/src/seed.ts` 的主事务中调用 `await seedRankingData(tx, ctx)`（置于 `seedRulesData` 之前或之后均可，确保幂等检查基于 `SELECT id FROM ranking_models WHERE tenant_id = ? LIMIT 1`）。

#### 1）排序模型（`ranking_models`，共 4 个：主搜 3 个 + 商家搜 1 个）

通过 3 种来源（`auto_ltr` / `byo_artifact` / `external_service`）与 4 种框架（`lightgbm` / `onnx` / `pytorch` / `catboost`），一屏直观呈现 Verqua 的「双轨开放」定位：

| 模型 ID | 项目 | 模型名称 | `slug` | `source_type` | `framework` | `objective_preset` | 业务定位与演示亮点 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `rkm_demo_main_gmv` | 主搜 | 主搜多目标 GMV 精排模型 | `main-gmv-ltr` | `auto_ltr` | `lightgbm` | `gmv` | 产品经理通过 Auto-LTR 向导训练的 3 代演进模型，绑定主搜线上 `rank` 端点，指标爬坡清晰 |
| `rkm_demo_bge_rerank` | 主搜 | 语义交叉重排模型（BGE-Reranker） | `bge-semantic-reranker` | `byo_artifact` | `onnx` | `ctr` | 算法团队导出 ONNX 上传并由官方 `verqua-ranker` 托管的精排/重排模型，解决长尾与配件干扰 |
| `rkm_demo_din_deep` | 主搜 | 深度学习 DIN 精排服务（外部集群） | `din-deep-ranker` | `external_service` | `pytorch` | `custom_multi_objective` | 算法团队自建 Triton v2 GPU 集群接入示例，体现平台完全不限制深度学习算法 |
| `rkm_demo_shop_flagship` | 商家搜 | 商家旗舰店权威度排序模型 | `shop-flagship-ltr` | `auto_ltr` | `catboost` | `cvr` | 商家搜索项目专属模型，切换项目后列表依然饱满 |

#### 2）不可变模型版本与离线指标（`ranking_model_versions`，共 7 个版本）

所有版本均严格按 `T-10 ~ T-1` 时间梯度递增，完整填充 `metrics_json`（含 `ndcg_5`、`ndcg_10`、`baseline_ndcg_10`、`mrr`、`auc_ctr`、`auc_cvr`、`expected_gmv_lift`、`feature_importances`）与 `feature_schema_json`：

- **`rkm_demo_main_gmv`（3 个版本，活跃版本 `rmv_demo_gmv_v3`）**：
  - `v1`（`T-10`）：`lightgbm_txt`，`ndcg_5: 0.7510`，`ndcg_10: 0.7820`（基线 `0.7180`），`mrr: 0.7420`，`auc_ctr: 0.7810`，`auc_cvr: 0.7420`，`expected_gmv_lift: 4.80`；
  - `v2`（`T-6`）：`onnx`，`ndcg_5: 0.8065`，`ndcg_10: 0.8340`（基线 `0.7180`），`mrr: 0.7860`，`auc_ctr: 0.8120`，`auc_cvr: 0.7740`，`expected_gmv_lift: 9.60`；
  - `v3`（`T-2`，**active**）：`onnx`，`ndcg_5: 0.8415`，`ndcg_10: 0.8692`（基线 `0.7180`，**+21.1%**），`mrr: 0.8140`，`auc_ctr: 0.8320`，`auc_cvr: 0.7960`，`expected_gmv_lift: 14.20`，附带占位可下载制品（`artifact_blob_base64` 为确定性轻量字节并计算真实 `artifact_sha256`）与 **Top-12 中文可读特征重要性**：
    1. `ctr_7d` — 近7天点击率（`0.194`）
    2. `base_score` — 基础召回分（`0.168`）
    3. `cvr_7d` — 近7天转化率（`0.142`）
    4. `query_title_overlap` — Query-标题词项覆盖率（`0.115`）
    5. `sales_30d` — 近30天销量（`0.098`）
    6. `price_to_cat_avg` — 价格/类目均价比（`0.076`）
    7. `rating` — 商品综合评分（`0.062`）
    8. `brand_exact_match` — 品牌精确匹配（`0.049`）
    9. `category_match` — 类目意图匹配（`0.038`）
    10. `in_stock` — 库存可售状态（`0.026`）
    11. `avg_dwell_ms` — 历史平均停留时长（`0.019`）
    12. `is_official_flagship` — 官方旗舰店标识（`0.013`）
- **`rkm_demo_bge_rerank`（2 个版本，活跃版本 `rmv_demo_bge_v2`）**：
  - `v1`（`T-8`）：`onnx`，`ndcg_10: 0.8520`（基线 `0.7180`），`expected_gmv_lift: 8.40`；
  - `v2`（`T-3`，**active**）：`onnx`，`artifact_uri: "s3://verqua-models/bge-reranker-v2-fp16.onnx"`，`ndcg_5: 0.8610`，`ndcg_10: 0.8845`（基线 `0.7180`），`mrr: 0.8390`，`auc_ctr: 0.8510`，`auc_cvr: 0.8080`，`expected_gmv_lift: 11.60`，附 Top-8 语义特征重要性（`cross_encoder_score` 跨编码语义分 `0.362`、`base_score` `0.184`、`query_title_overlap` `0.132`、`ctr_7d` `0.118`、`category_match` `0.084`、`brand_exact_match` `0.056`、`sales_30d` `0.038`、`in_stock` `0.026`）。
- **`rkm_demo_din_deep`（1 个版本，活跃版本 `rmv_demo_din_v1`）**：
  - `v1`（`T-4`，**active**）：`external_ref`，`artifact_uri: "triton://gpu-cluster-east/din_ranker/1"`，`ndcg_5: 0.8720`，`ndcg_10: 0.8910`（基线 `0.7180`），`mrr: 0.8480`，`auc_ctr: 0.8640`，`auc_cvr: 0.8210`，`expected_gmv_lift: 16.80`，附 Top-8 深度学习特征组重要性（`user_behavior_attention` 用户历史行为序列注意力 `0.285`、`item_embedding_sim` 商品向量相似度 `0.196`、`ctr_7d` `0.148`、`cvr_7d` `0.124`、`price_sensitivity` 用户价格敏感度 `0.095`、`base_score` `0.072`、`sales_30d` `0.048`、`is_official_flagship` `0.032`）。
- **`rkm_demo_shop_flagship`（1 个版本，活跃版本 `rmv_demo_shop_v1`）**：
  - `v1`（`T-5`，**active**）：`catboost_cbm`，`ndcg_5: 0.8290`，`ndcg_10: 0.8560`（基线 `0.7420`），`mrr: 0.8210`，`auc_ctr: 0.8240`，`auc_cvr: 0.7880`，`expected_gmv_lift: 10.40`，附 Top-6 商家排序特征重要性（`is_official_flagship` 官方旗舰店权重 `0.312`、`shop_dsr_score` 店铺 DSR 评分 `0.228`、`ctr_7d` `0.164`、`base_score` `0.132`、`cvr_7d` `0.098`、`sales_30d` `0.066`）。

#### 3）Auto-LTR 训练任务记录（`ranking_training_jobs`，共 4 条，覆盖成功/失败/运行中）

| 任务 ID | 关联模型 | 状态 | 进度 | 时间 | 演示内容（`logs_tail` 与 `dataset_stats_json`） |
| :--- | :--- | :--- | :---: | :---: | :--- |
| `rtj_demo_gmv_v1` | `rkm_demo_main_gmv` | `succeeded` | 100% | `T-10` | 14 天点击/转化样本（2,640 行 / 22 Query），LightGBM 3 折 CV 完成，产出 `v1` |
| `rtj_demo_gmv_v3` | `rkm_demo_main_gmv` | `succeeded` | 100% | `T-2` | 30 天样本 + 40 条人工金标（3,420 行 / 24 Query），开启 IPW 位置纠偏，导出 ONNX 并注册 `v3`（NDCG@10 +21.1%） |
| `rtj_demo_gmv_fail` | `rkm_demo_main_gmv` | `failed` | 42% | `T-4` | CatBoost 5 折交叉验证实验性任务，`error_message: "Worker memory limit exceeded (2Gi) during fold 3; switch to LightGBM or increase worker memory"`，展示失败可观测性 |
| `rtj_demo_shop_v1` | `rkm_demo_shop_flagship` | `succeeded` | 100% | `T-5` | 商家搜索 14 天样本 + 旗舰店特征，CatBoost YetiRank 训练完成，产出 `v1` |

#### 4）推理服务端点（`ranking_endpoints`，共 4 个，覆盖健康/降级与 `rank`/`rerank`）

| 端点 ID | 项目 | 名称 & `slug` | 阶段 | 模式 | 绑定模型/版本 | URL（Demo 本地直通） | 状态与延迟 | 透传特征白名单 |
| :--- | :--- | :--- | :---: | :--- | :--- | :--- | :--- | :--- |
| `rke_demo_main_gmv` | 主搜 | 主搜 GMV 精排服务（`main-gmv-ranker`） | `rank` | `verqua_ranker` | `main-gmv-ltr` / `v3` | `${demoSearchUrl}/ranking/v1/score` | `active` / `healthy` / **14ms** / `fail_open` (120ms) | `["base_score","price","sales_30d","ctr_7d","cvr_7d","rating","in_stock","category","brand"]` |
| `rke_demo_bge_rerank` | 主搜 | 语义交叉重排服务（`bge-semantic-rerank`） | `rerank` | `verqua_ranker` | `bge-semantic-reranker` / `v2` | `${demoSearchUrl}/ranking/v1/rerank` | `active` / `healthy` / **38ms** / `fail_open` (180ms) | `["base_score","category","brand","sales_30d","ctr_7d","in_stock"]` |
| `rke_demo_din_triton` | 主搜 | DIN 深度精排集群（`din-triton-cluster`） | `rank` | `triton_v2` | `din-deep-ranker` / `v1` | `https://triton-ranker.internal.demo/v2/models/din_ranker/infer` | `active` / `degraded` / **162ms** / `fail_open` (150ms) | `["base_score","price","sales_30d","ctr_7d","cvr_7d","category","brand"]` |
| `rke_demo_shop_flagship` | 商家搜 | 商家权威度精排服务（`shop-flagship-ranker`） | `rank` | `verqua_ranker` | `shop-flagship-ltr` / `v1` | `${demoSearchUrl}/ranking/v1/score` | `active` / `healthy` / **11ms** / `fail_open` (120ms) | `["base_score","sales_30d","ctr_7d","cvr_7d","rating","shop_type"]` |

> **说明**：`rke_demo_main_gmv`、`rke_demo_bge_rerank`、`rke_demo_shop_flagship` 直接指向 `@verqua/demo-search` 暴露的本地模拟打分接口（`GAP-07`），因此执行 `pnpm dev:fullstack --reset` 后，用户在控制台点击「测试连接」和在「规则沙箱」做模型重排对比**全部开箱即用、真实返回分数与 `sub_scores`**；而 `rke_demo_din_triton` 故意保留为 `degraded` 外部集群样例，既展示多框架接入能力，也能在测试时验证 `fail_open` 安全降级。

---

### B2. 遥测特征富化（`apps/api/src/seed/telemetry.ts`）——让 Auto-LTR 数据体检一眼漂亮

- **当前痛点**：`seed/telemetry.ts` 当前每次搜索只记录 1 条 `impression`，且 `props_json` 只有 `{ position, result_count }`，缺少 `price / sales_30d / ctr_7d / cvr_7d / rating / category / brand / base_score`。导致在 Auto-LTR 向导第 2 步「数据体检」时，`feature_missing_rate` 高达 **100%**，`click_count` 偏低，弹出大片告警。
- **美化改造**：
  1. 在 `buildRawEventRows` 中，从 `getDemoCatalog()` 读取商品的真实 `price`、`category`、`brand`、`attributes`（补充确定性生成的 `sales_30d`、`ctr_7d`、`cvr_7d`、`rating`、`in_stock`、`base_score`），写入 `impression` / `click` / `conversion` 的 `props_json`；
  2. 每次非零结果搜索记录 **Top-3 曝光商品**（`rank: 1, 2, 3`）而非仅 Top-1，使单次搜索同时包含正负样本，大幅提升训练数据真实感；
  3. 预期体检结果（30 天窗口，主搜项目）：
     - `total_rows`: **2,200+ 行**；`valid_queries`: **22–24 个**；
     - `rank_completeness`: **≥ 95%**；`feature_missing_rate`: **≤ 2%**（消除高缺失率告警）；
     - `gold_label_count`: **40+ 条**（配合 `GAP-02` 修复真实命中 `eval_gold_labels`）。

---

### B3. 排序管线与 Autopilot 闭环联动美化（`apps/api/src/seed/rules.ts`）

1. **管线绑定真实注册端点**：
   - 将 `semantic-rerank` 管线的 `v2` / `v3` 中 `semantic_rerank` 阶段的 `provider` 从泛型 `"rest_json"` 更新为已注册端点 `"bge-semantic-rerank"`，让 `/rules/pipelines/:id` 阶段配置中直接高亮显示「语义交叉重排服务 (bge-semantic-rerank · healthy)」；
   - 新增第 3 条主搜管线 Profile：**`ltr-gmv-rank`（GMV 精排 + 语义重排双阶段管线）**，`rank` 阶段绑定 `"main-gmv-ranker"`，`rerank` 阶段绑定 `"bge-semantic-rerank"`，`v1` 状态设为 `published_experiment`（可直接被 A/B 实验预填选用！）。
2. **Autopilot 补齐 `model_track_recommended` 演示卡**：
   - 在 `seed/rules.ts` 的 `rule_autopilot_runs` 新增 1 条记录 `run_demo_model_track`：
     - `kind: "run"`、`status: "model_track_recommended"`、`source_cluster_id: DEMO_CLUSTER_TAIL_CTR`（`clu_demo_tail_ctr`「户外/家居长尾词低点击」）、`source_query: "旅行双肩包防盗"`；
     - `source_ref_json` 与 `cluster_context` 标明 `root_cause_category: "ranking"`、`confidence: 87`，附带中文归因说明（单靠人工规则难以覆盖海量长尾多目标排序，建议导出该问题簇样本并通过排序模型迭代优化）；
   - 效果：用户进入 Autopilot 决策队列，立刻看到这条「建议转模型轨道」卡片，展开「更多操作」即可直接点击 **「导出该类目样本」** 或 **「使用最新日志训练/迭代排序模型」** 一键跳入 `/rules/models` 并自动预填 `cluster_id`。

---

### B4. A/B 实验与模型联动展示美化（`apps/api/src/seed/experiments.ts`）

- 将 `exp_demo_rerank_guardrail` 或新增 1 个 `draft` 状态的模型对比实验（如 `exp_demo_ltr_gmv_v3`「主搜 GMV 精排模型 v3 灰度实验」，绑定 `ltr-gmv-rank::pl-ltr-gmv-rank-v1`）纳入主搜实验列表，使模型详情页、管线列表与 A/B 实验之间形成清晰、可点击的双向故事线。

---

## 第三部分：分阶段实施顺序与验收清单

### 建议执行顺序（4 个紧凑步骤）

1. **Step 1（核心后端修复 + 本地模拟打分器）**：
   - 修复 `apps/api/src/ranking/datasets.ts`（`GAP-02`：`eval_gold_labels` 查询）；
   - 扩展 `apps/api/src/ranking/routes.ts` 返回 `trainer_configured` 与 `bound_pipelines`（`GAP-05` / `GAP-03`）；
   - 在 `packages/demo-search` 新增 `/ranking/healthz`、`/ranking/v1/score`、`/ranking/v1/rerank`（`GAP-07`）。
2. **Step 2（Demo 种子数据全面落地与美化）**：
   - 新增 `apps/api/src/seed/ranking.ts` 并更新 `seed/constants.ts`、`seed.ts`（`B1`）；
   - 富化 `seed/telemetry.ts` 商品特征与 Top-3 曝光（`B2`）；
   - 更新 `seed/rules.ts` 绑定管线端点 + 新增 `ltr-gmv-rank` 管线 + 新增 `run_demo_model_track`（`B3`）；
   - 可选更新 `seed/experiments.ts` 补充模型灰度实验（`B4`）。
3. **Step 3（前端遗漏补齐与交互闭环）**：
   - `RulesRankingModelsPage.vue` 增加 KPI 概览条、绑定模型/部署状态列（`GAP-06`）；
   - `RankingEndpointOrOnnxDialog.vue` 增加绑定模型/版本选择器（`GAP-04`）；
   - `RulesRankingModelDetailPage.vue` 增加版本激活/下载制品、无端点绑定引导、`AUC-CVR` 卡片、任务状态 i18n、无 Trainer 提示与轮询、完整跳转 A/B 参数（`GAP-03` / `GAP-04` / `GAP-05`）；
   - `ExperimentsListPage.vue` + `ExperimentCreateDialog.vue` 接通排序模型上下文与自动预填（`GAP-03`）；
   - `RulesSandboxPage.vue` 补齐无端点引导与 `fail_open` 降级提示（`GAP-01` / `GAP-07`）；
   - `RankingDeployWizardDialog.vue` + `RankingDatasetExportDialog.vue` 补齐本地化默认查询、CPU/GPU 切换、SDK 示例与导出前体检（`GAP-06`）；
   - 同步补齐 `zh-CN.ts` / `en-US.ts` 文案。
4. **Step 4（自动化测试与全栈走查）**：
   - 补充 `apps/api/test/ranking.test.ts`（金标混入、`trainer_configured`）、`apps/api/test/seed-demo-data.test.ts`（排序 4 表行数与幂等性断言）、`packages/demo-search/test/*.test.ts`（模拟打分协议断言）、`apps/web/src/ranking-models.test.ts`（模型→实验预填、端点绑定模型、版本激活）。

### 端到端验收清单（`pnpm dev:fullstack --reset` 登录后逐项核验）

1. **`/rules/models`（排序模型）**：
   - 主搜项目首屏展示 4 个 KPI 瓦片 + 3 个排序模型（LightGBM Auto-LTR / ONNX / PyTorch 外部服务）+ 4 个推理端点（3 健康 + 1 降级）；切换至「商家搜索」项目展示 1 个 CatBoost 模型与 1 个健康端点；
   - 点击 `main-gmv-ranker` 的「测试连接」→ 绿灯通过并显示真实延迟与 `sub_scores` 通过；
   - 点入「主搜多目标 GMV 精排模型」详情页 → 看到 `NDCG@5 / NDCG@10 / MRR / AUC-CTR / AUC-CVR / 预期 GMV 提升 +14.20%`、Top-12 中文特征重要性柱状图、`v1 → v2 → v3` 版本记录（支持切换活跃版本与下载制品）、3 条训练任务（全中文状态）；
   - 点击「发起 A/B 实验」→ 跳转 `/experiments/list` 自动打开弹窗，顶部显示「关联排序模型」卡片且实验名称与管线已自动预填；
   - 点击「向导训练模型」进入第 2 步数据体检 → 特征缺失率 `< 2%`、人工金标数 `> 0`、无高缺失率告警；若未配 Trainer，第 3 步给出清晰排队说明与 Docker 启动命令。
2. **`/rules/sandbox`（规则沙箱）**：
   - 选择候选模型 `main-gmv-ranker` 或 `bge-semantic-rerank`，搜索 `无线降噪耳机` / `机械键盘` → 右侧看到真实排位变化与 `ctr / cvr / gmv` 子分标签；
   - 选择 `din-triton-cluster` → 触发 `fail_open` 安全降级并展示清晰降级提示条，不阻塞搜索结果返回。
3. **`/rules/pipelines`（排序管线）**：
   - 看到 `ltr-gmv-rank`（双阶段精排+重排）与 `semantic-rerank` 管线，进入详情页 `rank`/`rerank` 阶段的提供方下拉框可直接选择已注册的推理端点。
4. **Autopilot 决策队列**：
   - 看到「户外/家居长尾词低点击」的 `model_track_recommended` 卡片，展开更多操作可直接点击「导出该类目样本」与「训练排序模型」跳至 `/rules/models` 并预填 `cluster_id`。
