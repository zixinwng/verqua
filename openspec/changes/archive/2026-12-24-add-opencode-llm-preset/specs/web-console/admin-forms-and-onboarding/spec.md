# Spec Delta

## MODIFIED Requirements

### Requirement: Built-in LLM provider presets cover several common vendors
The built-in preset catalog SHALL include multiple commonly used vendors, including DeepSeek, Kimi (Moonshot), OpenCode, OpenAI, 通义千问 (DashScope), 智谱 GLM and 硅基流动 (SiliconFlow), with documented OpenAI-compatible base URLs and default model IDs, and user-facing preset labels/names MUST live in `locales/zh-CN.ts`.

#### Scenario: Preset catalog exposes required vendors
- **WHEN** the preset catalog is inspected
- **THEN** it contains distinct entries for DeepSeek, Kimi and OpenCode with their OpenAI-compatible base URLs and model IDs alongside other common providers

#### Scenario: Selecting OpenCode fills the create form
- **WHEN** an admin opens the create LLM provider dialog and selects the OpenCode preset
- **THEN** the dialog fills provider name `OpenCode`, kind `openai_compatible`, base URL `https://opencode.ai/inference/openai/v1` and model `deepseek-v4.1-flash`, while fields remain editable
