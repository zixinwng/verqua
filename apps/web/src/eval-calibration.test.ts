import { flushPromises } from "@vue/test-utils";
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
    const wrapper = await mountAt(ctx, "/eval/calibration");
    expect(wrapper.find("h1").text()).toBe("标准题库与 LLM 校准");
    expect(wrapper.text()).toContain("蓝牙耳机");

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

    await wrapper.find('[data-test="run-calibration"]').trigger("click");
    await flushPromises();
    expect(calibrationCalled).toBe(true);
    expect(wrapper.find('[data-test="calibration-result"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("0.820");
    expect(wrapper.text()).toContain("0.050");
    expect(wrapper.find('[data-test="confusion-cell-0-0"]').text()).toBe("1");
    expect(wrapper.find('[data-test="confusion-cell-3-3"]').text()).toBe("1");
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
    const wrapper = await mountAt(ctx, "/eval/rounds/evr-1");
    expect(wrapper.find('[data-test="round-detail-tabs"]').exists()).toBe(true);

    await wrapper.find("#tab-blind").trigger("click");
    await flushPromises();
    const baselineSelect = wrapper.find('[data-test="blind-baseline-select"]');
    await baselineSelect.setValue("evr-0");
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

    await wrapper.find('[data-test="qc-arbitrate-grade-i1"]').setValue("1");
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
