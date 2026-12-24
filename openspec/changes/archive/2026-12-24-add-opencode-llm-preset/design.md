# Design

## Context

OpenCode Console (formerly OpenCode Zen) serves an OpenAI-compatible Chat Completions API from `https://opencode.ai/inference/openai/v1`. It can use Verqua's existing `openai_compatible` client without backend changes.

## Goals / Non-Goals

**Goals:**
- Add an `opencode` preset alongside OpenAI, DeepSeek, Kimi, 通义千问, 智谱 GLM and 硅基流动.
- Keep preset labels/names in `locales/zh-CN.ts`.

**Non-Goals:**
- No separate `opencode_go` subscription preset or provider kind.
- No backend schema or API changes.

## Decisions

- Append an `opencode` entry to `LLM_PROVIDER_PRESETS` with `baseUrl: "https://opencode.ai/inference/openai/v1"` and default model `deepseek-v4.1-flash`.
- Expose its label/name through `admin.llm.presets.opencode` and `admin.llm.presets.names.opencode`.
