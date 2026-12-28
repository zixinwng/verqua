# 工作台、沙箱与 AI 自动修复（Autopilot）职责边界收口需求方案

> **状态**：待实施（Draft / Companion Spec）  
> **日期**：2026-12-28  
> **关联文档**：`docs/autopilot-ux-and-closed-loop-requirements.md`（并行推进中，本文档不修改其内容，仅作为后续收口补充）  
> **适用模块**：Query 诊断（`OverviewWorkbenchPage`）、规则沙箱测试（`RulesSandboxPage`）、AI 自动修复（`AutopilotPage`）、规则 AI 建议接口（`@verqua/rules`）

---

## 1. 背景与根因判断

当前 Verqua 中存在两处明显的功能重叠，属于典型的**分阶段演进叠加、缺少入口收口**导致的历史遗留：

1. **Query 诊断 vs. 沙箱测试**：两者都支持单条 Query 的 SERP 前后对比，新手很难分清“排查一个搜不准的词该去哪”。
2. **沙箱「AI 规则建议」Tab vs. AI 自动修复（Autopilot）**：
   - 底层调用同一个规则生成函数（`generateSuggestion`），写入同一张表 `rule_autopilot_runs`（`kind = 'suggestion'`）。
   - 沙箱里手动生成但未处理的建议草稿，会直接漏进 Autopilot 的「待处理」队列，成为缺少问题现场的轻量建议卡，污染自动治理流程的心智模型。
   - 沙箱版还绕过了 `Triage` 轨道分流，即使根因是排序模型或数据工程问题，也会硬出规则建议。

---

## 2. 最终目标架构：「查 → 治 → 验」职责彻底收口

保留全部底层专业能力，只收口入口与数据流，让三个页面各司其职、零重复心智：

| 页面 / 模块 | 唯一核心定位 | 保留 / 强化的核心能力 | 明确剥离 / 不承担的职责 |
| :--- | :--- | :--- | :--- |
| **Query 诊断**<br>（`OverviewWorkbenchPage`） | **查单病**<br>单 Query 全景排查与自由 A/B 对照台 | - 单 Query 任意版本 A vs. B 自由对照（Pipeline / 主规则集 / 裸引擎 / Overlay）<br>- QU 解析与 ES DSL 追踪<br>- AI 根因诊断<br>- 关联 Badcase、线上实验、离线标注记录<br>- 一键归档为 Badcase | - 不做批量回放<br>- 不做临时规则 JSON 试错<br>- 不接排序模型端点重排<br>- 不承担规则发布/门禁 |
| **AI 自动修复**<br>（`AutopilotPage`） | **开药方**<br>唯一的 AI 诊断、分流与规则生成/治理主入口 | - 全量巡检 + 手动针对单个问题簇/Query 发起<br>- 强制先做轨道分流（规则轨 / 模型轨 / 工程轨）<br>- 统一调用 AI 规则生成 → 自动冲突校验 → 自动沙箱预览 → 门禁 → 审批 / 实验<br>- 算法优化单与工程排查单闭环管理 | - 不替代人工自由编写临时规则 JSON<br>- 不再混入沙箱里随手生成的未分流草稿 |
| **沙箱测试**<br>（`RulesSandboxPage`） | **验药效**<br>纯粹的上线前回归验证台 | - 单条 / 问题簇（≤25 条）/ 查询集批量回放<br>- 支持手贴临时规则 JSON 试错<br>- 支持叠加外部排序模型端点对比（含 `fail_open` 检测）<br>- Pipeline 阶段泳道耗时追踪<br>- 规则冲突检测报告（blocking / warning）<br>- 确认无阻断冲突后提交发布门禁 | - **移除独立的「AI 规则建议」Tab**<br>- 不做任意双版本 A/B 自由对照（仅对比当前配置 Before / After）<br>- 不重复聚合 Badcase/实验/评测记录 |

---

## 3. 具体改动需求（P0 / P1）

### `BND-01`：下线沙箱独立的「AI 规则建议」Tab，入口统一收口至 Autopilot（P0）

- **改动点（`apps/web/src/pages/rules/RulesSandboxPage.vue`）**：
  - 移除「AI 规则建议」Tab 及其独立的生成表单（避免绕过 `Triage` 分流和产生重复心智）。
  - 在沙箱顶部操作区或规则配置旁保留一个轻量引导链接：`需要 AI 生成规则？前往 AI 自动修复 →`（点击携带当前选中的 `cluster_id` / `query` / `ruleset_id` 跳转 `/autopilot?cluster_id=...`）。
  - **保留价值点迁移**：确保沙箱原 Tab 中展示效果更好的 `confidence`（置信度）、中文匹配模式和 `rule.reason`（改动理由）已在 `autopilot-ux-and-closed-loop-requirements.md` 的 `AP-BUG-01` / `AP-BUG-02` 中完整承接。

### `BND-02`：隔离历史/手工 `suggestion` 记录，防止污染 Autopilot 待处理队列（P0）

- **改动点（`packages/rules` & `apps/web/src/pages/AutopilotPage.vue`）**：
  - 为 `rule_autopilot_runs` 中 `kind = 'suggestion'` 的记录增加来源判断（如 `origin: 'autopilot' | 'sandbox_manual'`，兼容历史无字段数据归为 `legacy_suggestion`）。
  - Autopilot 默认「待处理」队列仅展示由 Autopilot 发起/分流产生的运行记录（`kind = 'run'`）及显式送入修复流的建议；历史遗留的 `suggestion` 单独折叠或标注「历史草稿」，不再与完整决策包混排。
  - 后续如仍需通过 API 调用 `generateSuggestion` 生成临时草稿，默认不自动写入 Autopilot 待处理队列，除非调用方显式指定入队。

### `BND-03`：明确 Query 诊断与沙箱的双向衔接文案（P1）

- **Query 诊断（`OverviewWorkbenchPage.vue`）**：
  - 页面副标题明确标注定位：`单搜索词全景排查 · 任意版本 A/B 对比`。
  - 保留「归档为 Badcase」与「前往沙箱」（携带 query，文案明确为「前往沙箱回归验证」）；新增次级快捷出口「发起 AI 修复」（跳转 Autopilot 针对该词发起分流诊断）。
- **沙箱测试（`RulesSandboxPage.vue`）**：
  - 页面副标题明确标注定位：`策略与排序模型上线前回归验证 · 批量回放 / 冲突检测 / 泳道追踪`。
  - 当处于单条回放模式时，增加轻量提示：`想对比任意两个历史版本或查看 Badcase / 实验记录？前往 Query 诊断 →`（携带当前 query）。

---

## 4. 验收标准（Acceptance Criteria）

1. 沙箱测试页不再出现独立的「AI 规则建议」Tab，AI 生成规则的用户路径统一收口至「AI 自动修复（Autopilot）」。
2. 沙箱测试页的回放、临时 JSON 试错、外部排序模型端点对比、Pipeline 泳道追踪、冲突检测与提交发版门禁功能全部完整保留。
3. Autopilot「待处理」队列不再被未分流的手工建议草稿污染；历史遗留记录有明确归宿且不丢失。
4. Query 诊断与沙箱测试之间有清晰的定位文案与带参数互跳入口，新手能一眼判断“排查单词去诊断、AI 修问题去自动修复、回归验收去沙箱”。
