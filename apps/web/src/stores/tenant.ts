import { defineStore } from "pinia";
import { computed, ref } from "vue";
import {
  ALL_MODULES,
  platformApi,
  type EnabledModule,
  type Tenant,
} from "../api/client";

const ENABLED_MODULES_KEY = "verqua.session.enabled_modules";

function readCachedModules(): EnabledModule[] | null {
  try {
    const raw = window.localStorage.getItem(ENABLED_MODULES_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((m) => (ALL_MODULES as readonly string[]).includes(String(m)))) {
      return parsed as EnabledModule[];
    }
  } catch {
    // ignore corrupted cache
  }
  return null;
}

function writeCachedModules(modules: EnabledModule[]): void {
  try {
    window.localStorage.setItem(ENABLED_MODULES_KEY, JSON.stringify(modules));
  } catch {
    // storage unavailable
  }
}

export const useTenantStore = defineStore("tenant", () => {
  const tenant = ref<Tenant | null>(null);
  const enabledModules = ref<EnabledModule[]>(readCachedModules() ?? [...ALL_MODULES]);
  const loaded = ref(false);
  const loading = ref(false);
  const error = ref<string | null>(null);

  const tenantName = computed(() => tenant.value?.name ?? "");
  const tenantSlug = computed(() => tenant.value?.slug ?? "");

  function applyTenant(next: Tenant) {
    tenant.value = next;
    enabledModules.value = [...next.enabled_modules];
    loaded.value = true;
    writeCachedModules(enabledModules.value);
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
      // Keep cached modules so the UI still renders while offline; mark loaded
      // only if we have a cache to avoid blocking every navigation on failure.
      if (readCachedModules()) loaded.value = true;
    } finally {
      loading.value = false;
    }
  }

  function isModuleEnabled(module: EnabledModule): boolean {
    return enabledModules.value.includes(module);
  }

  async function setEnabledModules(next: EnabledModule[]): Promise<Tenant> {
    const unique = ALL_MODULES.filter((module) => next.includes(module));
    const updated = await platformApi.updateModules(unique);
    applyTenant(updated);
    return updated;
  }

  async function toggleModule(module: EnabledModule, enabled: boolean): Promise<Tenant> {
    const next = enabled
      ? [...enabledModules.value, module]
      : enabledModules.value.filter((item) => item !== module);
    return setEnabledModules(next);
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
    setEnabledModules,
    toggleModule,
    reset,
  };
});
