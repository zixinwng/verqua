import { DOMWrapper, flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { ElInput, ElInputNumber, ElOption, ElSelect } from "element-plus";
import { vi } from "vitest";
import { nextTick, type Plugin } from "vue";
import { createI18n } from "vue-i18n";
import { createMemoryHistory, type Router } from "vue-router";
import App from "../App.vue";
import { ALL_MODULES, type EnabledModule } from "../api/client";
import enUS from "../locales/en-US";
import zhCN from "../locales/zh-CN";
import { createVerquaRouter } from "../router";
import { useAuthStore } from "../stores/auth";
import { useTenantStore } from "../stores/tenant";

export interface TestAppOptions {
  enabledModules?: EnabledModule[];
  authenticated?: boolean;
  role?: string;
}

export interface TestAppContext {
  pinia: ReturnType<typeof createPinia>;
  router: Router;
  i18n: Plugin;
  auth: ReturnType<typeof useAuthStore>;
  tenant: ReturnType<typeof useTenantStore>;
}

export function createTestApp(options: TestAppOptions = {}): TestAppContext {
  window.localStorage.clear();
  window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
  const pinia = createPinia();
  setActivePinia(pinia);
  const authenticated = options.authenticated ?? true;
  const auth = useAuthStore();
  if (authenticated) {
    auth.token = "test-token";
    auth.user = {
      id: "u1",
      email: "admin@example.com",
      name: "管理员",
      created_at: "2026-12-15T00:00:00.000Z",
    };
    auth.role = options.role ?? "admin";
    auth.loaded = true;
  }
  const tenant = useTenantStore();
  tenant.applyTenant({
    id: "tenant-1",
    slug: "demo",
    name: "演示租户",
    enabled_modules: options.enabledModules ?? [...ALL_MODULES],
    settings: {},
    created_at: "2026-12-15T00:00:00.000Z",
    updated_at: "2026-12-15T00:00:00.000Z",
  });
  const router = createVerquaRouter(createMemoryHistory());
  const i18n = createI18n({
    legacy: false,
    locale: "zh-CN",
    fallbackLocale: "zh-CN",
    messages: { "zh-CN": zhCN, "en-US": enUS },
  });
  return { pinia, router, i18n, auth, tenant };
}

export async function mountAt(ctx: TestAppContext, path: string): Promise<VueWrapper> {
  await ctx.router.push(path);
  await ctx.router.isReady();
  const wrapper = mount(App, {
    global: { plugins: [ctx.pinia, ctx.i18n, ctx.router] },
  });
  await flushPromises();
  return wrapper;
}

export interface MockRoute {
  status?: number;
  body?: unknown;
}

export function installFetchMock(
  handler: (url: string, init: RequestInit) => MockRoute | undefined,
) {
  const mock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.pathname + input.search : input.url;
    const result = handler(url, init);
    const status = result?.status ?? 200;
    if (status === 204) return new Response(null, { status });
    return new Response(JSON.stringify(result?.body ?? { items: [] }), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

export const defaultMockHandler = (url: string): MockRoute => {
  if (url.includes("/auth/me")) {
    return {
      body: {
        auth: { type: "session", userId: "u1", id: "u1", role: "admin" },
        user: { id: "u1", email: "admin@example.com", name: "管理员" },
        tenant: { id: "tenant-1", slug: "demo", name: "演示租户", enabled_modules: [...ALL_MODULES] },
        project_roles: [],
      },
    };
  }
  if (url.includes("/api/platform/tenant")) {
    return {
      body: { id: "tenant-1", slug: "demo", name: "演示租户", enabled_modules: [...ALL_MODULES] },
    };
  }
  if (
    url.includes("/ranking/endpoints") ||
    url.includes("/ranking/models") ||
    url.includes("/ranking/training-jobs")
  ) {
    return { body: { items: [] } };
  }
  if (url.includes("/suggest/projects/") && url.endsWith("/config")) {
    return {
      body: {
        item: {
          id: null,
          tenant_id: "tenant-1",
          project_id: "proj_demo_main",
          enabled: false,
          mode: "builtin",
          external_endpoint_url: null,
          provider_preset: "verqua_v1",
          has_auth_secret: false,
          transform_config: {},
          timeout_ms: 40,
          failure_policy: "fail_open",
          weights: { pv: 0.55, ctr: 0.25, manual: 0.2 },
          zero_result_guard_threshold: 0.5,
          lookback_days: 30,
          snapshot_count: 0,
          snapshot_version: null,
          snapshot_updated_at: null,
          last_health_status: null,
          last_latency_ms: null,
          last_checked_at: null,
          updated_at: null,
        },
      },
    };
  }
  if (url.includes("/suggest/projects/") && url.includes("/dictionary")) {
    return { body: { items: [], total: 0 } };
  }
  if (url.includes("/api/platform/projects")) {
    return {
      body: {
        items: [
          {
            id: "proj_demo_main",
            tenant_id: "tenant-1",
            slug: "main-search",
            name: "主搜",
            description: "默认搜索项目",
            primary_connector_id: "con_demo_main",
            staging_connector_id: null,
            field_mapping: {},
            status: "active",
            is_default: true,
            created_at: "2026-12-16T00:00:00.000Z",
            updated_at: "2026-12-16T00:00:00.000Z",
          },
        ],
      },
    };
  }
  if (url.includes("/api/rules/scope-options")) {
    return { body: { shops: [], categories: [] } };
  }
  if (url.includes("/api/rules/eligible-options")) {
    return {
      body: {
        pipelines: [
          {
            profile_id: null,
            slug: "default",
            name: "系统默认管线",
            version: "pl-default-v1",
            status: "system_preset",
            is_system_preset: true,
            tunables_by_stage: {},
          },
        ],
        rulesets: [],
      },
    };
  }
  if (url.includes("/api/rules/blocklist/active")) {
    return {
      body: {
        schema_version: "2.0",
        blocklist_version: "gb-v0",
        compiled_at: "2026-12-16T00:00:00.000Z",
        blocked_queries: [],
        blocked_items: [],
        blocked_categories: [],
        blocked_shops: [],
      },
    };
  }
  if (url.includes("/api/inbox/summary")) {
    return {
      body: {
        total_pending: 0,
        urgent_count: 0,
        counts: { guardrail: 0, release: 0, change_request: 0, autopilot: 0 },
        degraded_categories: [],
        updated_at: "2026-12-25T00:00:00.000Z",
      },
    };
  }
  if (url.includes("/api/inbox/items")) {
    return {
      body: {
        items: [],
        total: 0,
        counts: { guardrail: 0, release: 0, change_request: 0, autopilot: 0 },
        degraded_categories: [],
      },
    };
  }
  return { body: { items: [] } };
};

export function findElSelectControl(wrapper: VueWrapper, testId: string): VueWrapper | null {
  const root = wrapper.find(`[data-test="${testId}"]`);
  const selects = wrapper.findAllComponents(ElSelect);
  for (const candidate of selects) {
    if (candidate.attributes("data-test") === testId) return candidate;
  }
  if (root.exists()) {
    for (const candidate of selects) {
      if (candidate.element === root.element || root.element.contains(candidate.element)) {
        return candidate;
      }
    }
  }
  return null;
}

function findRootInDoc(wrapper: VueWrapper, testId: string) {
  const local = wrapper.find(`[data-test="${testId}"]`);
  if (local.exists()) return local;
  const globalEl = document.body.querySelector(`[data-test="${testId}"]`);
  return globalEl ? new DOMWrapper(globalEl) : local;
}

function findInputComponentForControl(wrapper: VueWrapper, testId: string) {
  for (const Comp of [ElInput, ElInputNumber]) {
    for (const candidate of wrapper.findAllComponents(Comp)) {
      if (candidate.attributes("data-test") === testId) return candidate;
      const inner = candidate.find("input, textarea");
      if (inner.exists() && inner.attributes("data-test") === testId) return candidate;
    }
  }
  return null;
}

/**
 * Set a form control value by data-test regardless of whether it is rendered as a
 * native input/select or an Element Plus ElInput/ElSelect/ElInputNumber (including
 * teleported dialogs).
 */
export async function setControlValue(
  wrapper: VueWrapper,
  testId: string,
  value: unknown,
): Promise<void> {
  const root = findRootInDoc(wrapper, testId);
  if (root.exists()) {
    const tag = root.element.tagName;
    if (tag === "SELECT") {
      await root.setValue(value as string);
      await flushPromises();
      return;
    }
    if (tag === "INPUT" || tag === "TEXTAREA") {
      const input = root.element as HTMLInputElement;
      if (input.type === "checkbox" || input.type === "radio") {
        await root.setValue(value as boolean);
      } else {
        await root.setValue(String(value ?? ""));
      }
      await flushPromises();
      return;
    }
  }

  const select = findElSelectControl(wrapper, testId);
  if (select) {
    select.vm.$emit("update:modelValue", value);
    select.vm.$emit("change", value);
    await nextTick();
    await flushPromises();
    return;
  }

  const inputComp = findInputComponentForControl(wrapper, testId);
  if (inputComp) {
    await inputComp.find("input, textarea").setValue(String(value ?? ""));
    await nextTick();
    await flushPromises();
    return;
  }

  if (root.exists()) {
    const innerInput = root.find("input, textarea");
    if (innerInput.exists()) {
      const input = innerInput.element as HTMLInputElement;
      if (input.type === "checkbox" || input.type === "radio") {
        await innerInput.setValue(value as boolean);
      } else {
        await innerInput.setValue(String(value ?? ""));
      }
      await nextTick();
      await flushPromises();
      return;
    }
  }

  throw new Error(`setControlValue: control "${testId}" not found or unsupported`);
}

/** Read the current model value of a native input/select or Element Plus control. */
export function controlValue(wrapper: VueWrapper, testId: string): unknown {
  const root = findRootInDoc(wrapper, testId);
  if (root.exists()) {
    const tag = root.element.tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") {
      const input = root.element as HTMLInputElement;
      if (input.type === "checkbox") return input.checked;
      return input.value;
    }
  }
  const select = findElSelectControl(wrapper, testId);
  if (select) return (select.props() as Record<string, unknown>).modelValue;
  const inputComp = findInputComponentForControl(wrapper, testId);
  if (inputComp) {
    return (inputComp.find("input, textarea").element as HTMLInputElement).value;
  }
  if (root.exists()) {
    const innerInput = root.find("input, textarea");
    if (innerInput.exists()) {
      const input = innerInput.element as HTMLInputElement;
      if (input.type === "checkbox") return input.checked;
      return input.value;
    }
  }
  return undefined;
}


export function controlOptions(
  wrapper: VueWrapper,
  testId: string,
): Array<{ value: unknown; label: string }> {
  const select = findElSelectControl(wrapper, testId);
  if (select) {
    return select.findAllComponents(ElOption).map((opt) => ({
      value: opt.props("value"),
      label: String(opt.props("label") ?? opt.props("value") ?? ""),
    }));
  }
  const root = findRootInDoc(wrapper, testId);
  if (root.exists() && root.element.tagName === "SELECT") {
    return Array.from(root.element.querySelectorAll("option")).map((opt) => ({
      value: opt.value,
      label: opt.textContent ?? "",
    }));
  }
  return [];
}
