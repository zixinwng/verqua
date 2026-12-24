# Proposal

## Why

The built-in LLM provider presets cover DeepSeek, Kimi and several other vendors, but not OpenCode (OpenCode Console / Zen inference gateway), which exposes an OpenAI-compatible API and is commonly used with Verqua's own agent toolchain.

## What Changes

- Add an OpenCode quick-fill preset to the admin LLM provider create dialog with name `OpenCode`, `openai_compatible` kind, base URL `https://opencode.ai/inference/openai/v1` and default model `deepseek-v4.1-flash`.
- Keep all preset fields editable as with the existing presets; no backend, schema or API contract changes.

## Capabilities

### New Capabilities

### Modified Capabilities

- `web-console/admin-forms-and-onboarding`: built-in LLM provider presets now also include OpenCode.

## Impact

- `apps/web/src/pages/admin/llmProviderPresets.ts`, `apps/web/src/locales/zh-CN.ts`, `apps/web/src/admin-llm-presets.test.ts`
- Documentation sync in `AGENTS.md` and `openspec/specs/verqua-architecture.md`
