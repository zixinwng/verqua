import { flushPromises, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestApp, defaultMockHandler, installFetchMock, mountAt, setControlValue } from "./test/helpers";

const mountedWrappers: VueWrapper[] = [];

async function mountPage(
  ctx: Parameters<typeof mountAt>[0],
  path: string,
): Promise<VueWrapper> {
  const wrapper = await mountAt(ctx, path);
  mountedWrappers.push(wrapper);
  return wrapper;
}

afterEach(() => {
  for (const wrapper of mountedWrappers.splice(0)) {
    try {
      wrapper.unmount();
    } catch {
      // already unmounted by the test
    }
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function jsonBody(init: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

describe("eval calibration page", () => {
  it("imports gold labels and runs LLM calibration with metrics and confusion matrix", async () => {
    let labelBody: Record<string, unknown> | null = null;
    let calibrationCalled = false;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) {
        return {
          body: {
            items: [
              { id: "proj-1", tenant_id: "tenant-1", slug: "main", name: "主搜评测", status: "active", is_default: true },
            ],
          },
        };
      }
      if (url === "/api/eval/projects/proj-1/config") {
        return {
          body: {
            id: "proj-1",
            name: "主搜评测",
            grading_levels: 4,
            qc_ratio: 0.2,
            fingerprint_fields: ["title"],
            symptom_tags_config: { enabled: true, require_below_grade: 2, tags: [] },
          },
        };
      }
      if (url === "/api/eval/projects/proj-1/gold-labels" && method === "POST" && init.body) {
        labelBody = jsonBody(init);
        return {
          body: {
            upserted: 2,
            items: [
              {
                id: "gl-1",
                project_id: "proj-1",
                query_id: "q1",
                query: "蓝牙耳机",
                item_id: "sku_1",
                grade: 3,
                fingerprint: "fp1",
                symptom_tags: [],
                source: "manual",
                version: 1,
                active: true,
                created_at: "2026-12-16T08:00:00.000Z",
                updated_at: "2026-12-16T08:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url.startsWith("/api/eval/projects/proj-1/gold-labels") && method === "GET") {
        return {
          body: {
            items: [
              {
                id: "gl-1",
                project_id: "proj-1",
                query_id: "q1",
                query: "蓝牙耳机",
                item_id: "sku_1",
                grade: 3,
                fingerprint: "fp1",
                symptom_tags: [],
                source: "manual",
                version: 1,
                active: true,
                created_at: "2026-12-16T08:00:00.000Z",
                updated_at: "2026-12-16T08:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url === "/api/eval/projects/proj-1/calibrations" && method === "POST") {
        calibrationCalled = true;
        return {
          body: {
            id: "cal-1",
            project_id: "proj-1",
            model: "fake-judge",
            llm_config_id: null,
            status: "done",
            kappa: 0.82,
            ece: 0.05,
            accuracy: 0.9,
            confusion_matrix: [
              [1, 0, 0, 0],
              [0, 0, 0, 0],
              [0, 0, 0, 0],
              [0, 0, 0, 1],
            ],
            passed: true,
            kappa_threshold: 0.6,
            sample_count: 2,
            metadata: { levels: 4 },
            created_at: "2026-12-16T08:00:00.000Z",
            completed_at: "2026-12-16T08:00:01.000Z",
          },
        };
      }
      if (url === "/api/eval/projects/proj-1/calibrations") {
        return { body: { items: [] } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountPage(ctx, "/eval/calibration");
    expect(wrapper.find("h1").text()).toBe("标准题库与校准");
    expect(wrapper.text()).toContain("蓝牙耳机");
    expect(wrapper.find('[data-test="calibration-top-tabs"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="standard-bank-status-strip"]').text()).toContain("当前标准题 1 题");

    await wrapper.find('[data-test="gold-label-create"]').trigger("click");
    await flushPromises();
    const uploadTab = wrapper.find("#tab-upload");
    if (uploadTab.exists()) {
      await uploadTab.trigger("click");
      await flushPromises();
    }
    const input = wrapper.find('[data-test="gold-label-input"]');
    const textarea = input.element.tagName === "TEXTAREA" ? input : input.find("textarea");
    await textarea.setValue(
      JSON.stringify([
        { query: "蓝牙耳机", item_id: "sku_1", title: "蓝牙耳机 Pro", grade: 3 },
        { query: "蓝牙耳机", item_id: "sku_2", title: "低质配件", grade: 0 },
      ]),
    );
    await wrapper.find('[data-test="gold-label-submit"]').trigger("click");
    await flushPromises();
    expect(labelBody).toMatchObject({
      items: [
        { query: "蓝牙耳机", item_id: "sku_1", grade: 3 },
        { query: "蓝牙耳机", item_id: "sku_2", grade: 0 },
      ],
    });

    await wrapper.find("#tab-calibration").trigger("click");
    await flushPromises();
    await wrapper.find('[data-test="run-calibration"]').trigger("click");
    await flushPromises();
    expect(calibrationCalled).toBe(true);
    expect(wrapper.find('[data-test="calibration-result"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("0.820");
    expect(wrapper.text()).toContain("0.050");
    expect(wrapper.find('[data-test="confusion-cell-0-0"]').text()).toBe("1");
    expect(wrapper.find('[data-test="confusion-cell-3-3"]').text()).toBe("1");
  });

  it("splits standard bank and calibration into top tabs, filters/bulk promotes reuse labels, batch promotes round candidates and looks up product metadata", async () => {
    const candidateRequests: string[] = [];
    const bulkPromoteBodies: Array<Record<string, unknown>> = [];
    const promoteBodies: Array<Record<string, unknown>> = [];
    const standardLabel = {
      id: "gl-std",
      project_id: "proj-1",
      query_id: "q1",
      query: "标准词",
      item_id: "sku_std",
      title: "标准商品",
      category: "数码",
      grade: 3,
      fingerprint: "fp",
      symptom_tags: [],
      source: "manual",
      is_standard: true,
      rationale: null,
      use_count: 0,
      version: 1,
      active: true,
      created_at: "2026-12-16T08:00:00.000Z",
      updated_at: "2026-12-16T08:00:00.000Z",
    };
    const reuseLabels = [
      {
        ...standardLabel,
        id: "gl-reuse-1",
        query_id: "q2",
        query: "复用词一",
        item_id: "sku_r1",
        title: "复用商品一",
        grade: 2,
        symptom_tags: ["category_mismatch"],
        source: "reused",
        is_standard: false,
        use_count: 2,
      },
      {
        ...standardLabel,
        id: "gl-reuse-2",
        query_id: "q3",
        query: "复用词二",
        item_id: "sku_r2",
        title: "复用商品二",
        grade: 0,
        symptom_tags: [],
        source: "reused",
        is_standard: false,
        use_count: 1,
      },
    ];
    const candidateRows = [
      {
        item_row_id: "row1",
        round_id: "evr-1",
        round_name: "轮次一",
        query_id: "q1",
        query: "仲裁词",
        item_id: "sku1",
        title: "仲裁商品",
        category: "数码",
        image_url: null,
        price: "199",
        rank: 1,
        grade: 2,
        reason: "仲裁理由",
        confidence: null,
        source: "arbitration",
        candidate_source: "arbitration",
        symptom_tags: ["category_mismatch"],
        already_standard: false,
      },
      {
        item_row_id: "row2",
        round_id: "evr-1",
        round_name: "轮次一",
        query_id: "q1",
        query: "高置信词",
        item_id: "sku2",
        title: "高置信商品",
        category: "数码",
        image_url: null,
        price: "299",
        rank: 2,
        grade: 3,
        reason: "高置信理由",
        confidence: 0.92,
        source: "llm",
        candidate_source: "llm_high",
        symptom_tags: [],
        already_standard: false,
      },
    ];
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) {
        return {
          body: {
            items: [
              { id: "proj-1", tenant_id: "tenant-1", slug: "main", name: "主搜评测", status: "active", is_default: true },
            ],
          },
        };
      }
      if (url === "/api/platform/llm-providers") return { body: { items: [] } };
      if (url === "/api/eval/projects/proj-1/config") {
        return {
          body: {
            id: "proj-1",
            name: "主搜评测",
            grading_levels: 4,
            qc_ratio: 0.2,
            qc_config: {
              kappa_threshold: 0.6,
              require_exam: true,
              exam_size: 10,
              exam_pass_score: 0.8,
              golden_mix_ratio: 0.05,
              breaker_consecutive_wrong: 2,
              breaker_window_size: 20,
              breaker_min_accuracy: 0.7,
              breaker_action: "suspend",
            },
            fingerprint_fields: ["title"],
            symptom_tags_config: { enabled: true, require_below_grade: 2, tags: [] },
          },
        };
      }
      if (url.startsWith("/api/eval/projects/proj-1/gold-labels") && method === "GET") {
        const scope = new URL(url, "http://localhost").searchParams.get("scope");
        return {
          body: { items: scope === "reuse" ? reuseLabels : [standardLabel] },
        };
      }
      if (url === "/api/eval/projects/proj-1/gold-labels/bulk-promote" && method === "POST") {
        bulkPromoteBodies.push(jsonBody(init));
        return { body: { promoted: 1, items: [{ ...reuseLabels[0]!, is_standard: true }] } };
      }
      if (url === "/api/eval/projects/proj-1/calibrations" && method === "GET") {
        return {
          body: {
            items: [
              {
                id: "cal-1",
                project_id: "proj-1",
                model: "judge",
                llm_config_id: null,
                status: "done",
                kappa: 0.82,
                ece: 0.05,
                accuracy: 0.9,
                confusion_matrix: [],
                passed: true,
                kappa_threshold: 0.6,
                sample_count: 5,
                metadata: {},
                created_at: "2026-12-16T08:00:00.000Z",
                completed_at: "2026-12-16T08:00:01.000Z",
              },
            ],
          },
        };
      }
      if (url === "/api/eval/projects/proj-1/rounds") {
        return {
          body: {
            items: [
              {
                id: "evr-1",
                tenant_id: "tenant-1",
                project_id: "proj-1",
                name: "轮次一",
                status: "done",
                mode: "llm_cascade",
                config: "{}",
                created_at: "2026-12-15T09:00:00.000Z",
                completed_at: null,
              },
            ],
          },
        };
      }
      if (url.startsWith("/api/eval/projects/proj-1/standard-bank/candidates")) {
        candidateRequests.push(url);
        const params = new URL(url, "http://localhost").searchParams;
        let items = candidateRows;
        if (params.get("source")) items = items.filter((row) => row.candidate_source === params.get("source"));
        if (params.get("grade")) items = items.filter((row) => String(row.grade) === params.get("grade"));
        if (params.get("has_symptom_tags") === "true") {
          items = items.filter((row) => row.symptom_tags.length > 0);
        }
        return {
          body: {
            round_id: "evr-1",
            total: items.length,
            counts: { total: 2, by_source: {}, by_grade: {}, with_symptom_tags: 1 },
            items,
          },
        };
      }
      if (url === "/api/eval/projects/proj-1/standard-bank/promote" && method === "POST") {
        promoteBodies.push(jsonBody(init));
        return { body: { upserted: 1, items: [standardLabel] }, status: 201 };
      }
      if (url.startsWith("/api/eval/projects/proj-1/products/lookup")) {
        return {
          body: {
            found: true,
            source: "round_snapshot",
            item_id: "sku_lookup",
            title: "自动填充标题",
            category: "数码",
            image_url: null,
            price: "299",
            attrs: null,
            query: "查词",
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountPage(ctx, "/eval/calibration");
    await flushPromises();

    // Top-level tabs + compact status strip.
    expect(wrapper.find('[data-test="calibration-top-tabs"]').exists()).toBe(true);
    const statusStrip = wrapper.find('[data-test="standard-bank-status-strip"]');
    expect(statusStrip.text()).toContain("当前标准题 1 题");
    expect(statusStrip.text()).toContain("0.820");
    expect(statusStrip.text()).toContain("已通过");
    expect(wrapper.find('[data-test="gold-labels-table"]').text()).toContain("标准词");

    await wrapper.find('[data-test="go-calibration-tab"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="run-calibration"]').exists()).toBe(true);

    // Reuse pool description + filter + batch promotion.
    await wrapper.find("#tab-reuse").trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="reuse-pool-section"]').text()).toContain("自动复用");
    expect(wrapper.find('[data-test="reuse-labels-table"]').text()).toContain("复用词一");
    expect(wrapper.find('[data-test="reuse-labels-table"]').text()).toContain("复用词二");

    const reuseSearch = wrapper.find('[data-test="reuse-filter-search"]');
    const reuseSearchInput = reuseSearch.find("input").exists()
      ? reuseSearch.find("input")
      : reuseSearch;
    await reuseSearchInput.setValue("复用词一");
    await flushPromises();
    expect(wrapper.find('[data-test="reuse-labels-table"]').text()).toContain("复用词一");
    expect(wrapper.find('[data-test="reuse-labels-table"]').text()).not.toContain("复用词二");
    await reuseSearchInput.setValue("");
    const reuseTags = wrapper.findComponent('[data-test="reuse-filter-tags"]');
    reuseTags.vm.$emit("update:modelValue", "with");
    await flushPromises();
    expect(wrapper.find('[data-test="reuse-labels-table"]').text()).toContain("复用词一");
    expect(wrapper.find('[data-test="reuse-labels-table"]').text()).not.toContain("复用词二");
    reuseTags.vm.$emit("update:modelValue", "all");
    await flushPromises();

    await wrapper.find('[data-test="reuse-select-gl-reuse-1"]').setValue(true);
    await flushPromises();
    expect(wrapper.find('[data-test="reuse-bulk-promote"]').text()).toContain("1");
    await wrapper.find('[data-test="reuse-bulk-promote"]').trigger("click");
    await flushPromises();
    expect(bulkPromoteBodies).toHaveLength(1);
    expect(bulkPromoteBodies[0]).toEqual({ ids: ["gl-reuse-1"] });

    // Add-standard dialog defaults to round candidate promotion.
    await wrapper.find('[data-test="gold-label-create"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="gold-label-add-tabs"]').exists()).toBe(true);
    expect(wrapper.find("#tab-round").classes()).toContain("is-active");

    const roundSelect = wrapper.findComponent('[data-test="promote-round-select"]');
    roundSelect.vm.$emit("update:modelValue", "evr-1");
    roundSelect.vm.$emit("change", "evr-1");
    await flushPromises();
    expect(candidateRequests.length).toBeGreaterThan(0);
    expect(candidateRequests[0]).toContain("round_id=evr-1");
    expect(wrapper.find('[data-test="candidate-table"]').text()).toContain("仲裁词");
    expect(wrapper.find('[data-test="candidate-table"]').text()).toContain("高置信词");

    const sourceFilter = wrapper.findComponent('[data-test="candidate-filter-source"]');
    sourceFilter.vm.$emit("update:modelValue", "llm_high");
    await flushPromises();
    // Simulate select change event after v-model update.
    wrapper.findComponent('[data-test="candidate-filter-source"]').vm.$emit("change", "llm_high");
    await flushPromises();
    expect(candidateRequests.some((req) => req.includes("source=llm_high"))).toBe(true);
    expect(wrapper.find('[data-test="candidate-table"]').text()).toContain("高置信词");
    expect(wrapper.find('[data-test="candidate-table"]').text()).not.toContain("仲裁词");

    await wrapper.findComponent('[data-test="candidate-filter-source"]').vm.$emit("update:modelValue", "all");
    await flushPromises();
    wrapper.findComponent('[data-test="candidate-filter-source"]').vm.$emit("change", "all");
    await flushPromises();
    expect(wrapper.find('[data-test="candidate-table"]').text()).toContain("仲裁词");

    // Edit grade/reason then multi-select and promote.
    wrapper.findComponent('[data-test="candidate-grade-row1"]').vm.$emit("update:modelValue", 1);
    const reasonRoot = wrapper.find('[data-test="candidate-reason-row1"]');
    const reasonInput = reasonRoot.find("input").exists()
      ? reasonRoot.find("input")
      : reasonRoot;
    await reasonInput.setValue("人工修正理由");
    await wrapper.find('[data-test="candidate-select-row1"]').setValue(true);
    await flushPromises();
    await wrapper.find('[data-test="gold-label-submit"]').trigger("click");
    await flushPromises();
    expect(promoteBodies).toHaveLength(1);
    expect(promoteBodies[0]).toMatchObject({
      items: [
        {
          item_row_id: "row1",
          grade: 1,
          rationale: "人工修正理由",
        },
      ],
    });

    // Manual single entry (last tab) auto-fills product metadata by item id.
    await wrapper.find('[data-test="gold-label-create"]').trigger("click");
    await flushPromises();
    await wrapper.find("#tab-form").trigger("click");
    await flushPromises();
    const itemIdRoot = wrapper.find('[data-test="manual-item-id"]');
    const itemIdInput = itemIdRoot.find("input").exists()
      ? itemIdRoot.find("input")
      : itemIdRoot;
    await itemIdInput.setValue("sku_lookup");
    await wrapper.find('[data-test="lookup-product-metadata"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="lookup-product-result"]').text()).toContain("已自动填充商品信息");
    const titleRoot = wrapper.find('[data-test="manual-title"]');
    const titleInput = titleRoot.find("input").exists() ? titleRoot.find("input") : titleRoot;
    expect((titleInput.element as HTMLInputElement).value).toBe("自动填充标题");
    const categoryRoot = wrapper.find('[data-test="manual-category"]');
    const categoryInput = categoryRoot.find("input").exists()
      ? categoryRoot.find("input")
      : categoryRoot;
    expect((categoryInput.element as HTMLInputElement).value).toBe("数码");
    expect(wrapper.find("#tab-upload").exists()).toBe(true);
  });
});

describe("eval settings sub-tabs", () => {
  it("groups settings into four sub-tabs, applies QC presets and shows unsaved indicator", async () => {
    let patchedBody: Record<string, unknown> | null = null;
    const config = {
      id: "proj-1",
      tenant_id: "tenant-1",
      project_id: "proj-1",
      name: "主搜评测",
      grading_levels: 4,
      fingerprint_fields: ["title", "category"],
      qc_ratio: 0.2,
      qc_config: {
        kappa_threshold: 0.6,
        require_exam: true,
        exam_size: 10,
        exam_pass_score: 0.8,
        golden_mix_ratio: 0.05,
        breaker_consecutive_wrong: 2,
        breaker_window_size: 20,
        breaker_min_accuracy: 0.7,
        breaker_action: "suspend",
      },
      symptom_tags_config: { enabled: true, require_below_grade: 2, tags: [] },
      scoring_guidelines: "Guide",
      llm_prompt: "Prompt",
      prompt_version: "prm-1",
      locked_prompt: null,
      created_at: "2026-12-15T08:00:00.000Z",
      updated_at: "2026-12-15T08:00:00.000Z",
    };
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) {
        return {
          body: {
            items: [
              { id: "proj-1", tenant_id: "tenant-1", slug: "main", name: "主搜评测", status: "active", is_default: true },
            ],
          },
        };
      }
      if (url === "/api/eval/projects/proj-1/config" && method === "GET") {
        return { body: config };
      }
      if (url === "/api/eval/projects/proj-1/config" && method === "PATCH" && init.body) {
        patchedBody = jsonBody(init);
        return { body: { ...config, ...patchedBody } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountPage(ctx, "/eval/settings");
    await flushPromises();

    const tabLabels = wrapper.findAll('[data-test="eval-settings-tabs"] .el-tabs__item').map((node) => node.text());
    expect(tabLabels).toEqual([
      "评分体系与标签",
      "AI 裁判与 Prompt",
      "标注质检与熔断",
      "标签复用设置",
    ]);
    expect(wrapper.find('[data-test="eval-settings-unsaved"]').exists()).toBe(false);

    await wrapper.find("#tab-quality").trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="eval-settings-qc-section"]').exists()).toBe(true);
    await wrapper.find('[data-test="eval-settings-qc-preset-light"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="eval-settings-qc-preset-light"]').classes()).toContain("is-selected");
    expect(wrapper.find('[data-test="eval-settings-unsaved"]').exists()).toBe(true);
    await wrapper.find('[data-test="eval-settings-submit"]').trigger("click");
    await flushPromises();
    expect(patchedBody).toMatchObject({
      qc_config: {
        kappa_threshold: 0.5,
        require_exam: false,
        exam_size: 5,
        exam_pass_score: 0.6,
        breaker_consecutive_wrong: 4,
        breaker_window_size: 30,
        breaker_min_accuracy: 0.6,
        breaker_action: "alert",
      },
    });
    expect(wrapper.find('[data-test="eval-settings-unsaved"]').exists()).toBe(false);

    await wrapper.find("#tab-reuse").trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="eval-settings-reuse-section"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="eval-settings-fingerprint-count"]').text()).toContain("2");
    expect(wrapper.find('[data-test="eval-settings-reuse-section"]').text()).toContain("指纹");
    expect(wrapper.find('[data-test="eval-settings-qc"]').exists()).toBe(true);

    // Deep link with focus=prompt activates the AI judge tab.
    const ctx2 = createTestApp();
    const wrapper2 = await mountPage(
      ctx2,
      "/eval/settings?from=calibration&calibration_run_id=cal-9&focus=prompt",
    );
    await flushPromises();
    expect(wrapper2.find('[data-test="eval-settings-tabs"] .el-tabs__item.is-active').text()).toBe(
      "AI 裁判与 Prompt",
    );
    expect(wrapper2.find('[data-test="eval-settings-calibration-context"]').text()).toContain("cal-9");
    expect(wrapper2.find('[data-test="eval-settings-prompt-section"]').classes()).toContain("is-highlight");
  });
});

describe("eval round detail blind review & QC arbitration tabs", () => {
  it("loads blind pairs, records a vote, shows QC summary and submits arbitration", async () => {
    let voteBody: Record<string, unknown> | null = null;
    let arbitrateBody: Record<string, unknown> | null = null;
    const round = {
      id: "evr-1",
      tenant_id: "tenant-1",
      project_id: "proj-1",
      name: "盲评轮次",
      status: "rating",
      mode: "human",
      config: "{}",
      created_at: "2026-12-15T09:00:00.000Z",
      completed_at: null,
    };
    const detail = {
      round,
      queries: [
        {
          id: "q1",
          text: "蓝牙耳机",
          query_hash: "hash-q1",
          category: "数码",
          daily_pv: 100,
          items: [
            {
              id: "i1",
              item_id: "sku1",
              title: "候选耳机",
              category: "数码",
              price: "199",
              rank: 1,
              fingerprint: "fp-i1",
            },
          ],
        },
      ],
      judgments: [],
    };
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/eval/rounds/evr-1") return { body: detail };
      if (url === "/api/eval/projects/proj-1/rounds") {
        return {
          body: {
            items: [
              round,
              { ...round, id: "evr-0", name: "基线轮次" },
            ],
          },
        };
      }
      if (url === "/api/eval/projects/proj-1") {
        return { body: { id: "proj-1", name: "主搜评测", grading_levels: 4, fingerprint_fields: [] } };
      }
      if (url.startsWith("/api/eval/rounds/evr-1/low-score-queries")) {
        return { body: { total: 0, queries: [], next_cursor: null } };
      }
      if (url === "/api/eval/rounds/evr-1/ai-insights") {
        return {
          body: {
            round_id: "evr-1",
            summary: "ok",
            degradation_patterns: [],
            recommended_actions: [],
            source: "heuristic",
            low_score_count: 0,
            metrics: null,
            model: "heuristic",
          },
        };
      }
      if (url.startsWith("/api/eval/rounds/evr-1/blind-pairs")) {
        return {
          body: {
            round_id: "evr-1",
            baseline_round_id: "evr-0",
            pairs: [
              {
                pair_id: "bp_1",
                query_id: "q1",
                query: "蓝牙耳机",
                side_a: {
                  items: [
                    { item_id: "sku1", title: "候选耳机", category: "数码", image_url: null, price: "199", rank: 1 },
                  ],
                },
                side_b: {
                  items: [
                    { item_id: "sku9", title: "基线耳机", category: "数码", image_url: null, price: "99", rank: 1 },
                  ],
                },
              },
            ],
            items: [],
            votes: [],
          },
        };
      }
      if (url === "/api/eval/rounds/evr-1/blind-votes" && method === "POST" && init.body) {
        voteBody = jsonBody(init);
        return {
          body: {
            recorded: true,
            vote: { id: "vote-1", pair_id: "bp_1", query_id: "q1", vote: voteBody.vote },
          },
        };
      }
      if (url === "/api/eval/rounds/evr-1/qc-summary") {
        return {
          body: {
            round_id: "evr-1",
            total_qc_items: 1,
            agreed_count: 0,
            agreement_rate: 0,
            disagreements: [
              {
                item_row_id: "i1",
                query_id: "q1",
                human_grade: 2,
                qc_grade: 0,
                human_reason: "人工一般",
                qc_reason: "质检不相关",
                human_annotator_id: "r1",
                qc_annotator_id: "qc1",
              },
            ],
          },
        };
      }
      if (url === "/api/eval/rounds/evr-1/arbitrate" && method === "POST" && init.body) {
        arbitrateBody = jsonBody(init);
        return {
          body: {
            id: "j-new",
            tenant_id: "tenant-1",
            round_id: "evr-1",
            query_id: "q1",
            item_row_id: "i1",
            source: "arbitration",
            grade: arbitrateBody.grade,
            reason: arbitrateBody.reason,
            confidence: null,
            symptom_tags: [],
            annotator_id: "u1",
            llm_config_id: null,
            created_at: "2026-12-16T08:00:00.000Z",
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountPage(ctx, "/eval/rounds/evr-1");
    expect(wrapper.find('[data-test="round-detail-tabs"]').exists()).toBe(true);

    await wrapper.find("#tab-blind").trigger("click");
    await flushPromises();
    const baselineSelect = wrapper.find('[data-test="blind-baseline-select"]');
    await setControlValue(wrapper, 'blind-baseline-select', "evr-0");
    await wrapper.find('[data-test="blind-load"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="blind-review-panel"]').text()).toContain("蓝牙耳机");
    expect(wrapper.find('[data-test="blind-pair-q1"]').text()).toContain("候选耳机");
    expect(wrapper.find('[data-test="blind-pair-q1"]').text()).toContain("基线耳机");

    await wrapper.find('[data-test="blind-vote-A-q1"]').trigger("click");
    await flushPromises();
    expect(voteBody).toMatchObject({ pair_id: "bp_1", query_id: "q1", vote: "A" });

    await wrapper.find("#tab-qc").trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="qc-arbitration-panel"]').text()).toContain("质检仲裁");
    expect(wrapper.find('[data-test="qc-agreement-rate"]').text()).toContain("0.0%");

    await setControlValue(wrapper, 'qc-arbitrate-grade-i1', "1");
    await wrapper.find('[data-test="qc-arbitrate-reason-i1"]').setValue("仲裁折中");
    await wrapper.find('[data-test="qc-arbitrate-submit-i1"]').trigger("click");
    await flushPromises();
    expect(arbitrateBody).toMatchObject({
      item_row_id: "i1",
      grade: 1,
      reason: "仲裁折中",
    });
  });
});
