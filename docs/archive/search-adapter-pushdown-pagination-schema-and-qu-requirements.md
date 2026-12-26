# 搜索底座与 ES 适配器生产级增强需求文档
> 覆盖：连接器逻辑字段 Schema 映射与自动探测、ES 规则下推、生产级分层分页架构、Query 理解（实体与 BM25 词权重）

- **文档状态**：已完成并归档（2026-12-26）
- **创建日期**：2026-12-25
- **适用范围**：搜索适配器层（`packages/adapters`）、搜索运行时与管线引擎（`packages/runtime`、`apps/gateway`）、控制面配置与诊断（`packages/platform`、`packages/rules`、`apps/api`、`apps/web`）
- **核心设计原则**：**引擎无关 + 能力协商回退 + 开放可扩展（无算法团队开箱即用，有算法团队可自由接入自研服务）**

---

## 1. 背景与当前架构缺口

当前 Verqua 的搜索执行链路（`packages/adapters/src/search-engine.ts`、`packages/runtime/src/pipeline/hooks.ts`、`packages/runtime/src/pipeline/engine.ts`）采用“召回前改写/扩词 → ES 固定 `multi_match` 召回 → 网关内存后置过滤与加权”的模式。该架构保证了跨引擎通用性，但在真实生产级电商/垂类搜索落地中存在 **4 个核心短板**：

1. **多团队索引字段与数据格式差异大（Schema 适配不足）**：
   - 现有 `fields` 映射仅覆盖读取路径（`_source` 展示），缺少查询字段名（如 `.keyword`）、ES 字段类型（`text`/`keyword`/`number`/`boolean`/`date`/`nested`）、单位换算（如价格分/元、时间戳秒/毫秒）以及自定义业务字段注册，导致无法安全下推查询条件，也无法让规则/排序模型直接引用客户自定义属性。
2. **屏蔽/黑名单与加权/降权全部后置，引发虚假零结果与召回截断盲区**：
   - 召回阶段仅透传请求入参 `exclude_item_ids`，未将全局黑名单和 `block` 规则下推至 ES `bool.must_not`；若前 `2 × top_k` 召回全命中屏蔽，会造成**虚假零结果**；
   - `boost`/`bury` 全在召回后的 `score_adjust` 执行，目标商品若在原始 BM25 排在第 100 名之后，根本进不了候选集，加权失效。
3. **翻页为无状态 `from + size` 透传，存在跨页重复、置顶重复与深翻页崩溃风险**：
   - 每页在局部小窗口内独立跑精排与 `boost`，跨页极易出现商品重复或顺序错乱；
   - `pin`（置顶）未限定仅首页生效，翻到第 2 页会重复插队；
   - 深翻页直传 `from + size` 到 ES，超过 `index.max_result_window`（10,000）会直接报错并拖垮集群。
4. **整句 `multi_match` 缺少词级/实体级区分，召回噪音大且 BM25 权重失衡**：
   - 品牌词、核心品类词、弱属性词、停用词/意图词（如“便宜”“正品”）混在一起做单一 `multi_match`，无法控制哪些词必须召回（`must`）、哪些词仅加分（`should`）、哪些词应丢弃或转为排序/过滤，也无法按实体赋予差异化 BM25 `boost`。

---

## 2. 总体架构与模块总览

本方案在保持 Verqua 现有**引擎无关运行时**的前提下，通过 4 个相互协同的能力升级搜索底座：

```
用户请求 (query, filters, cursor/offset, top_k)
  │
  ▼
[1. Pre-Recall 三步协同：Rewrite → QU → 词级 Synonym]
  ├─ Step 1 规则集 Rewrite ────► 纠错/缩写/业务黑话强改写 (如“平果 16pro” → “苹果 16 pro”)
  ├─ Step 2 QU 理解引擎 (可选) ► 切词、实体识别(品牌/品类/属性)、去停用词、意图排序/过滤、初始 BM25 权重
  └─ Step 3 规则集 Synonym ────► 词级精准挂载至每个非停用词 term.synonyms (向下兼容整句短语同义词)
  │
  ▼
[2. 下推编译与能力协商] ──► 读取 Connector Field Schema 映射 + 能力协商 (AdapterCapabilities)
  │                        ──► 编译标准化 exclude_filters / score_boosts / structured_terms
  ▼
[3. 分层分页与适配层]
  ├─ 命中 Session 精排窗口缓存 ──► 直接按 cursor 切片返回 (零重复、极低延迟)
  ├─ 首页 / 精排窗口构建 ────────► ES 适配器按 Schema 生成含 must/should/must_not/function_score 的 DSL
  │                               拉取 rank_window_size 候选 → 精排模型 → post_rank 规则 → 首页 pin → 写缓存
  └─ 超出精排窗口深翻页 ────────► ES 适配器切换 search_after (+ 可选 PIT) 游标拉取，跳过重模型
```

| 编号 | 模块 | 优先级 | 核心交付物 |
| --- | --- | --- | --- |
| REQ-01 | 连接器 Field Schema 映射与 ES 自动探测 | P0 | Schema 数据模型、ES `_mapping` 探测接口、双向值转换、前端可视化配置与 Dry-Run |
| REQ-02 | ES 规则下推（`must_not` + `function_score`）与能力协商 | P0 | `AdapterCapabilities` 扩展、标准化下推协议、ES DSL 编译器、防重复加权与生效阶段控制 |
| REQ-03 | 生产级分层分页（首页置顶防重 + 精排窗口缓存 + `search_after` 游标） | P0 / P1 | `pin` 仅首页生效、`cursor`/`next_cursor` 协议、Session Cache、ES `search_after` + PIT |
| REQ-04 | Query 理解（实体识别 + BM25 词权重）与「词义与召回」规则协同 | P1 | `Rewrite → QU → 词级 Synonym` 三步联动、职责边界、开放 QU Provider、ES 结构化 `bool` 拼装与丢词降级 |

---

## 3. REQ-01：连接器逻辑字段 Schema 映射与 ES 索引自动探测（P0）

### 3.1 核心数据模型：Connector Field Schema

在连接器配置（`connectors.config_json`）中新增 `schema` 字段（向下兼容既有 `fields` / `search_fields` / `category_field` 配置，未配置 `schema` 时自动转换兼容）：

```ts
export type LogicalFieldType = "keyword" | "text" | "number" | "boolean" | "date" | "nested";

export interface FieldTransformConfig {
  /** 数值缩放系数：读出时 raw * scale，下推过滤/范围查询时自动反向 target / scale。例：分→元填 0.01 */
  scale?: number;
  /** 字符串按分隔符拆分为数组。例："电子/手机" -> ["电子", "手机"] */
  split?: string;
  /** 数组取第 N 项（如取首图 image_urls[0]） */
  array_index?: number;
  /** 枚举/布尔值映射。例：{ "1": true, "0": false } */
  value_map?: Record<string, string | number | boolean>;
  /** 时间字段格式声明，用于时间范围与新鲜度加权下推 */
  date_format?: "epoch_millis" | "epoch_seconds" | "iso8601";
}

export interface ConnectorFieldMapping {
  /** Verqua 内部统一逻辑字段名（内置核心字段 + 团队自定义字段如 sales_30d） */
  logical_name: string;
  /** 面向业务人员的中文/英文展示名 */
  display_name?: string;
  /** 从 _source 读取展示值的点路径。例："price_info.sale_cent" */
  source_path: string;
  /** 发给 ES 做 terms/range/function_score 过滤时的物理索引字段名。例："brand.keyword" */
  query_field?: string;
  /** ES 字段类型，决定下推 DSL 语法 */
  es_type: LogicalFieldType;
  /** 当 es_type === "nested" 时的嵌套路径。例："attrs" */
  nested_path?: string;
  /** 是否多值（数组） */
  is_array?: boolean;
  /** 是否参与文本召回 */
  searchable?: boolean;
  /** 参与文本召回时的默认字段 BM25 权重（对应 ES ^weight） */
  search_weight?: number;
  /** 是否允许在规则（block/boost/bury）中被选择 */
  filterable?: boolean;
  /** 是否允许作为排序模型特征使用 */
  feature_eligible?: boolean;
  /** 声明式双向值转换 */
  transform?: FieldTransformConfig;
}
```

- **内置标准逻辑字段（Core Fields）**：`item_id`（必填）、`title`、`category`、`brand`、`shop_id`、`price`、`image_url`；
- **自定义业务字段（Custom Fields）**：允许团队按自身业务自由添加（如电商 `sales_30d`、`is_self_operated`、`rating`、`stock`；内容 `author_id`、`publish_time`、`likes`；本地生活 `city_id`、`open_now`），读出后统一挂载到 `item.attributes[logical_name]`。

### 3.2 ES / OpenSearch 索引自动探测（Introspection）

新增后端探测接口：`POST /api/platform/connectors/introspect`（支持传入已保存 `connector_id` 或表单草稿连接信息）：
1. 调用 ES 的 `GET /<index>/_mapping` 获取索引完整字段树（含 `properties`、多字段 `fields.keyword`、以及 `type: "nested"` 路径）；
2. 调用 `POST /<index>/_search`（`size: 3`）抽样 3 条真实文档，提取各字段的样例值；
3. **自动推荐映射规则**：
   - 基于常见命名启发式匹配核心字段（如 `sku_id`/`spu_id`/`doc_id`/`id` → `item_id`；`title`/`name`/`goods_name` → `title`；`cat`/`category`/`cate_name` → `category`；`price`/`sale_price` → `price`）；
   - 当某字段 ES 类型为 `text` 且存在 `.keyword` 子字段时，自动将 `source_path` 设为原字段、`query_field` 设为 `<field>.keyword`、`es_type` 设为 `keyword`；
   - 当字段样例值为大整数且字段名含 `cent`/`fen` 时，自动提示是否开启 `scale: 0.01`。

### 3.3 前端配置体验与在线 Dry-Run 校验

在「管理中心 → 搜索连接器（`AdminConnectorsPage.vue`）」编辑 ES / OpenSearch 连接器时：
1. 提供 **「一键探测索引结构」** 按钮，拉取并展示推荐的字段映射表（可视化勾选核心字段与常用业务字段、配置单位转换与文本召回权重）；
2. 提供 **「在线试跑校验（Dry-Run）」** 抽屉/面板：输入一条测试 Query（及可选模拟过滤条件），并排展示：
   - 实际生成的 ES DSL JSON；
   - ES 返回的原始 `_source`；
   - 经 Schema 映射与值转换后的 Verqua 标准商品卡片（预览图、标题、折算后价格、类目/品牌及自定义属性），让用户当场确认无误再保存。
3. **全平台联动**：
   - 规则编辑页（`block`/`boost`/`bury`）的字段下拉框自动读取当前项目主连接器的 `schema`（`filterable: true` 的字段），按 `es_type` 动态限制可选操作符（`number`/`date` 支持 `>=/<=` 区间，`keyword` 支持精确/多值匹配，`boolean` 支持是/否）；
   - 排序模型训练与推理特征白名单直接复用 `feature_eligible: true` 的字段列表。

---

## 4. REQ-02：ES / OpenSearch 规则下推与能力协商回退（P0）

### 4.1 扩展适配器能力协议（`packages/adapters/src/protocol.ts`）

在 `AdapterCapabilities` 中新增标准化能力声明：

```ts
export interface AdapterCapabilities {
  fetchByIds: boolean;
  exclude_item_ids: boolean;
  synonym_expansion: boolean;
  category_filter: boolean;
  /** 支持下推结构化屏蔽条件（类目/品牌/店铺/自定义属性/商品ID）至召回层 */
  pushdown_block_filters?: boolean;
  /** 支持下推结构化加权/降权条件（如 ES function_score）至召回层 */
  pushdown_boost_bury?: boolean;
  /** 支持接收 QU 拆解后的结构化词项（must/should + 词级 boost） */
  structured_query_terms?: boolean;
  /** 支持游标深翻页（如 ES search_after + PIT） */
  cursor_pagination?: boolean;
  [capability: string]: boolean | undefined;
}
```

### 4.2 标准化下推指令（引擎无关）

在 `SearchRequest` 中新增可选的引擎无关下推字段（运行时只产出标准逻辑条件，绝不拼接 ES 语法）：

```ts
export interface FieldCondition {
  field: string; // logical_name
  op: "eq" | "in" | "range" | "exists";
  values?: Array<string | number | boolean>;
  gte?: number | string;
  lte?: number | string;
}

export interface PushdownExcludeFilter {
  rule_id: string; // 全局黑名单用 "__blocklist__"
  item_ids?: string[];
  conditions?: FieldCondition[];
}

export interface PushdownScoreBoost {
  rule_id: string;
  conditions?: FieldCondition[];
  item_ids?: string[];
  mode: "multiply" | "add";
  value: number; // boost > 1 或 > 0；bury 对应 0 < value < 1 或 < 0
}
```

### 4.3 ES / OpenSearch 适配器下推编译规则

1. **屏蔽与黑名单下推（`bool.must_not`）**：
   - 汇总全局黑名单（`blocked_items`、`blocked_categories`、`blocked_shops`）以及当前 Query 命中的 `block` 规则；
   - **ID 规模保护阈值**：默认单次 `must_not` 下推的 `item_ids` 上限为 **500 条**（可配置）。超过 500 条时仅下推类目/品牌/店铺等维度过滤条件，并记录 `warning: BLOCKLIST_IDS_PUSHDOWN_TRUNCATED`，剩余 ID 由 `post_recall` 内存过滤兜底（或引导大客户在索引中维护 `is_blocked` 布尔标字段）；
   - 通过连接器 `schema` 查找每个逻辑字段的 `query_field`、`es_type`、`nested_path` 及反向 `transform.scale`：
     - `keyword` / `boolean` / `number` 等值 → `{ terms: { [query_field]: normalizedValues } }`；
     - 区间条件 → `{ range: { [query_field]: { gte, lte } } }`；
     - `nested` 字段 → 自动包裹 `{ nested: { path: nested_path, query: { ... } } }`；
   - 若某条件引用的字段未在 `schema` 中声明有效 `query_field`，则跳过该条下推，交由 `post_recall` 兜底。
2. **加权与降权下推（`function_score`）**：
   - 当存在可下推的 `score_boosts` 时，ES 适配器自动将原有 `query: { bool }` 包裹为：
     ```json
     {
       "query": {
         "function_score": {
           "query": { "bool": { "...": "..." } },
           "functions": [
             { "filter": { "terms": { "brand.keyword": ["Apple"] } }, "weight": 2.0 },
             { "filter": { "terms": { "shop_id.keyword": ["shop_bad"] } }, "weight": 0.3 }
           ],
           "score_mode": "multiply",
           "boost_mode": "multiply",
           "max_boost": 10.0
         }
       }
     }
     ```
   - `bury` 中的 `demote_to_bottom` 模式在下推时折算为极小权重（如 `weight: 0.01`）以降低其占据 Top N 召回槽位的概率，同时仍在内存侧做最终沉底保证。

### 4.4 防重复加权与「召回加权 vs. 精排后干预」显式区分

1. **防重复加权协议**：
   - ES 适配器在 `SearchAdapterResponse` 中返回 `pushed_down_rule_ids: string[]`（实际成功编译下推的规则 ID 列表）；
   - 运行时在 `score_adjust` 阶段自动跳过已在 `pushed_down_rule_ids` 中的规则，避免分数被乘/加两次；
   - `post_recall` 的屏蔽过滤依然保留作为零成本安全网（防止多路召回或兜底补拉混入黑名单商品）。
2. **规则生效阶段配置（适配排序模型场景）**：
   - 在 `boost` / `bury` 规则的 `payload` 中新增可选字段 `apply_stage?: "auto" | "recall_pushdown" | "post_rank"`（默认 `"auto"`）：
     - **`auto`（默认）**：若适配器支持下推且管线未启用外部精排模型，优先下推至 ES；若管线启用了外部精排模型，下推到 ES 提升召回率的同时提示用户是否需在精排后再施加业务权重；
     - **`recall_pushdown`**：仅在召回阶段下推至 ES（解决“召回截断盲区”，把好商品拉进 Top N，最终顺序交给精排模型决定）；
     - **`post_rank`**：不下推 ES，强制在精排模型打分之后执行（用于“不管模型打几分，运营必须强提权/强降权”的业务场景）。
3. **能力协商自动回退**：对接 `rest_json` 等未声明下推能力的适配器时，运行时无缝走现有内存 `post_recall` / `score_adjust`，零破坏。

---

## 5. REQ-03：生产级分层分页架构（P0 / P1）

### 5.1 P0 立即修复：置顶（`pin`）规则翻页防重复

- 修改 `packages/runtime/src/pipeline/hooks.ts` 中的 `applyFinalize`：
  - 仅当当前请求为**首页**（`offset === 0` 且未传入 `cursor`）时执行 `pin` 规则；
  - 翻页请求（`offset > 0` 或携带 `cursor`）跳过 `pin` 插队，并自动将已置顶商品 ID 加入跨页去重集合，彻底杜绝“第 1 页置顶的商品，第 2 页又出现一次”。

### 5.2 统一对外分页协议（向下兼容 `offset`）

- **请求参数扩展（`RuntimeSearchRequest`）**：
  - 保留 `top_k`（每页条数）与 `offset`（兼容旧调用方）；
  - 新增 `cursor?: string`（不透明 Base64URL 编码游标）与可选 `session_id?: string`。
- **响应元信息扩展（`SearchResponse.meta`）**：
  - `next_cursor: string | null`（下一页游标，无更多结果时为 `null`）；
  - `has_more: boolean`（明确告知调用方是否见底，便于业务端无缝切换推荐流兜底）；
  - `pagination_mode: "rank_window_cache" | "cursor_deep_page" | "offset_legacy"`。

### 5.3 两层分层分页执行机制

#### 第一层：精排窗口 + Session 缓存切片（前 200~1000 条）
1. 在管线配置（`PipelineProfile.draft.budget`）中新增 `rank_window_size`（默认 `200`，可配置范围 `50 ~ 1000`）与 `session_cache_ttl_sec`（默认 `180` 秒）；
2. **首页请求（无 `cursor` 且 `offset === 0`）**：
   - 召回阶段拉取 `min(rank_window_size, max_candidates)` 条候选（含 ES 规则下推）；
   - 完整执行一次 `post_recall` → 精排/重排模型（`rank`/`rerank`）→ `score_adjust` → `finalize`（含首页 `pin`）；
   - 将排好序的完整窗口结果（轻量存储 `item_id`、最终分、摘要/或完整序列化结果，加上 ES 最后一条的 `es_sort_values` 与可选 `pit_id`）写入 `SessionCache`（单机/开发默认进程内 LRU Cache，生产支持注入 Redis 实现），生成 `session_key`；
   - 截取 `[0, top_k)` 返回，并签发 `next_cursor`（指向 `{ mode: "cache", session_key, next_offset: top_k }`）。
3. **窗口内翻页请求（携带 `cursor` 且 `next_offset < cached.length`）**：
   - 直接命中 `SessionCache` 切片返回 `[next_offset, next_offset + top_k)`，**零重复、全局排序严格一致、不重复调用 ES 与精排模型**；
   - 若缓存过期（超过 TTL），优雅降级为重新拉取或切入深翻页游标，不报错。

#### 第二层：超出精排窗口的深翻页（ES `search_after` + 可选 PIT）
1. 当翻页到达精排窗口末尾（`next_offset >= cached.length`），且 ES 尚有后续数据时：
   - 签发深翻页 `next_cursor`（指向 `{ mode: "search_after", sort_values, pit_id?, seen_ids_hash? }`）；
2. **ES 适配器深翻页执行**：
   - 所有参与游标分页的 ES 查询必须附带**确定性 `sort`**：`[{ "_score": "desc" }, { "<tie_breaker_field>": "asc" }]`（默认 `_id` 或 `item_id` 的 keyword 字段）；
   - 使用 `search_after: sort_values` 替代 `from`（固定 `from: 0`），并可选开启 ES 7.10+ **PIT（Point In Time）**（`keep_alive: 2m`，支持按项目开关控制，避免高并发场景 PIT 句柄泄漏）；
   - **跳过昂贵的精排/重排模型**，直接返回 ES 召回结果（仍执行 `must_not` 下推与 `post_recall` 黑名单过滤，并对精排窗口内已曝光商品做轻量去重）；
   - 支持配置项目级最大翻页深度保护（`max_deep_page_offset`，默认 `5000`），达到上限后返回 `has_more: false, next_cursor: null`，交由业务端接管推荐流。

---

## 6. REQ-04：Query 理解（实体识别 + BM25 词权重）与结构化 ES 查询拼装（P1）

### 6.1 与现有规则集「词义与召回」的共存与三步联动机制

Verqua 现有规则集中已包含「词义与召回」模块（`rewrite` 改写与 `synonym` 同义词）。引入 QU 后，二者不是互相替代或并行冲突的关系，而是**“底层通用理解 + 上层业务精准干预”的三步串行协同流水线**（在 `pre_recall` 阶段内按严格顺序执行）：

1. **Step 1 — 规则集 `Rewrite`（最高优先级，文本标准化前置）**：
   - 优先对用户原始输入执行规则集中的 `rewrite` 规则（纠错、缩写还原、业务黑话改写，例如：`平果 黑色 16pro 便宜` → `苹果 黑色 16 pro 便宜`）；
   - 产出干净的 `effective_query` 再交给 QU，防止错别字或行业缩写导致 QU 实体识别失效。
2. **Step 2 — `QU` 模块（通用理解底座）**：
   - 基于 `effective_query` 执行切词、NER 实体识别（`brand`/`product`/`model`/`attribute`）、停用词剔除、意图修饰词提取（如 `便宜` → `price asc`）以及初始 BM25 词权重分配，输出 `parsed_terms`。
3. **Step 3 — 规则集 `Synonym`（升级为词级精准挂载，兼容整句短语）**：
   - 遍历 `parsed_terms` 中每个非停用词、非修饰词的词项，匹配规则集中的 `synonym` 规则并挂载至该词项的 `term.synonyms`（例如命中 `苹果 ↔ Apple` 时，仅挂到 `苹果` 这一 `brand` 词项上）；
   - ES 适配器据此生成精准的词级同义词子句：`must: [(苹果 OR Apple), (16 pro)]`、`should: [黑色]`，既避免整句同义词展开导致的组合爆炸，又让运营配置的同义词直接继承 QU 的实体定向字段与 BM25 权重；
   - **向下兼容**：若命中整句短语级同义词（如 `苹果手机 ↔ iPhone`），或当前管线未启用 QU，则自动沿用原有整句同义词扩展逻辑。

#### 职责边界：QU 底座 vs. 规则集「词义与召回」

| 对比维度 | QU 模块（通用理解底座） | 规则集「词义与召回」（业务精准干预层） |
| --- | --- | --- |
| **核心定位** | 面向全量流量的通用语义解析与结构化拆解底座 | 面向运营/业务团队的精准纠偏、热点响应与策略干预入口 |
| **配置与接入方式** | 管线/项目级轻量词典，或外部自研 HTTP QU 服务 | 规则集管理页配置，原生纳入沙箱试跑、审批发布与 A/B 实验体系 |
| **负责能力** | 切词、实体识别（品牌/品类/型号/属性）、去停用词、意图过滤/排序、初始 BM25 词权重 | `rewrite`（错别字/缩写/黑话强改写）、`synonym`（词级精准扩词 + 整句短语兼容） |
| **优先级与覆盖关系** | 对 `rewrite` 后的 `effective_query` 做解析，产出默认实体与权重 | `rewrite` 前置于 QU；`synonym` 挂载于 QU 词项之后；后续可按需扩展可选的 `term_override` 规则，支持单 Query 级人工覆盖实体类型或 BM25 权重 |

### 6.2 标准化 Query 理解（QU）输出协议

在 `pre_recall` 阶段中 `rewrite` 之后、`synonym` 词级挂载之前（可作为管线内置子步骤或可编排阶段 `kind: "query_understanding"`），QU 输出标准化的 `ParsedQuery`：

```ts
export type QueryEntityType =
  | "product"    // 核心商品词（如“跑步鞋”“保护壳”）
  | "category"   // 类目词（如“手机”“连衣裙”）
  | "brand"      // 品牌词（如“耐克”“苹果”）
  | "model"      // 型号词（如“iPhone 16 Pro”）
  | "attribute"  // 属性/规格词（如“黑色”“256G”“透气”）
  | "modifier"   // 意图修饰词（如“便宜”“最新”“高销量”）
  | "stopword";  // 停用词（如“的”“买”“推荐”）

export interface ParsedQueryTerm {
  text: string;
  entity_type: QueryEntityType;
  /** true -> 进 ES bool.must；false -> 进 bool.should 加分；stopword/modifier 不进文本召回 */
  required: boolean;
  /** 词级 BM25 权重（boost） */
  weight: number;
  /** 可选定向字段（逻辑字段名，如 brand 词定向打 brand + title） */
  target_fields?: string[];
  /** 该词扩展出的同义词 */
  synonyms?: string[];
}

export interface ParsedQuery {
  raw_query: string;
  normalized_query: string;
  terms: ParsedQueryTerm[];
  /** 从意图修饰词提取的结构化过滤（如“500元以内” -> price <= 500） */
  extracted_filters?: FieldCondition[];
  /** 从意图修饰词提取的排序信号（如“便宜” -> price asc，“最新” -> created_at desc） */
  extracted_sort?: { field: string; order: "asc" | "desc" } | null;
}
```

### 6.3 开放双模式 QU 引擎（零门槛默认 + 算法团队开放接入）

延续 Verqua “开放平台”原则，提供两种接入方式：
1. **内置轻量 QU 引擎（开箱即用，无需算法团队）**：
   - 基于项目级可维护的**轻量词典配置**（支持在控制台「规则与策略 → 查询理解词典」或导入 CSV 维护）：
     - **品牌词典**（默认 `required: true, weight: 3.0, target_fields: ["brand", "title"]`）；
     - **核心品类/商品词典**（默认 `required: true, weight: 4.0, target_fields: ["title", "category"]`）；
     - **属性/规格词典**（默认 `required: false, weight: 1.2, target_fields: ["title", "attributes"]`，允许标记核心规格为 `required: true`）；
     - **停用词表**（默认直接丢弃，`weight: 0`）；
     - **意图修饰词映射表**（如 `便宜/低价 → price asc`、`最新/新款 → publish_time desc`、`xxx元以内 → price <= xxx`）。
   - 采用正向/逆向最大匹配快速切词（毫秒级延迟 < 2ms），未命中词典的剩余词默认归类为 `product`（`required: true, weight: 2.0`），确保不丢词。
2. **外部 HTTP QU Provider（面向有算法团队的客户）**：
   - 支持配置外部自研 NER / 意图识别 / LLM 轻量 QU 服务 HTTP 端点（复用与排序模型一致的鉴权、超时与 `fail_open` 降级机制）；
   - 超时或异常时自动降级回退至内置词典引擎或原始整句 `multi_match`，绝不阻塞搜索主链路。

### 6.4 ES 适配器结构化 `bool` 查询拼装与自动丢词降级

当请求携带 `parsed_query.terms` 且 ES 适配器启用 `structured_query_terms` 时：
1. **剔除无效词**：自动过滤 `entity_type === "stopword"` 以及已转化为过滤/排序的 `modifier` 词，不让它们污染 BM25 打分；
2. **核心词与品牌词进 `bool.must`**：
   - 对每个 `required: true` 的词项，结合 Connector Field Schema 查出对应 `target_fields`（若未指定则回退到所有 `searchable: true` 字段），生成带词级 `boost` 的子句：
     - 若该词经 Step 3 挂载了同义词（`term.synonyms`），生成 `(match(词) OR match(同义词))` 的 `dis_max` / `should(min=1)` 子句并整体挂入 `must`；
     - 品牌/类目定向匹配同时结合 `brand`（精确或高权重）与 `title` 字段。
3. **弱属性词进 `bool.should`**：
   - 对 `required: false` 的属性词生成带中等 `boost` 的 `multi_match` / `match` 放入 `bool.should`（不影响召回门槛，命中即加分）；
4. **自动丢词降级（Drop-Term Fallback）**：
   - 若首次结构化查询召回结果数为 `0`（或低于配置的 `min_recall_fallback`，如 `< 3`）且 `must` 子句数 `> 1`：
   - 按 `weight` 从低到高自动将权重最低的 `must` 词降级移入 `should`（最多降级 1 次，严格受管线总超时预算约束），重新执行一次召回并在 `meta.warnings` 中记录 `QU_DROP_TERM_FALLBACK`，大幅减少长尾多词查询的零结果率；
5. **平滑回退**：未启用 QU 阶段或所有词均被过滤时，自动回退至现有整句 `multi_match`。

### 6.5 诊断与可观测性（Query 诊断工作台 & Sandbox）

- 在 Query 诊断工作台（`OverviewWorkbenchPage.vue`）和规则沙箱的返回 `trace` 中新增 `query_understanding` 与 `es_dsl_preview` 字段，清晰串联展示 `Rewrite → QU 拆词与实体权重 → 词级 Synonym 挂载` 三步链路及命中的规则 ID；
- 前端在搜索结果上方增加紧凑的「词项解析芯片条」（彩色区分 `核心词` / `品牌` / `属性(加分)` / `停用词(已剔除)` / `意图排序`，并在对应词项上角标展示挂载的同义词），并提供「查看下推 ES DSL」折叠弹窗，方便搜索运营和研发一眼排查“为什么这条没召回”或“BM25 权重怎么算的”。

---

## 7. 分期实施路线图

| 阶段 | 包含范围 | 预计工作量 | 核心里程碑 |
| --- | --- | --- | --- |
| **Phase 1（Schema 与止血）** | REQ-01（Connector Field Schema + ES 自动探测 + Dry-Run）+ REQ-03.1（`pin` 仅首页生效防重复） | 3~4 人天 | 任意团队的 ES 索引可一键探测接入；消除翻页重复置顶 Bug |
| **Phase 2（ES 规则下推）** | REQ-02（`AdapterCapabilities` 扩展 + `must_not` 黑名单/屏蔽下推 + `function_score` 加权/降权下推 + `apply_stage` 控制） | 3~4 人天 | 消除虚假零结果与召回截断盲区；非 ES 适配器无缝回退 |
| **Phase 3（分层分页）** | REQ-03.2~3.3（`cursor` 协议 + `rank_window_size` Session 缓存切片 + ES `search_after`/PIT 深翻页） | 3~4 人天 | 支撑电商级无限下拉翻页，窗口内零重复低延迟，深翻页不崩 ES |
| **Phase 4（Query 理解与词权重）** | REQ-04（开放 QU Provider + 内置词典/停用词引擎 + ES 结构化 `bool` 拼装 + 丢词降级 + 诊断可视化） | 4~5 人天 | 品牌/品类/属性/停用词差异化召回与 BM25 加权，显著提升长尾相关性 |

---

## 8. 兼容性、性能与安全约束

1. **严格向下兼容**：
   - 旧连接器未配置 `schema` 时，适配器自动从现有 `fields`、`search_fields`、`category_field` 推导默认 Schema，零迁移成本；
   - 旧调用方仅传 `offset` 不传 `cursor` 时保持行为兼容（仅修复 `pin` 翻页重复）；
   - 未启用 QU 或规则未配 `apply_stage` 时保持默认平滑运行。
2. **延迟预算与降级安全**：
   - 内置词典 QU 耗时必须 `< 2ms`；外部 HTTP QU 强制受超时保护（默认 `150ms`），超时 `fail_open` 降级；
   - ES `must_not` 下推商品 ID 默认上限 500 条；`function_score` 强制设置 `max_boost` 上限防止极端权重溢出；
   - ES PIT 会话必须设置短 `keep_alive`（默认 2 分钟）且支持按项目关闭，防止内存/句柄泄露。
3. **测试验收清单**：
   - **Schema 与探测单测**：验证 `.keyword` 自动推导、`nested` 路径包裹、价格分↔元双向缩放（读出 `/100`，范围过滤下推 `*100`）；
   - **ES 下推单测**：验证黑名单 + `block` 正确生成 `bool.must_not`（含 >500 ID 截断告警）；验证 `boost`/`bury` 生成 `function_score` 且 `score_adjust` 不重复加权；验证 `apply_stage: "post_rank"` 不下推 ES；验证 `rest_json` 自动回退内存执行；
   - **分页单测**：验证 `pin` 仅在首页生效；验证精排窗口内翻页命中 Session Cache 且零重复；验证超出窗口后 ES 适配器切换 `search_after`（`from: 0` + tie-breaker `sort`）；
   - **Rewrite → QU → 词级 Synonym 三步联动与结构化 ES 查询单测**：验证输入“平果 黑色 16pro 便宜”依次经过 Step 1 `rewrite`（`平果 16pro` → `苹果 16 pro`）→ Step 2 `QU`（`苹果` 识别为 `brand`/`must`、`16 pro` 为 `model`/`must`、`黑色` 为 `attribute`/`should`、`便宜` 转为 `price asc` 不进文本匹配）→ Step 3 词级 `synonym`（`苹果 ↔ Apple` 挂载至 `苹果` 的 `term.synonyms`），最终生成 `must: [(苹果 OR Apple), (16 pro)]` + `should: [黑色]` 的 ES DSL；同时验证整句短语同义词向下兼容，以及零结果触发一次丢词降级并记录 warning。
