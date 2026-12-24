# Design

## Context

`/admin/llm` creates `llm_providers` rows with `kind` of `openai_compatible` or `workers_ai`. DeepSeek, Kimi (Moonshot), Qwen/DashScope, Zhipu GLM, OpenAI and SiliconFlow all expose OpenAI-compatible Chat Completions endpoints, so they can use the existing `openai_compatible` client without backend changes.

## Goals / Non-Goals

**Goals:**
- Provide one-click presets in the create dialog for several common providers, explicitly including DeepSeek and Kimi.
- Keep all preset values editable and preserve existing manual-creation and Workers AI flows.
- Keep user-facing copy in `locales/zh-CN.ts`.

**Non-Goals:**
- No new `LlmProviderKind` value, schema migration, or provider-specific HTTP adapter.
- No preset selection in edit mode; editing continues to hydrate saved values.
- No live connectivity test for presets.

## Decisions

- Store presets in `apps/web/src/pages/admin/llmProviderPresets.ts` as a readonly catalog of `id`, i18n `labelKey`/`nameKey`, `kind`, `baseUrl` and `model`.
- Render a clearable `ElSelect` (`data-test="llm-form-preset"`) only in create mode. On change, apply the preset to `form.name`, `form.kind`, `form.base_url` and `form.model`, and clear any previous validation error. API key and default flags are untouched.
- Keep the existing manual form fields mounted and editable so tests and custom provider creation continue to work unchanged.
- Current documented defaults: DeepSeek (`https://api.deepseek.com`, `deepseek-flash`), Kimi (Moonshot CN, `https://api.moonshot.cn/v1`, `kimi-k3.1-pro`), OpenAI (`gpt-6.1-terra`), Qwen (`qwen-plus`), Zhipu (`glm-5.4`), SiliconFlow (`deepseek-ai/DeepSeek-V4.1-Flash`).
