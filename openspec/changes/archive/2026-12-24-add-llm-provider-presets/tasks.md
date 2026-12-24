# Tasks

## 1. Built-in LLM provider presets

- [x] 1.1 Add failing web tests for built-in preset catalog (including DeepSeek and Kimi) and create-dialog preset quick-fill submission; confirm failure
- [x] 1.2 Add `llmProviderPresets.ts` catalog, preset selector and quick-fill logic in `AdminLlmPage.vue`, and zh-CN copy

## 2. Verification and archive

- [x] 2.1 Run `pnpm --filter @verqua/web typecheck`, `pnpm --filter @verqua/web test`, and `pnpm --filter @verqua/web build`
- [x] 2.2 Validate and archive the OpenSpec change, sync docs (`AGENTS.md` / architecture spec), and commit
