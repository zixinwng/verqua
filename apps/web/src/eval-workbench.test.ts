import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseQueryBatch } from "./utils/evalMetrics";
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

const projectItem = {
  id: "proj-1",
  tenant_id: "tenant-1",
  slug: "main-search",
  name: "主搜",
  status: "active",
  is_default: true,
};

const evalConfig = {
  id: "evc-1",
  tenant_id: "tenant-1",
  project_id: "proj-1",
  name: "主搜",
  grading_levels: 4,
  fingerprint_fields: ["title", "category", "price"],
  qc_ratio: 0.2,
  qc_config: {
    kappa_threshold: 0.6,
    require_exam: true,
    exam_size: 2,
    exam_pass_score: 0.5,
    golden_mix_ratio: 0.1,
    breaker_consecutive_wrong: 2,
    breaker_window_size: 20,
    breaker_min_accuracy: 0.7,
    breaker_action: "suspend",
  },
  symptom_tags_config: {
    enabled: true,
    require_below_grade: 2,
    tags: [{ key: "intent_mismatch", label: "意图不符" }],
  },
};

describe("offline eval workbenches, exam & sampling wizard", () => {
  it("shows exam_required gate on /eval/tasks when unqualified", async () => {
    installFetchMock((url) => {
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectItem] } };
      if (url === "/api/eval/projects/proj-1/config") return { body: evalConfig };
      if (url === "/api/eval/projects/proj-1/rounds") return { body: { items: [] } };
      if (url.startsWith("/api/eval/projects/proj-1/tasks/next")) {
        return { body: { task: null, qualification: "required", pending_count: 3 } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/eval/tasks");
    await flushPromises();
    expect(wrapper.find('[data-test="tasks-exam-required"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="tasks-qual-badge"]').text()).toContain("待参加准入考试");
  });

  it("submits rating task and advances to next item on /eval/tasks", async () => {
    let submitted: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectItem] } };
      if (url === "/api/eval/projects/proj-1/config") return { body: evalConfig };
      if (url === "/api/eval/projects/proj-1/rounds") return { body: { items: [] } };
      if (url.startsWith("/api/eval/projects/proj-1/tasks/next")) {
        if (!submitted) {
          return {
            body: {
              qualification: "qualified",
              pending_count: 1,
              task: {
                assignment_id: "asg-1",
                round_id: "evr-1",
                round_name: "巡检轮次",
                query: { text: "无线耳机" },
                product: { item_id: "sku-1", title: "主动降噪耳机", category: "数码", image_url: null, price: "299", attrs: null },
                grading: { levels: 4 },
              },
            },
          };
        }
        return { body: { qualification: "qualified", pending_count: 0, task: null } };
      }
      if (url === "/api/eval/tasks/asg-1/submit" && init.method === "POST") {
        submitted = JSON.parse(String(init.body)) as Record<string, unknown>;
        return { body: { recorded: true } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/eval/tasks");
    await flushPromises();
    expect(wrapper.find('[data-test="gwc-query-text"]').text()).toBe("无线耳机");
    await wrapper.find('[data-test="gwc-grade-btn-3"]').trigger("click");
    await wrapper.find('[data-test="gwc-submit-btn"]').trigger("click");
    await flushPromises();
    expect(submitted).toMatchObject({ grade: 3 });
    expect(wrapper.find('[data-test="tasks-empty"]').exists()).toBe(true);
  });

  it("renders anonymous A/B ballots and requires reason on /eval/arbitration", async () => {
    let arbBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectItem] } };
      if (url === "/api/eval/projects/proj-1/config") return { body: evalConfig };
      if (url === "/api/eval/projects/proj-1/rounds") return { body: { items: [] } };
      if (url.startsWith("/api/eval/projects/proj-1/arbitration/next")) {
        return {
          body: {
            pending_count: 1,
            case: {
              item_row_id: "evi-1",
              round_id: "evr-1",
              round_name: "巡检轮次",
              query_id: "q-1",
              query: { text: "户外露营灯" },
              product: { item_id: "sku-2", title: "折叠露营灯", category: "户外", image_url: null, price: "79", attrs: null },
              grading: { levels: 4 },
              disagreement_type: "human_human",
              judgments: [
                { label: "A", grade: 3, reason: "完全匹配", symptom_tags: [] },
                { label: "B", grade: 1, reason: "缺少亮度参数", symptom_tags: ["intent_mismatch"] },
              ],
            },
          },
        };
      }
      if (url === "/api/eval/rounds/evr-1/arbitrate" && init.method === "POST") {
        arbBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return { body: { id: "j-arb" }, status: 201 };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/eval/arbitration");
    await flushPromises();
    expect(wrapper.find('[data-test="arb-ballot-A"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="arb-ballot-B"]').exists()).toBe(true);

    await wrapper.find('[data-test="gwc-grade-btn-1"]').trigger("click");
    await wrapper.find('[data-test="gwc-symptom-intent_mismatch"]').trigger("click");
    await wrapper.find('[data-test="gwc-submit-btn"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="gwc-validation-error"]').exists()).toBe(true);

    await wrapper.find('[data-test="gwc-reason-input"]').setValue("确认缺少关键参数");
    await wrapper.find('[data-test="gwc-submit-btn"]').trigger("click");
    await flushPromises();
    expect(arbBody).toMatchObject({
      item_row_id: "evi-1",
      grade: 1,
      reason: "确认缺少关键参数",
      symptom_tags: ["intent_mismatch"],
    });
  });

  it("runs exam intro → question → pass result on /eval/exam", async () => {
    let phase = 0;
    installFetchMock((url, init) => {
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectItem] } };
      if (url === "/api/eval/projects/proj-1/exam/status") {
        return {
          body: {
            require_exam: true,
            standard_pool_size: 5,
            exam_size: 1,
            exam_pass_score: 0.8,
            qualification: null,
          },
        };
      }
      if (url === "/api/eval/projects/proj-1/exam/start" && init.method === "POST") {
        phase = 1;
        return { body: { exam: { batch_id: "exb-1", total: 1, answered: 0 } }, status: 201 };
      }
      if (url === "/api/eval/projects/proj-1/exam/next") {
        if (phase === 1) {
          return {
            body: {
              question: {
                assignment_id: "exa-1",
                seq: 1,
                query: { text: "咖啡机" },
                product: { item_id: "sku-c", title: "意式咖啡机", category: "家电", image_url: null, price: "1299", attrs: null },
                grading: { levels: 4 },
              },
              progress: { total: 1, answered: 0 },
              result: null,
            },
          };
        }
        return { body: { question: null, progress: null, result: null } };
      }
      if (url === "/api/eval/exam/exa-1/submit" && init.method === "POST") {
        phase = 2;
        return {
          body: {
            is_correct: true,
            expected_grade: 3,
            rationale: "高度相关",
            completed: true,
            result: {
              batch_id: "exb-1",
              total: 1,
              correct: 1,
              score: 1,
              passed: true,
              pass_threshold: 0.8,
              status: "qualified",
            },
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/eval/exam");
    await flushPromises();
    expect(wrapper.find('[data-test="exam-intro-phase"]').exists()).toBe(true);
    await wrapper.find('[data-test="exam-start-btn"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="exam-active-phase"]').exists()).toBe(true);
    await wrapper.find('[data-test="gwc-grade-btn-3"]').trigger("click");
    await wrapper.find('[data-test="gwc-submit-btn"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="exam-result-phase"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("恭喜，已通过准入考试");
  });

  it("opens sampling wizard and displays project query library tab on /eval/query-sets", async () => {
    installFetchMock((url) => {
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectItem] } };
      if (url.startsWith("/api/platform/query-sets")) return { body: { items: [] } };
      if (url.startsWith("/api/eval/projects/proj-1/queries")) {
        return {
          body: {
            items: [{ id: "q-1", project_id: "proj-1", text: "蓝牙音箱", query_hash: "h1", category: "数码", query_type: "head", daily_pv: 4000, created_at: "2026-12-15T08:00:00.000Z" }],
            total: 1,
            categories: ["数码"],
            query_types: ["head"],
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/eval/query-sets");
    await flushPromises();
    expect(wrapper.find('[data-test="open-sampling-wizard"]').exists()).toBe(true);
    await wrapper.find('[data-test="open-sampling-wizard"]').trigger("click");
    await flushPromises();
    expect(
      wrapper.find('[data-test="query-set-sampling-wizard"]').exists() ||
        Boolean(document.body.querySelector('[data-test="query-set-sampling-wizard"]')),
    ).toBe(true);
  });

  it("sends no filters and recovers default quotas when stepping through sampling wizard unfiltered", async () => {
    const previewSpecs: Array<Record<string, unknown>> = [];
    installFetchMock((url, init) => {
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectItem] } };
      if (url.startsWith("/api/platform/query-sets")) return { body: { items: [] } };
      if (url.startsWith("/api/eval/projects/proj-1/queries")) {
        return {
          body: {
            items: [{ id: "q-1", project_id: "proj-1", text: "蓝牙音箱", query_hash: "h1", category: "数码", query_type: "head", daily_pv: 4000, created_at: "2026-12-15T08:00:00.000Z" }],
            total: 1,
            categories: ["数码"],
            query_types: ["head"],
          },
        };
      }
      if (url === "/api/eval/projects/proj-1/query-sets/preview" && init.method === "POST") {
        const body = JSON.parse(String(init.body)) as { spec: Record<string, unknown> };
        previewSpecs.push(body.spec);
        return {
          body: {
            stats: { frameSize: 1, excludedNullFrequency: 0, strata: [{ key: "head", population: 1, quota: 1 }] },
            estimated_size: 1,
            preview_items: [{ query_id: "q-1", query: "蓝牙音箱", category: "数码", daily_pv: 4000, stratum: "head", inclusion_prob: 1 }],
            spec: body.spec,
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/eval/query-sets");
    await flushPromises();

    await wrapper.find('[data-test="open-sampling-wizard"]').trigger("click");
    await flushPromises();
    const findInDialog = (sel: string) =>
      (wrapper.find(sel).exists() ? wrapper.find(sel).element : document.body.querySelector(sel)) as HTMLElement | null;
    const nextBtn = () => findInDialog('[data-test="sampling-next-btn"]') as HTMLButtonElement | null;
    expect(nextBtn()).not.toBeNull();
    // Step 0 -> Step 1
    nextBtn()!.click();
    await flushPromises();
    // Step 1 -> Step 2 (triggers preview)
    nextBtn()!.click();
    await flushPromises();

    expect(previewSpecs).toHaveLength(1);
    expect(previewSpecs[0]?.filters).toBeUndefined();
    expect(nextBtn()!.disabled).toBe(false);
    expect(findInDialog('[data-test="sampling-zero-alert"]')).toBeNull();
  });

  it("shows empty-library guidance instead of filter mismatch when project library has 0 queries", async () => {
    installFetchMock((url, init) => {
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectItem] } };
      if (url.startsWith("/api/platform/query-sets")) return { body: { items: [] } };
      if (url.startsWith("/api/eval/projects/proj-1/queries")) {
        return { body: { items: [], total: 0, categories: [], query_types: [] } };
      }
      if (url === "/api/eval/projects/proj-1/query-sets/preview" && init.method === "POST") {
        const body = JSON.parse(String(init.body)) as { spec: Record<string, unknown> };
        return {
          body: {
            stats: { frameSize: 0, excludedNullFrequency: 0, strata: [] },
            estimated_size: 0,
            preview_items: [],
            spec: body.spec,
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/eval/query-sets");
    await flushPromises();

    await wrapper.find('[data-test="open-sampling-wizard"]').trigger("click");
    await flushPromises();
    const findInDialog = (sel: string) =>
      (wrapper.find(sel).exists() ? wrapper.find(sel).element : document.body.querySelector(sel)) as HTMLElement | null;
    expect(findInDialog('[data-test="sampling-empty-library-alert"]')).not.toBeNull();
    const nextBtn = () => findInDialog('[data-test="sampling-next-btn"]') as HTMLButtonElement | null;
    nextBtn()!.click();
    await flushPromises();
    nextBtn()!.click();
    await flushPromises();

    const zeroAlert = findInDialog('[data-test="sampling-zero-alert"]');
    expect(zeroAlert?.textContent ?? "").toContain("项目查询库暂无查询");
  });

  it("uses tab-aware query set actions and passes library filters into the sampling wizard", async () => {
    const previewSpecs: Array<Record<string, unknown>> = [];
    installFetchMock((url, init) => {
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectItem] } };
      if (url.startsWith("/api/platform/query-sets")) return { body: { items: [] } };
      if (url.startsWith("/api/eval/projects/proj-1/queries")) {
        return {
          body: {
            items: [
              {
                id: "q-1",
                project_id: "proj-1",
                text: "蓝牙音箱",
                query_hash: "h1",
                category: "数码",
                query_type: "head",
                daily_pv: 4000,
                created_at: "2026-12-15T08:00:00.000Z",
              },
            ],
            total: 1,
            categories: ["数码"],
            query_types: ["head"],
          },
        };
      }
      if (url === "/api/eval/projects/proj-1/query-sets/preview" && init.method === "POST") {
        const body = JSON.parse(String(init.body)) as { spec: Record<string, unknown> };
        previewSpecs.push(body.spec);
        return {
          body: {
            stats: {
              frameSize: 1,
              excludedNullFrequency: 0,
              strata: [{ key: "head", population: 1, quota: 1 }],
            },
            estimated_size: 1,
            preview_items: [
              {
                query_id: "q-1",
                query: "蓝牙音箱",
                category: "数码",
                daily_pv: 4000,
                stratum: "head",
                inclusion_prob: 1,
              },
            ],
            spec: body.spec,
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/eval/query-sets");
    await flushPromises();

    // Sets tab: creation actions live in the page header.
    expect(wrapper.find('[data-test="open-sampling-wizard"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="open-telemetry-query-set"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="open-manual-create"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="open-library-import"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-test="query-sets-page"] .sl-page-header__actions .el-button--primary')).toHaveLength(1);

    // Library tab: header switches to import; toolbar offers contextual sampling only.
    await wrapper.find("#tab-library").trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="open-sampling-wizard"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="open-telemetry-query-set"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="open-library-import"]').exists()).toBe(true);
    expect(wrapper.findAll('[data-test="query-sets-page"] .sl-page-header__actions .el-button--primary')).toHaveLength(1);
    expect(wrapper.find('[data-test="sample-filtered-library"]').exists()).toBe(true);
    expect(
      wrapper.findAll('[data-test="query-library-section"] .el-button--primary'),
    ).toHaveLength(0);
    expect(wrapper.find('[data-test="library-import-dialog"]').exists()).toBe(false);

    await wrapper.find('[data-test="open-library-import"]').trigger("click");
    await flushPromises();
    expect(
      wrapper.find('[data-test="library-import-dialog"]').exists() ||
        Boolean(document.body.querySelector('[data-test="library-import-dialog"]')),
    ).toBe(true);
    await flushPromises();

    const searchRoot = wrapper.find('[data-test="library-filter-search"]');
    const searchInput = searchRoot.find("input").exists()
      ? searchRoot.find("input")
      : searchRoot;
    await searchInput.setValue("耳机");
    const categorySelect = wrapper.findComponent('[data-test="library-filter-category"]');
    categorySelect.vm.$emit("update:modelValue", "数码");
    const typeSelect = wrapper.findComponent('[data-test="library-filter-type"]');
    typeSelect.vm.$emit("update:modelValue", "head");
    const minPvRoot = wrapper.find('[data-test="library-filter-min-pv"]');
    const minPvInput = minPvRoot.find("input").exists() ? minPvRoot.find("input") : minPvRoot;
    await minPvInput.setValue("100");
    await flushPromises();

    await wrapper.find('[data-test="sample-filtered-library"]').trigger("click");
    await flushPromises();
    const findInDialog = (sel: string) =>
      (wrapper.find(sel).exists()
        ? wrapper.find(sel).element
        : document.body.querySelector(sel)) as HTMLElement | null;
    const nextBtn = () => findInDialog('[data-test="sampling-next-btn"]') as HTMLButtonElement | null;
    expect(nextBtn()).not.toBeNull();
    nextBtn()!.click();
    await flushPromises();
    nextBtn()!.click();
    await flushPromises();

    expect(previewSpecs).toHaveLength(1);
    expect(previewSpecs[0]?.filters).toMatchObject({
      q: "耳机",
      category: ["数码"],
      query_type: ["head"],
      min_pv: 100,
    });
  });

  it("parses JSONL and preserves items arrays in parseQueryBatch", () => {
    const jsonl = [
      JSON.stringify({ query: "降噪耳机", category: "数码", daily_pv: 1200, items: [{ item_id: "s1", title: "耳机A", rank: 1 }] }),
      JSON.stringify({ query: "机械键盘", daily_pv: 800, items: [{ item_id: "s2", title: "键盘B" }] }),
    ].join("\n");
    const parsed = parseQueryBatch(jsonl);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({
      query: "降噪耳机",
      category: "数码",
      daily_pv: 1200,
      items: [{ item_id: "s1", title: "耳机A", rank: 1 }],
    });
    expect(parsed[1]?.items).toEqual([{ item_id: "s2", title: "键盘B", rank: 1 }]);
  });

  it("R2-04: never submits on bare Enter and submits on Cmd/Ctrl+Enter including inside textarea", async () => {
    const submissions: Array<Record<string, unknown>> = [];
    installFetchMock((url, init) => {
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectItem] } };
      if (url === "/api/eval/projects/proj-1/config") return { body: evalConfig };
      if (url === "/api/eval/projects/proj-1/rounds") return { body: { items: [] } };
      if (url.startsWith("/api/eval/projects/proj-1/tasks/next")) {
        return {
          body: {
            qualification: "qualified",
            pending_count: 1,
            task: {
              assignment_id: "asg-kbd",
              round_id: "evr-1",
              round_name: "键盘测试轮次",
              query: { text: "机械键盘" },
              product: {
                item_id: "sku-k1",
                title: "红轴机械键盘",
                category: "数码",
                image_url: null,
                price: "399",
                attrs: null,
              },
              grading: { levels: 4 },
            },
          },
        };
      }
      if (url === "/api/eval/tasks/asg-kbd/submit" && init.method === "POST") {
        submissions.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return { body: { recorded: true } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/eval/tasks");
    document.body.appendChild(wrapper.element);
    await flushPromises();

    // Select a grade first so submit is enabled.
    await wrapper.find('[data-test="gwc-grade-btn-3"]').trigger("click");
    const textarea = wrapper.find('[data-test="gwc-reason-input"]');
    expect(textarea.exists()).toBe(true);

    // Bare Enter on window or inside textarea must NOT submit.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    textarea.element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await flushPromises();
    expect(submissions).toHaveLength(0);

    // Hint must reflect Cmd/Ctrl+Enter.
    expect(wrapper.text()).toContain("⌘/Ctrl + Enter");

    // Cmd+Enter inside textarea submits.
    textarea.element.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }),
    );
    await flushPromises();
    expect(submissions).toHaveLength(1);

    // Ctrl+Enter on window submits.
    await wrapper.find('[data-test="gwc-grade-btn-2"]').trigger("click");
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }),
    );
    await flushPromises();
    expect(submissions).toHaveLength(2);
  });
});
