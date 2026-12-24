# Spec Delta: web-console/workspace-pages

## MODIFIED Requirements

### Requirement: 既有契约与守卫保持兼容
重构 MUST 保留现有路由路径、查询参数深链、后端 API 依赖契约、租户模块开关守卫与 Admin 角色守卫；除本变更明确要求的行为变更（3 步评测向导、`query_set_id` 导出、分组侧栏与状态驱动单主操作）外，既有 `data-test` 标识与交互 MUST 保留或迁移到新的菜单中继续可用，对应 Web 测试 MUST 同步更新并全部通过。
#### Scenario: 既有功能测试全部通过
- **WHEN** 执行 `pnpm --filter @verqua/web test`
- **THEN** 与新行为相关的既有测试和新增测试全部通过，且 `pnpm --filter @verqua/web typecheck` 与 `pnpm --filter @verqua/web build` 成功
