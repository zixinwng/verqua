# Spec Delta

## MODIFIED Requirements

### Requirement: 总览页优先级下一步建议
总览页 MUST 根据实时待办计算并展示唯一的主建议（Hero Next Action Card），优先级依次为：线上实验护栏告警 > 待审批发布/变更 > Autopilot 待采纳决策 > 高 PV 未归因 Badcase 簇 > 待完成评测仲裁 > 例行评测；无阻塞项时 MUST 展示例行评测引导。所有建议文案 MUST 来自 vue-i18n 中英文词典（`nextAction.ts` 不得硬编码中文），所有 Autopilot/规则建议路由 MUST 统一指向 `/overview/autopilot`，其余建议 MUST 使用确定性目标路由。
#### Scenario: 存在护栏告警时优先展示告警处理
- **WHEN** 总览数据中生效护栏告警数大于 0
- **THEN** 主建议区展示告警数量与“查看告警”入口；存在具体实验上下文时进入 `/experiments/:id`，否则进入 `/experiments/guardrails`

#### Scenario: 无任何待办时展示清空状态
- **WHEN** 告警、审批、Autopilot、待归因簇和待仲裁数量均为 0
- **THEN** 主建议区展示当前无阻塞待办的状态说明，并提供前往 `/eval/rounds` 发起例行评测的入口

### Requirement: 可执行行动队列
总览页右侧 MUST 提供按角色聚合的 Action Inbox（不再是模块列表与快捷入口），为每一行展示事项名称、数量、可执行动作文案与带上下文的目标路由，包括待审批发布/变更、Autopilot 待采纳决策/待审建议、关键护栏告警、待人工仲裁评测与人工复核任务、待归因问题簇；数量为 0 的行 MUST 保持可见但呈现空闲态，不得伪装成需要立即处理；仅 `owner`/`admin` 可见变更请求行且非管理员 MUST NOT 请求变更请求数据或渲染死链。
#### Scenario: 行动队列展示动词与目标
- **WHEN** 用户查看总览页的行动收件箱
- **THEN** 每一行包含对应数量与入口文案，点击后分别进入规则发布审批、管理员变更审批、Autopilot 驾驶舱、对应实验详情或护栏告警页、评测仲裁页、人工标注任务页与问题簇待归因队列

#### Scenario: 零计数行的空闲态
- **WHEN** 待确认归因数量为 0
- **THEN** 对应收件箱行仍显示数值 0，并带有空闲视觉标识且不突出为告警色
