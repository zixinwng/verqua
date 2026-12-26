# Verqua Demo 数据体系重构与全链路体验设计方案

> 本文档基于当前仓库代码基线编写（涵盖 `packages/demo-search`、`apps/api/src/seed.ts` 以及 `platform / telemetry / eval / cases / rules / experiments` 全部 6 个业务包与 Web 控制台全量页面）。
> 目标是为 Verqua 重新设计一套**高真实感、多日时序完整、前后端强一致、覆盖全功能闭环**的 Demo 数据体系，供后续实施 Agent 按工作包直接落地。

---

## 一、项目现状分析与现有 Demo 数据核心问题诊断

### 1.1 当前项目成熟度概览

Verqua 已具备完整的「五步搜索质量闭环」与多租户控制面能力：
- **离线评测（`eval`）**：评测轮次、人工标注工作台、双人分歧仲裁、标准题库与资格考试、LLM 校准、词集管理、回归门禁。
- **Badcase 治理（`cases`）**：多窗口问题概览（7/14/30 天气泡图与 5 阶段进度条）、问题列表与导入、问题簇归因与 AI 合并建议。
- **规则与管线（`rules`）**：7 类规则（`synonym / rewrite / fallback / boost / bury / pin / block`）、冲突检测、阶段管线编排、沙箱 Before/After 回放、双人审批发布、组织/项目级全局黑名单、AI 自动修复驾驶舱（Autopilot）。
- **线上实验（`experiments`）**：分层分流、A/B 报告（相对 Lift、双样本 Z 检验 `p-value`、显著性徽标、SRM 检验、分日趋势折线图、`head/torso/tail` 分层指标）、零结果护栏告警、暂停/恢复控制、结论闭环与 AI 解读。
- **遥测与平台治理（`telemetry` + `platform`）**：SDK 埋点接入密钥、HTTP Pull 拉数源与同步记录、分日/分小时查询指标探查、多项目隔离、成员与项目级角色权限、连接器、网关节点监控、生产变更审批队列、Webhook、API Token 与审计日志。

### 1.2 现有 Demo 数据的 6 大核心缺陷

通过核查 `packages/demo-search/src/catalog.ts` 与 `apps/api/src/seed.ts`，当前 Demo 数据存在严重断层，导致新用户进入后无法顺畅体验产品全貌：

| 序号 | 问题维度 | 现状表现（代码实证） | 对用户体验的影响 |
| :--- | :--- | :--- | :--- |
| **1** | **搜索引擎目录与业务数据完全割裂** | `demo-search`（`demo-v1`，214 条商品）植入的是 `iphone16pro`、`防晒冰袖男`、`违禁测试词`；而 `seed.ts` 的评测/Badcase/规则使用的全是虚构 SKU（`sku_anc_001`、`sku_sun_001`、`sku_camp_001`）和不存在的类目（如 `服饰/童装` 而非目录里的 `服饰`）。甚至黑名单写的是 `违禁词测试`，与目录里的 `违禁测试词` 拼写错位。 | 用户在**沙箱回放**或**查询工作台**测试预置规则（`pin`、`boost`、`block`、黑名单）时几乎看不到预期变化，无法直观感受“规则生效前后对比”。 |
| **2** | **单时间点快照，缺乏多日行为与趋势数据** | `seed.ts` 全程使用同一个 `at = now().toISOString()`：`tel_query_metrics_daily` 仅有 **1 天 × 7 词**；`tel_query_metrics_hourly` 与 `tel_events` **为 0 条**；`exp_events` 仅有 **17 条**且全部集中在同一时刻、同一个 query。 | 实验详情页的**分日趋势图**只有 1 个点；`/cases/overview` 切换 7/14/30 天无趋势变化；`/admin/telemetry` 查不到原始事件与小时级指标。 |
| **3** | **实验样本量极低且场景单一** | 仅有 1 个实验，每组仅 **4 次曝光**（低于 `MIN_SAMPLE_PER_ARM = 20`），且未填充 `query_bucket`、`first_click_rank`、`latency_ms`、`rewritten`。 | 变体对比表全部显示「样本不足」，Z 检验与 SRM 无法体现价值；分段指标表全为空/0；缺少已结题、已暂停与显著正向的实验对比。 |
| **4** | **多个核心功能页完全空白** | 以下数据表在 `seed.ts` 中为 0 条：`eval_calibration_runs`、`eval_exam_attempts`、`eval_golden_results`、`eval_resample_tasks`、`tel_ingest_keys`、`tel_metrics_sources`、`tel_metrics_sync_runs`、`tel_events`、`tel_query_metrics_hourly`、`gateway_nodes`、`api_tokens`、`outbound_webhooks`、`webhook_deliveries`、`change_requests`、`audit_logs`、`exp_conclusions`。 | 用户点击 LLM 校准、网关监控、生产变更审批、审计日志、遥测密钥/拉数源、Webhook 等页面时看到大量空状态，误以为功能未完成。 |
| **5** | **规则与 Badcase 覆盖不全** | 预置规则只覆盖了 4 种类型（缺 `rewrite`、`fallback`、`bury`，缺 `group_name`、`conditions` 和定时规则）；主搜问题簇只有 `attributed` 和 `fixing` 两种状态（缺 `open`、`verified`、`closed`）；第二项目 `proj_demo_shop`（商家搜索）几乎是空壳。 | 无法完整展示规则引擎能力、Badcase 5 阶段治理漏斗、以及多项目切换的价值。 |
| **6** | **角色与工程结构瓶颈** | 仅预置 `admin`（owner）和 `reviewer`（editor），缺少 `annotator` 演示「按角色默认落地 `/eval/tasks`」；`apps/api/src/seed.ts` 单文件已膨胀至 65KB，难以维护多日生成逻辑。 | 多角色协作体验不完整，且单文件硬编码不利于后续持续演进。 |

---

## 二、总体设计原则

1. **单一事实源（Single Source of Truth）**：所有评测词、Eval 样本商品、Badcase 快照、规则 `pin/block/boost/bury` 目标、实验点击/转化事件中的 `item_id`、`category`、`brand`、`shop_id`，**100% 源自 `@verqua/demo-search`（升级至 `demo-v2`）的真实商品目录**。
2. **动态相对时间轴（Relative 14-Day Window）**：所有数据以 `now()`（`T-0`）为基准，向前铺开 **14 天完整时间线（`T-13` 至 `T-0`）** 及 **最近 48 小时小时级明细**。无论何时执行 `pnpm dev:fullstack --reset`，控制台呈现的始终是“最近两周鲜活运行中”的线上业务状态。
3. **有业务故事线的数据演进**：不是随机噪声，而是具备清晰因果关系的真实电商搜索故事：
   - **第一阶段（`T-13 ~ T-7`）**：基线期。`v1` 离线基线评测暴露多类相关性与零结果问题；线上遥测记录高零结果率与低点击率；首轮同义词专项实验完成并全量（`concluded / rollout`）。
   - **第二阶段（`T-6 ~ T-3`）**：治理与优化期。Badcase 归簇归因 → Autopilot 生成规则建议 → 沙箱回放与回归门禁验证 → 双人审批发布 `v1` 规则集；`v1` 覆盖的查询在遥测分日曲线上出现**真实的零结果率下降与 CTR 抬升拐点**。
   - **第三阶段（`T-2 ~ T-0`）**：持续迭代与待办期。线上同时运行「正向显著实验」与「触发零结果护栏告警的实验」；新一批日常巡检评测处于 `rating` 待标/待仲裁状态；新版本规则与管线处于 `pending_approval` 待双人审批；生产变更审批队列有待处理项。**用户一登录就有清晰的“下一步可操作闭环”**。
4. **完全确定性与高性能**：引入固定种子的确定性伪随机数生成器（如 Mulberry32），禁止 `Math.random()`，保证每次重建结果、排序、统计 `p-value` 100% 可复现；单次全量 Seed 总行数控制在 ~5,500–7,500 行，SQLite 单事务写入耗时控制在 `< 600ms`。
5. **零破坏平滑演进**：保留现有 `demo-v1` 的核心账号（`admin@verqua.dev` / `reviewer@verqua.dev` / `verqua123`）、核心项目 ID（`proj_demo_main` / `proj_demo_shop`）和原有 3 类植入 Badcase（`iphone16pro`、`防晒冰袖男`、`违禁测试词`），确保既有工作流与测试可平滑升级。

---

## 三、商品目录升级方案（`@verqua/demo-search` → `demo-v2`）

### 3.1 目录规模与类目结构

将 `DEMO_CATALOG_VERSION` 升级为 `"demo-v2"`，商品总量从 214 条扩充至 **约 380–400 条**，保持原有 10 个核心类目并补充**家电、户外、箱包**等高频评测品类（保留扁平类目名或明确主类目字段，确保规则 `boost/bury/block` 的 `categories` 匹配与 `demo-search` 完全一致）：

| 类目 (`category`) | 现存条数 (`v1`) | 目标条数 (`v2`) | 重点补充内容与演示用途 |
| :--- | :---: | :---: | :--- |
| `手机` | 16 | 24 | 保留 Apple/华为/小米/OPPO/vivo/三星等主力机型，补齐 iPhone 16 Pro Max、Mate 70 等热词 |
| `配件` | 58 | 72 | 保留 6 条关键词堆砌的 iPhone 16 Pro 手机壳；补充键帽/清洁刷/支架等用于演示“配件干扰主品” |
| `服饰` | 50 | 64 | 保留 6 条冰袖（严格保证不出现连续短语 `防晒冰袖男`）；**新增儿童防晒衣（8 条）**、冲锋衣三合一（6 条） |
| `美妆` | 44 | 48 | 保留面霜/口红/防晒霜/面膜，补充防晒喷雾等关联词 |
| `数码` | 10 | 42 | **重点扩充**：无线降噪耳机（10 条，含索尼/Apple/华为/Bose/漫步者）、机械键盘（10 条，含罗技/Keychron/雷蛇 + 4 条干扰键帽配件）、蓝牙音箱、微单相机、人体工学外设 |
| `家电` | 0 | 32 | **新增类目**：意式/胶囊咖啡机（10 条，含**德龙 De'Longhi**、**飞利浦**、柏翠、小米）、便携烧水壶、静音加湿器、颈椎按摩仪 |
| `户外` | 0 | 26 | **新增类目**：户外露营灯（8 条，含充电氛围灯/折叠灯 + 4 条帐篷配件干扰项）、露营帐篷、折叠椅、登山杖 |
| `家居` | 12 | 24 | 保留原有家居，补充人体工学椅（6 条）、不粘锅电磁炉通用（4 条） |
| `运动` | 8 | 20 | 补充运动跑鞋男（8 条）、折叠瑜伽垫加厚（4 条） |
| `食品` | 10 | 16 | 保留零食/咖啡豆/粮油，补充手冲咖啡滤纸等（用于与咖啡机区分相关度等级） |
| `母婴` | 6 | 14 | 补充儿童平衡车三岁（4 条）、儿童防晒相关商品 |
| `箱包` | 0 | 10 | 旅行双肩包防盗（6 条）、登机箱（4 条） |
| `违禁测试类目` | 2 | 4 | 保留原 2 条 `违禁测试词` 商品，新增 2 条「高仿/刷单」违规测试商品（供规则 `block` 与项目级黑名单实测） |

> **店铺体系升级（服务 `proj_demo_shop` 商家搜索项目）**：
> 在 `shop_id` 与 `attributes.shop_name` / `attributes.shop_type`（`official_flagship` 官方旗舰店 vs `third_party` 第三方专营店）上做结构化区分，例如 Apple 官方旗舰店、索尼官方旗舰店、德龙官方旗舰店、蕉下官方旗舰店，以及若干第三方店和 1 家违规测试店（`shop_violation_test`），使商家搜索项目能够演示“官方旗舰店加权/置顶”和“违规店铺屏蔽”。

### 3.2 7 类可实时复现的植入 Badcase 设计（全规则类型 1-to-1 覆盖）

每一类植入 Badcase 都在原始 `demo-search` 引擎中自然复现，并在规则集生效后于 `/rules/sandbox` 与 `/overview/workbench` 看到立竿见影的 Before/After 差异：

| 编号 | Badcase 类型 | 测试查询词 | 原始引擎行为（Before） | 对应规则类型与干预效果（After） |
| :---: | :--- | :--- | :--- | :--- |
| **BC-1** | 关键词堆砌 / 配件压主品 | `iphone16pro` | Top 3 全为 `配件` 类手机壳（保留 `v1` 机制），`Apple iPhone 16 Pro` 排在第 7 位 | `synonym`（`iphone16pro ↔ iphone 16 pro`）+ `bury`（`配件` ×0.2）→ 手机本体跃升 Top 1–3 |
| **BC-2** | 连续长尾短语零结果 | `防晒冰袖男` | `total: 0`（保留 `v1` 机制） | `rewrite`（改写为 `冰袖 男士 防晒`）→ 召回 6 条 `服饰` 类男士防晒冰袖 |
| **BC-3** | 口语化同义词缺失 / 召回不全 | `主动降噪耳机` / `降噪豆` | 仅召回 1–2 条甚至 0 条（目录商品多标为 `无线降噪耳机` / `蓝牙降噪`） | `synonym`（`two_way`：`降噪耳机 / 主动降噪耳机 / 无线降噪耳机 / 降噪豆`）→ 完整召回 10+ 条耳机 |
| **BC-4** | 品牌别名缺失零结果 | `Delonghi咖啡机` / `飞利浦全自动咖啡机` | 品牌英文别名或长组合词导致 `total: 0` | `fallback`（`min_results: 3`，`fallback_query: "咖啡机"` 或 `inject_items` 真实德龙/飞利浦 SKU）→ 保底召回热销咖啡机 |
| **BC-5** | 类目排序偏差 / 配件占首屏 | `机械键盘` / `户外露营灯` / `儿童防晒衣` | 低价键帽/清洁刷/帐篷支架因关键词密度压过主品，热销主品排在 4 名开外 | `boost`（目标类目 `数码/户外/服饰` ×1.8）+ `pin`（将真实热销主品 SKU 置顶至第 1–2 位） |
| **BC-6** | 低质仿品/违规店铺混入 | `高仿耳机` / `低价蓝牙耳机` | 召回 2 条 `shop_violation_test` 的低质仿品测试 SKU | `block`（按 `items` 或 `shops` 屏蔽 `shop_violation_test`）→ 结果纯净，违规品彻底移除 |
| **BC-7** | 组织级与项目级全局黑名单 | `违禁测试词` / `测试刷单` | 原始引擎返回 2 条 `违禁测试类目` 商品 | 全局黑名单拦截返回空结果并标记 `policy_blocked: true`；另配置 1 条尝试 `pin` 被黑名单屏蔽 SKU 的示例以触发 `GLOBAL_BLOCKLIST_OVERRIDES_PIN` 冲突告警 |

---

## 四、14 天多维时间线与用户行为数据设计

所有时间戳以 `const anchor = options.now ?? (() => new Date())` 为基准（记为 `T-0`），按 UTC 天（`T-13` 至 `T-0`）与小时（`T-47h` 至 `T-0h`）动态生成。

### 4.1 14 天业务演进总时间轴

| 时间段 | 核心业务里程碑 | 数据落表体现 |
| :--- | :--- | :--- |
| **`T-13 ~ T-11`** | 基线运行期：线上发现多类零结果与排序问题；完成 `v1-基线评测`（NDCG@10 = 0.718）；启动首轮「同义词专项 A/B 实验」（`exp_demo_synonym_v1`）。 | `eval_rounds`、`tel_query_metrics_daily`（高零结果基线）、`case_items`、`audit_logs` |
| **`T-10 ~ T-7`** | 首轮治理闭环：问题归簇并完成归因；`exp_demo_synonym_v1` 连续 6 天跑出显著正向，于 `T-7` 人工确认 `rollout` 结题；发布规则集 `rp-main-search-main-v1`（通过回归门禁 + 双人审批）。 | `exp_conclusions`、`rule_releases (v1 active)`、`rule_approvals`、`eval_gate_runs (pass)`、`case_clusters (verified/closed)` |
| **`T-6 ~ T-3`** | 拐点显现与二期迭代：`v1` 生效后，`iphone16pro`、`防晒冰袖男`、`降噪耳机` 的日均零结果率骤降、CTR 明显抬升；完成 `v2-规则优化评测`（NDCG@10 = 0.842）；提交 `v2` 候选规则并启动主力实验 `exp_demo_search_rank`（运行 10 天/或 `T-9` 起运行）；`T-5` 启动语义重排探索实验 `exp_demo_rerank_guardrail`。 | `tel_query_metrics_daily`（改善拐点）、`eval_rounds (v2)`、`exp_events`（多日累积）、`rule_autopilot_runs` |
| **`T-2 ~ T-0`** | 当前活跃工作态：`exp_demo_search_rank` 已达统计显著正向；`exp_demo_rerank_guardrail` 触发零结果护栏 `critical` 告警；`v3-日常巡检待标` 处于 `rating` 状态（含待标与待仲裁）；`rp-main-search-main-v2` 与 `pl-semantic-rerank-v2` 处于 `pending_approval` 待审批；遥测拉数源激活申请处于 `pending` 生产变更审批队列。 | 首页 KPI、待办 Inbox、实验趋势图、告警队列、审批队列全部有鲜活数据 |

### 4.2 遥测与用户行为数据（`packages/telemetry`）

1. **原始用户行为日志（`tel_events`，跨 14 天，约 1,800–2,400 条）**
   - 覆盖 6 种事件：`search`、`impression`、`click`、`conversion`、`zero_result`、`feedback`。
   - 模拟 200+ 个真实感匿名用户（`u_demo_001` ~ `u_demo_240`）与独立 `session_id`（单次会话内包含「搜索 → 曝光 → 点击（带 `rank` 和真实 `item_id`、`dwell_ms`）→ 部分转化（带商品 `value` 价格）」的完整漏斗链路）。
   - 同时覆盖 `proj_demo_main` 与 `proj_demo_shop`，并关联 `experiment_id`、`variant_key`、`ruleset_version`。
2. **分日查询指标汇总（`tel_query_metrics_daily`，14 天 × 28 个查询词 ≈ 392 行）**
   - **主搜 22 词**：覆盖全部 7 类 Badcase 词、核心高频词（`无线降噪耳机`、`机械键盘`、`咖啡机`、`蓝牙音箱`、`运动跑鞋男`、`人体工学椅`、`冲锋衣三合一`、`iPhone 16 Pro`、`防晒霜`、`口红`）及中长尾词（`儿童平衡车三岁`、`折叠瑜伽垫加厚`、`旅行双肩包防盗`、`不粘锅电磁炉通用`）。
   - **商家搜 6 词**：`苹果官方旗舰店`、`索尼旗舰店`、`德龙官方店`、`蕉下防晒旗舰店`、`官方旗舰店`、`运动鞋专营店`。
   - **真实曲线特征**：
     - 含周末流量系数（周六/日 PV +18% ~ +25%）与确定性日常小幅波动（±8%）；
     - 已修复词（如 `iphone16pro`、`防晒冰袖男`、`降噪耳机`）在 `T-6` 规则上线后：零结果率从 18%~95% 降至 `< 2%`，CTR 从 4%~8% 抬升至 18%~24%；
     - 未修复/治理中词（如 `德龙咖啡机`、`户外露营灯`、`儿童防晒衣`）仍维持偏高零结果率或偏低 CTR，使得 `/cases/overview` 中的实时 PV（`pv_source: "live"`）与严重度排序高度可信。
3. **分小时查询指标（`tel_query_metrics_hourly`，最近 48 小时 × 10 核心词 = 480 行）**
   - 模拟真实电商日内曲线（凌晨 02:00–06:00 低谷，午间 12:00–14:00 小高峰，晚间 20:00–22:00 主高峰），让 `/admin/telemetry` 的「指标探查」切换 `hour` 粒度时呈现清晰数据。
4. **遥测接入密钥与拉数源（`tel_ingest_keys`、`tel_metrics_sources`、`tel_metrics_sync_runs`）**
   - `tel_ingest_keys`：主搜 2 条（`web-search-sdk` 有效、`old-mobile-sdk` 已吊销），商家搜 1 条（`shop-web-sdk` 有效）。
   - `tel_metrics_sources`：主搜 2 条——`数仓离线查询指标（日级）`（`status: active`，带 `watermark` 与 `last_sync_at`）和 `实时点击流拉数源（待启用）`（`status: draft`，关联审批队列）。
   - `tel_metrics_sync_runs`：为已启用拉数源预置最近 5 天的同步记录（4 条 `success` 带 `rows_upserted`，1 条 `T-3` 的 `failed` 带超时报错信息，展示异常可观测性）。

---

## 五、五大业务模块与平台治理全量数据蓝图

### 5.1 平台底座、多角色与治理（`packages/platform`）

| 表名 | 预置数据设计 | 对应控制台页面与体验亮点 |
| :--- | :--- | :--- |
| `users` & `memberships` & `project_memberships` | 预置 **4 个账号**（统一密码 `verqua123`）：<br>1. `admin@verqua.dev`（租户 `owner`，主搜/商家搜隐式 `project_admin`）<br>2. `reviewer@verqua.dev`（租户 `editor`，主搜 `editor`、商家搜 `viewer`，用于双人审批与未考资格门禁）<br>3. `annotator@verqua.dev`（租户 `viewer`，主搜显式 `annotator` 角色，**登录自动落地 `/eval/tasks`**）<br>4. `ops@verqua.dev`（租户 `admin`，用于模拟多管理员审批与审计记录） | `/admin/members`、顶栏「账号设置」、按角色默认落地页、双人审批 |
| `projects` & `connectors` | 保留 `proj_demo_main`（主搜）与 `proj_demo_shop`（商家搜索），双项目均配置完整的业务数据与 `demo-main-search` / `demo-staging-search` 连接器。 | 顶栏项目切换器、`/admin/projects`、`/admin/connectors` |
| `gateway_nodes` | 预置 **2 个在线网关节点**（`gw-prod-cn-east-1`、`gw-prod-cn-east-2`，最近心跳 `T-0` 前 2 分钟，累计请求 184,200 / 169,540，Fail-Open 次数 3 / 1，展示当前生效规则版本与黑名单版本）+ 1 个离线测试节点（`gw-staging-01`，心跳停在 `T-2`）。 | `/admin/gateways` 完整展示健康/离线状态与版本同步 |
| `api_tokens` | 预置 2 条：`gateway-prod-runtime`（有效，含 `delivery:read / experiments:read / experiments:write / cases:ingest`）、`ci-gate-legacy`（已吊销）。 | `/admin/tokens` |
| `outbound_webhooks` & `webhook_deliveries` | 预置 1 个告警 Webhook（`搜索质量告警群（示例）`，`enabled: false`，订阅 `experiment.guardrail_breached` / `eval.gate_failed`）及最近 7 天 3 条投递记录（2 成功 + 1 失败）。 | `/admin/webhooks` |
| `change_requests` | 预置 **3 条生产变更审批**：<br>1. `pending`（高风险）：激活遥测拉数源 `实时点击流拉数源`，由 `ops@verqua.dev` 发起，**供管理员在 `/admin/approvals` 体验批准与执行**<br>2. `applied`（中风险）：`T-7` 同步主搜数仓指标源<br>3. `rejected`（高风险）：`T-4` 停用主搜默认黑名单（已由 `admin` 驳回并附理由） | `/admin/approvals`、首页待办审批数字 |
| `audit_logs` | 预置跨 14 天的 **18 条关键操作审计日志**（涵盖成员变更、连接器配置、规则发布审批、实验启停、生产变更审批等），由不同 `actor_id` 触发。 | `/admin/audit` |

> **LLM 提供方说明**：保持默认**不预置假密钥的 LLM Provider**，以继续触发「未配置 LLM 时启发式兜底引导条」的体验设计（同时避免点击「测试连接」必然报错）。可在文档中注明用户如需体验真实 LLM，直接在 `/admin/llm` 填入 API Key 即可。

### 5.2 离线评测模块（`packages/eval`）

- **评测词库与词集（`eval_queries` / `query_sets` / `query_set_items`）**：
  - `proj_demo_main`：24 个查询词（覆盖 `head` 8 个、`mid` 6 个、`brand` 4 个、`category` 3 个、`tail` 3 个），全部可在 `demo-v2` 检索出真实商品。
  - `proj_demo_shop`：6 个商家/品牌直达词。
  - 3 个词集：`主搜核心回归词集`（12 词，eval）、`零结果与同义词专项词集`（6 词，专项回归）、`商家搜索品牌直达词集`（6 词，`proj_demo_shop`）。
- **4 个时间梯度评测轮次（`eval_rounds` + `eval_items` + `eval_judgments`）**：
  1. `evr_demo_baseline`（`v1-基线评测`，`T-12`，`done`，`llm`）：10 词 × 4 条真实 `demo-v2` 商品 = 40 条打分样本；故意还原 `iphone16pro` 前 3 名全是手机壳（打 0–1 分）、`机械键盘` 混入清洁刷（0 分）等真实低分场景，汇总 NDCG@10 = `0.718`。
  2. `evr_demo_candidate`（`v2-规则优化评测`，`T-6`，`done`，`llm`）：同 10 词 × 4 条商品 = 40 条样本，规则优化后主品跃升头部，汇总 NDCG@10 = `0.842`（`+0.124`）。
  3. `evr_demo_active`（`v3-日常巡检待标`，`T-2`，`rating`，`human`）：4 词 × 4 条真实商品 = 16 条样本；其中 **8 条待标**（登录 `admin` 或 `annotator` 即可直接在 `/eval/tasks` 体验打分）、**5 条已完成标注**、**3 条存在 2 分以上人工分歧**（如 `admin` 打 3 分 vs `annotator` 打 1 分，直接在 `/eval/arbitration` 体验仲裁！）。
  4. `evr_demo_shop_base`（`v1-商家搜索基线`，`T-4`，`done`，`llm`，`proj_demo_shop`）：4 词 × 3 条真实商品 = 12 条样本。
- **金标库与标准题库（`eval_gold_labels`）**：
  - 40 条由 `v2` 共识生成的普通金标（`is_standard = false`）；
  - **10 条标准题库（`is_standard = true`）**，覆盖 0/1/2/3 四个相关度等级，附详细判分依据 `rationale` 与真实 `demo-v2` 商品信息（满足 `exam_size = 5` 的多批次抽题与暗桩质检）。
- **资格认证、考试记录、抽检与校准**：
  - `eval_rater_qualifications`：`admin@verqua.dev`（`qualified`，5/5）、`annotator@verqua.dev`（`qualified`，4/5）、`reviewer@verqua.dev`（不预置，保留考试门禁体验）。
  - `eval_exam_attempts` & `eval_golden_results`：为 `admin` 与 `annotator` 补充历史通过记录及最近 7 天的暗桩质检结果（如 10 题对 9 题，准确率 90%）。
  - `eval_resample_tasks`：预置 2 条 `pending` 抽检复审任务和 2 条 `submitted` 历史抽检记录。
  - `eval_calibration_runs`：预置 2 条 LLM 校准记录（`T-11` 初版 Prompt `kappa: 0.63, ece: 0.11`；`T-5` 优化版 Prompt `kappa: 0.82, ece: 0.045`，`sample_count: 10`）。
- **回归门禁（`eval_gate_runs`）**：预置 **3 条记录**：
  1. `gate_demo_v1_pass`（`T-7`，`pass`，对应 `rp-main-search-main-v1`，NDCG `0.718 → 0.842`）；
  2. `gate_demo_v2_fail`（`T-3`，`fail`，演示激进改写导致 `regressed_queries` 包含 2 个退化查询被门禁成功拦截！）；
  3. `gate_demo_v2_retry_pass`（`T-1`，`pass`，修复后重跑通过，关联 `rp-main-search-main-v2`）。

### 5.3 Badcase 治理模块（`packages/cases`）

让 `/cases/overview` 的 **5 阶段状态漏斗（`open / attributed / fixing / verified / closed`）**、气泡图和信号分桶全部饱满且具有业务逻辑：

| 问题簇 ID | 所属项目 | 标题 | 状态 | 信号分桶 | 严重度 | 关联查询（真实 `demo-v2` 词） | 关联规则/实验 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `clu_demo_phone_case` | 主搜 | iPhone 搜机被手机壳霸屏 | `verified` | `low_relevance` | `critical` | `iphone16pro`、`苹果16pro` | `v1` / `exp_demo_synonym_v1` |
| `clu_demo_zero_sleeve` | 主搜 | 冰袖组合词零结果 | `closed` | `zero_result` | `high` | `防晒冰袖男`、`男士冰袖防晒` | `v1` / `exp_demo_synonym_v1` |
| `clu_demo_synonym` | 主搜 | 降噪耳机同义词缺失 | `fixing` | `zero_result` | `high` | `降噪耳机`、`主动降噪耳机`、`降噪豆` | `v2` / `exp_demo_search_rank` |
| `clu_demo_ranking` | 主搜 | 头部热词配件排序偏差 | `fixing` | `low_relevance` | `high` | `机械键盘`、`户外露营灯`、`儿童防晒衣` | `v2` / `exp_demo_search_rank` |
| `clu_demo_recall` | 主搜 | 咖啡机品牌别名召回不全 | `attributed` | `zero_result` | `medium` | `Delonghi咖啡机`、`飞利浦全自动咖啡机` | 待生成规则（`v2/v3`） |
| `clu_demo_fake_block` | 主搜 | 低质仿品与测试店污染 | `open` | `policy_risk` | `high` | `高仿耳机`、`低价蓝牙耳机` | 待归因（首页 Inbox 可点入） |
| `clu_demo_tail_ctr` | 主搜 | 户外/家居长尾词低点击 | `open` | `low_ctr` | `medium` | `折叠瑜伽垫加厚`、`旅行双肩包防盗` | 待归因 |
| `clu_demo_shop_001` | 商家搜 | 官方旗舰店权重偏低 | `attributed` | `low_relevance` | `high` | `苹果官方旗舰店`、`索尼旗舰店` | `rs_demo_shop` |
| `clu_demo_shop_002` | 商家搜 | 违规第三方店铺混入 | `open` | `policy_risk` | `medium` | `低价数码专营店` | 待治理 |

- **`case_items`**：共 22 条（主搜 18 条 + 商家搜 4 条），每条的 `snapshot_items_json` 均记录当时真实的 `demo-v2` SKU 快照与排名，覆盖 `queryjudge`、`online_signal`、`feedback`、`gateway_zero_result` 等多种来源。
- **`case_attributions`**：为 `attributed` / `fixing` / `verified` / `closed` 问题簇提供完整归因记录（含 `accepted` 与 `proposed` 两种状态）。
- **`case_history_events`**：为每个问题簇生成跨多天的真实状态流转记录（创建 → 归簇 → AI 归因 → 采纳 → 关联规则 → 关联实验 → 验证关闭），并保留 1 条 `pending` 状态的 `ai_merge_suggestion` 供用户操作。

### 5.4 规则引擎、管线与 Autopilot（`packages/rules`）

1. **规则集与规则明细（覆盖全部 7 种规则类型）**
   - `rs_demo_main`（主搜核心规则集），包含 **10 条精细设计的规则**（按 `group_name` 分组为「同义词与改写」「排序调优」「兜底与安全」）：
     - `synonym` × 2：`iphone16pro ↔ iphone 16 pro`；`降噪耳机 ↔ 主动降噪耳机 ↔ 无线降噪耳机 ↔ 降噪豆`
     - `rewrite` × 1：`防晒冰袖男` → `冰袖 男士 防晒`
     - `fallback` × 1：`Delonghi咖啡机`（`min_results: 3`，`fallback_query: "咖啡机"`）
     - `bury` × 1：`iphone16pro` 降权 `配件` 类目（`multiply: 0.2`）
     - `boost` × 2：`儿童防晒衣` 加权 `服饰` 类目（`multiply: 1.8`）；`机械键盘` 加权 `数码` 类目（`multiply: 1.6`，带 `conditions: { device: ["mobile", "desktop"] }`）
     - `pin` × 2：`户外露营灯` 置顶真实热销露营灯 SKU 到第 1 位；`无线降噪耳机` 置顶真实旗舰降噪耳机 SKU 到第 1 位（带 `starts_at` / `expires_at` 大促定时生效窗口）
     - `block` × 1：`高仿` 屏蔽 `shop_violation_test` 店铺及对应仿品 SKU
   - `rs_demo_shop`（商家搜索规则集）：包含 3 条规则（`boost` 官方旗舰店 `attr_match: { shop_type: "official_flagship" }`、`pin` 苹果官方旗舰店热销品、`block` 违规店铺）。
2. **规则发布版本与双人审批（`rule_releases` + `rule_approvals`）**
   - `rp-main-search-main-v1`（`T-7`，`active`，由 `admin` 提交、`reviewer` 批准，包含 BC-1/BC-2 核心修复，关联 `gate_demo_v1_pass`）。
   - `rp-main-search-main-v2`（`T-1`，`pending_approval`，由 `reviewer` 提交，包含全部 10 条规则，关联 `gate_demo_v2_retry_pass` 与 `exp_demo_search_rank`）——**管理员 `admin` 登录后可直接在 `/rules/releases` 一键体验双人审批发布！**
   - `rp-main-search-main-v3`（`T-0`，`draft`，草稿版本供继续编辑）。
   - `rp-shop-search-default-v1`（`T-3`，`active`，商家搜索生效版本）。
3. **阶段管线（`rule_pipeline_profiles` + `rule_pipeline_versions`）**
   - `semantic-rerank`（语义重排管线）：`v1`（`active`）、`v2`（`pending_approval`，由 `reviewer` 提交）、`v3`（`draft`），绑定 `rs_demo_main`。
   - `fast-lexical`（极速词法管线）：`v1`（`active`，无重排阶段、低延迟兜底管线），绑定 `rs_demo_main`，让 `/rules/pipeline` 拓扑图能对比多管线与流量分配。
4. **全局黑名单（`rule_blocklist_entries`）**
   - 组织级（`project_id: NULL`）：`blocked_query` = `违禁测试词`（**修正与 `demo-v2` 100% 一致**）。
   - 主搜项目级：`blocked_query` = `测试刷单`；`blocked_item` = `sku_violation_001`（真实违禁测试商品 ID）。
   - 商家搜项目级：`blocked_shop` = `shop_violation_test`。
5. **AI 自动修复驾驶舱（`rule_autopilot_runs`）**
   - 2 条 `kind = 'suggestion'`（`ready` 状态）：分别针对 `clu_demo_recall`（建议为 `Delonghi咖啡机` 添加 `synonym`/`fallback`）与 `clu_demo_fake_block`（建议为 `高仿耳机` 添加 `block` 规则），供用户一键采纳。
   - 3 条 `kind = 'run'`：`run_demo_done`（`T-7`，`succeeded`，已完整跑完 6 步闭环）、`run_demo_waiting`（`T-1`，`waiting_gate`，展示进行中流水线）、`run_demo_failed`（`T-3`，`failed`，在 `gate` 步骤因回归退化中止，展示失败可追溯性）。

### 5.5 线上实验模块（`packages/experiments`）

设计 **4 个实验（覆盖 4 种状态）** + **足量多日分流事件**，彻底激活实验报告的全部统计图表与交互：

| 实验 ID | 名称 | 状态 | 时间窗口 | 流量分配与分层 | 核心数据指标设计（确定性生成） | 体验亮点 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `exp_demo_search_rank` | 主搜规则 v2 综合优化实验 | `running` | `T-9 ~ T-0`（10 天） | `main_search_layer` 0–10000，50% `control` (`v1`) / 50% `v2` (`v2`) | 每组每日 ~100 曝光，10 天总计 **~1,000 曝光/组**。<br>• `control`：CTR `14.8%`、CVR `2.9%`、零结果率 `3.1%`、MRR `0.58`、P95 `46ms`<br>• `v2`：CTR `19.6%`（**+32.4%, p < 0.005 显著正向**）、CVR `4.4%`（**+51.7%, p < 0.05 显著正向**）、零结果率 `0.9%`、MRR `0.74`、P95 `49ms`<br>• 均分覆盖 `head`(45%) / `torso`(35%) / `tail`(20%)，SRM `p > 0.3`（健康） | 10 天平滑双线趋势图、Z 检验显著正向徽标、完整 Segment 分段表、可直接体验「暂停实验」或「提交全量结论」 |
| `exp_demo_rerank_guardrail` | 激进改写与语义重排探索实验 | `running` | `T-4 ~ T-0`（5 天） | `rerank_explore_layer` 0–5000，50% `control` / 50% `rerank_v2` | 每组每日 ~60 曝光，5 天总计 **~300 曝光/组**；零结果护栏阈值 `0.08`（8%）。<br>• `rerank_v2` 长尾零结果率飙升至 **14.7%**，触发 1 条 `critical` 级 `zero_result_guardrail` 告警（`status: open`，建议 `rollback`） | 激活 `/experiments/guardrails` 与首页告警队列、AI 解读自动推荐回滚、支持一键「送入离线评测」 |
| `exp_demo_synonym_v1` | 同义词与手机壳降权一期实验 | `concluded` | `T-13 ~ T-7`（7 天） | `main_search_layer`（历史已释放） | 7 天每组 ~600 曝光，实验组 CTR +28% 显著正向；附 `exp_conclusions` 人类确认记录（`decision: rollout`，关联 `clu_demo_phone_case`、`clu_demo_zero_sleeve`） | 展示完整已结题实验档案与历史结论 |
| `exp_demo_mobile_boost` | 移动端大促置顶策略实验 | `paused` | `T-6 ~ T-3`（4 天，已暂停） | `promo_layer` 0–3000 | 4 天每组 ~160 曝光，数据尚不显著（`not_significant`） | 展示暂停态实验，体验「恢复实验」按钮 |

> 另为 `proj_demo_shop` 预置 1 个 `draft` 状态的实验 `exp_demo_shop_flagship`（官方旗舰店加权实验），供用户切换项目后体验「启动实验」。

---

## 六、代码架构拆分与工程实现规范

当前 `apps/api/src/seed.ts` 单文件已达 65KB，重构后**必须按领域模块化拆分**，保持对外导出兼容：

```text
apps/api/src/
├── seed.ts                  # 薄入口：重新导出常量、类型与 seedDemoData / seedDemo / seedDemoTenant
└── seed/
    ├── constants.ts         # 账号、项目、规则集、实验、问题簇等稳定 ID 与统一目录引用
    ├── prng.ts              # 固定种子确定性 PRNG（Mulberry32）与日期偏移工具（daysAgo / hoursAgo）
    ├── platform.ts          # 租户、4 角色用户、项目、连接器、网关节点、Token、Webhook、变更审批、审计日志
    ├── telemetry.ts         # 14 天 tel_query_metrics_daily、48h hourly、tel_events、ingest_keys、拉数源与同步记录
    ├── eval.ts              # 词库/词集、4 轮评测（关联 demo-v2 SKU）、金标/标准题库、校准、考试/质检、3 条门禁
    ├── cases.ts             # 9 个问题簇（覆盖 5 状态）、22 条 Badcase、归因记录、跨多天历史与合并建议
    ├── rules.ts             # 10+3 条全类型规则、发布版本与双人审批、双管线、全局黑名单、Autopilot 建议与运行
    └── experiments.ts       # 分层、4+1 个实验、多日 exp_events 生成器（带 bucket/MRR/latency/rewrite）、告警与结论
```

### 关键工程约束（供实施 Agent 严格遵循）

1. **跨包强类型引用**：在 `apps/api` 中直接从 `@verqua/demo-search` 导入 `getDemoCatalog()` 建立按 `item_id` 或关键词索引的辅助函数，**禁止在 `seed/` 中手写不存在的 `sku_*` 字符串**；可在单测中增加断言校验所有 seeded `eval_items`、`case_items`、`rule_items (pin/block)`、`exp_events`、`tel_events` 中的 `item_id` 均存在于 `getDemoCatalog()`！
2. **严格幂等性**：保持每个子模块的 marker 行检查，二次调用 `seedDemoData` 必须返回 `{ seeded: false }` 且所有表行数 100% 不变。
3. **兼容 SQLite 与 PostgreSQL**：
   - 布尔值参数在 SQLite 与 PostgreSQL 间保持与现有 `seed.ts` 一致的写法（Drizzle / `PlatformDatabase` 兼容）；
   - 大批量插入（如 `exp_events`、`tel_events`、`tel_query_metrics_daily`、`tel_query_metrics_hourly`）在单一 `db.transaction` 内执行，注意避免单条 SQL 超出 SQLite 参数上限（999/32766），建议分批（如每批 100 行）或逐行在事务内写入。
4. **向后兼容导出**：`apps/api/src/seed.ts` 继续导出 `DEMO_TENANT_SLUG`、`DEMO_ADMIN_EMAIL`、`DEMO_REVIEWER_EMAIL`、`DEMO_PASSWORD`、`DEMO_ENABLED_MODULES`、`seedDemoData`、`seedDemo`、`seedDemoTenant`，并新增导出 `DEMO_ANNOTATOR_EMAIL = "annotator@verqua.dev"`、`DEMO_OPS_EMAIL = "ops@verqua.dev"`。

---

## 七、分阶段实施工作包（供后续 Agent 执行）

建议按以下 4 个清晰的工作包顺序（或 WP1 完成后 WP2–WP3 并行）实施：

### 工作包 1（WP1）：升级 `@verqua/demo-search` 至 `demo-v2`
- **范围**：`packages/demo-search/src/catalog.ts`、`packages/demo-search/README.md`、`packages/demo-search/test/*.test.ts`
- **核心任务**：
  1. 将目录版本升级为 `demo-v2`，扩充至 ~380–400 条商品，覆盖 13 个类目及官方旗舰店/第三方店/违规店属性。
  2. 保留原有 `iphone16pro`、`防晒冰袖男`、`违禁测试词` 3 类植入 Badcase 行为，并新增 BC-3 ~ BC-6 4 类可复现 Badcase。
  3. 导出常用演示 SKU 常量或查询辅助方法，方便 `apps/api` 强引用。
  4. 补充 `packages/demo-search/test/badcases.test.ts` 覆盖全部 7 类 Badcase 的原始检索行为断言。

### 工作包 2（WP2）：重构 Seed 基础设施与 14 天遥测/平台数据
- **范围**：`apps/api/src/seed.ts` → `apps/api/src/seed/{constants,prng,platform,telemetry}.ts`
- **核心任务**：
  1. 实现确定性 PRNG（Mulberry32）与相对时间工具函数（`daysAgo(anchor, n)`、`hoursAgo(anchor, h)`、`utcDayBucket(date)`）。
  2. 实现 `platform.ts`：4 个账号与项目级权限、双项目与连接器、网关节点、API Token、Webhook 及投递记录、3 条 `change_requests`、18 条跨 14 天 `audit_logs`。
  3. 实现 `telemetry.ts`：14 天分日查询指标（含规则上线前后改善拐点）、48 小时分小时指标、1,800+ 条原始用户行为漏斗事件、Ingest Keys、HTTP Pull 拉数源及同步运行记录。

### 工作包 3（WP3）：五大业务模块全链路数据贯通
- **范围**：`apps/api/src/seed/{eval,cases,rules,experiments}.ts`
- **核心任务**：
  1. `eval.ts`：24+6 词库、3 词集、4 轮评测（全部使用真实 `demo-v2` SKU）、40 普通金标 + 10 标准题库、2 条 LLM 校准、资格考试/暗桩质检/抽检任务、3 条门禁（含 1 条 `fail` 回归拦截）。
  2. `cases.ts`：9 个问题簇（覆盖全部 5 种生命周期状态）、22 条 Badcase（真实快照）、归因与跨多天流转历史、AI 合并建议。
  3. `rules.ts`：覆盖全部 7 种规则类型的 10+3 条规则、3 个发布版本（含 `pending_approval` 待双人审批）、双管线、修正拼写对齐的全局黑名单、Autopilot 建议与多状态运行记录。
  4. `experiments.ts`：4+1 个实验（`running` 正向显著 / `running` 护栏告警 / `concluded` 已结题 / `paused` 已暂停 / 商家搜 `draft`），确定性生成 10 天/5 天/7 天/4 天的 `exp_events`（含 `query_bucket`、`first_click_rank`、`latency_ms`、`rewritten`），确保统计显著性与分日趋势图全部有效。

### 工作包 4（WP4）：测试适配、全栈验证与文档更新
- **范围**：`apps/api/test/seed-demo-data.test.ts`、`apps/api/test/seed.test.ts`、`scripts/e2e-fullstack.mjs`、`README.md`、`apps/web` 登录页提示（如有需要）
- **核心任务**：
  1. 更新 `seed-demo-data.test.ts`：覆盖全部新增表行数断言、多日时间跨度断言（`>= 14` 天）、实验统计显著性断言（`p_value < 0.05` 且 `daily_series.length >= 10`）、以及 **SKU 一致性交叉断言**（所有业务表引用的 `item_id` 必须存在于 `getDemoCatalog()`）。
  2. 验证二次调用 `seedDemoData` 严格幂等且单次 seed 耗时 `< 1000ms`。
  3. 更新 `README.md` 中的 Demo 账号表（补充 `annotator@verqua.dev` / `ops@verqua.dev`）及商品目录版本说明。

---

## 八、验收标准与用户端到端体验脚本

### 8.1 自动化验收门禁

实施完成后，必须全部通过以下命令：
```bash
pnpm --filter @verqua/demo-search test
pnpm --filter @verqua/api test
pnpm test
pnpm typecheck
pnpm test:e2e:fullstack
pnpm dev:fullstack --reset
```

### 8.2 新用户 10 分钟全功能体验动线（验收走查清单）

启动 `pnpm dev:fullstack --reset` 后，按以下路径逐一验证：
1. **总览与待办（`/overview`）**：看到非零 KPI（开放 Badcase、生效规则集、运行中实验、最新 NDCG `0.842`）、待处理审批（规则发布 + 生产变更）、活跃护栏告警、推荐下一步动作；切换顶栏项目「主搜 ↔ 商家搜索」，数据完整切换且不为空。
2. **查询工作台与沙箱回放（`/overview/workbench` & `/rules/sandbox`）**：
   - 输入 `iphone16pro`：Before Top 3 全是手机壳 → After `Apple iPhone 16 Pro` 跃升第 1；
   - 输入 `防晒冰袖男`：Before 零结果 → After 改写召回男士防晒冰袖；
   - 输入 `违禁测试词`：Before 返回 2 条测试品 → After 被组织级黑名单拦截显示 `policy_blocked`。
3. **Badcase 治理（`/cases/overview` → `/cases/clusters`）**：切换 7 天 / 14 天 / 30 天窗口，气泡图与实时 PV 正常变化；5 阶段进度条（`open / attributed / fixing / verified / closed`）均有数据；查看 AI 合并建议与待采纳归因。
4. **离线评测与多角色（`/eval/*`）**：
   - 用 `annotator@verqua.dev` 登录，自动落地 `/eval/tasks`，直接对 `v3-日常巡检待标` 进行打分；
   - 切回 `admin@verqua.dev`：在 `/eval/arbitration` 仲裁 3 条分歧项；在 `/eval/calibration` 查看 2 次校准 Kappa 提升；在 `/eval/gates` 查看 2 条通过 + 1 条退化拦截记录；
   - 用 `reviewer@verqua.dev` 进入 `/eval/exam` 体验资格考试门禁。
5. **规则发布与双人审批（`/rules/pipeline` & `/rules/releases`）**：查看双管线拓扑；以 `admin@verqua.dev` 直接批准 `reviewer` 提交的 `rp-main-search-main-v2` 与 `pl-semantic-rerank-v2`。
6. **线上实验决策（`/experiments/list` → 详情页）**：
   - 进入 `exp_demo_search_rank`：查看 10 天双线趋势图、CTR/CVR 显著正向徽标、`head/torso/tail` 分段表、健康 SRM 指标；
   - 进入 `exp_demo_rerank_guardrail` 与 `/experiments/guardrails`：查看零结果护栏 `critical` 告警及 AI 回滚建议；
   - 进入 `exp_demo_mobile_boost`（暂停态）：验证「恢复实验」按钮；查看 `exp_demo_synonym_v1` 已结题记录。
7. **遥测与平台管理（`/admin/*`）**：
   - `/admin/telemetry`：查看密钥、拉数源与同步记录，在「指标探查」查 `iphone16pro`（14 天分日改善曲线）与最近 48 小时分小时曲线；
   - `/admin/approvals`：审批并执行 1 条待处理生产变更；
   - `/admin/gateways`、`/admin/audit`、`/admin/tokens`、`/admin/webhooks` 均饱满有数据，无空页面。
