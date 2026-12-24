# Spec Delta

## ADDED Requirements

### Requirement: LLM provider create dialog offers built-in common provider presets
The admin LLM provider create dialog SHALL provide a preset selector for commonly used OpenAI-compatible providers, including at least DeepSeek and Kimi (Moonshot), and selecting a preset MUST fill the provider name, provider kind (`openai_compatible`), base URL and recommended model while leaving all fields editable before submission.

#### Scenario: Selecting a preset fills the create form
- **WHEN** an admin opens the create LLM provider dialog and selects the DeepSeek or Kimi preset
- **THEN** the dialog fills the provider name, OpenAI-compatible kind, base URL and default model for that provider, and the fields remain editable

#### Scenario: Preset-created provider submits standard payload
- **WHEN** an admin selects a preset, enters an API key and saves
- **THEN** the web client submits a `POST /api/platform/llm-providers` payload containing the preset's name, `kind: "openai_compatible"`, `base_url`, `model` and the entered API key

#### Scenario: Manual creation remains available
- **WHEN** an admin does not select any preset
- **THEN** the dialog starts with blank provider fields and allows manual creation of OpenAI-compatible or Workers AI providers as before

### Requirement: Built-in LLM provider presets cover several common vendors
The built-in preset catalog SHALL include multiple commonly used vendors, including DeepSeek, Kimi (Moonshot), OpenAI, 通义千问 (DashScope), 智谱 GLM and 硅基流动 (SiliconFlow), with documented OpenAI-compatible base URLs and default model IDs, and user-facing preset labels/names MUST live in `locales/zh-CN.ts`.

#### Scenario: Preset catalog exposes required vendors
- **WHEN** the preset catalog is inspected
- **THEN** it contains distinct entries for DeepSeek and Kimi with their OpenAI-compatible base URLs and model IDs alongside other common providers
