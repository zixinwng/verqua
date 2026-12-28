# Verqua 产品演进 Backlog 与分步实施原则

> **文档目的**：沉淀尚未进入开发排期的中长期演进需求，明确优先级、稳定性门禁与拆解粒度，避免需求爆炸与单次 Agent 实施复杂度失控。
> **基准提交**：`eaaaeb3`（`chore(ranking,assistant): add ranking MCP tool labels, compact projections, and locale guards`）
> **更新日期**：2026-12-28
> **当前状态**：原 P1/P2 需求均已完成并归档至 [`archive/`](./archive/README.md)；新增 P3 备忘项（商品级可视曝光 CTR）待后续按需立项。
> **执行方式**：仅在满足对应启动门禁后，按本地 OpenSpec 流程（`openspec/` 已加入 `.gitignore`，仅本地保留：`propose → apply → archive`）逐个小变更立项实施；未立项前不修改业务代码。

---

## 1. 演进治理原则（防需求爆炸与稳定性守则）

1. **稳定优先**：在核心搜索质量闭环（首页 AI 助手、开放式排序模型接入、规则与管线治理、离线评估与在线实验）充分稳定前，不并行引入高侵入、大跨度的架构级能力。
2. **轻重分离、小步验证**：优先挑选边界清晰、对主链路零阻塞的轻量能力（如搜索补全）先行落地，观察其对产品结构、网关数据面、前端导航与用户心智的实际影响，再决定是否启动重型全链路能力。
3. **零侵入 / 可选增强（Opt-in）**：新能力默认不改变未使用该能力的项目形态——零多余入口、零主搜性能损耗、零评估/实验报表污染。需要时开启，不需要时产品保持原有纯粹形态。
4. **开放式双轨原则**：所有搜索增强能力均保持开放中立——既提供开箱即用的 Verqua 内置轻量实现，也无条件支持接管外部自研服务或第三方知识/推理源，不锁定模型框架、检索引擎或单一数据源。
5. **单次 OpenSpec 变更复杂度控制**：任何 Backlog 需求进入实施阶段时，必须拆分为可独立验收、独立回滚的细粒度 OpenSpec Change，严禁一次性打包堆砌，以降低实施 Agent 出错与回归风险。

---

## 2. Backlog 总表

| 优先级 | 状态 | 需求主题 | 对现有体系冲击度 | 开放能力形态 | 前置启动条件 | 详细文档 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **P1** | 已完成并归档 | **开放式搜索补全（Search Autocomplete）接入与治理** | **低**（独立低延迟端点，零侵入主搜 `/v1/search`） | 双轨：内置轻量前缀/拼音/热度词库 **+** 接管外部 HTTP 补全服务 | 现有排序模型与首页助手收尾稳定后，即可作为首个增量试金石立项 | [archive/open-search-autocomplete-requirements.md](./archive/open-search-autocomplete-requirements.md) |
| **P2** | 已完成并归档 | **开放式搜索顶部 AI 回答（Search AI Answer）全链路治理** | **高**（横跨网关、触发、多源 RAG、Prompt 版本、5 维评估、会话解决率埋点、坏例归因与 A/B 实验） | 双轨 & 开放数据源：不限于 SERP，支持外部知识库/FAQ/工具源 **+** 接管外部 RAG/问答服务；默认 **Opt-in 可选** | 现有核心闭环稳定 **且** 搜索补全验证完成、可观测性底座就绪后，分 4 个 Change 渐进推进 | [archive/open-search-ai-answer-requirements.md](./archive/open-search-ai-answer-requirements.md) |
| **P3** | 已落地底座（待业务端接入埋点） | **商品级可视曝光 CTR（Item Viewable CTR）采集与诊断** | **低**（复用 `tel_events` 的 `impression` 事件，不替代实验主指标 Search PV-CTR） | 可选增强（Opt-in）：SDK `IntersectionObserver` 可视曝光采集 + `tel_item_daily_stats` 贝叶斯/IPW 聚合 + 排序特征（`ctr_7d`/`ctr_30d`/`query_item_ctr`）+ 问题簇占坑品诊断 | 业务端接入可视曝光埋点后随 Auto-LTR 特征升级或搜索个性化阶段立项 | [item-level-viewable-ctr-memo.md](./item-level-viewable-ctr-memo.md) |

---

## 3. 启动门禁检查清单（进入 OpenSpec `propose` 前核对）

### P1：搜索补全（Search Autocomplete）启动门禁
- [x] 当前核心主链路（排序模型、规则与管线、评估与实验、首页 AI 助手）主干回归通过，无阻塞性稳定性缺陷。
- [x] 确认本次仅推进轻量 Change 1（协议 + 控制面配置 + 内置轻量引擎 + 外部接管 + 网关 `/v1/suggest` + 实时试跑页），不与 AI 回答或重型向量联想混做。
- [x] 明确验收观测目标：验证独立 `/v1/suggest` 对主搜 `/v1/search` 延迟零影响、对未启用项目零 UI 干扰、对现有测试套件零回归。

### P2：搜索顶部 AI 回答（Search AI Answer）启动门禁
- [x] 现有搜索质量平台核心闭环已进入稳定运行期。
- [x] P1 搜索补全已完成上线与影响评估，确认「双轨开放注册 + 网关热同步 + Opt-in 渐进显隐」模式可靠。
- [x] `tel_events` 与 `session_id` 行为采集链路稳定，能够支撑「会话重搜率 / 解决率」与「大盘防虹吸护栏」准确计算。
- [x] 已确认严格按 4 个独立 OpenSpec Change 顺序分期交付（不可合并为一个大变更）。
