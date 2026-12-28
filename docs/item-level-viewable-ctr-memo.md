# 商品级可视曝光 CTR（Item Viewable CTR）产品与技术备忘录

> **状态**：已实现底座（2026-12-28，待业务端接入可视曝光埋点；见文末「落地记录」）
> **日期**：2026-12-28  
> **适用范围**：`packages/sdk`、`packages/telemetry`、`packages/cases`、`packages/rules`（排序模型特征）、`packages/experiments`（指标文案澄清）

---

## 1. 核心结论与产品定位

在搜索质量治理体系中，**页面级 CTR（Search PV-CTR）** 与 **商品级 CTR（Item Viewable CTR）** 分工明确、互不替代：

| 指标口径 | 计算方式 | 在 Verqua 中的定位 | 是否适合作为 A/B 实验主指标 |
| :--- | :--- | :--- | :--- |
| **搜索 PV-CTR**（现有） | `点击次数 ÷ 搜索请求曝光数 (exposure)` | 评估**搜索词质量**、衡量 **A/B 实验核心胜负** | **是**（配合首次点击位次 MRR、零结果率、CVR/GMV） |
| **商品级可视曝光 CTR**（本备忘） | `单商品点击数 ÷ 单商品真实可视曝光数 (impression)` | **排序模型特征**（商品历史先验）、**Badcase 占坑品诊断** | **否**（仅作辅助诊断，严禁作为实验核心胜负指标） |

### 为什么不把商品级 CTR 当作搜索 A/B 实验主指标？
- **分母漂移（辛普森悖论）**：当新排序策略变好、用户愿意多翻两屏并多点商品时，真实体验和转化上升，但商品可视曝光分母膨胀更快，往往导致整体 Item-CTR 反而下跌；反之，极差的结果导致用户只看前 2 个商品就跳出，分母极小反而可能让 Item-CTR 虚高。

---

## 2. 现有口径澄清备忘（顺手文案优化）

- 当前实验指标表（`apps/web/src/locales/ux/experiments.zh-CN.ts`）中 `unit_scope: "exposure"` 展示为 `曝光 / 请求`，这里的 `/` 是并列同义词（指单次搜索请求 PV），但极易被误读为公式「曝光除以请求」或误以为是商品曝光。
- **建议文案修正**：
  - `exposure`: `曝光 / 请求` → `单次搜索（PV）`
  - `unit`: `用户 / 分流单元` → `用户级（分流单元）`

---

## 3. 商品级可视曝光 CTR 的采集与计算方案

### 3.1 SDK 可视曝光采集（`@verqua/sdk`）
- 复用现有 `tel_events` 中的 `impression` 事件，前端通过 `IntersectionObserver` 判定商品卡片真正进入视口（建议阈值：可见面积 ≥ 50% 且停留 ≥ 300ms，过滤快速滑动误报）；
- 同一搜索请求内按 `(trace_id, item_id)` 去重上报，避免用户上下反复滑动导致同一商品重复计曝光；
- 必带字段：`trace_id`、`query_hash`、`item_id`、`rank`（曝光位次，用于位置纠偏）。

### 3.2 统计聚合与平滑（`packages/telemetry`）
- 增量聚合商品级指标（如 `tel_item_daily_stats`）：`viewable_impressions`、`clicks`、`conversions`、`avg_rank`；
- 计算 `item_ctr_7d` / `item_ctr_30d` 时采用**贝叶斯平滑（Bayesian Smoothing）**防止新上架/低曝光商品 CTR 极端抖动，并结合 `rank` 逆倾向权重（IPW）抵消首位曝光偏差。

---

## 4. 在 Verqua 中的两大核心消费场景

1. **排序模型与个性化特征（`packages/rules` / Auto-LTR）**
   - 作为商品侧最强基础统计特征之一，直接输入内置 Auto-LTR（LightGBM / CatBoost）及外部排序模型数据集导出（Parquet / JSONL 中的 `ctr_7d`、`ctr_30d`、`query_item_ctr`），提升精排与重排效果。
2. **Badcase 与问题簇细粒度诊断（`packages/cases`）**
   - 当某个问题簇的搜索 PV-CTR 偏低时，在问题簇或 Query 诊断页列出「**高可视曝光、极低点击**」的 Top 占坑商品（例如排在前 3 位、曝光 500+ 次但点击率 < 1%），帮助运营快速判断是商品主图/价格竞争力问题，还是相关性排错，从而决定降权、屏蔽还是反馈给商品/运营侧优化素材。

---

## 5. 建议启动时机

- 属于**可选增强能力（Opt-in）**，不阻塞当前核心主链路；
- 建议在业务端接入 `@verqua/sdk` 可视曝光上报后，结合 **Auto-LTR 特征升级** 或 **搜索个性化 Phase 2/3** 一并立项实施。

---

## 6. 落地记录（2026-12-28）

- **实验文案澄清**：`unit_scope="exposure"` 展示为「单次搜索（PV）」，`unit` 展示为「用户级（分流单元）」（zh-CN / en-US 同步）。
- **SDK**：新增 `createViewableImpressionTracker`（`IntersectionObserver`，默认可见面积 ≥50% 且连续停留 ≥300ms，按 `(trace_id, item_id)` 去重；强制校验 `trace_id`/`query_hash`（或 `query`）/`item_id`/`rank`/`unit_id`）及 `VerquaTelemetryClient.trackImpression()`。
- **Telemetry**：新增增量迁移 `0003_tel_item_daily_stats`（SQLite/D1 + PostgreSQL 双库等价），`POST /v1/telemetry/events` 在写入 `impression`/`click`/`conversion` 时增量维护商品级与 query-item 级日聚合；新增 `queryItemMetrics` / `loadItemCtrFeatures` 与 `GET /v1/telemetry/metrics/items`（支持 `days`/`from`/`to`/`item_id`/`query_hash`/`include_query_items`/`prior_ctr`/`prior_strength`，缺失返回 `known:false` 且不补零）。CTR 采用贝叶斯平滑 `(weightedClicks + m·prior)/(weightedImpressions + m)` 与位次逆倾向权重 `rank^0.7`（默认先验强度 50，先验均值取窗口内大盘加权 CTR）。
- **排序特征**：实际排序数据集构建位于 `apps/api/src/ranking/datasets.ts`（非 `packages/rules`），数据集导出（JSONL / Parquet `features_json`）自动补齐 `ctr_7d`、`ctr_30d`、`query_item_ctr` 至 `features`（已有遥测 prop 在统计可用时由计算值覆盖）。
- **Cases 占坑品诊断**：`MetricsReader` 契约新增可选 `getItemMetrics`；问题簇详情（`ClusterDto.occupying_items` / `occupying_items_known` / `occupying_item_thresholds`）列出平均位次 ≤3、可视曝光 ≥500 且点击率 <1% 的 Top 占坑商品，并在控制台「概览与归因」展示；缺失指标时 `occupying_items_known=false` 且不补零。
