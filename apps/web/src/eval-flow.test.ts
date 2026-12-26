import { flushPromises, DOMWrapper, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestApp, defaultMockHandler, installFetchMock, mountAt, type MockRoute, setControlValue } from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function field(wrapper: VueWrapper, testId: string): DOMWrapper<Element> {
  const root = wrapper.find(`[data-test="${testId}"]`);
  if (root.exists()) {
    const tag = root.element.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return root;
    const inner = root.find("input, textarea, select");
    if (inner.exists()) return inner;
    return root;
  }
  const teleported = document.body.querySelector(`[data-test="${testId}"]`);
  expect(teleported, `missing field ${testId}`).not.toBeNull();
  const wrapped = new DOMWrapper(teleported as Element);
  const tag = (teleported as Element).tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return wrapped;
  const inner = wrapped.find("input, textarea, select");
  if (inner.exists()) return inner;
  return wrapped;
}

async function setField(wrapper: VueWrapper, testId: string, value: string | boolean) {
  await setControlValue(wrapper, testId, value);
}

function globalText(wrapper: VueWrapper): string {
  return `${wrapper.text()} ${document.body.textContent ?? ""}`;
}

const projectFixture = {
  id: "proj-1",
  tenant_id: "tenant-1",
  name: "电商主搜相关性评测",
  grading_levels: 4,
  fingerprint_fields: ["title", "category", "price"],
  qc_ratio: 0.2,
  symptom_tags_config: {
    enabled: true,
    require_below_grade: 2,
    tags: [
      { key: "category_mismatch", label: "类目不符" },
      { key: "recall_missing", label: "召回缺失" },
    ],
  },
  created_at: "2026-12-15T08:00:00.000Z",
  updated_at: "2026-12-15T08:00:00.000Z",
};

const roundFixture = {
  id: "evr-1",
  tenant_id: "tenant-1",
  project_id: "proj-1",
  name: "v2 规则优化评测",
  status: "done",
  mode: "llm_cascade",
  config: "{}",
  created_at: "2026-12-15T09:00:00.000Z",
  completed_at: "2026-12-15T10:00:00.000Z",
};

const baselineRoundFixture = {
  ...roundFixture,
  id: "evr-0",
  name: "v1 基线评测",
  mode: "llm_cascade",
  created_at: "2026-12-14T09:00:00.000Z",
  completed_at: "2026-12-14T10:00:00.000Z",
};

function item(rowId: string, roundId: string, queryId: string, itemId: string, title: string, rank: number) {
  return {
    id: rowId,
    tenant_id: "tenant-1",
    round_id: roundId,
    query_id: queryId,
    item_id: itemId,
    title,
    category: "数码",
    image_url: null,
    price: "199",
    attrs: null,
    rank,
    fingerprint: `fp-${rowId}`,
    created_at: "2026-12-15T09:00:00.000Z",
  };
}

function queryRow(queryId: string, text: string, items: Array<Record<string, unknown>>) {
  return {
    id: queryId,
    tenant_id: "tenant-1",
    project_id: "proj-1",
    text,
    query_hash: `hash-${queryId}`,
    category: "数码",
    daily_pv: 100,
    created_at: "2026-12-15T09:00:00.000Z",
    items,
  };
}

function judgment(
  id: string,
  roundId: string,
  queryId: string,
  itemRowId: string,
  source: "llm" | "human" | "arbitration",
  grade: number,
  reason: string | null,
  confidence: number | null,
  symptomTags: string[] = [],
) {
  return {
    id,
    tenant_id: "tenant-1",
    round_id: roundId,
    query_id: queryId,
    item_row_id: itemRowId,
    source,
    grade,
    reason,
    confidence,
    symptom_tags: symptomTags,
    annotator_id: null,
    llm_config_id: source === "llm" ? "llm-1" : null,
    created_at: "2026-12-15T09:30:00.000Z",
  };
}

function currentRoundDetail() {
  return {
    round: roundFixture,
    queries: [
      queryRow("q1", "蓝牙耳机", [
        item("i1", "evr-1", "q1", "sku1", "蓝牙耳机 Pro", 1),
        item("i2", "evr-1", "q1", "sku2", "耳机收纳盒", 2),
      ]),
      queryRow("q2", "机械键盘", [
        item("i3", "evr-1", "q2", "sku3", "机械键盘 X", 1),
      ]),
    ],
    judgments: [
      judgment("j1", "evr-1", "q1", "i1", "llm", 3, "标题匹配", 0.9),
      judgment("j2", "evr-1", "q1", "i2", "llm", 0, "配件不相关", 0.6, ["category_mismatch"]),
      judgment("j3", "evr-1", "q1", "i2", "arbitration", 0, "仲裁确认不相关", null, ["category_mismatch"]),
      judgment("j4", "evr-1", "q2", "i3", "human", 2, "基本相关", null),
    ],
  };
}

function baselineRoundDetail() {
  return {
    round: baselineRoundFixture,
    queries: [
      queryRow("q1", "蓝牙耳机", [
        item("b1", "evr-0", "q1", "sku1", "蓝牙耳机 Pro", 1),
        item("b2", "evr-0", "q1", "sku9", "蓝牙耳机 旧款", 2),
      ]),
      queryRow("q2", "机械键盘", [
        item("b3", "evr-0", "q2", "sku8", "机械键盘 旧款", 1),
      ]),
    ],
    judgments: [
      judgment("bj1", "evr-0", "q1", "b1", "llm", 1, "一般", 0.7),
      judgment("bj2", "evr-0", "q1", "b2", "llm", 1, "一般", 0.7),
      judgment("bj3", "evr-0", "q2", "b3", "llm", 1, "一般", 0.7),
    ],
  };
}

function lowScoreFixture() {
  return {
    total: 2,
    queries: [
      {
        query_id: "q2",
        query: "机械键盘",
        query_hash: "hash-q2",
        avg_score: 1.5,
        zero_result: false,
        error_tags: ["low_relevance"],
        symptom_tags: ["category_mismatch"],
        reasons: ["标题匹配不足"],
        daily_pv: 200,
        category: "数码",
        top_k_items: [
          { rank: 1, product_id: "sku3", item_id: "sku3", title: "机械键盘 X", grade: 1, symptom_tags: ["category_mismatch"] },
        ],
      },
      {
        query_id: "q1",
        query: "蓝牙耳机",
        query_hash: "hash-q1",
        avg_score: 1,
        zero_result: true,
        error_tags: ["zero_result"],
        symptom_tags: ["recall_missing"],
        reasons: ["零结果"],
        daily_pv: 100,
        category: "数码",
        top_k_items: [],
      },
    ],
    next_cursor: null,
  };
}

describe("Eval closed-loop flow (Wave 6C)", () => {
  it("edits eval settings for the active project without a project list or create flow", async () => {
    let patchedBody: Record<string, unknown> | null = null;
    let configState: Record<string, unknown> = { ...projectFixture };

    const fetchMock = installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) {
        return {
          body: {
            items: [
              {
                id: "proj-1",
                tenant_id: "tenant-1",
                slug: "main-search",
                name: "电商主搜相关性评测",
                status: "active",
                is_default: true,
              },
            ],
          },
        };
      }
      if (url === "/api/eval/projects/proj-1/config" && method === "GET") {
        return { body: configState };
      }
      if (url === "/api/eval/projects/proj-1/config" && method === "PATCH" && init.body) {
        patchedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        configState = { ...configState, ...patchedBody };
        return { body: configState };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/eval/settings");
    expect(wrapper.find("h1").text()).toBe("评测设置");
    expect(wrapper.find('[data-test="eval-settings-project-badge"]').text()).toContain("电商主搜相关性评测");
    expect(wrapper.find('[data-test="eval-projects-table"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="eval-project-create"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="eval-settings-tabs"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="eval-settings-qc-presets"]').exists()).toBe(true);

    // Toggle structured fingerprint chip & add structured symptom tag row
    await wrapper.find('[data-test="fp-chip-price"]').trigger("click");
    await wrapper.find('[data-test="add-symptom-tag-row"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="eval-settings-unsaved"]').exists()).toBe(true);
    await wrapper.find('[data-test="eval-settings-submit"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="eval-settings-unsaved"]').exists()).toBe(false);

    expect(patchedBody).toMatchObject({
      grading_levels: 4,
      fingerprint_fields: ["title", "category"],
      symptom_tags_config: {
        enabled: true,
        require_below_grade: 2,
        tags: [
          { key: "category_mismatch", label: "类目不符" },
          { key: "recall_missing", label: "召回缺失" },
        ],
      },
      qc_config: expect.objectContaining({
        require_exam: true,
        exam_size: 10,
      }),
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/eval/projects/proj-1/config",
      expect.objectContaining({ method: "PATCH" }),
    );
  });

  it("creates a round through the 3-step wizard and triggers pre-annotation", async () => {
    let createdBody: Record<string, unknown> | null = null;
    let preannotateBody: Record<string, unknown> | null = null;
    const createdRound = {
      ...roundFixture,
      id: "evr-new",
      name: "第一轮验证",
      mode: "llm_cascade",
      config: "{}",
    };

    const fetchMock = installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) {
        return {
          body: {
            items: [
              {
                id: "proj-1",
                tenant_id: "tenant-1",
                slug: "main-search",
                name: "电商主搜相关性评测",
                status: "active",
                is_default: true,
              },
            ],
          },
        };
      }
      if (url.startsWith("/api/eval/rounds") && method === "GET" && !url.includes("evr-new")) {
        return { body: { items: [roundFixture] } };
      }
      if (url === "/api/eval/projects/proj-1/rounds" && method === "POST" && init.body) {
        createdBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          body: {
            round: createdRound,
            queries: [],
            judgments: [],
          },
        };
      }
      if (url === "/api/eval/projects/proj-1/rounds") {
        return { body: { items: [roundFixture] } };
      }
      if (url === "/api/platform/llm-providers") {
        return {
          body: {
            items: [
              {
                id: "llm-1",
                name: "主模型",
                kind: "openai_compatible",
                base_url: "https://api.example.com/v1",
                model: "gpt-4o-mini",
                is_default: true,
                has_api_key: true,
                created_at: "2026-12-15T08:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url === "/api/eval/rounds/evr-new/preannotate" && method === "POST") {
        preannotateBody = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
        return {
          body: {
            round_id: "evr-new",
            annotated: 2,
            source: "llm",
            llm_config_id: "llm-1",
            model: "gpt-4o-mini",
            total: 2,
            llm_annotated: 2,
            judged: 2,
            remaining: 0,
            progress: 1,
          },
        };
      }
      if (url === "/api/eval/rounds/evr-new/judgments") {
        return { body: { items: [] } };
      }
      if (url.startsWith("/api/eval/rounds/evr-new/low-score-queries")) {
        return { body: { total: 0, queries: [], next_cursor: null } };
      }
      if (url === "/api/eval/rounds/evr-new/ai-insights" && method === "POST") {
        return {
          body: {
            round_id: "evr-new",
            summary: "暂无低分查询",
            degradation_patterns: [],
            recommended_actions: ["完成标注并复核"],
            source: "heuristic",
            low_score_count: 0,
            metrics: null,
            model: "deterministic-fallback",
          },
        };
      }
      if (url === "/api/eval/rounds/evr-new") {
        return {
          body: {
            round: createdRound,
            queries: [],
            judgments: [],
          },
        };
      }
      if (url === "/api/eval/projects/proj-1/config") {
        return { body: projectFixture };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/eval/rounds");
    expect(wrapper.find("h1").text()).toBe("评测轮次");
    expect(wrapper.text()).toContain("v2 规则优化评测");

    await wrapper.find('[data-test="round-create"]').trigger("click");
    await flushPromises();
    expect(wrapper.findAll(".el-step").length).toBe(3);
    expect(wrapper.find('[data-test="wizard-connector-options"]').exists()).toBe(true);

    const manualTab = wrapper.find("#tab-manual");
    if (manualTab.exists()) {
      await manualTab.trigger("click");
      await flushPromises();
    }
    await wrapper.find('[data-test="wizard-preset-sample"]').trigger("click");
    await flushPromises();
    const presetValue = (field(wrapper, "wizard-queries").element as HTMLTextAreaElement).value;
    expect(presetValue.length).toBeGreaterThan(0);

    expect(wrapper.find('[data-test="rounds-project-filter"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="wizard-project"]').exists()).toBe(false);
    await setField(wrapper, "wizard-name", "第一轮验证");
    await setField(wrapper, "wizard-queries", "蓝牙耳机\n机械键盘,数码,100");
    await wrapper.find('[data-test="wizard-next"]').trigger("click");
    await flushPromises();

    await wrapper.find('[data-test="wizard-mode-llm_cascade"]').trigger("click");
    await flushPromises();
    await wrapper.find('[data-test="wizard-next"]').trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("2");
    expect(globalText(wrapper)).toContain("LLM 级联");
    expect(wrapper.find('[data-test="wizard-preannotate"]').exists()).toBe(true);

    await wrapper.find('[data-test="wizard-submit"]').trigger("click");
    await flushPromises();

    expect(createdBody).toMatchObject({
      name: "第一轮验证",
      mode: "llm_cascade",
      source_mode: "connector",
      reuse_gold_labels: true,
    });
    const queries = createdBody!.queries as Array<Record<string, unknown>>;
    expect(queries).toHaveLength(2);
    expect(queries[0]!.query).toBe("蓝牙耳机");
    expect(queries[1]).toMatchObject({ query: "机械键盘", category: "数码", daily_pv: 100 });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/eval/projects/proj-1/rounds",
      expect.objectContaining({ method: "POST" }),
    );
    expect(preannotateBody).toBeTruthy();
    expect(ctx.router.currentRoute.value.path).toBe("/eval/rounds/evr-new");
  });

  it("runs the full round detail closed-loop: insights, triage, push-to-cases, query-set export, compare and drilldown", async () => {
    const lowScoreRequests: string[] = [];
    const aiInsightCalls: string[] = [];
    let pushedBody: Record<string, unknown> | null = null;
    let judgmentBody: Record<string, unknown> | null = null;
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const createObjectURL = vi.fn(() => "blob:mock-download");
    const revokeObjectURL = vi.fn();
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    Object.defineProperty(URL, "createObjectURL", {
      value: createObjectURL,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: revokeObjectURL,
      configurable: true,
      writable: true,
    });

    const fetchMock = installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/eval/rounds/evr-1" && method === "GET") {
        return { body: currentRoundDetail() };
      }
      if (url.startsWith("/api/eval/rounds/evr-1/low-score-queries")) {
        lowScoreRequests.push(url);
        return { body: lowScoreFixture() };
      }
      if (url === "/api/eval/rounds/evr-1/ai-insights" && method === "POST") {
        aiInsightCalls.push(url);
        return {
          body: {
            round_id: "evr-1",
            summary: "低分查询集中在配件类目与零结果",
            degradation_patterns: ["零结果查询占比偏高", "类目不符出现 2 次"],
            recommended_actions: ["补充同义词规则", "将低分查询推送问题治理"],
            source: "llm",
            low_score_count: 2,
            metrics: null,
            model: "gpt-4o-mini",
          },
        };
      }
      if (url === "/api/eval/rounds/evr-1/preannotate" && method === "POST") {
        return {
          body: {
            round_id: "evr-1",
            annotated: 3,
            source: "llm",
            llm_config_id: null,
            model: "gpt-4o-mini",
            total: 3,
            llm_annotated: 3,
            judged: 3,
            remaining: 0,
            progress: 1,
          },
        };
      }
      if (url === "/api/eval/rounds/evr-1/complete" && method === "POST") {
        return { body: { round: roundFixture, event: null } };
      }
      if (url === "/api/eval/rounds/evr-1/push-to-cases" && method === "POST" && init.body) {
        pushedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return { body: { pushed: 1, cluster_ids: ["clu_abc"] } };
      }
      if (url === "/api/eval/rounds/evr-1/query-sets" && method === "POST" && init.body) {
        return {
          body: {
            item: {
              id: "qs_saved_1",
              project_id: "proj-1",
              name: "v2 规则优化评测 · 低分查询集",
              slug: "v2-low-score",
              kind: "regression",
              version: 1,
              method: "low_score",
              spec: {},
              description: null,
              item_count: 2,
              created_at: "2026-12-15T09:00:00.000Z",
              updated_at: "2026-12-15T09:00:00.000Z",
            },
            items: [
              { id: "qsi-1", query_set_id: "qs_saved_1", query: "机械键盘", query_hash: "hash-q2", category: "数码", daily_pv: 200, tags: [] },
              { id: "qsi-2", query_set_id: "qs_saved_1", query: "蓝牙耳机", query_hash: "hash-q1", category: "数码", daily_pv: 100, tags: [] },
            ],
          },
        };
      }
      if (url === "/api/eval/rounds/evr-1/judgments") {
        return { body: { items: currentRoundDetail().judgments } };
      }
      if (url === "/api/eval/rounds/evr-0" && method === "GET") {
        return { body: baselineRoundDetail() };
      }
      if (url === "/api/eval/rounds/evr-0/judgments") {
        return { body: { items: baselineRoundDetail().judgments } };
      }
      if (url === "/api/eval/projects/proj-1/config" && method === "GET") {
        return { body: projectFixture };
      }
      if (url === "/api/eval/projects/proj-1/rounds") {
        return { body: { items: [roundFixture, baselineRoundFixture] } };
      }
      if (url === "/api/eval/projects") {
        return { body: { items: [projectFixture] } };
      }
      if (url === "/api/eval/judgments" && method === "POST" && init.body) {
        judgmentBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          body: judgment(
            "j-new",
            "evr-1",
            "q1",
            String(judgmentBody.item_row_id),
            "human",
            Number(judgmentBody.grade),
            String(judgmentBody.reason ?? ""),
            null,
          ),
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/eval/rounds/evr-1");
    await flushPromises();

    expect(wrapper.find('[data-test="eval-round-detail-page"]').exists()).toBe(true);
    expect(globalText(wrapper)).toContain("v2 规则优化评测");
    expect(wrapper.find('[data-test="round-preannotate"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="round-complete"]').exists()).toBe(true);

    // Overview KPIs + coverage + cascade funnel.
    expect(wrapper.find('[data-test="kpi-total-queries"]').text()).toContain("2");
    expect(wrapper.find('[data-test="kpi-judged"]').text()).toContain("3");
    expect(wrapper.find('[data-test="kpi-avg-grade"]').text()).toContain("1.67");
    expect(wrapper.find('[data-test="kpi-low-score"]').text()).toContain("2");
    expect(wrapper.find('[data-test="coverage-llm"]').text()).toContain("LLM");
    expect(wrapper.find('[data-test="coverage-arbitration"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="round-cascade-funnel"]').exists()).toBe(true);

    // AI insights tab (auto-loaded + regenerate).
    expect(wrapper.find('[data-test="ai-insight-card"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("低分查询集中在配件类目与零结果");
    expect(wrapper.text()).toContain("LLM");
    expect(aiInsightCalls.length).toBeGreaterThanOrEqual(1);
    const beforeRegenerate = aiInsightCalls.length;
    await wrapper.find('[data-test="ai-insights-regenerate"]').trigger("click");
    await flushPromises();
    expect(aiInsightCalls.length).toBe(beforeRegenerate + 1);

    // Low-score filters.
    await setField(wrapper, "low-score-max-score", "1.2");
    await wrapper.find('[data-test="low-score-apply"]').trigger("click");
    await flushPromises();
    expect(lowScoreRequests[lowScoreRequests.length - 1]).toContain("max_score=1.2");
    const symptomSelect = wrapper.findComponent('[data-test="low-score-symptom-tag"]');
    if (symptomSelect.exists()) {
      symptomSelect.vm.$emit("update:modelValue", "category_mismatch");
      await flushPromises();
    } else {
      await setField(wrapper, "low-score-symptom-tag", "category_mismatch");
    }
    await wrapper.find('[data-test="low-score-apply"]').trigger("click");
    await flushPromises();
    expect(lowScoreRequests[lowScoreRequests.length - 1]).toContain("symptom_tag=category_mismatch");

    // Row selection -> push selected to cases.
    await setField(wrapper, "low-score-select-q2", true);
    await wrapper.find('[data-test="push-selected-cases"]').trigger("click");
    await flushPromises();
    expect(pushedBody).toMatchObject({ queries: ["机械键盘"] });
    expect(wrapper.find('[data-test="push-result"]').text()).toContain("clu_abc");
    expect(wrapper.find('[data-test="push-cases-link"]').attributes("href")).toBe("/cases/clusters");
    expect(wrapper.find('[data-test="push-cluster-link-clu_abc"]').attributes("href")).toBe(
      "/cases/clusters/clu_abc",
    );
    expect(document.body.textContent ?? "").toContain("clu_abc");

    // Save as standard Query Set and hand off to experiment via query_set_id.
    await wrapper.find('[data-test="export-query-set"]').trigger("click");
    await flushPromises();
    const link = wrapper.find('[data-test="experiment-query-set-link"]');
    expect(link.exists()).toBe(true);
    const href = link.attributes("href") ?? "";
    expect(href).toContain("/experiments/new?query_set_id=qs_saved_1");
    expect(href).not.toContain("query_set=");
    expect(wrapper.find('[data-test="query-set-ready"]').exists()).toBe(true);

    // Metrics version compare.
    await wrapper.find("#tab-compare").trigger("click");
    await flushPromises();
    await setField(wrapper, "baseline-round-select", "evr-0");
    await flushPromises();
    expect(wrapper.find('[data-test="metric-ndcg"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="metric-precision"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="metric-mrr"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="compare-table"]').text()).toContain("蓝牙耳机");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/eval/rounds/evr-0",
      expect.objectContaining({ method: "GET" }),
    );

    await wrapper.find('[data-test="export-metrics-json"]').trigger("click");
    await wrapper.find('[data-test="export-metrics-csv"]').trigger("click");
    expect(createObjectURL).toHaveBeenCalledTimes(2);
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
    expect(anchorClick).toHaveBeenCalledTimes(2);

    // SERP side-by-side diff modal.
    await wrapper.find('[data-test="serp-compare-q1"]').trigger("click");
    await flushPromises();
    const diffModal = wrapper.find('[data-test="serp-diff-modal"]');
    expect(diffModal.exists()).toBe(true);
    const diffText = globalText(wrapper);
    expect(diffText).toContain("蓝牙耳机 旧款");
    expect(diffText).toContain("耳机收纳盒");
    await wrapper.find('[data-test="serp-diff-close"]').trigger("click");
    await flushPromises();

    // Judgment drilldown dialog + manual judgment.
    await wrapper.find('[data-test="judgment-drilldown-q1"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="judgment-dialog"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="judgment-drawer"]').exists()).toBe(true);
    expect(wrapper.find(".el-drawer").exists()).toBe(false);
    const drilldownItem = wrapper.find('[data-test="drilldown-item-i1"]');
    expect(drilldownItem.exists()).toBe(true);
    expect(drilldownItem.classes()).toContain("sl-surface-muted");
    expect(drilldownItem.find(".sl-card").exists()).toBe(false);
    const drawerText = globalText(wrapper);
    expect(drawerText).toContain("蓝牙耳机 Pro");
    expect(drawerText).toContain("标题匹配");
    expect(drawerText).toContain("0.9");
    expect(drawerText).toContain("category_mismatch");
    await setField(wrapper, "manual-grade-i1", "2");
    await setField(wrapper, "manual-reason-i1", "人工复核为相关");
    await wrapper.find('[data-test="manual-submit-i1"]').trigger("click");
    await flushPromises();
    expect(judgmentBody).toMatchObject({
      round_id: "evr-1",
      item_row_id: "i1",
      grade: 2,
      reason: "人工复核为相关",
      source: "human",
    });

    // Header actions exist and call endpoints.
    await wrapper.find('[data-test="round-preannotate"]').trigger("click");
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/eval/rounds/evr-1/preannotate",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("lists gates with real verdicts, creates a gate run and navigates to the detail page", async () => {
    let gateCreateBody: Record<string, unknown> | null = null;
    const gates = [
      {
        id: "gate-1",
        gate_run_id: "gate-1",
        tenant_id: "tenant-1",
        project_id: "proj-1",
        idempotency_key: "gate-1",
        request_fingerprint: "fp",
        mode: "fast_llm",
        status: "completed",
        verdict: "pass",
        source_ref: { system: "rulepilot", ruleset_id: "rs_main", ruleset_version: "rp-main-v2" },
        baseline_round_id: "evr-0",
        candidate_round_id: "evr-1",
        thresholds: {},
        metrics: {
          k: 10,
          baseline_ndcg: 0.8,
          candidate_ndcg: 0.7,
          ndcg_delta: -0.1,
          zero_result_rate_delta: 0.01,
          target_improved_ratio: 0.5,
          regressed_query_count: 1,
        },
        failed_checks: ["max_ndcg_drop"],
        regressed_queries: [
          {
            query_id: "q1",
            query: "蓝牙耳机",
            role: "target",
            base_score: 0.9,
            target_score: 0.6,
            delta: -0.3,
          },
        ],
        callback_url: null,
        error_code: null,
        created_at: "2026-12-15T10:00:00.000Z",
        updated_at: "2026-12-15T10:01:00.000Z",
        completed_at: "2026-12-15T10:01:00.000Z",
      },
      {
        ...{
          id: "gate-2",
          gate_run_id: "gate-2",
          tenant_id: "tenant-1",
          project_id: "proj-1",
          idempotency_key: "gate-2",
          request_fingerprint: "fp2",
          mode: "hybrid_async",
          status: "completed",
          verdict: "inconclusive",
          source_ref: { system: "rulepilot", ruleset_id: "rs_main", ruleset_version: "rp-main-v3" },
          baseline_round_id: null,
          candidate_round_id: "evr-2",
          thresholds: {},
          metrics: null,
          failed_checks: ["insufficient_data"],
          regressed_queries: [],
          callback_url: null,
          error_code: null,
          created_at: "2026-12-15T11:00:00.000Z",
          updated_at: "2026-12-15T11:01:00.000Z",
          completed_at: "2026-12-15T11:01:00.000Z",
        },
      },
    ];

    const fetchMock = installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) {
        return {
          body: {
            items: [
              {
                id: "proj-1",
                tenant_id: "tenant-1",
                slug: "main-search",
                name: "电商主搜相关性评测",
                status: "active",
                is_default: true,
              },
            ],
          },
        };
      }
      if (url.startsWith("/api/eval/gates") && method === "GET" && !url.includes("/gate-")) {
        return { body: { items: gates } };
      }
      if (url === "/api/eval/projects/proj-1/rounds") {
        return { body: { items: [baselineRoundFixture, roundFixture] } };
      }
      if (url.startsWith("/api/rules/rulesets")) {
        return { body: { items: [{ id: "rs_main", slug: "main", name: "主搜规则集", next_seq: 3, active_ruleset_version: "rp-main-v2", created_at: "2026-12-15T08:00:00.000Z", updated_at: "2026-12-15T08:00:00.000Z" }] } };
      }
      if (url.startsWith("/api/rules/releases")) {
        return { body: { items: [{ id: "rel-1", project_id: "proj-1", ruleset_id: "rs_main", ruleset_slug: "main", ruleset_version: "rp-main-v4", seq: 4, target: "primary", status: "draft", compiled_payload: null, conflict_summary: { blocking: [], warnings: [], conflicts: [] }, preview_snapshot: null, gate_run_id: null, gate_mode: null, gate_verdict: null, gate_result: null, linked_experiment_id: null, approval_requested_by: null, approved_by: null, published_by: null, created_at: "2026-12-15T08:00:00.000Z" }] } };
      }
      if (url.startsWith("/api/platform/query-sets")) {
        return { body: { items: [{ id: "qs_1", project_id: "proj-1", name: "核心回归集", slug: "core", kind: "regression", version: 1, item_count: 5, description: null, created_at: "2026-12-15T08:00:00.000Z", updated_at: "2026-12-15T08:00:00.000Z" }] } };
      }
      if (url === "/api/eval/projects/proj-1/calibrations") {
        return { body: { items: [{ id: "cal-1", project_id: "proj-1", model: "judge", llm_config_id: null, status: "done", kappa: 0.9, ece: 0.05, accuracy: 0.9, confusion_matrix: [], passed: true, kappa_threshold: 0.6, sample_count: 5, metadata: {}, created_at: "2026-12-15T08:00:00.000Z", completed_at: "2026-12-15T08:00:01.000Z" }] } };
      }
      if (url === "/api/eval/projects/proj-1/gates" && method === "POST" && init.body) {
        gateCreateBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        const created = {
          ...gates[0],
          id: "gate-new",
          gate_run_id: "gate-new",
          mode: gateCreateBody.mode,
          status: "completed",
          verdict: "pass",
          source_ref: {
            system: "verqua-web",
            ruleset_id: "rs_main",
            ruleset_version: "rp-main-v4",
          },
          created_at: "2026-12-16T08:00:00.000Z",
        };
        gates.unshift(created);
        return { body: created, status: 201 };
      }
      if (url.startsWith("/api/eval/projects/") && url.endsWith("/gates") && method === "GET") {
        return { body: { items: gates } };
      }
      if (url === "/api/eval/gates/gate-1" || url === "/api/eval/gates/gate-new") {
        const gate = gates.find((entry) => entry.gate_run_id === url.split("/").pop()) ?? gates[0];
        return { body: gate };
      }
      if (url === "/api/eval/gates/gate-2") {
        return { body: gates[1] };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/eval/gates");
    expect(wrapper.find("h1").text()).toBe("回归门禁");
    expect(wrapper.text()).toContain("gate-1");
    expect(wrapper.text()).toContain("通过");
    expect(wrapper.text()).toContain("不确定");
    expect(wrapper.text()).toContain("rp-main-v2");

    expect(wrapper.find('[data-test="gates-explainer-banner"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="gates-guide-step-1"]').text()).toContain("选待验收版本与核心回归词集");
    expect(wrapper.find('[data-test="gates-guide-step-2"]').text()).toContain("自动对比线上基线与退化红线");
    expect(wrapper.find('[data-test="gates-guide-step-3"]').text()).toContain("达标放行上线");
    expect(wrapper.find('[data-test="gates-guide-releases-link"]').attributes("href")).toBe(
      "/rules/releases",
    );
    expect(wrapper.find('[data-test="gates-guide-autopilot-link"]').attributes("href")).toBe(
      "/overview/autopilot",
    );
    expect(wrapper.find('[data-test="gates-project-filter"]').exists()).toBe(false);
    await wrapper.find('[data-test="gate-create"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="gate-create-dialog"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="gate-form-query-set"]').exists()).toBe(true);
    expect(wrapper.findAll('[data-test="gate-create-dialog"] .sl-form-section')).toHaveLength(3);
    expect(wrapper.find('[data-test="gate-section-target"]').text()).toContain("测什么");
    expect(wrapper.find('[data-test="gate-section-method"]').text()).toContain("怎么测");
    expect(wrapper.find('[data-test="gate-section-thresholds"]').text()).toContain("放行红线");
    expect(
      wrapper
        .find('[data-test="gate-section-target"] .sl-form-field--full [data-test="gate-form-query-set"]')
        .exists(),
    ).toBe(true);
    expect(wrapper.find('[data-test="gate-create-dialog"] .sl-card').exists()).toBe(false);
    for (const testId of [
      "gate-form-ruleset-id",
      "gate-form-ruleset-version",
      "gate-form-mode",
      "gate-form-baseline",
      "gate-mode-fast_llm",
      "gate-mode-hybrid_async",
      "gate-threshold-preset-loose",
      "gate-threshold-preset-standard",
      "gate-threshold-preset-strict",
    ]) {
      expect(wrapper.find(`[data-test="${testId}"]`).exists()).toBe(true);
    }
    const advanced = wrapper.find('[data-test="gate-threshold-advanced"]');
    expect(advanced.element.tagName).toBe("DETAILS");
    expect(advanced.attributes("open")).toBeUndefined();
    expect(wrapper.find('[data-test="gate-section-method"]').text()).toContain("留空则自动拉取当前线上环境作为对比基线");
    expect(wrapper.find('[data-test="gate-section-thresholds"]').text()).toContain("整体 NDCG 最多允许下降 0.02");

    // Strict preset updates all four hidden thresholds and mode cards select the mode.
    await wrapper.find('[data-test="gate-threshold-preset-strict"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="gate-threshold-preset-strict"]').classes()).toContain("is-active");
    await wrapper.find('[data-test="gate-mode-hybrid_async"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="gate-mode-hybrid_async"]').classes()).toContain("is-active");
    // Switch back to fast_llm and standard preset before submit.
    await wrapper.find('[data-test="gate-mode-fast_llm"]').trigger("click");
    await flushPromises();
    await wrapper.find('[data-test="gate-threshold-preset-standard"]').trigger("click");
    await flushPromises();
    await wrapper.find('[data-test="gate-form-submit"]').trigger("click");
    await flushPromises();

    expect(gateCreateBody).toMatchObject({
      project_id: "proj-1",
      mode: "fast_llm",
      query_set_id: "qs_1",
      env: "primary",
      top_k: 10,
      thresholds: {
        max_ndcg_drop: 0.02,
        max_single_query_drop: 0.1,
        max_zero_result_rate_increase: 0.05,
        min_improved_target_queries_ratio: 0.6,
      },
      source_ref: {
        ruleset_id: "rs_main",
        ruleset_version: "rp-main-v4",
      },
    });
    expect(typeof gateCreateBody!.idempotency_key).toBe("string");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/eval/projects/proj-1/gates",
      expect.objectContaining({ method: "POST" }),
    );

    await wrapper.find('[data-test="gate-detail-gate-1"]').trigger("click");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/eval/gates/gate-1");
    expect(wrapper.find('[data-test="gate-detail-page"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="gate-detail-back"]').attributes("href")).toBe("/eval/gates");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/eval/gates/gate-1",
      expect.objectContaining({ method: "GET" }),
    );
    const detailText = globalText(wrapper);
    expect(detailText).toContain("整体 NDCG@10 下降");
    expect(detailText).toContain("0.800");
    expect(detailText).toContain("0.700");
    expect(detailText).toContain("蓝牙耳机");
  });
});
