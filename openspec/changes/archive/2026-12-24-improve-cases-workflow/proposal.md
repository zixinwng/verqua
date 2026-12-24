# Proposal: Cases Evidence, Eval Import and Auto Badcase (`improve-cases-workflow`)

## Why

问题治理模块当前存在三处断层：离线评测导入只覆盖评测页深处、归簇是字符 bigram 而非语义整理；Badcase 详情只渲染原始 JSON，用户无法理解“结果快照”；新增 Badcase 需要手填 7 个字段且不拉取实时结果、PV/CTR 指标或 AI 分析。遥测数据面与 LLM 抽象已经就绪，补齐问题治理的“自动取证 → AI 整理 → 可读证据 → 人工确认”闭环。

## What Changes

- Add `POST /v1/cases/import/eval`: accept selected low-score queries from an offline eval round, map score/tags/reasons/top-k items/daily PV into cases, and trigger automatic cluster organization.
- Add `POST /v1/cases/organize`: AI organizes a batch of cases into one or more existing/new clusters using LLM (with deterministic fallback), persists cluster reassignment/history and recomputes aggregates.
- Add `POST /v1/cases/auto-diagnose`: given a query, fetch live search snapshot + active rules, enrich with telemetry metrics (PV/CTR/CVR/zero-result rate with provenance/known), run AI analysis with deterministic fallback, and ingest a badcase with snapshot/metadata.
- Web `/cases/import`: add “从离线评测导入” panel (round + max score/symptom filter + candidate list + import & AI organize result); `/cases/items` add “智能新增” auto diagnosis mode showing snapshot/metrics/analysis; detail drawer renders structured evidence rows, metrics provenance, diagnosis context and empty state instead of raw JSON primary view (raw JSON moved to collapsible debug).
- Event-driven eval push continues to auto-organize imported cases when LLM is configured.

## Capabilities

### New Capabilities

- `cases-workflow`: eval import + AI clustering, auto badcase diagnosis with snapshot/metrics/AI, and readable evidence detail rendering.

### Modified Capabilities

None.

## Impact

- `packages/cases`: new organize/auto-diagnose/import-eval modules, routes/service/DTOs/tests.
- `apps/api`: inject auto-diagnosis provider using adapterResolver/rulesService/telemetry metrics and wire into cases routes; integration tests.
- `apps/web`: cases import/items pages, API client/types, locale keys, web tests.
- Docs: `openspec/specs/verqua-architecture.md`, `AGENTS.md`.
