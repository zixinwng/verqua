# Proposal

## Why

Creating an LLM provider in the web console currently requires admins to manually enter the provider name, OpenAI-compatible base URL and model ID. Common providers such as DeepSeek and Kimi (Moonshot) are easy to mistype or configure with stale base URLs, adding friction to enabling AI features.

## What Changes

- Add built-in quick-fill presets for common OpenAI-compatible LLM providers in the admin LLM provider create dialog: OpenAI, DeepSeek, Kimi (Moonshot), 通义千问 (DashScope), 智谱 GLM and 硅基流动 (SiliconFlow).
- Selecting a preset fills the name, provider kind (`openai_compatible`), base URL and recommended model, while keeping every field manually editable before saving.
- No backend API, database schema or provider-kind contract changes are required; presets are stored as a web-side catalog and submitted through the existing `POST /api/platform/llm-providers` payload.

## Capabilities

### New Capabilities

### Modified Capabilities

- `web-console/admin-forms-and-onboarding`: admin LLM provider creation offers built-in presets for commonly used providers including DeepSeek and Kimi.

## Impact

- `apps/web/src/pages/admin/AdminLlmPage.vue`, new `apps/web/src/pages/admin/llmProviderPresets.ts`, `apps/web/src/locales/zh-CN.ts`
- New component/unit test coverage in `apps/web/src/admin-llm-presets.test.ts`
- Documentation sync in `AGENTS.md` and `openspec/specs/verqua-architecture.md`
