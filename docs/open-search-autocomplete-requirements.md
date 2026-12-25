# 开放式搜索补全（Search Autocomplete）接入与治理需求明细

> **状态**：**P1 候选先行（轻量验证项）** — 相比搜索顶部 AI 回答，本需求边界清晰、对主搜零阻塞，适合作为现有体系稳定后的首个增量验证项。
> **适用范围**：`packages/shared`、`packages/runtime`、`packages/platform`、`packages/telemetry`、`packages/sdk`、`packages/mcp`、`apps/api`、`apps/gateway`、`apps/web`
> **基准提交**：`eaaaeb3`（`chore(ranking,assistant): add ranking MCP tool labels, compact projections, and locale guards`）
> **配套文档**：
> - [backlog.md](./backlog.md)（演进总览、防需求爆炸原则与启动门禁）
> - [backlog/open-search-ai-answer-requirements.md](./backlog/open-search-ai-answer-requirements.md)（Backlog 暂缓项：搜索顶部 AI 回答全链路治理）
> - [open-ranking-model-and-auto-ltr-requirements.md](./open-ranking-model-and-auto-ltr-requirements.md)（参考模式：开放式端点注册、协议标准化与网关热同步）
> **执行方式**：进入排期后通过 OpenSpec 流程（`propose → apply → archive`）拆分为 2 个轻量 Change 分步落地；本文档不直接修改业务代码。

---

## 执行前置约束（实施 Agent 必读）

1. **开放双轨原则（核心红线）**：搜索补全必须保持完全开放中立——既提供开箱即用的 **Verqua 内置轻量补全引擎**（零额外运维），也无条件支持**接管外部自研或第三方补全服务**（Elasticsearch / OpenSearch Completion Suggester、自研前缀树/Trie、拼音或向量联想微服务等），严禁将平台锁死在内置词库或单一引擎上。
2. **低延迟隔离与 Fail-Open 铁律**：补全请求必须走独立低延迟端点 `POST /v1/suggest`（目标 P95 < 30–50ms），**严禁复用重型主搜管线或阻塞主搜 `/v1/search`**。任何外部服务超时、错误或索引未就绪时，默认执行 `fail_open` 返回空建议列表 `items: []`（HTTP 200，`meta.fail_open: true`），严禁抛 500 阻断用户输入。
3. **零侵入项目配置（Opt-in）**：未启用搜索补全的项目，不改变现有搜索请求处理、不展示多余告警或干扰指标，确保对现有产品形态零冲击。
4. **双数据库同步铁律（5 处强一致）**：凡新增数据库表或字段，必须同步更新所属包的 5 处 Schema/SQL 文件并跑通 `pnpm build:pg`：
   - `src/db/schema.sqlite.ts`、`src/db/schema.pg.ts`、`drizzle/0001_init.sql`、`drizzle-pg/0001_init.sql`、`src/db/migrations.ts`
5. **UI 与文案红线**：拟议的所有导航项、页面标题、按钮与提示文案中，严禁出现「驾驶舱」「工作台」「中心」（英文 `Cockpit` / `Workbench` / `Center`）；遵循 `i18n.test.ts`、`terminology.test.ts`、`global-ux-standards.test.ts`（零硬编码中文、新建/编辑表单统一居中 `ElDialog`、严禁新增 `ElDrawer`、严禁嵌套 `.sl-card`）。

---

## 0. 定位、现有底座盘点与「首期刻意不做」边界

### 0.1 为什么要先把搜索补全单独拿出来做？

1. **业务价值直接**：搜索补全处于用户搜索意图形成的第一入口，补全词的质量直接决定后续召回与排序的流量质量（尤其能显著拦截错词与高频零结果输入）。
2. **风险与耦合度低**：补全在物理链路、延迟预算和评估维度上均独立于主搜重管线，可以作为一个可控的试金石，检验「双轨接入 + 网关热同步 + 遥测扩展 + 导航演进」对现有产品的实际影响。

### 0.2 现有可复用底座盘点

- **遥测热度与零结果底座**：`packages/telemetry` 已提供 `tel_query_metrics_daily` 与 `tel_events`，包含查询文本、PV、CTR、转化与零结果统计，可直接作为内置轻量词库与“零结果熔断”的数据源。
- **两级黑名单与审批流**：`packages/rules` 已具备 `global`（组织合规）+ `project`（项目业务）两级黑名单与版本审批机制，可直接联动过滤违禁/敏感联想词。
- **端点注册与加密规范**：`packages/platform` 已提供 `encryptSecret` 与项目级配置管理；`ranking_endpoints` 的控制面注册与 `apps/gateway` 热同步模式可直接借鉴复用。
- **多项目网关架构**：`apps/gateway` 已支持多项目路由、独立鉴权与 `RulePilotClient` 增量热同步，可平滑挂载 `/v1/suggest` 端点。

### 0.3 首期刻意不做（控制复杂度）

为避免首期范围膨胀，以下能力**明确不纳入首期**：
- 不做重型深度语义向量联想模型的内置训练与托管（有向量联想需求的团队可通过外部服务模式无缝接入）；
- 不做千人千面实时个性化召回；
- 不做复杂的多语言词法分析器或独立词典 IDE；
- 不在首期改造现有主搜离线评测打分卡结构（仅聚焦采纳率、平均选中位次与补全后零结果率观测）。

---

## 1. 总体开放双轨架构

```text
                ┌────────────────────────────────────────────────────┐
                │          Verqua 控制面 (apps/api + apps/web)        │
                │  · 项目补全配置 (builtin / external / hybrid)       │
                │  · 内置轻量词库快照构建 (遥测聚合 + 手工词典)          │
                │  · 前缀运营干预规则 (pin / block / synonym_hint)     │
                │  · 两级全局/项目黑名单联动 + 效果观测与实时试跑         │
                └───────────────────────┬────────────────────────────┘
                                        │ 增量热同步 (ETag / TTL)
                                        ▼
                ┌────────────────────────────────────────────────────┐
                │       在线网关 (apps/gateway · 独立低延迟通道)       │
                │              POST /v1/suggest (<50ms)              │
                │   1. 鉴权与项目隔离   2. Fail-Open 超时保护         │
                │   3. 召回调度（双轨） 4. 干预与黑名单后处理          │
                └───────────┬───────────────────────────┬────────────┘
                            │                           │ Verqua Suggest Protocol v1
                            ▼                           ▼
         ┌─────────────────────────────┐  ┌──────────────────────────────┐
         │  形态 A：内置轻量补全引擎     │  │  形态 B：外部补全服务接管     │
         │  · 纯 TS 内存前缀/子串索引   │  │  · ES / OpenSearch Suggester │
         │  · 轻量中文拼音 / 首字母      │  │  · 自研 Trie / 向量联想微服务 │
         │  · 热度/CTR/CVR 加权排序     │  │  · 兼容字段映射 + 鉴权透传    │
         │  · 零结果词自动降权/熔断      │  │  · timeout_ms + fail_open    │
         └─────────────────────────────┘  └──────────────────────────────┘
                            │
                            ▼ (suggest_impression / suggest_click)
                ┌────────────────────────────────────────────────────┐
                │       遥测与质量观测 (packages/telemetry + cases)   │
                │  展示率 / 采纳率 / 平均位次 / 补全后零结果率 / 坏例推送 │
                └────────────────────────────────────────────────────┘
```

---

## 2. 需求明细（`SA-01` ~ `SA-07`）

### SA-01：开放式补全协议（`Verqua Suggest Protocol v1`）与网关端点

- **网关对外入口**：`POST /v1/suggest`（同步支持多项目路径或请求头/字段指定 `project_id`）。
- **标准请求体**：
  ```json
  {
    "prefix": "无线降",
    "limit": 8,
    "locale": "zh-CN",
    "user_context": {
      "device": "mobile",
      "user_id_hash": "u_8f3a..."
    }
  }
  ```
  - `limit` 默认 `8`，上限 `20`；`prefix` 超过长度上限或为空字符串时安全返回空列表或按配置返回热门引导词（首期默认返回空列表）。
- **标准响应体**：
  ```json
  {
    "items": [
      {
        "text": "无线降噪耳机",
        "score": 0.94,
        "source": "builtin_telemetry",
        "tag": "hot",
        "metadata": {}
      }
    ],
    "meta": {
      "provider_mode": "builtin",
      "took_ms": 6.2,
      "fail_open": false,
      "applied_interventions": ["int_pin_01"]
    }
  }
  ```
- **外部补全提供方标准契约（BYO Suggest Provider）**：
  - 推理/联想接口：`POST <endpoint>/v1/suggest`
  - 健康检查接口：`GET <endpoint>/healthz`
  - 兼容适配器预设：`verqua_v1`、`es_completion`、`custom_json_mapping`（轻量路径映射，降低已有服务改造成本）
  - 保护参数：`timeout_ms`（默认 `40`ms，可配置范围 `10`–`500`ms）、`failure_policy: "fail_open"`。

### SA-02：内置轻量补全引擎（纯 TS 内存索引，兼容 Node 22 / Workers）

- **词库自动构建来源**：
  1. `tel_query_metrics_daily` 中近 N 天（默认 30 天）非零结果的高 PV / 高 CTR / 高转化查询词；
  2. 可选项目级手工补充词典条目（`suggest_dictionary_entries`）及连接器基础类目/品牌词。
- **匹配能力**：
  - 精确前缀匹配（最高优先级）；
  - 子串包含匹配（前缀候选不足时补位）；
  - 轻量中文拼音 / 首字母匹配（纯 TS 无重型外部依赖）。
- **基础排序与护栏**：
  - 综合分 = `w_pv * norm_log(pv) + w_ctr * ctr + w_manual * manual_boost`（权重可配）；
  - **高零结果率自动熔断**：若某词在近统计窗口内达到最小曝光阈值且零结果率高于阈值（如 `>= 0.5`），自动降权或剔除出内置词库快照。
- **热加载机制**：控制面定期或手动触发构建紧凑词表快照，网关按 ETag/TTL 热拉取并构建内存索引，确保毫秒级无 I/O 响应。

### SA-03：控制面数据模型与网关热同步

严格遵循 **双数据库 5 处同步铁律**，新增以下核心表（最终包归属在 OpenSpec 设计阶段锁定，建议独立于业务重表保持清晰边界）：

1. **`suggest_configs`（项目级补全总配置）**：
   - `id`、`tenant_id`、`project_id`（唯一）、`enabled`（默认 `false`，零侵入 Opt-in）
   - `mode`（`'builtin' | 'external' | 'hybrid'`）
   - `external_endpoint_url`、`provider_preset`（`'verqua_v1' | 'es_completion' | 'custom_json_mapping'`）
   - `encrypted_auth_header`（复用 `encryptSecret`）、`transform_config_json`
   - `timeout_ms`（默认 `40`）、`failure_policy`（默认 `'fail_open'`）
   - `weights_json`（热度/CTR/人工权重）、`zero_result_guard_threshold`、`lookback_days`
   - `status`、`last_health_status`、`last_latency_ms`、`last_checked_at`、`updated_at`
2. **`suggest_interventions`（前缀运营干预规则）**：
   - `id`、`tenant_id`、`project_id`、`prefix_pattern`、`match_mode`（`'exact' | 'prefix'`）
   - `action`（`'pin' | 'block' | 'synonym_hint'`）
   - `target_term`、`display_tag`（可选）、`pin_position`、`priority`
   - `enabled`、`starts_at`、`ends_at`、`created_by`、`created_at`、`updated_at`
3. **`suggest_dictionary_entries`（可选手工补充词典）**：
   - `id`、`tenant_id`、`project_id`、`term`、`pinyin_override`、`manual_boost`、`category`、`enabled`、`updated_at`

- **黑名单联动**：网关在 `suggest` 后处理阶段无条件应用当前生效的两级黑名单（`global` 组织合规 + `project` 项目业务），拦截优先级高于内置词库、外部服务返回与运营置顶。
- **网关热同步**：提供带 `delivery:read` 鉴权与 `ETag/304` 支持的交付接口（如 `GET /v1/rules/delivery/suggest/active`），网关启动与周期性刷新；`hybrid` 模式下支持优先调用外部服务，结果不足或超时时用内置词库补位。

### SA-04：补全遥测埋点与核心质量指标

- **扩展 `@verqua/shared` 与 `@verqua/sdk` 遥测契约**：
  - 在 `packages/shared/src/telemetry.ts` 的 `TELEMETRY_EVENT_NAMES` 中新增：
    - `suggest_impression`：用户键入后展示补全下拉框（记录 `prefix`、`result_count`、`props.terms[]`、`props.provider_mode`、`latency_ms`）；
    - `suggest_click`：用户选中某个联想词（记录 `prefix`、`query` 选中词、`rank` 位次、关联下游搜索的 `trace_id`）。
- **核心观测指标**（无数据时保持 `known: false`，严禁补零）：
  - 补全展示次数 / 展示率；
  - 补全采纳率（`suggest_click / suggest_impression`）；
  - 平均选中位次（Mean Selected Rank）；
  - **补全后零结果率**（关键负向护栏：按选中词关联下游 `search` 事件计算，及时发现“补全误导用户进入零结果”）；
  - 补全后下游点击率 / 转化率。

### SA-05：前端交互与导航落点（用户体验优先，零侵入）

- **导航位置**：
  - 维持现有 4 顶栏不变（`首页 / 效果评估 / 质量治理 / 系统设置`）。
  - 在 **`质量治理 → 策略干预`** 分组下新增 **`搜索补全`**（路由 `/rules/suggest`，页面标题「搜索补全」，眉标「质量治理」；严禁使用「驾驶舱/工作台/中心」）。
  - *后续平滑演进预留*：当未来同时启用「排序模型」「搜索补全」「AI 回答」导致 `策略干预` 分组项数偏多时，可平滑拆分为「规则干预」（规则集管理 / 沙箱测试 / 版本与发布）与「搜索能力」（排序模型 / 搜索补全 / AI 回答）两个分组。
- **页面结构（复用 `ui-kit` 与 `global-ux-standards`）**：
  - 顶部栏：项目补全启用开关、当前模式徽标（`内置轻量` / `外部服务` / `混合模式`）及最近健康延迟指示。
  - 3 个清晰 Tab：
    1. **接入与词库配置**：切换 `builtin` / `external` / `hybrid`；内置模式配置统计窗口、权重与零结果熔断阈值、支持手工补充词典与一键重建快照；外部模式配置端点 URL、协议预设、加密鉴权 Header、超时阈值并支持「测试连接」。
    2. **干预规则与黑名单**：前缀干预列表（置顶 / 屏蔽 / 引导词），新建/编辑统一使用居中 `ElDialog`；只读展示当前生效的两级黑名单联动条数与快捷跳转链接。
    3. **实时试跑与效果观测**：左侧输入前缀即时预览返回列表、命中来源（内置/外部）、命中干预规则及毫秒耗时；右侧展示采纳率、平均位次、高零结果异常补全词排行，异常词支持一键推送至 `cases` 问题管理。
- **实验衔接预留**：后续可在 A/B 实验的 `algorithm_params.suggest` 中支持绑定不同补全模式或权重配置，验证补全采纳率与下游转化净收益。

### SA-06：MCP 与首页 AI 助手联动（轻量只读先行）

在 `packages/mcp/src/index.ts` 中规划新增 2 个只读工具，赋能首页 AI 助手与外部 Agent：
- `get_suggest_metrics`：查询指定项目和时间窗内的补全采纳率、平均位次及「补全后零结果异常词」列表；
- `preview_suggest`：在对话中试跑指定前缀的补全结果、来源与命中干预规则。

### SA-07：安全、i18n 与对现有产品影响评估清单

- **安全与权限**：
  - 外部端点鉴权凭据统一使用 `encryptSecret` 加密存储，接口响应仅返回 `has_auth_secret: boolean`；
  - 外部端点连通性测试限制协议为 `http` / `https` 并执行 SSRF 校验（可配私有网段白名单）；
  - 修改补全配置与干预规则需 `project_admin` 或 `editor` 权限；涉及生产生效切换可按项目策略决定是否接入 `change_requests`。
- **国际化**：`apps/web/src/locales/zh-CN.ts` 与 `en-US.ts` 完整镜像 `suggest.*` 与 `nav.sidebar.rules.suggest`（`搜索补全` / `Autocomplete`），零硬编码中文。
- **对现有产品影响的验收观测项（试金石核心指标）**：
  1. **主搜零性能退化**：开启或关闭补全时，主搜 `/v1/search` P95 延迟与错误率无任何变化；
  2. **未启用项目零干扰**：`enabled: false` 的项目请求 `/v1/suggest` 安全返回空数组且 `fail_open: false`，控制台其他页面零多余 UI 负担；
  3. **外部故障零阻塞**：模拟外部补全服务断网或超时 1s 时，网关严格在 `timeout_ms` 内触发 `fail_open` 返回空建议列表且不产生 500 错误；
  4. **现有测试全绿**：`pnpm build:pg` 及全量前后端测试（含 `i18n.test.ts`、`terminology.test.ts`、`global-ux-standards.test.ts`）零回归。

---

## 3. OpenSpec 小步实施拆分建议（仅 2 个轻量 Change）

### Change 1：`open-search-autocomplete-core`（协议 + 双轨引擎 + 网关 + 配置与试跑）
- [ ] `SA-01`：定稿 `Verqua Suggest Protocol v1` 契约与兼容适配器预设
- [ ] `SA-02`：实现纯 TS 内置轻量补全引擎（前缀 / 子串 / 拼音 / 热度排序 / 零结果熔断）
- [ ] `SA-03`：新增 `suggest_configs`、`suggest_dictionary_entries` 表（5 处双库同步 + `pnpm build:pg`）与控制面 CRUD + 健康检查
- [ ] `apps/gateway`：挂载 `POST /v1/suggest` 并接入控制面配置/词库热同步（含 `fail_open` 与两级黑名单过滤）
- [ ] `SA-05`（第一部分）：落地「搜索补全」页（接入与词库配置 Tab + 实时试跑）

### Change 2：`search-autocomplete-interventions-and-telemetry`（运营干预 + 遥测指标 + 坏例与 MCP 联动）
- [ ] `SA-03`（第二部分）：新增 `suggest_interventions` 表（5 处双库同步）与前缀置顶/屏蔽/引导干预执行
- [ ] `SA-04`：扩展 `TelemetryEventV1`（`suggest_impression`、`suggest_click`）、聚合指标与零结果关联查询
- [ ] `SA-05`（第二部分）：完善干预规则 Tab、效果观测视图与高零结果异常词一键推送 `cases`
- [ ] `SA-06`：`packages/mcp` 新增 2 个只读补全工具（`get_suggest_metrics`、`preview_suggest`）
