import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import SandboxPersonaCompareDialog from "./components/rules/SandboxPersonaCompareDialog.vue";
import { i18n } from "./i18n";
import { installFetchMock } from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("SandboxPersonaCompareDialog model tracks", () => {
  it("supports models radio option, requires external slug and posts models compare body", async () => {
    i18n.global.locale.value = "zh-CN";
    const bodies: Array<Record<string, unknown>> = [];
    installFetchMock((url, init) => {
      if (url.includes("/rules/sandbox/personalization-compare")) {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return {
          body: {
            mode: "models",
            query: "跑鞋",
            baseline_key: "generic",
            columns: [
              { key: "generic", label: "Generic Rank", items: [{ item_id: "nike_1", title: "Nike", rank: 1 }], personalization_items: [] },
              { key: "external", label: "External", items: [{ item_id: "adidas_1", title: "Adidas", rank: 1 }], personalization_items: [{ item_id: "adidas_1", rank_delta: 2, personalization_delta: 1, base_score: 1, final_score: 2, personalization_reasons: [] }] },
              { key: "builtin", label: "Builtin", items: [{ item_id: "asics_1", title: "Asics", rank: 1 }], personalization_items: [] },
            ],
          },
        };
      }
      return { body: {} };
    });

    const wrapper = mount(SandboxPersonaCompareDialog, {
      props: { modelValue: true, query: "跑鞋", projectId: "p1" },
      global: { plugins: [i18n] },
      attachTo: document.body,
    });
    await flushPromises();

    const radios = wrapper.findAll('input[type="radio"]');
    const modelsRadio = radios.find((r) => (r.element as HTMLInputElement).value === "models");
    expect(modelsRadio).toBeTruthy();
    await modelsRadio!.setValue(true);
    await flushPromises();
    expect(wrapper.find('[data-test="compare-models-options"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="run-persona-compare"]').attributes("disabled")).toBeDefined();

    const slugInput = wrapper.find('[data-test="compare-external-slug-input"] input');
    const target = slugInput.exists() ? slugInput : wrapper.find('[data-test="compare-external-slug-input"]');
    await target.setValue("ext_pers_rerank");
    await flushPromises();
    expect(wrapper.find('[data-test="run-persona-compare"]').attributes("disabled")).toBeUndefined();

    await wrapper.find('[data-test="run-persona-compare"]').trigger("click");
    await flushPromises();

    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      mode: "models",
      external_endpoint_slug: "ext_pers_rerank",
      query: "跑鞋",
    });
    expect(wrapper.find('[data-test="compare-column-external"]').exists()).toBe(true);
    wrapper.unmount();
  });
});
