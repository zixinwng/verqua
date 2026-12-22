# Design: Offline Evaluation Optimization

## Architecture Decisions
1. **Cross-package boundaries**: `@verqua/eval` never imports `@verqua/rules` or `@verqua/experiments`.
   - Sampled query set creation calls `createSampledQuerySet` exported from `@verqua/platform`.
   - Regression gate auto-SERP replay uses an injected `GateReplayResolver` seam provided by `apps/api` (combining `adapterResolver` + `rulesService`).
2. **Scheme A Standard Bank**:
   - `eval_gold_labels.is_standard = true` identifies curated standard questions used for LLM calibration, rater qualification exams, and in-task QC mixing.
   - `completeRound` materializes auto-reuse labels with `is_standard = false`, preserving `is_standard = true` if an active standard question already exists for the same `(project_id, query_id, item_id)`.
3. **Opaque in-task mixing**:
   - `GET /projects/:id/tasks/next` returns identical response shapes for regular (`item:...`), resample (`ers_...`), and in-task standard (`ega_...`) tasks.
   - Submitting `ega_...` grades silently against the standard question, records `eval_golden_results(context="in_task")`, increments `use_count`, and evaluates the circuit breaker without mutating `eval_judgments`.
4. **Backward-compatible API defaults**:
   - `POST /projects/:id/rounds` keeps backend defaults (`source_mode: "manual"`, `reuse_gold_labels: false`) so legacy API tests keep their exact expectations; `RoundCreateWizard.vue` defaults to `source_mode: "connector"` and `reuse_gold_labels: true`.
   - `createGateRun` only invokes `resolveEvalLlmClient` when `deps.encryptionKey` is present (and `deps.llmClient` is absent), preserving `422 llm_not_configured` in isolated unit tests without encryption keys.
5. **Dual-dialect parity**:
   - SQLite `integer(..., { mode: "boolean" })` ↔ PG `boolean(...)`, `real` ↔ `real`, matching index names, baseline `0001_init` reset, verified by `pnpm build:pg`.
