import {
  resolveTenantDefaultLlmClient,
  type EncryptionKeyInput,
  type LlmClientResolver,
  type PlatformDatabase,
} from "@verqua/platform";

export interface TenantLlmResolverOptions {
  db: PlatformDatabase;
  encryptionKey: EncryptionKeyInput;
  fetchImpl?: typeof fetch;
}

/**
 * Builds the per-tenant LLM resolver backed by Admin → LLM Providers
 * (`llm_providers`). The resolver reads the tenant's usable default provider on
 * demand so changes apply without restarting the API process.
 */
export function createTenantLlmResolver(
  options: TenantLlmResolverOptions,
): LlmClientResolver {
  return (tenantId) =>
    resolveTenantDefaultLlmClient(
      options.db,
      options.encryptionKey,
      tenantId,
      options.fetchImpl ? { fetchImpl: options.fetchImpl } : {},
    );
}
