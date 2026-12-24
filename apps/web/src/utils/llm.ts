import type { LlmProvider } from "../api/client";

export function hasUsableDefaultLlm(providers: LlmProvider[]): boolean {
  return providers.some((provider) => {
    if (!provider.is_default) return false;
    if (provider.kind === "workers_ai") return true;
    return Boolean(provider.base_url && provider.base_url.trim().length > 0) && provider.has_api_key;
  });
}
