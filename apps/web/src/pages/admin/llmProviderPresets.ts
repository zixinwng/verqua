import type { LlmProvider } from "../../api/client";

export interface LlmProviderPreset {
  id: string;
  labelKey: string;
  nameKey: string;
  kind: LlmProvider["kind"];
  baseUrl: string;
  model: string;
}

/**
 * Built-in quick-fill templates for commonly used OpenAI-compatible providers.
 * Each preset only pre-fills the form; admins can still edit any field after choosing one.
 */
export const LLM_PROVIDER_PRESETS: readonly LlmProviderPreset[] = [
  {
    id: "openai",
    labelKey: "admin.llm.presets.openai",
    nameKey: "admin.llm.presets.names.openai",
    kind: "openai_compatible",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-6.1-terra",
  },
  {
    id: "deepseek",
    labelKey: "admin.llm.presets.deepseek",
    nameKey: "admin.llm.presets.names.deepseek",
    kind: "openai_compatible",
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-flash",
  },
  {
    id: "kimi",
    labelKey: "admin.llm.presets.kimi",
    nameKey: "admin.llm.presets.names.kimi",
    kind: "openai_compatible",
    baseUrl: "https://api.moonshot.cn/v1",
    model: "kimi-k3.1-pro",
  },
  {
    id: "opencode",
    labelKey: "admin.llm.presets.opencode",
    nameKey: "admin.llm.presets.names.opencode",
    kind: "openai_compatible",
    baseUrl: "https://opencode.ai/inference/openai/v1",
    model: "deepseek-v4.1-flash",
  },
  {
    id: "opencode_go",
    labelKey: "admin.llm.presets.opencodeGo",
    nameKey: "admin.llm.presets.names.opencodeGo",
    kind: "openai_compatible",
    baseUrl: "https://opencode.ai/inference/go/openai/v1",
    model: "deepseek-v4.1-flash",
  },
  {
    id: "qwen",
    labelKey: "admin.llm.presets.qwen",
    nameKey: "admin.llm.presets.names.qwen",
    kind: "openai_compatible",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-plus",
  },
  {
    id: "zhipu",
    labelKey: "admin.llm.presets.zhipu",
    nameKey: "admin.llm.presets.names.zhipu",
    kind: "openai_compatible",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    model: "glm-5.4",
  },
  {
    id: "siliconflow",
    labelKey: "admin.llm.presets.siliconflow",
    nameKey: "admin.llm.presets.names.siliconflow",
    kind: "openai_compatible",
    baseUrl: "https://api.siliconflow.cn/v1",
    model: "deepseek-ai/DeepSeek-V4.1-Flash",
  },
];
