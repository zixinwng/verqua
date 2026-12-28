import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DOMWrapper, type VueWrapper } from "@vue/test-utils";
import {
  createTestApp,
  defaultMockHandler,
  installFetchMock,
  mountAt,
  setControlValue,
} from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function findInPageOrBody(wrapper: VueWrapper, testId: string): Element {
  const local = wrapper.find(`[data-test="${testId}"]`);
  if (local.exists()) return local.element;
  const globalEl = document.body.querySelector(`[data-test="${testId}"]`);
  expect(globalEl, `missing ${testId}`).not.toBeNull();
  return globalEl!;
}

async function clickTestId(wrapper: VueWrapper, testId: string) {
  await new DOMWrapper(findInPageOrBody(wrapper, testId)).trigger("click");
  await flushPromises();
}

describe("personalization console page", () => {
  it("renders aligned H1/sidebar label, applies preset and saves settings, creates provider via dialog", async () => {
    const putBodies: Array<Record<string, unknown>> = [];
    const postProviderBodies: Array<Record<string, unknown>> = [];
    installFetchMock((url, init) => {
      if (url.includes("/api/personalization/") && url.endsWith("/settings")) {
        if (init.method === "PUT") {
          putBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        }
        return {
          body: {
            item: {
              tenant_id: "t1",
              project_id: "proj_demo_main",
              mode: "builtin_lightweight",
              profile_merge_mode: "merge",
              active_provider_id: null,
              builtin_enabled: true,
              ttl_days: 30,
              config: {
                mode: "builtin_lightweight",
                blend_weight: init.method === "PUT" ? 0.35 : 0.2,
                min_base_score_ratio: 0.55,
                max_rank_boost: 10,
                exact_intent_guard: true,
                exact_intent_factor: 0.25,
                category_weight: 0.35,
                brand_weight: 0.35,
                price_band_weight: 0.15,
                session_intent_weight: 0.15,
                purchased_demote_weight: 0,
                profile_merge_mode: "merge",
                builtin_fallback: true,
              },
              updated_at: "2026-12-28T00:00:00.000Z",
            },
          },
        };
      }
      if (url.includes("/api/personalization/") && url.endsWith("/providers")) {
        if (init.method === "POST") {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          postProviderBodies.push(body);
          return {
            body: {
              item: {
                id: "ppv_new",
                name: body.name,
                mode: body.mode,
                endpoint_url: body.endpoint_url,
                has_auth_secret: false,
                timeout_ms: 40,
                cache_ttl_sec: 60,
                failure_policy: "fail_open",
                status: "active",
                last_health_status: null,
                last_latency_ms: null,
                last_checked_at: null,
                created_at: "2026-12-28T00:00:00.000Z",
                updated_at: "2026-12-28T00:00:00.000Z",
              },
            },
          };
        }
        return { body: { items: [] } };
      }
      if (url.includes("/api/personalization/presets")) {
        return { body: { items: {} } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/personalization");
    await flushPromises();

    expect(wrapper.find("h1").text()).toBe("个性化配置");
    expect(wrapper.find('[data-test="nav-item-rules-personalization"]').classes()).toContain("is-active");

    await wrapper.find('[data-test="preset-balanced"]').trigger("click");
    expect(wrapper.find('[data-test="blend-weight-value"]').text()).toBe("0.35");
    await wrapper.find('[data-test="save-settings-btn"]').trigger("click");
    await flushPromises();
    expect(putBodies.length).toBe(1);
    expect(putBodies[0]).toMatchObject({
      mode: "builtin_lightweight",
      config: { blend_weight: 0.35 },
    });

    await clickTestId(wrapper, "add-provider-btn");
    await setControlValue(wrapper, "provider-name-input", "My HTTP Profile");
    await clickTestId(wrapper, "provider-dialog-save");
    expect(postProviderBodies.length).toBe(1);
    expect(postProviderBodies[0]).toMatchObject({
      name: "My HTTP Profile",
      mode: "external_http",
    });
    wrapper.unmount();
  });

  it("shows built-in profile empty state (known:false) instead of fabricated zeros on profiles tab", async () => {
    installFetchMock((url) => {
      if (url.includes("/profiles/stats")) {
        return {
          body: {
            source: "tel_user_profiles",
            known: false,
            updated_at: null,
            total_profiles: 0,
            cold_start_count: 0,
            warm_count: 0,
            active_count: 0,
            cold_start_ratio: null,
            warm_ratio: null,
            active_ratio: null,
            profile_coverage: null,
            ttl_days: 30,
            builtin_enabled: true,
          },
        };
      }
      if (url.includes("/api/personalization/")) return { body: { items: [] } };
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/personalization");
    await flushPromises();
    const tabs = wrapper.findAll('[role="tab"]');
    expect(tabs.length).toBeGreaterThanOrEqual(2);
    await tabs[2]!.trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="profile-stats-empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="profile-stats-empty"]').text()).toContain("尚未积累内置用户画像");
    wrapper.unmount();
  });

  it("opens multi-persona compare dialog from sandbox and renders rank deltas and reasons", async () => {
    let compareBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      if (url.includes("/sandbox/personalization-compare")) {
        compareBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          body: {
            mode: "personas",
            query: "跑鞋",
            baseline_key: "anonymous",
            columns: [
              {
                key: "anonymous",
                label: "Anonymous",
                items: [{ item_id: "nike_1", title: "Nike Shoe", rank: 1, score: 100 }],
                total: 1,
                pipeline_id: "default",
                pipeline_version: "pl-default-v1",
                stage_traces: [],
                personalization_items: [],
              },
              {
                key: "persona:0",
                label: "Asics Runner",
                items: [
                  { item_id: "asics_1", title: "Asics Shoe", rank: 1, score: 80 },
                  { item_id: "nike_1", title: "Nike Shoe", rank: 2, score: 100 },
                ],
                total: 2,
                pipeline_id: "default",
                pipeline_version: "pl-default-v1",
                stage_traces: [],
                personalization_items: [
                  {
                    item_id: "asics_1",
                    base_rank: 2,
                    final_rank: 1,
                    rank_delta: 1,
                    base_score: 90,
                    personalization_score: 0.4,
                    personalization_delta: 0.2,
                    personalization_reasons: ["brand_affinity:Asics(+0.35)"],
                  },
                ],
              },
            ],
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/sandbox");
    await flushPromises();

    const openBtn = wrapper.find('[data-test="open-persona-compare"]');
    expect(openBtn.exists()).toBe(true);
    await openBtn.trigger("click");
    await flushPromises();

    expect(findInPageOrBody(wrapper, "persona-compare-dialog")).toBeTruthy();
    await setControlValue(wrapper, "compare-query-input", "跑鞋");
    await clickTestId(wrapper, "run-persona-compare");

    expect(compareBody).not.toBeNull();
    expect(compareBody!.mode).toBe("personas");
    expect((compareBody!.personas as unknown[]).length).toBe(1);

    const colHtml = findInPageOrBody(wrapper, "compare-column-persona:0").textContent ?? "";
    expect(colHtml).toContain("↑1");
    expect(colHtml).toContain("brand_affinity:Asics(+0.35)");
    wrapper.unmount();
  });

  it("manages personas in the middle Persona library tab via generate and create dialog", async () => {
    let generateCalled = false;
    let createdBody: Record<string, unknown> | null = null;
    let listCount = 1;
    const basePersona = (id: string, name: string) => ({
      id,
      tenant_id: "t1",
      project_id: "proj_demo_main",
      name,
      description: null,
      cohort: "active",
      profile: { source: "request_inline", preferred_brands: [{ key: "Asics", weight: 1 }], preferred_categories: [], tags: [] },
      realtime_events: [],
      source: "manual",
      user_id_hash: null,
      created_at: "2026-12-28T00:00:00.000Z",
      updated_at: "2026-12-28T00:00:00.000Z",
    });
    installFetchMock((url, init) => {
      if (url.endsWith("/personas/generate")) {
        generateCalled = true;
        listCount = 9;
        return { body: { items: Array.from({ length: 8 }, (_, i) => basePersona(`gen_${i}`, `AI 画像${i}`)) } };
      }
      if (url.endsWith("/personas") || url.includes("/personas?")) {
        if (init.method === "POST") {
          createdBody = JSON.parse(String(init.body)) as Record<string, unknown>;
          listCount += 1;
          return { body: { item: basePersona("new_p", String(createdBody.name)) } };
        }
        return {
          body: {
            items: listCount === 1
              ? [basePersona("p_1", "初始画像")]
              : Array.from({ length: listCount }, (_, i) => basePersona(`p_${i}`, `画像${i}`)),
          },
        };
      }
      if (url.includes("/api/personalization/")) return { body: { items: [] } };
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/personalization");
    await flushPromises();
    const tabs = wrapper.findAll('[role="tab"]');
    await tabs[1]!.trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="persona-library-panel"]').exists()).toBe(true);
    await wrapper.find('[data-test="generate-personas-btn"]').trigger("click");
    await flushPromises();
    expect(generateCalled).toBe(true);

    await wrapper.find('[data-test="new-persona-btn"]').trigger("click");
    await flushPromises();
    await setControlValue(wrapper, "persona-name-input", "自定义跑鞋党");
    await setControlValue(wrapper, "persona-brands-input", "Asics, Saucony");
    await clickTestId(wrapper, "persona-dialog-save");

    expect(createdBody).not.toBeNull();
    expect(createdBody!.name).toBe("自定义跑鞋党");
    const profile = createdBody!.profile as { preferred_brands: Array<{ key: string }> };
    expect(profile.preferred_brands.map((b) => b.key)).toEqual(["Asics", "Saucony"]);
    wrapper.unmount();
  });

});
