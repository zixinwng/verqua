import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { flushPromises, DOMWrapper, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createTestApp,
  defaultMockHandler,
  installFetchMock,
  mountAt,
} from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function field(wrapper: VueWrapper, testId: string): DOMWrapper<Element> {
  const root = wrapper.find(`[data-test="${testId}"]`);
  expect(root.exists(), `missing field ${testId}`).toBe(true);
  const tag = root.element.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return root;
  const inner = root.find("input, textarea, select");
  if (inner.exists()) return inner;
  return root;
}

async function setField(wrapper: VueWrapper, testId: string, value: string | boolean) {
  await field(wrapper, testId).setValue(value);
}

async function click(wrapper: VueWrapper, testId: string) {
  const root = wrapper.find(`[data-test="${testId}"]`);
  expect(root.exists(), `missing clickable ${testId}`).toBe(true);
  await root.trigger("click");
}

function inputValue(wrapper: VueWrapper, testId: string): string {
  return (field(wrapper, testId).element as HTMLInputElement).value;
}

const layerFixture = {
  id: "layer-1",
  tenant_id: "tenant-1",
  name: "默认实验层",
  description: "搜索主链路流量层",
  salt: "0123456789abcdef",
  allocation_version: 0,
  created_at: "2026-12-15T08:00:00.000Z",
  updated_at: "2026-12-15T08:00:00.000Z",
};

const querySetFixture = {
  id: "qs-1",
  tenant_id: "tenant-1",
  project_id: "proj_demo_main",
  name: "核心查询集",
  slug: "core",
  kind: "head",
  version: 3,
  description: null,
  item_count: 10,
  created_at: "2026-12-15T08:00:00.000Z",
  updated_at: "2026-12-15T08:00:00.000Z",
};

const planResponse = {
  source: "heuristic",
  degraded: true,
  degraded_reason: "not_configured",
  plan: {
    name: "同义词策略实验",
    hypothesis: "验证同义词规则对搜索点击率的提升",
    assignment_unit: "user",
    traffic_share: 20,
    variants: [
      { key: "control", name: "对照组", share: 50, is_control: true, ruleset_version: null },
      {
        key: "treatment",
        name: "实验组",
        share: 50,
        is_control: false,
        ruleset_version: "rp-main-v1",
      },
    ],
    primary_metric_id: "ctr",
    guardrail_metric_ids: ["zero_result_rate"],
    guardrail_zero_result_max: 0.08,
    analysis: {
      alpha: 0.05,
      power: 0.8,
      mde_rel: 0.05,
      variance_reduction: "none",
      multiple_testing: "holm",
    },
    rationale: ["规则引擎生成实验草案，请人工复核"],
    risks: ["未结合历史实验数据"],
  },
};

describe("Experiments new page UX", () => {
  it("renders middle-dot separators in plan details, assignment unit, variants and query set options", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/experiments/layers") && method === "GET") {
        return { body: { items: [layerFixture] } };
      }
      if (url.startsWith("/api/platform/query-sets") && method === "GET") {
        return { body: { items: [querySetFixture] } };
      }
      if (url === "/api/experiments/ai/plan" && method === "POST") {
        return { body: planResponse };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/new");
    await flushPromises();

    const querySetSelect = wrapper.find('[data-test="experiment-query-set-import"]');
    expect(querySetSelect.text()).toContain("核心查询集 · v3 (head)");
    expect(querySetSelect.text()).not.toContain("路");

    await setField(wrapper, "experiment-goal", "验证同义词规则对搜索点击率的提升");
    await click(wrapper, "experiment-plan-button");
    await flushPromises();

    const planText = wrapper.find('[data-test="experiment-plan-result"]').text();
    expect(planText).toContain("heuristic · 规则引擎");
    expect(planText).toContain("user · 用户");
    expect(planText).toContain("control · 对照组 · 50% · 对照组");
    expect(planText).toContain("treatment · 实验组 · 50%");
    expect(planText).not.toContain("路");

    const source = readFileSync(
      resolve(process.cwd(), "src/pages/experiments/ExperimentsNewPage.vue"),
      "utf8",
    );
    expect(source).toContain("joinWithSeparator");
    expect(source).not.toContain("路");
    expect(source).not.toContain("·");
  });

  it("applies an AI plan and keeps raw bucket range and percentage controls in sync", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/experiments/layers") && method === "GET") {
        return { body: { items: [layerFixture] } };
      }
      if (url === "/api/experiments/ai/plan" && method === "POST") {
        return { body: planResponse };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/new");
    await flushPromises();

    await setField(wrapper, "experiment-goal", "验证同义词规则对搜索点击率的提升");
    await click(wrapper, "experiment-plan-button");
    await flushPromises();
    await click(wrapper, "experiment-apply-plan");
    await flushPromises();

    expect(inputValue(wrapper, "experiment-range-start")).toBe("0");
    expect(inputValue(wrapper, "experiment-range-end")).toBe("2000");
    expect(inputValue(wrapper, "experiment-range-start-pct")).toBe("0");
    expect(inputValue(wrapper, "experiment-range-end-pct")).toBe("20");
    expect(inputValue(wrapper, "experiment-range-start-slider")).toBe("0");
    expect(inputValue(wrapper, "experiment-range-end-slider")).toBe("20");
  });

  it("converts percentage inputs and sliders to submitted bucket ranges and back from raw edits", async () => {
    let createBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/experiments/layers") && method === "GET") {
        return { body: { items: [layerFixture] } };
      }
      if (url === "/api/experiments/experiments" && method === "POST" && init.body) {
        createBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return { status: 201, body: { id: "exp-new" } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/new");
    await flushPromises();

    for (const section of [
      "experiment-section-basic",
      "experiment-section-traffic",
      "experiment-section-variants",
      "experiment-section-guardrails",
    ]) {
      expect(wrapper.find(`[data-test="${section}"]`).exists()).toBe(true);
    }
    expect(wrapper.findAll(".sl-card .sl-card")).toHaveLength(0);
    const variantRow = wrapper.find('[data-test="experiment-variant-row-0"]');
    expect(variantRow.classes()).toContain("sl-surface-muted");
    expect(variantRow.find(".sl-card").exists()).toBe(false);
    expect(wrapper.find('[data-test="experiment-variant-pipeline-0"]').classes()).not.toContain(
      "sl-card",
    );

    const rangeControl = wrapper.find('[data-test="experiment-range-percentage"]');
    expect(rangeControl.classes()).toContain("percent-range-control");
    expect(rangeControl.find('[data-test="experiment-range-start-pct"]').exists()).toBe(true);
    expect(rangeControl.find('[data-test="experiment-range-end-pct"]').exists()).toBe(true);
    expect(rangeControl.find('[data-test="experiment-range-start-slider"]').exists()).toBe(true);
    expect(rangeControl.find('[data-test="experiment-range-end-slider"]').exists()).toBe(true);
    expect(rangeControl.find('[data-test="experiment-range-conversion"]').exists()).toBe(true);

    expect(inputValue(wrapper, "experiment-range-start-pct")).toBe("0");
    expect(inputValue(wrapper, "experiment-range-end-pct")).toBe("100");
    expect(inputValue(wrapper, "experiment-range-start-slider")).toBe("0");
    expect(inputValue(wrapper, "experiment-range-end-slider")).toBe("100");

    const advanced = wrapper.find('[data-test="experiment-range-advanced"]');
    expect(advanced.exists()).toBe(true);
    expect(advanced.element.tagName).toBe("DETAILS");
    expect(advanced.attributes("open")).toBeUndefined();

    const querySetAdvanced = wrapper.find('[data-test="experiment-query-set-advanced"]');
    expect(querySetAdvanced.element.tagName).toBe("DETAILS");
    expect(querySetAdvanced.classes()).toContain("sl-advanced-json");
    expect(querySetAdvanced.attributes("open")).toBeUndefined();
    expect(querySetAdvanced.find('[data-test="experiment-query-set"]').exists()).toBe(true);

    const variantAdvanced = wrapper.find('[data-test="experiment-variant-advanced-0"]');
    expect(variantAdvanced.element.tagName).toBe("DETAILS");
    expect(variantAdvanced.classes()).toContain("sl-advanced-json");
    expect(variantAdvanced.attributes("open")).toBeUndefined();
    expect(
      variantAdvanced
        .find('[data-test="experiment-variant-algorithm-params-0"]')
        .exists(),
    ).toBe(true);

    await setField(wrapper, "experiment-range-end-pct", "25");
    expect(inputValue(wrapper, "experiment-range-end")).toBe("2500");
    expect(inputValue(wrapper, "experiment-range-end-slider")).toBe("25");

    await setField(wrapper, "experiment-range-start-pct", "10");
    expect(inputValue(wrapper, "experiment-range-start")).toBe("1000");
    expect(inputValue(wrapper, "experiment-range-start-slider")).toBe("10");

    await setField(wrapper, "experiment-range-end", "3500");
    expect(inputValue(wrapper, "experiment-range-end-pct")).toBe("35");
    expect(inputValue(wrapper, "experiment-range-end-slider")).toBe("35");

    await setField(wrapper, "experiment-range-end-slider", "40");
    expect(inputValue(wrapper, "experiment-range-end")).toBe("4000");
    expect(inputValue(wrapper, "experiment-range-end-pct")).toBe("40");

    await setField(wrapper, "experiment-layer", "layer-1");
    await setField(wrapper, "experiment-name", "流量比例实验");
    await click(wrapper, "experiment-create-button");
    await flushPromises();

    expect(createBody).not.toBeNull();
    expect(createBody).toMatchObject({
      name: "流量比例实验",
      range_start: 1000,
      range_end: 4000,
    });
  });
});
