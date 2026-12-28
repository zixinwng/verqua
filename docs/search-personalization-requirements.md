# 搜索个性化整体解决方案需求明细（开放接入 + 内置轻量个性化 + 全链路评估闭环）

> **状态**：待实施（Draft / Ready for OpenSpec）  
> **日期**：2026-12-27  
> **适用范围**：`packages/shared`、`packages/runtime`、`packages/telemetry`、`packages/eval`、`packages/cases`、`packages/rules`、`packages/experiments`、`packages/mcp`、`apps/api`、`apps/gateway`、`apps/web`  
> **配套文档**：
> - `docs/archive/open-ranking-model-and-auto-ltr-requirements.md`（开放式排序模型接入与 Auto-LTR，已定义 Verqua Scoring Protocol v1）
> - `docs/archive/experiment-metrics-management-requirements.md`（实验指标与护栏管理）
> - `docs/autopilot-ux-and-closed-loop-requirements.md`（AI 自动修复体验与闭环方案）
> **执行方式**：本文档用于后续通过 OpenSpec 流程（`propose → apply → archive`）分阶段实施；不直接修改业务代码，所有模块边界与协议均基于当前代码库实测核对。

---

## 执行前置约束（实施 Agent 必读）

1. **双轨开放原则（核心定位）**：Verqua 定位为**轻量搜索质量控制面**，不自建重型实时数仓或 Flink 特征平台，同时必须**两条腿走路**：
   - **面向有算法团队的客户**：全面开放用户画像接入、外部个性化排序/重排服务对接、以及「沙箱多画像对比 → 离线双维评估 → 线上分群 A/B 实验 → 含用户特征的样本导出」全链路闭环；
   - **面向中小团队 / 无算法研发客户**：基于 Verqua 现有 `packages/telemetry` 行为流，提供**开箱即用的内置轻量个性化重排能力**（短期行为亲和度 + 相关性底线护栏），零额外基础设施即可上线个性化搜索。
2. **相关性底线与线上稳定性铁律（Fail-Open）**：
   - 个性化永远不能破坏基础搜索相关性：任何个性化加权或重排均受「相关性底线（Relevance Floor）」约束；
   - 任何画像拉取（`UserProfileProvider`）或外部个性化模型超时/异常，必须按 `timeout_ms` 触发 `fail_open` 无感降级至通用排序，严禁阻塞线上搜索请求。
3. **隐私与脱敏原则**：控制面、离线评估、Badcase 快照与导出样本中仅保留 `user_id_hash` 与脱敏标签/统计偏好，严禁持久化原始手机号、邮箱、明文姓名等 PII 信息。
4. **双数据库同步铁律（5 处强一致）**：凡新增表或字段，必须同步更新所属包的 SQLite / PostgreSQL Schema、迁移 SQL、`_journal.json` 及 `migrations.ts`，并通过 `pnpm build:pg` 验证。
5. **文案与前端规范**：严禁出现「驾驶舱」「工作台」「中心」（`Cockpit` / `Workbench` / `Center`）；表单使用居中 `ElDialog`，严禁新增 `ElDrawer`，严禁嵌套 `.sl-card`，中英文 i18n 完整镜像。

---

## 0. 现状缺口与双轨整体架构

### 0.1 当前代码基线缺口

1. **Serving 与管线无结构化个性化上下文**：`Verqua Scoring Protocol v1` 仅预留了基础 `user_context`（`user_id_hash`、`session_id`、`device`、`locale`、`extra`），缺少标准化的长期画像（`profile`）、短期行为序列（`realtime_events`）、人群分群（`cohort`）及可插拔的画像拉取提供方。
2. **离线评估无法衡量个性化**：`packages/eval` 目前仅支持 `(Query, TopK)` 通用相关性标注与 LLM 打分，缺少「用户画像（Persona）」维度与「相关性 vs. 个性化契合度」双维评估。
3. **Badcase 现场无法复现个性化翻车**：`packages/cases` 的 Badcase 与诊断沙箱仅保存 `query` 和 `snapshot_items`，缺少触发时的脱敏 `user_context_snapshot` 与个性化加分明细（`personalization_delta`）。
4. **线上实验缺少个性化分群切片与专属护栏**：`packages/experiments` 已支持用户级分桶，但报告与护栏尚未内置「新客冷启 vs. 活跃老客」「画像命中 vs. 缺失」「泛词 vs. 精准词」切片。

### 0.2 总体分层架构

```
                  ┌────────────────────────────────────────────────────────┐
                  │             Verqua 控制面 (apps/api + web)             │
                  │  · 个性化策略与护栏配置（相关性底线 / 融合权重 / 开关）  │
                  │  · Persona 模板库 & Query × Persona 双维离线评估        │
                  │  · 多画像沙箱对照 & 含用户上下文快照的 Badcase 治理      │
                  │  · 分群 A/B 实验报告（新老客 / 画像命中 / 词类切片）     │
                  │  · 含脱敏用户特征的开放训练样本导出（JSONL / Parquet）   │
                  └───────────┬───────────────────────────────┬────────────┘
                              │ 下发策略/端点/护栏配置          │ 行为事件流 (tel_events)
                              ▼                               ▼
    ┌──────────────────────────────────────────────────────────────────────────────┐
    │                     在线搜索网关 (apps/gateway + @verqua/runtime)             │
    │                                                                              │
    │  POST /v1/search (带 identity / 可选透传 profile & realtime_events)           │
    │        │                                                                     │
    │        ├──► [画像补全层] 1) 调用方直传  2) 外部 UserProfileProvider (HTTP/Redis)│
    │        │                 3) 内置 Telemetry 轻量短期画像（中小团队开箱即用）     │
    │        ▼                                                                     │
    │  Stage Pipeline:                                                             │
    │    recall → qu/rule_hook → rank(通用精排) → [personalize_rerank] → finalize   │
    │                                              ├── 轨道 A：外部个性化模型服务    │
    │                                              ├── 轨道 B：内置轻量亲和度重排器  │
    │                                              └── 护栏：相关性底线 + fail_open  │
    │        │                                                                     │
    │        └──► 返回结果 + meta.stage_traces (base_score / personalization_delta) │
    └──────────────────────────────────────────────────────────────────────────────┘
```

---

## 1. 需求明细（模块化拆解）

### PERS-01：标准化 `UserContext` 契约与 `UserProfileProvider` 接入

**目标**：在不破坏现有 `POST /v1/search` 与 `Verqua Scoring Protocol v1` 的前提下，标准化三层用户上下文结构，并支持「直传 + 外部拉取 + 内置兜底」三种画像来源。

**1. 扩展 `UserContextV1` 协议（`packages/shared` & `packages/runtime`）**：
```json
{
  "user_id_hash": "u_8f3a9c...",
  "session_id": "s_12345",
  "device": "mobile",
  "locale": "zh-CN",
  "cohort": "returning",
  "profile": {
    "source": "external_http | telemetry_builtin | request_inline | none",
    "preferred_categories": [{ "key": "running_shoes", "weight": 0.85 }],
    "preferred_brands": [{ "key": "Nike", "weight": 0.72 }, { "key": "Asics", "weight": 0.64 }],
    "price_band": { "min": 400, "max": 900, "median": 620 },
    "tags": ["marathon", "price_insensitive"],
    "custom_features": {}
  },
  "realtime_events": [
    { "event": "click", "item_id": "sku_204", "category": "running_shoes", "brand": "Asics", "price": 799, "ts": "2026-12-27T15:20:00Z" }
  ]
}
```

**2. `UserProfileProvider` 注册表（支持大客户已有画像服务）**：
- 新增项目级配置表 `personalization_profile_providers`（5 处双库同步）：
  - `id`、`tenant_id`、`project_id`、`name`、`mode`（`'telemetry_builtin' | 'external_http' | 'request_inline'`）
  - `endpoint_url`、`encrypted_auth_header`、`timeout_ms`（默认 `40`ms，严控画像拉取耗时）、`cache_ttl_sec`（默认 `60`s，内存/边缘缓存）、`failure_policy`（固定 `'fail_open'`）
  - `status`（`'active' | 'inactive'`）、`last_health_status`、`last_latency_ms`
- **优先级与降级规则**：
  - 请求已显式传入 `profile` 时优先使用（可通过项目配置选择「合并」或「覆盖」）；
  - 未传入时调用已激活的 `UserProfileProvider`；若外部服务超时或报错，自动降级为 `telemetry_builtin`（如已启用）或 `none`（匿名通用排序），并在 `meta.stage_traces` 标记 `profile_status: "hit" | "miss" | "timeout_fallback"`。

---

### PERS-02：管线融合策略、相关性底线与可解释追踪（`@verqua/runtime`）

**目标**：把个性化安全地嵌入搜索管线，让业务方既能享受转化提升，又能牢牢兜住相关性底线，且每一分加权都可解释。

1. **个性化策略配置（绑定到 Pipeline 版本，走现有审批发布流）**：
   - `personalization_mode`：`'off' | 'builtin_lightweight' | 'external_model' | 'hybrid'`
   - **相关性底线护栏（Relevance Floor）**：
     - `min_base_score_ratio`（默认 `0.55`）：候选商品的基础相关性分若低于 Top 1 基础分的该比例，禁止进入个性化提权池（只允许在低分池内微调，严禁越级闯入 Top K）；
     - `max_rank_boost`（默认 `10`）：单个商品因个性化最多允许上升的位次上限，防止单次误点把低相关商品直接顶到第 1 位；
     - `exact_intent_guard`（默认 `true`）：当 QU 识别为明确型号/精确 SKU/强品牌词时（如 `iPhone 16 Pro 256G`），自动衰减个性化权重系数（如 × `0.25`），仅在泛词/类目词（如 `跑鞋`、`咖啡机`、`耳机`）上释放完整权重。
   - **融合权重配置**：
     - `blend_weight`（$\alpha \in [0, 1]$，默认 `0.3`）：最终分 `final_score = (1 - α) * norm(base_score) + α * norm(personalization_score)`；
     - 支持在「规则干预」中设置明确优先级：`全局黑名单 > 人工强干预置顶/屏蔽 > 相关性底线 > 个性化重排 > 通用基础排序`。
2. **全链路打分可解释（`meta.stage_traces`）**：
   - 在返回结果及沙箱回放中，为每条候选商品记录：
     - `base_rank`、`final_rank`、`rank_delta`
     - `base_score`、`personalization_score`、`personalization_delta`
     - `personalization_reasons`（如 `["brand_affinity:Asics(+0.18)", "price_band_match(+0.09)", "recent_click_category(+0.12)"]`）

---

### PERS-03：内置轻量个性化引擎（基于 `telemetry`，中小团队零门槛开箱即用）

**目标**：让没有算法团队、没有独立画像服务的中小客户，只要接入了 `@verqua/sdk` 或网关遥测，打开一个开关即可在分钟级上线安全可控的个性化搜索。

1. **轻量实时/近实时用户画像聚合（`packages/telemetry`）**：
   - 新增聚合表 `tel_user_profiles`（5 处双库同步，按 `(tenant_id, project_id, user_id_hash)` 索引，支持 TTL 自动清理过期不活跃用户）：
     - 消费现有 `tel_events`（`click`、`conversion`、`search`、`dwell_ms`）增量更新；
     - **时间衰减权重**：行为权重按半衰期衰减（如 7 天半衰期），转化权重 > 长停留点击 > 普通点击；
     - 产出紧凑 JSON：Top-5 偏好类目、Top-5 偏好品牌、个人价格带分布（P25 / Median / P75）、最近 10 次交互商品与类目序列、活跃度分群（`cold_start`：有效交互 < 3 次；`warm`：3–19 次；`active`：≥ 20 次）。
2. **内置轻量重排器（`builtin_lightweight`，纯 TypeScript 运行于 `@verqua/runtime`）**：
   - 零外部依赖、单次重排耗时 < `5`ms，自动兼容 Node 22 与 Cloudflare Workers；
   - **可配置 4 维亲和度打分**（均可在控制台以滑动条/预设调节）：
     - **类目亲和度（`category_weight`）**：匹配用户历史偏好类目与最近 30 分钟会话类目；
     - **品牌亲和度（`brand_weight`）**：匹配用户点击/转化过的品牌；
     - **价格带匹配度（`price_band_weight`）**：商品价格落在用户习惯价格带内加分，严重偏离时平滑衰减；
     - **短期会话意图与去重（`session_intent_weight`）**：对本会话刚点击类目的同类商品温和提权，同时对已购买过的耐用单品可选适度降权。
   - **冷启保护**：当用户处于 `cold_start`（无足够行为）时，自动跳过个性化重排并保持通用排序，确保新客体验零劣化。
3. **内置 3 套业务预设模板（小白一键启用）**：
   - **保守稳健（默认）**：`blend_weight = 0.2`，强相关性底线，精准词强衰减；
   - **均衡增长**：`blend_weight = 0.35`，兼顾类目/品牌偏好与价格带；
   - **强个性化探索**：`blend_weight = 0.5`，适合泛词逛逛型电商/内容场景。

---

### PERS-04：外部个性化模型双向对接闭环（面向算法团队）

**目标**：确保已有算法团队的客户可以把任意深度学习/双塔/DIN/重排微服务无缝接入 Verqua，并复用 Verqua 的完整研发治理闭环。

1. **端点协议升级（复用 `ranking_endpoints`）**：
   - 现有 `Verqua Scoring Protocol v1` 请求体自动透传完整的 `user_context`（含 `cohort`、`profile`、`realtime_events`）；
   - `ranking_endpoints` 新增 `supports_personalization: boolean` 标记与 `profile_fields_json` 透传白名单，避免把无关画像字段发往不支持个性化的通用精排服务。
2. **开放样本导出升级（`packages/cases` & `packages/rules`）**：
   - 排序模型训练数据集导出（Parquet / JSONL）与问题簇样本导出新增可选开关「包含脱敏用户上下文与交叉特征」，导出字段补齐：
     - `user_id_hash`、`cohort`、`user_profile_json`（请求时刻快照）、`recent_clicks_json`、`base_score`、`personalization_delta`；
     - 自动派生基础交叉特征（`brand_match_score`、`category_match_score`、`price_zscore_to_user`），算法团队拿到文件即可直接喂给 DIN / DeepFM / LightGBM。
3. **联合版本管理与沙箱/实验对比**：
   - 同一套 Pipeline 支持「通用精排（`rank`） + 外部个性化重排（`rerank`）」组合编排，并在沙箱与 A/B 实验中直接对比「纯通用模型 vs. 外部个性化模型 vs. 内置轻量个性化」。

---

### PERS-05：个性化离线评估体系（`Query × Persona` 双维评估，`packages/eval`）

**目标**：补齐「个性化上线前怎么量化评估」的关键短板，让产品与算法团队在发线上实验前就能测出收益与风险。

1. **测试画像库（Persona Library）**：
   - 新增项目级表 `eval_personas`（5 处双库同步）：`id`、`tenant_id`、`project_id`、`name`、`description`、`cohort`、`profile_json`、`realtime_events_json`、`source`（`'ai_generated' | 'telemetry_sampled' | 'manual'`）；
   - 支持三种创建方式：
     - **AI 一键生成**：根据项目类目与热搜词自动生成 5–10 个典型人群画像（如「高客单数码发烧友」「价格敏感学生党」「母婴复购老客」）；
     - **真实脱敏抽样**：从 `tel_user_profiles` 中按分群抽样脱敏用户画像；
     - **手动编辑**：自定义偏好品牌、类目、价格带与最近点击序列。
2. **评测轮次支持「个性化评估模式」**：
   - 创建评测轮次时可选择「通用评估（`Query`）」或「个性化评估（`Query × Persona`）」，勾选要覆盖的 Persona 列表（自动配对生成评估样本对）。
3. **双维打分与 LLM Judge 升级**：
   - 人工标注界面与 LLM 预标注 Prompt 均展示当前评估样本对应的 **Persona 卡片**，并将打分拆为两维：
     - **相关性分（`relevance_score`, 0–3）**：衡量商品是否满足 Query 意图（硬底线）；
     - **个性化契合分（`personalization_fit`, 0–2）**：在相关的前提下，是否符合当前 Persona 的偏好与价格带。
4. **个性化专项离线指标与回归门禁**：
   - 评测报告与回归门禁新增 4 个核心指标：
     - `ndcg_personalized@10`（基于相关性 + 个性化联合增益计算）；
     - `relevance_floor_violation_rate`（相关性底线违约率：0 分/低相关商品被个性化推入 Top 5 的比例，支持设为硬性阻断门禁）；
     - `inter_persona_diversity`（不同 Persona 搜同一泛词的 Top 10 差异率，用于识别「伪个性化」）；
     - `cold_start_parity`（匿名/冷启 Persona 下，与通用基线的 NDCG 偏差，确保不伤新客）。

---

### PERS-06：多画像沙箱对比与 Badcase 个性化治理（`packages/cases` & `apps/web`）

1. **诊断沙箱升级（「多画像对照」能力）**：
   - 在规则/管线沙箱（`RulesSandboxPage`）中增加「**模拟用户画像**」选择器（支持选「匿名基准」「测试 Persona 列表」或「输入脱敏 `user_id_hash` 回放」）；
   - 支持双视角对比：
     - **策略对比**：同一 Persona 下，对比「当前线上管线 vs. 候选个性化管线」；
     - **千人千面对比**：同一管线下，并排对比「匿名基准 vs. Persona A vs. Persona B」，每个商品卡片直接展示位次变化（`↑4`）与个性化加分来源标签（如 `品牌偏好 +0.18`）。
2. **Badcase 记录用户现场快照**：
   - `case_items` 扩展可选字段 `user_context_snapshot_json`（脱敏画像与最近交互）与 `personalization_trace_json`；
   - 在 Badcase 详情弹窗中还原触发时的用户画像标签，点击「在沙箱中按此画像复现」可一键带入相同 `UserContext` 复现现场。
3. **新增个性化根因与 Autopilot 分流**：
   - 在 Cases 根因枚举中新增：
     - `personalization_overfit`（过度个性化 / 伤相关性）：Autopilot 自动建议调高相关性底线或下调对应类目/精准词的 `blend_weight`，走轻量策略调整或规则护栏；
     - `cold_start_degradation`（冷启或画像缺失降级异常）：路由至工程/模型排查，附带冷启分群指标证据。

---

### PERS-07：线上实验分群切片与个性化护栏（`packages/experiments`）

1. **实验报告内置个性化核心切片（Segment Slicing）**：
   - 无需手动写复杂 SQL，实验详情页「实验报告」Tab 支持按以下内置维度一键切片查看 CTR / CVR / GMV / 零结果率与显著性检验（Welch t-test / 95% CI）：
     - **用户成熟度**：`cold_start`（新客/冷启）vs. `warm` vs. `active`（活跃老客）；
     - **画像覆盖态**：`profile_hit`（命中画像）vs. `profile_miss`（无画像）vs. `profile_fallback`（超时降级）；
     - **查询意图类型**：`broad`（泛词/类目词）vs. `specific`（精准品牌/型号词）。
2. **个性化专属自动护栏**：
   - 在实验护栏模板中新增：
     - **画像拉取超时/降级率 > 2%**（告警 / 自动降级）；
     - **冷启用户组 CTR 或 CVR 显著下跌 > 3%**（触发保护告警，防个性化上线误伤新客）；
     - **Top 20 商品曝光集中度异常飙升**（防信息茧房导致长尾曝光塌陷）。

---

### PERS-08：前端入口、信息架构与 MCP 联动

1. **前端导航与配置位置（严格遵守紧凑分层规范）**：
   - 在「质量治理」侧边栏「策略与规则 / 模型」区域或「排序模型」页面内，新增 **「个性化配置」** 入口（不堆叠长表单，用 Tab 分组为：**「接入与策略」**、**「测试画像库（Persona）」**、**「内置画像状态」**）：
     - **Tab 1「接入与策略」**：一键切换模式（关闭 / 内置轻量个性化 / 外部个性化模型 / 混合），展示相关性底线与融合权重可视化滑块（附 3 套业务预设），下方配置外部 `UserProfileProvider` 与连通性测试；
     - **Tab 2「测试画像库」**：管理 Persona 卡片，支持「AI 一键生成典型画像」「从真实日志脱敏抽样」「新建画像」；
     - **Tab 3「内置画像状态」**：展示基于 `telemetry` 聚合的活跃画像覆盖率、冷启占比、最近聚合时间与清理策略。
2. **MCP 工具扩展（`packages/mcp`）**：
   - `get_personalization_status`（只读）：查看当前项目个性化模式、画像覆盖率、相关性底线配置与降级率；
   - `list_eval_personas` / `generate_eval_personas`（L1 确认）：查询或让 AI 自动生成用于个性化评估的典型 Persona；
   - `preview_personalized_serp`（只读）：输入 Query + Persona，返回匿名基准与个性化重排后的 Top 10 差异及加分解释。

---

## 2. OpenSpec 分阶段实施路线图

建议拆分为 **3 个独立 OpenSpec Change** 渐进落地，保证每一阶段都能独立上线验证，不阻塞现有迭代：

### Change 1：`personalization-context-and-builtin-reranker`（底座 + 内置轻量个性化开箱即用）
- [ ] `PERS-01`：扩展 `UserContextV1` 协议、`personalization_profile_providers` 注册表（5 处双库同步）与 Gateway 画像补全 + `fail_open` 机制
- [ ] `PERS-02`：在 `@verqua/runtime` 实现相关性底线（Relevance Floor）、精准词衰减、融合权重配置与 `stage_traces` 个性化打分解释
- [ ] `PERS-03`：在 `packages/telemetry` 实现 `tel_user_profiles` 增量滑窗聚合，并在 `@verqua/runtime` 交付纯 TS 内置轻量重排器 + 3 套业务预设
- [ ] `PERS-06`（第一部分）：诊断沙箱支持切换 Persona / 匿名基准对比与加分原因展示
- [ ] `PERS-08`（第一部分）：落地「个性化配置」页面（接入与策略 / 内置画像状态）

### Change 2：`personalization-eval-and-experiment-slicing`（评估与实验闭环）
- [ ] `PERS-05`：新增 `eval_personas` 测试画像库（含 AI 自动生成与真实脱敏抽样）、`Query × Persona` 双维人工/LLM 标注与 4 项个性化离线门禁指标
- [ ] `PERS-07`：实验报告支持新老客 / 画像命中 / 泛词精准词分群切片，新增个性化专属自动护栏
- [ ] `PERS-06`（第二部分）：Badcase 持久化脱敏 `user_context_snapshot`，新增 `personalization_overfit` / `cold_start_degradation` 根因与 Autopilot 分流

### Change 3：`external-personalized-ranking-and-mcp`（深度算法闭环与 AI 助手联动）
- [ ] `PERS-04`：完善 `ranking_endpoints` 个性化透传白名单，升级训练样本导出（Parquet / JSONL 含脱敏用户画像与交叉特征）
- [ ] `PERS-08`（第二部分）：新增 3 个 MCP 工具并接入首页 AI 助手，支持自然语言对比多画像搜索结果与排查个性化翻车案例

---

## 3. 核心验收标准（Acceptance Criteria）

1. **中小团队开箱即用**：在仅接入 Verqua Gateway + Telemetry（无外部画像和算法团队）的项目中，开启「内置轻量个性化（保守稳健预设）」后，同一用户的连续点击行为可在下一次泛词搜索中体现合乎预期的品牌/类目提权，且响应额外耗时 < `10`ms、冷启用户无劣化。
2. **外部算法团队无缝接入**：外部个性化 HTTP 服务通过标准 `UserContextV1` 接入后，可在沙箱内按不同 Persona 查看实时排位变化与 `personalization_delta`；断开外部画像或模型服务时 100% 触发 `fail_open` 降级，搜索主链路零报错。
3. **相关性底线有效兜底**：在相关性底线护栏开启时，构造「高品牌偏好但低相关性」的商品，验证其不会越过阈值闯入 Top 5，且在 `stage_traces` 中可查到被底线拦截的原因。
4. **评估与实验闭环完整**：可完成一次包含 3+ Persona 的 `Query × Persona` 双维评测并产出相关性底线违约率与画像间差异度；线上 A/B 实验报告可按「冷启 vs. 老客」「泛词 vs. 精准词」「画像命中 vs. 缺失」一键切片查看显著性结果。
5. **合规与工程质量**：所有持久化快照与导出样本不含明文 PII；`pnpm build:pg` 及全量前后端测试（含 `i18n.test.ts`、`terminology.test.ts`、`global-ux-standards.test.ts`）全绿。
