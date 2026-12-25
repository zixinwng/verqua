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

function displayNone(wrapper: VueWrapper, testId: string): boolean {
  const root = wrapper.find(`[data-test="${testId}"]`);
  expect(root.exists(), `missing element ${testId}`).toBe(true);
  return (root.element as HTMLElement).style.display === "none";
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
      resolve(process.cwd(), "src/components/experiments/ExperimentCreateDialog.vue"),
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

    expect(wrapper.find('[data-test="experiment-mode-manual"]').classes()).toContain("is-active");
    expect(displayNone(wrapper, "experiment-ai-panel")).toBe(true);
    expect(displayNone(wrapper, "experiment-wizard-panel-3")).toBe(false);
    expect(wrapper.find('[data-test="experiment-plan-applied-hint"]').exists()).toBe(true);
    expect(displayNone(wrapper, "experiment-create-button")).toBe(false);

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

    const dialogBody = wrapper.find('[data-test="experiment-new-dialog"]');
    expect(dialogBody.exists()).toBe(true);
    expect(dialogBody.element.closest(".el-dialog")?.getAttribute("style") ?? "").toContain(
      "820px",
    );
    expect(dialogBody.element.closest(".el-drawer")).toBeNull();
    expect(dialogBody.findAll(".sl-card")).toHaveLength(0);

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
    await click(wrapper, "experiment-mode-manual");
    await click(wrapper, "experiment-wizard-step-3");
    await click(wrapper, "experiment-create-button");
    await flushPromises();

    expect(createBody).not.toBeNull();
    expect(createBody).toMatchObject({
      name: "流量比例实验",
      range_start: 1000,
      range_end: 4000,
    });
  });

  it("opens in a centered 820px dialog with an AI-first screen and a three-step manual wizard", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/experiments/layers") && method === "GET") {
        return { body: { items: [layerFixture] } };
      }
      if (url.startsWith("/api/platform/query-sets") && method === "GET") {
        return { body: { items: [querySetFixture] } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/new");
    await flushPromises();

    expect(ctx.router.currentRoute.value.path).toBe("/experiments/list");
    expect(wrapper.find('[data-test="experiments-list-page"]').exists()).toBe(true);
    const dialogBody = wrapper.find('[data-test="experiment-new-dialog"]');
    expect(dialogBody.exists()).toBe(true);
    const elDialog = dialogBody.element.closest(".el-dialog");
    expect(elDialog).not.toBeNull();
    expect(elDialog?.getAttribute("style") ?? "").toContain("820px");
    expect(elDialog?.closest(".el-drawer")).toBeNull();
    expect(document.body.querySelector(".el-drawer")).toBeNull();

    expect(wrapper.find('[data-test="experiment-mode-ai"]').classes()).toContain("is-active");
    expect(wrapper.find('[data-test="experiment-mode-ai"]').attributes("aria-selected")).toBe(
      "true",
    );
    expect(wrapper.find('[data-test="experiment-mode-manual"]').attributes("aria-selected")).toBe(
      "false",
    );
    expect(displayNone(wrapper, "experiment-ai-panel")).toBe(false);
    expect(displayNone(wrapper, "experiment-manual-panel")).toBe(true);
    const aiControls = wrapper
      .find('[data-test="experiment-section-ai"]')
      .findAll("input, textarea, select");
    expect(aiControls).toHaveLength(3);
    expect(wrapper.find('[data-test="experiment-goal"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="experiment-ruleset-version"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="experiment-primary-metric"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="experiment-create-button"]').exists()).toBe(false);

    await setField(wrapper, "experiment-goal", "验证同义词召回");
    await click(wrapper, "experiment-mode-manual");
    expect(displayNone(wrapper, "experiment-ai-panel")).toBe(true);
    expect(displayNone(wrapper, "experiment-manual-panel")).toBe(false);
    expect(wrapper.find('[data-test="experiment-mode-manual"]').classes()).toContain("is-active");
    expect(displayNone(wrapper, "experiment-wizard-panel-1")).toBe(false);
    expect(displayNone(wrapper, "experiment-wizard-panel-2")).toBe(true);
    expect(displayNone(wrapper, "experiment-wizard-panel-3")).toBe(true);
    expect(wrapper.find('[data-test="experiment-wizard-progress"]').text()).toBe("第 1 步，共 3 步");
    expect(
      wrapper
        .find('[data-test="experiment-wizard-panel-1"]')
        .find('[data-test="experiment-section-basic"]')
        .exists(),
    ).toBe(true);
    expect(
      wrapper
        .find('[data-test="experiment-wizard-panel-1"]')
        .find('[data-test="experiment-section-traffic"]')
        .exists(),
    ).toBe(true);
    expect(
      wrapper
        .find('[data-test="experiment-wizard-panel-1"]')
        .find('[data-test="experiment-section-variants"]')
        .exists(),
    ).toBe(false);
    expect(displayNone(wrapper, "experiment-wizard-prev")).toBe(true);
    expect(displayNone(wrapper, "experiment-wizard-next")).toBe(false);

    await click(wrapper, "experiment-wizard-next");
    expect(displayNone(wrapper, "experiment-wizard-panel-1")).toBe(true);
    expect(displayNone(wrapper, "experiment-wizard-panel-2")).toBe(false);
    expect(wrapper.find('[data-test="experiment-wizard-progress"]').text()).toBe("第 2 步，共 3 步");
    expect(
      wrapper
        .find('[data-test="experiment-wizard-panel-2"]')
        .find('[data-test="experiment-section-variants"]')
        .exists(),
    ).toBe(true);
    expect(displayNone(wrapper, "experiment-create-button")).toBe(true);

    await click(wrapper, "experiment-wizard-next");
    expect(displayNone(wrapper, "experiment-wizard-panel-3")).toBe(false);
    expect(displayNone(wrapper, "experiment-create-button")).toBe(false);
    expect(wrapper.find('[data-test="experiment-wizard-progress"]').text()).toBe("第 3 步，共 3 步");
    expect(wrapper.find('[data-test="experiment-guardrail-auto-pause"]').exists()).toBe(true);

    await click(wrapper, "experiment-wizard-prev");
    expect(displayNone(wrapper, "experiment-wizard-panel-2")).toBe(false);
    await click(wrapper, "experiment-wizard-step-3");
    expect(displayNone(wrapper, "experiment-wizard-panel-3")).toBe(false);
    const summary = wrapper.find('[data-test="experiment-summary"]');
    expect(summary.text()).toContain("实验配置摘要");
    expect(summary.text()).toContain("未命名实验");
    expect(summary.text()).toContain("默认实验层");
    expect(wrapper.find('[data-test="experiment-summary-validation"]').text()).toContain(
      "请输入实验名称",
    );

    await click(wrapper, "experiment-mode-ai");
    expect(displayNone(wrapper, "experiment-ai-panel")).toBe(false);
    expect(displayNone(wrapper, "experiment-manual-panel")).toBe(true);
    expect((field(wrapper, "experiment-goal").element as HTMLTextAreaElement).value).toBe(
      "验证同义词召回",
    );
    expect(wrapper.find('[data-test="experiment-create-button"]').exists()).toBe(false);
  });

  it("prefills URL context inside the dialog and keeps AI and manual mode state independent", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/experiments/layers/layer-1/occupancy")) {
        return {
          body: {
            layer_id: "layer-1",
            project_id: "proj_demo_main",
            total_buckets: 10000,
            experiments: [
              {
                id: "exp-running",
                name: "运行中实验",
                status: "running",
                range_start: 0,
                range_end: 2000,
              },
            ],
            segments: [
              {
                start: 0,
                end: 2000,
                kind: "occupied",
                experiment_id: "exp-running",
                experiment_name: "运行中实验",
                status: "running",
              },
              { start: 2000, end: 10000, kind: "free" },
            ],
            free_ranges: [{ start: 2000, end: 10000 }],
            suggested_range: { start: 2000, end: 4000 },
            generated_at: "2026-12-15T08:00:00.000Z",
          },
        };
      }
      if (url.startsWith("/api/experiments/layers") && method === "GET") {
        return { body: { items: [layerFixture] } };
      }
      if (url.startsWith("/api/platform/query-sets/qs-1") && method === "GET") {
        return {
          body: {
            item: querySetFixture,
            items: [
              { id: "q1", query: "降噪耳机", category: "耳机", daily_pv: 120 },
              { id: "q2", query: "主动降噪耳机", category: "耳机", daily_pv: 80 },
            ],
          },
        };
      }
      if (url.startsWith("/api/platform/query-sets") && method === "GET") {
        return { body: { items: [querySetFixture] } };
      }
      if (url.startsWith("/api/cases/clusters/clu-9") && method === "GET") {
        return {
          body: {
            cluster_id: "clu-9",
            title: "降噪场景缺失",
            affected_pv: 3200,
            case_count: 2,
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(
      ctx,
      "/experiments/new?project_id=proj_demo_main&ruleset_version=rp-main-v1&pipeline_profile=alt&pipeline_version=pl-alt-v2&cluster_id=clu-9&query_set_id=qs-1",
    );
    await flushPromises();

    const dialogBody = wrapper.find('[data-test="experiment-new-dialog"]');
    expect(dialogBody.exists()).toBe(true);
    expect(dialogBody.element.closest(".el-dialog")?.getAttribute("style") ?? "").toContain(
      "820px",
    );
    expect(wrapper.find('[data-test="experiment-cluster-context"]').text()).toContain(
      "降噪场景缺失",
    );
    expect(wrapper.find('[data-test="experiment-cluster-context"]').text()).toContain("clu-9");
    const querySetContext = wrapper.find('[data-test="experiment-query-set"]');
    expect(querySetContext.text()).toContain("核心查询集");
    expect(querySetContext.text()).toContain("降噪耳机");
    expect(
      (field(wrapper, "experiment-ruleset-version").element as HTMLInputElement).value,
    ).toBe("rp-main-v1");

    await click(wrapper, "experiment-mode-manual");
    expect((field(wrapper, "experiment-layer").element as HTMLSelectElement).value).toBe(
      "layer-1",
    );
    expect(wrapper.find('[data-test="experiment-occupancy"]').text()).toContain("运行中实验");
    expect(wrapper.find('[data-test="experiment-range-percentage"]').exists()).toBe(true);
    expect(inputValue(wrapper, "experiment-range-start-pct")).toBe("0");
    expect(inputValue(wrapper, "experiment-range-end-pct")).toBe("100");

    await setField(wrapper, "experiment-name", "手动配置实验");
    await click(wrapper, "experiment-wizard-next");
    expect(
      (field(wrapper, "experiment-variant-ruleset-1").element as HTMLSelectElement).value,
    ).toBe("rp-main-v1");
    expect(
      (field(wrapper, "experiment-variant-pipeline-profile-1").element as HTMLSelectElement).value,
    ).toBe("alt::pl-alt-v2");

    await click(wrapper, "experiment-mode-ai");
    await setField(wrapper, "experiment-goal", "独立保存的 AI 目标");
    expect(
      (field(wrapper, "experiment-name").element as HTMLInputElement).value,
    ).toBe("手动配置实验");
    await click(wrapper, "experiment-mode-manual");
    expect(displayNone(wrapper, "experiment-wizard-panel-2")).toBe(false);
    expect(
      (field(wrapper, "experiment-name").element as HTMLInputElement).value,
    ).toBe("手动配置实验");
    await click(wrapper, "experiment-mode-ai");
    expect((field(wrapper, "experiment-goal").element as HTMLTextAreaElement).value).toBe(
      "独立保存的 AI 目标",
    );
  });
});
