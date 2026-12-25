import { defineStore } from "pinia";
import { computed, ref } from "vue";
import {
  ALL_MODULES,
  platformApi,
  type EnabledModule,
  type Tenant,
} from "../api/client";

export const useTenantStore = defineStore("tenant", () => {
  const tenant = ref<Tenant | null>(null);
  const enabledModules = ref<EnabledModule[]>([...ALL_MODULES]);
  const loaded = ref(false);
  const loading = ref(false);
  const error = ref<string | null>(null);

  const tenantName = computed(() => tenant.value?.name ?? "");
  const tenantSlug = computed(() => tenant.value?.slug ?? "");

  function applyTenant(next: Tenant) {
    tenant.value = next;
    enabledModules.value = [...ALL_MODULES];
    loaded.value = true;
  }

  async function load(force = false): Promise<void> {
    if (loading.value) return;
    if (loaded.value && !force) return;
    loading.value = true;
    error.value = null;
    try {
      const next = await platformApi.getTenant();
      applyTenant(next);
    } catch (err) {
      error.value = err instanceof Error ? err.message : "tenant_load_failed";
    } finally {
      loading.value = false;
    }
  }

  /** Core quality loop modules are always enabled; AI capabilities are managed per project. */
  function isModuleEnabled(_module: EnabledModule): boolean {
    return true;
  }

  function reset() {
    tenant.value = null;
    enabledModules.value = [...ALL_MODULES];
    loaded.value = false;
    loading.value = false;
    error.value = null;
  }

  return {
    tenant,
    enabledModules,
    loaded,
    loading,
    error,
    tenantName,
    tenantSlug,
    applyTenant,
    load,
    isModuleEnabled,
    reset,
  };
});
