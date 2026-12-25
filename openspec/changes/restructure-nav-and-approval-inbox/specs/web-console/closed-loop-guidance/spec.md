# Spec Delta

## MODIFIED Requirements

### Requirement: 模块定位与下一步出口
控制台 MUST 为每个业务模块标识其在搜索质量闭环中的阶段位置，并在当前模块的侧栏导航底部展示指向下一阶段的出口；合并后的「效果评估」区域（`evaluation`）MUST 在启用 `cases` 时展示指向「问题治理」的下一步出口，在 `cases` 禁用时隐藏该出口。
#### Scenario: 全模块租户在评测模块看到下一步
- **WHEN** 具有全部已启用模块的租户打开 `/eval/rounds` 或 `/experiments/list`
- **THEN** 侧栏显示当前阶段「效果评估」以及指向「问题治理」的下一步链接

#### Scenario: 下一阶段模块未启用时不出现死链
- **WHEN** 租户已启用 `eval` 或 `experiments` 但未启用 `cases`，用户打开 `/eval/rounds`
- **THEN** 侧栏不渲染指向问题治理的下一步链接，且不产生指向被禁用模块的导航

### Requirement: 总览页优先级下一步建议
总览页 MUST 根据实时待办计算并展示唯一的主建议（Hero Next Action Card），优先级依次为：线上实验护栏告警 > 待审批发布/变更 > Autopilot 待采纳决策 > 高 PV 未归因 Badcase 簇 > 待完成评测仲裁 > 例行评测；无阻塞项时 MUST 展示例行评测引导。所有建议文案 MUST 来自 vue-i18n 中英文词典。P0/P1/P2 事项的 CTA 路由 MUST 统一指向 `/inbox?category=guardrail|release|change_request|autopilot`，P3 事项继续指向专职模块页面。
#### Scenario: 存在护栏告警时优先展示告警处理
- **WHEN** 总览数据中生效护栏告警数大于 0
- **THEN** 主建议区展示告警数量与“查看告警”入口，点击进入 `/inbox?category=guardrail`（可携带对应 `item_id`）

#### Scenario: 无任何待办时展示清空状态
- **WHEN** 告警、审批、Autopilot、待归因簇和待仲裁数量均为 0
- **THEN** 主建议区展示当前无阻塞待办的状态说明，并提供前往 `/eval/rounds` 发起例行评测的入口

### Requirement: 可执行行动队列
总览页行动中心 MUST 按角色聚合待办事项并展示数量、动作文案与目标路由：P0 护栏告警、P1 待审批发布/变更与 P2 Autopilot 拍板 MUST 指向 `/inbox?category=guardrail|release|change_request|autopilot`，P3 评测仲裁、人工标注任务与待归因问题簇仍进入各自专职模块页面。仅 `owner`/`admin` 可见变更请求行且非管理员 MUST NOT 请求变更请求数据或渲染死链。
#### Scenario: 行动队列展示动词与目标
- **WHEN** 用户查看总览页的行动收件箱
- **THEN** P0 护栏告警、P1 发布/变更审批与 P2 Autopilot 拍板进入 `/inbox?category=...` 就地处置；P3 评测仲裁、人工标注任务与问题簇待归因分别进入评测仲裁页、人工标注任务页与问题簇待归因队列

#### Scenario: 零计数行的空闲态
- **WHEN** 待确认归因数量为 0
- **THEN** 对应待办不得伪装成需要立即处理的告警项，且不会触发非管理员变更请求请求或渲染死链
