# Proposal: Experiments Lifecycle, Statistical Rigor and Conclusion Closure (`experiments-lifecycle-stats-and-closure`)

## Why

线上流量实验模块目前可以创建与查看实验，但还不足以支撑真实放量：从策略页进入新建实验时 `ruleset_version` 只填到规划器、没有预填到实验组；看不到实验层桶位占用与冲突；运行中无法暂停止血或阶梯扩量；报告缺少相对 Lift 的置信区间、p-value、显著性标签、样本量进度和趋势图，且汇总 KPI 口径不一致（`overallMrr` 用简单平均、`overallRewriteRate` 用曝光加权）；护栏只有零结果率单一维度且没有自动熔断与告警处置；结题确认要求人工手抄 Cluster ID 与 JSON Evidence，rollout 后缺少与规则/管线全量生效及 Badcase 簇验证的衔接，列表页也缺少策略版本、运行天数、核心 Lift 与护栏健康状态。

## What Changes

- Fix experiment creation context and prefill: `ruleset_version` (and `pipeline_profile`/`pipeline_version`, `query_set_id`, `cluster_id`, `project_id`) from route params flow into planner and the treatment variant/context; auto-select the sole layer; persist linked cluster IDs/query set and analysis params; add Layer bucket occupancy API/visualization with auto-allocation of free traffic ranges and collision validation; move raw query-set JSON and variant `algorithmParams` JSON into collapsed advanced sections with structured controls.
- Add runtime lifecycle controls: pause (emergency stop), resume and staged traffic ramp (5/20/50/custom %) with mandatory reason, lifecycle audit table/API, platform audit logs and `experiments.experiment.*` domain events; validate state transitions, permissions, and bucket conflicts; safely recompute variant sub-ranges.
- Upgrade experiment report statistics: relative lift Δ% with 95% confidence intervals, p-value, explicit significance labels including insufficient sample / zero-denominator honesty; server-computed pooled summary KPIs (CTR/CVR/rewrite rate/MRR/P95) replacing inconsistent client averages; sample-size progress against alpha/power/MDE from persisted planner parameters; UTC day/hour trend series and a lightweight SVG line chart.
- Add multi-guardrail configuration and automation: zero-result rate, P95 latency, CTR relative drop and error rate thresholds (plus `error` experiment event contract), report guardrail breakdown, persisted `exp_alerts` per guardrail type, optional auto-pause on critical breach, alert filtering/acknowledge/resolve endpoints and one-click pause linked experiment; upgrade the guardrails page with filters, handling actions and centered confirmation dialogs.
- Close the conclusion loop: conclusion dialog auto-populates linked clusters and variant policy versions with structured notes (no manual comma IDs/raw JSON in the main path); rollout offers one-click activation of winning `ruleset_version`/`pipeline_version` through existing approval/activation contracts and advances linked clusters to the verification stage (`verified`, surfaced in the `to_verify` queue) with audit/events; rollback/investigate send-to-eval passes saved entity IDs/`query_set_id` instead of JSON query params; experiment list formats traffic ranges like `50% (0-5000)` and shows bound policy versions, running days, core lift preview and guardrail health.

## Capabilities

### New Capabilities

- `experiment-lifecycle`: Context-aware experiment creation, layer bucket occupancy/auto-allocation, pause/resume/staged ramp controls with audit/events, and conclusion closure linking rules/pipelines and Badcase clusters.

### Modified Capabilities

- `experiment-metrics-and-rule-governance`: Report statistical rigor (lift CI/p-value/significance, pooled summary, sample-size progress, UTC trend series) and multi-guardrail evaluation, auto-pause and alert triage contracts.
- `web-console/workspace-pages`: Experiments new/detail/list/guardrails page behavior, structured controls, charts, closure actions, filters and localization, keeping existing selectors and layout conventions.
- `project-scoped-isolation`: Project-scoped lifecycle audit records, alert filters, linked cluster/query-set ownership validation and projectId-bearing lifecycle events.

## Impact

- Schema (`@verqua/experiments`, both dialects + all 5 schema/migration sync points): new columns on `exp_experiments` / `exp_alerts`, new `exp_lifecycle_events` table; `pnpm build:pg` required.
- Backend: `packages/experiments` (`assignment`, `telemetry`, `report`, `stats`, `conclusions`, new `lifecycle`/`summary` modules, `routes`), `apps/api` route deps (linked entity validation, bus wiring), `packages/rules`/`packages/cases` event consumers for closure; new `error` event name in experiment telemetry/runtime/SDK types.
- Web: `apps/web/src/pages/experiments/*` (New/Detail/List/Guardrails), API `types.ts`/`client.ts`, bilingual `locales/zh-CN.ts` + `locales/en-US.ts` (key/placeholder parity enforced by `i18n.test.ts`), small rule-release deep-link context update. Builds on the already-landed pause/resume, significance/daily-series and structured-conclusion basics by extending them with ramp, CI/sample-size/trends, multi-guardrails/auto-pause/alert triage, occupancy/context prefill and closure actions.
- Docs/specs: `openspec/specs/verqua-architecture.md`, `AGENTS.md`, package README; tests across `packages/experiments`, `apps/api`, `apps/web`.
