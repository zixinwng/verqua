# Spec Delta

## MODIFIED Requirements

### Requirement: 模块定位与下一步出口
控制台 MUST 为每个业务模块标识其在搜索质量闭环中的阶段位置，并在当前模块的侧栏导航底部展示指向下一阶段的出口。
#### Scenario: 全模块租户在评测模块看到下一步
- **WHEN** 具有全部已启用模块的租户打开 `/eval/rounds`
- **THEN** 侧栏显示当前阶段「离线评测」以及指向「问题治理」的下一步链接

#### Scenario: 下一阶段模块未启用时不出现死链
- **WHEN** 租户已启用 `eval` 但未启用 `cases`，用户打开 `/eval/rounds`
- **THEN** 侧栏不渲染指向问题治理的下一步链接，且不产生指向被禁用模块的导航
