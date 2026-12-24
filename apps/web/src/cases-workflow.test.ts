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

const projectFixture = {
  id: "proj-1",
  tenant_id: "tenant-1",
  slug: "main-search",
  name: "主搜",
  description: null,
  primary_connector_id: "con-1",
  staging_connector_id: null,
  field_mapping: {},
  status: "active",
  is_default: true,
  created_at: "2026-12-15T00:00:00.000Z",
  updated_at: "2026-12-15T00:00:00.000Z",
};

const caseFixture = {
  id: "cas_auto_1",
  tenant_id: "tenant-1",
  project_id: "proj-1",
  query: "蓝牙耳机",
  query_hash: "a".repeat(64),
  title: "蓝牙耳机 · 点击率偏低",
  description: "实时搜索返回 2 条结果。",
  source: "online_signal",
  status: "new",
  severity: "medium",
  signal_type: "low_ctr",
  affected_pv: 5,
  occurrence_count: 1,
  recurrence_count: 0,
  symptom_tags: ["low_ctr"],
  reasons: ["点击率偏低（0.00%）"],
  snapshot_items: [
    { rank: 1, item_id: "sku_1", title: "蓝牙耳机 Pro", score: 0.92, category: "数码" },
    { rank: 2, item_id: "sku_2", title: "耳机收纳盒", score: 0.31, category: "配件" },
  ],
  metadata: {
    auto_diagnosed: true,
    analysis_source: "heuristic",
    metrics: {
      known: true,
      pv: 5,
      clicks: 0,
      conversions: 0,
      ctr: 0,
      cvr: 0,
      zero_result_rate: 0,
      sources: ["embedded"],
      window: {
        from: "2026-12-18T00:00:00.000Z",
        to: "2026-12-25T00:00:00.000Z",
        granularity: "day",
      },
      updated_at: "2026-12-24T12:00:00.000Z",
    },
    diagnosis_context: {
      env: "primary",
      effective_query: "蓝牙耳机",
      expanded_queries: ["蓝牙耳机 降噪"],
      connector: { name: "Demo", type: "demo" },
      ruleset_version: "rp-main-v1",
      matched_rules: [{ id: "rule_1", type: "boost" }],
      result_count: 2,
    },
  },
  batch_id: null,
  cluster_id: "clu_1",
  source_round_id: null,
  experiment_id: null,
  variant_key: null,
  linked_ruleset_version: null,
  linked_experiment_id: null,
  created_at: "2026-12-24T12:00:00.000Z",
  updated_at: "2026-12-24T12:00:00.000Z",
};

describe("cases smart add, structured evidence detail and eval import", () => {
  it("creates a badcase from a single query and renders readable evidence and metrics", async () => {
    let autoBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectFixture] } };
      if (url.startsWith("/api/cases/cases?") && method === "GET") {
        return { body: { items: [] } };
      }
      if (url.startsWith("/api/cases/clusters") && method === "GET") {
        return { body: { items: [] } };
      }
      if (url === "/api/cases/auto-diagnose" && method === "POST") {
        autoBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          status: 201,
          body: {
            case: caseFixture,
            analysis: {
              title: caseFixture.title,
              description: caseFixture.description,
              signal_type: "low_ctr",
              severity: "medium",
              symptom_tags: ["low_ctr"],
              reasons: caseFixture.reasons,
              source: "heuristic",
              fallback: true,
              llm_error: "llm_not_configured",
            },
            evidence: {
              query: "蓝牙耳机",
              query_hash: "a".repeat(64),
              env: "primary",
              snapshot_items: caseFixture.snapshot_items,
              result_count: 2,
              metrics: caseFixture.metadata.metrics,
            },
            ingest: {
              ingested: 1,
              deduplicated: 0,
              cluster_ids: ["clu_1"],
              batch_id: "auto_1",
            },
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/cases/items");
    expect(wrapper.find('[data-test="badcase-add-button"]').exists()).toBe(true);
    await wrapper.find('[data-test="badcase-smart-add-button"]').trigger("click");
    await flushPromises();
    const queryInput = wrapper.find('[data-test="smart-add-query"]');
    await queryInput.setValue("蓝牙耳机");
    await wrapper.find('[data-test="smart-add-submit"]').trigger("click");
    await flushPromises();

    expect(autoBody).toMatchObject({ query: "蓝牙耳机" });
    expect(autoBody).toMatchObject({ project_id: "proj-1" });

    const drawer = wrapper.find('[data-test="case-detail-drawer"]');
    expect(drawer.exists()).toBe(true);
    expect(wrapper.find('[data-test="case-snapshot-table"]').exists()).toBe(true);
    const text = wrapper.text();
    expect(text).toContain("蓝牙耳机 Pro");
    expect(text).toContain("sku_1");
    expect(text).toContain("0.92");
    expect(wrapper.find('[data-test="case-detail-metrics"]').text()).toContain("PV");
    expect(wrapper.find('[data-test="case-detail-metrics"]').text()).toContain("0.00%");
    expect(wrapper.find('[data-test="case-detail-metrics"]').text()).toContain("embedded");
    const context = wrapper.find('[data-test="case-detail-context"]').text();
    expect(context).toContain("蓝牙耳机");
    expect(context).toContain("蓝牙耳机 降噪");
    expect(context).toContain("Demo · demo");
    expect(wrapper.find('[data-test="case-detail-debug"]').exists()).toBe(true);
  });

  it("shows explicit empty evidence copy and unknown metrics for manual cases", async () => {
    const manualCase = {
      ...caseFixture,
      id: "cas_manual_1",
      source: "manual",
      snapshot_items: [],
      metadata: {
        metrics: {
          known: false,
          pv: null,
          clicks: null,
          conversions: null,
          ctr: null,
          cvr: null,
          zero_result_rate: null,
          sources: [],
          window: null,
          updated_at: null,
          reason: "no_data",
        },
      },
    };
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectFixture] } };
      if (url.startsWith("/api/cases/cases?") && method === "GET") {
        return { body: { items: [manualCase] } };
      }
      if (url.startsWith("/api/cases/clusters") && method === "GET") {
        return { body: { items: [] } };
      }
      if (url === "/api/cases/cases/cas_manual_1" && method === "GET") {
        return { body: manualCase };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/cases/items");
    await wrapper.find('[data-test="case-detail-cas_manual_1"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="case-snapshot-empty"]').text()).toContain("暂未采集搜索");
    expect(wrapper.find('[data-test="case-metrics-unknown"]').text()).toContain("不填充零值");
  });

  it("imports eval low-score candidates and shows AI cluster organization result", async () => {
    let importBody: Record<string, unknown> | null = null;
    const requests: string[] = [];
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectFixture] } };
      if (url.startsWith("/api/eval/rounds/evr-1/low-score-queries") && method === "GET") {
        requests.push(url);
        return {
          body: {
            total: 2,
            next_cursor: null,
            queries: [
              {
                query_id: "q1",
                query: "降噪耳机",
                query_hash: "b".repeat(64),
                avg_score: 0.4,
                zero_result: true,
                error_tags: [],
                symptom_tags: ["zero_result", "synonym_missing"],
                reasons: ["零结果"],
                daily_pv: 1200,
                category: "数码",
                top_k_items: [
                  { rank: 1, product_id: "sku_1", item_id: "sku_1", title: "主动降噪耳机", grade: 3, symptom_tags: [] },
                ],
              },
              {
                query_id: "q2",
                query: "机械键盘",
                query_hash: "c".repeat(64),
                avg_score: 0.9,
                zero_result: false,
                error_tags: [],
                symptom_tags: [],
                reasons: [],
                daily_pv: 300,
                category: "数码",
                top_k_items: [],
              },
            ],
          },
        };
      }
      if (url.startsWith("/api/eval/rounds") && method === "GET") {
        requests.push(url);
        return {
          body: {
            items: [
              {
                id: "evr-1",
                tenant_id: "tenant-1",
                project_id: "proj-1",
                name: "v2 评测",
                status: "done",
                mode: "llm_panel",
                config: "{}",
                created_at: "2026-12-20T00:00:00.000Z",
                completed_at: "2026-12-21T00:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url === "/api/cases/import/eval" && method === "POST") {
        importBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          status: 200,
          body: {
            ingest: {
              ingested: 2,
              deduplicated: 0,
              cluster_ids: ["clu-ai-1", "clu-ai-2"],
              batch_id: "eval_round_evr-1",
            },
            organization: {
              applied: true,
              source: "ai",
              fallback: false,
              clusters: [
                { cluster_id: "clu-ai-1", title: "降噪耳机同义召回", case_ids: ["cas_1"], created: true },
                { cluster_id: "clu-ai-2", title: "机械键盘排序问题", case_ids: ["cas_2"], created: false },
              ],
            },
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/cases/import");
    expect(wrapper.find('[data-test="import-source-tabs"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="import-source-eval"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.find('[data-test="import-source-file"]').attributes("aria-selected")).toBe("false");
    await wrapper.find('[data-test="import-source-file"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="import-source-file"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.find('[data-test="import-eval-panel"]').attributes("style")).toContain("display: none");
    expect(wrapper.find('[data-test="import-file-panel"]').attributes("style") ?? "").not.toContain("display: none");
    await wrapper.find('[data-test="import-source-eval"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="import-eval-panel"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="import-eval-panel"]').attributes("style") ?? "").not.toContain("display: none");
    expect(wrapper.find('[data-test="import-file-panel"]').attributes("style")).toContain("display: none");
    expect(wrapper.find('[data-test="import-source-eval"]').attributes("aria-selected")).toBe("true");
    const roundSelect = wrapper.find('[data-test="import-eval-round"]');
    await roundSelect.setValue("evr-1");
    await flushPromises();
    expect(requests.some((url) => url.includes("low-score-queries"))).toBe(true);
    expect(wrapper.find('[data-test="import-eval-candidates"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("降噪耳机");

    await wrapper.find('[data-test="import-eval-submit"]').trigger("click");
    await flushPromises();
    expect(importBody).toMatchObject({
      project_id: "proj-1",
      round_id: "evr-1",
      organize: true,
    });
    const queries = (importBody as { queries: Array<Record<string, unknown>> }).queries;
    expect(queries).toHaveLength(2);
    expect(queries[0]).toMatchObject({
      query: "降噪耳机",
      avg_score: 0.4,
      zero_result: true,
      daily_pv: 1200,
    });
    expect((queries[0]!.top_k_items as unknown[]).length).toBe(1);
    const result = wrapper.find('[data-test="import-eval-result"]');
    expect(result.exists()).toBe(true);
    expect(result.text()).toContain("降噪耳机同义召回");
    expect(result.text()).toContain("新建簇");
    expect(result.text()).toContain("复用已有簇");
    expect(result.text()).toContain("AI 语义整理");
  });

  it("presents cases workflow in discover -> induct -> governance order", async () => {
    const urls: string[] = [];
    installFetchMock((url) => {
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectFixture] } };
      if (url.startsWith("/api/cases/clusters")) {
        urls.push(url);
        return { body: { items: [] } };
      }
      if (url.startsWith("/api/cases/cases")) return { body: { items: [] } };
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();

    const itemsWrapper = await mountAt(ctx, "/cases/items");
    const discoverGuide = itemsWrapper.find('[data-test="workflow-guide"]');
    expect(discoverGuide.exists()).toBe(true);
    expect(discoverGuide.text()).toContain("发现问题");
    expect(discoverGuide.text()).toContain("归纳问题");
    expect(discoverGuide.text()).toContain("治理问题");
    expect(itemsWrapper.find('[data-test="cases-next-induct"]').attributes("href")).toBe(
      "/cases/clusters",
    );

    await ctx.router.push("/cases/clusters");
    await flushPromises();
    const clustersWrapper = await mountAt(ctx, "/cases/clusters");
    expect(clustersWrapper.find("h1").text()).toBe("AI 问题簇");
    expect(clustersWrapper.find('[data-test="cases-next-govern"]').attributes("href")).toBe(
      "/cases/governance",
    );

    const governanceWrapper = await mountAt(ctx, "/cases/governance");
    expect(governanceWrapper.find('[data-test="cases-governance-page"]').exists()).toBe(true);
    expect(governanceWrapper.find("h1").text()).toBe("治理问题");
    expect(governanceWrapper.find('[data-test="cluster-merge-selected"]').exists()).toBe(false);
    expect(urls.some((url) => url.includes("queue=pending_attribution"))).toBe(true);
    expect(governanceWrapper.find('[data-test="cases-back-discover"]').attributes("href")).toBe(
      "/cases/items",
    );
  });
});
