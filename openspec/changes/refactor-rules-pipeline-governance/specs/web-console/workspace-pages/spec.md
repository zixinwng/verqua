# Spec Delta

## MODIFIED Requirements

### Requirement: 规则沙箱并排工作台
规则沙箱页在宽屏 MUST 以主工作台展示「管线与规则回放配置」（支持选择管线及其草稿或已发布版本、绑定的多个规则集或临时规则、环境与查询）与「回放结果与阶段轨迹」（前后 Diff、新进/上升/下降/拦截条目、跨规则集冲突与逐阶段 `stage_traces`）；AI 规则建议 MUST 收口到次级 Tab 或弹窗中，同时保留 `?cluster_id=` 深链自动切换/预填能力。窄屏下 MUST 堆叠为单列。

#### Scenario: 宽屏并排展示建议与预览
- **WHEN** 用户在宽屏视口打开 `/rules/sandbox`
- **THEN** 主工作台左右并排展示回放配置（管线草稿/版本、规则集与查询）与回放结果区，AI 规则建议作为次级 Tab/弹窗入口保留在工作台内且可一键切换

#### Scenario: 沙箱预览结果保持在可见主区
- **WHEN** 用户选择指定管线（草稿或已发布版本）、输入查询并点击运行沙箱预览
- **THEN** 预览结果在主工作区右侧可见展示，包含重写查询、结果变化、`applied_rulesets`、跨规则集冲突与逐阶段 `stage_traces`

#### Scenario: 从问题簇深链打开 AI 规则建议
- **WHEN** 用户携带 `?cluster_id=<id>` 参数打开 `/rules/sandbox`
- **THEN** 页面保留并自动预填该问题簇 ID，用户可在 AI 规则建议 Tab/弹窗中生成、审查、采纳或忽略规则建议

#### Scenario: 窄屏下工作区降级为单列
- **WHEN** 用户在 390px 宽度打开 `/rules/sandbox`
- **THEN** 配置区与结果区堆叠为单列，页面不出现整体横向滚动
