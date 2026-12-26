import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestApp, defaultMockHandler, installFetchMock, mountAt, setControlValue } from "./test/helpers";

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

    const dialog = wrapper.find('[data-test="case-detail-dialog"]');
    expect(dialog.exists()).toBe(true);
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
    const wrapper = await mountAt(ctx, "/cases/items");
    await wrapper.find('[data-test="badcase-import-button"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="cases-import-dialog"]').exists()).toBe(true);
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
    await setControlValue(wrapper, 'import-eval-round', "evr-1");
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

  it("presents cases workflow as discovery then merged cluster workspace", async () => {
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
    expect(itemsWrapper.find("h1").text()).toBe("Badcase 明细");
    expect(itemsWrapper.find('[data-test="workflow-guide"]').exists()).toBe(false);

    const clustersWrapper = await mountAt(ctx, "/cases/clusters");
    expect(clustersWrapper.find("h1").text()).toBe("问题簇");
    expect(clustersWrapper.find('[data-test="workflow-guide"]').exists()).toBe(false);
    expect(clustersWrapper.find('[data-test="cluster-merge-selected"]').exists()).toBe(true);
    const tabs = clustersWrapper.find('[data-test="cluster-queue-tabs"]').text();
    expect(tabs).toContain("待归因");
    expect(tabs).toContain("已移交");
    expect(tabs).toContain("合并建议");

    const governanceWrapper = await mountAt(ctx, "/cases/governance");
    expect(ctx.router.currentRoute.value.path).toBe("/cases/clusters");
    expect(ctx.router.currentRoute.value.query.queue).toBe("pending_attribution");
    expect(governanceWrapper.find('[data-test="cases-clusters-page"]').exists()).toBe(true);
    expect(governanceWrapper.find('[data-test="cluster-merge-selected"]').exists()).toBe(true);
    expect(urls.some((url) => url.includes("queue=pending_attribution"))).toBe(true);
  });

  it("renders problem overview with PV-sized severity bubbles, live PV, progress and top clusters", async () => {
    const requests: string[] = [];
    const overviewBody = {
      project_id: "proj-1",
      generated_at: "2026-12-24T12:00:00.000Z",
      window: {
        from: "2026-12-18T00:00:00.000Z",
        to: "2026-12-25T00:00:00.000Z",
        days: 7,
        granularity: "day",
      },
      kpis: {
        active_clusters: 2,
        total_clusters: 4,
        active_badcases: 5,
        total_badcases: 7,
        clustered_badcases: 7,
        average_cases_per_cluster: 1.75,
        active_pv: 1000,
        resolved_clusters: 2,
        resolution_rate: 0.5,
        live_metrics_clusters: 2,
        live_metrics_coverage: 1,
      },
      type_distribution: [
        {
          signal_bucket: "zero_result",
          cluster_count: 1,
          cluster_share: 0.5,
          badcase_count: 3,
          pv: 800,
          pv_share: 0.8,
          severity: "critical",
        },
        {
          signal_bucket: "low_relevance",
          cluster_count: 1,
          cluster_share: 0.5,
          badcase_count: 2,
          pv: 200,
          pv_share: 0.2,
          severity: "medium",
        },
      ],
      status_progress: [
        { status: "open", cluster_count: 1, share: 0.25, pv: 800, pv_share: 0.8 },
        { status: "attributed", cluster_count: 1, share: 0.25, pv: 200, pv_share: 0.2 },
        { status: "fixing", cluster_count: 0, share: 0, pv: 0, pv_share: 0 },
        { status: "verified", cluster_count: 1, share: 0.25, pv: 0, pv_share: 0 },
        { status: "closed", cluster_count: 1, share: 0.25, pv: 0, pv_share: 0 },
      ],
      top_clusters: [
        {
          cluster_id: "clu_big",
          title: "降噪耳机零结果",
          status: "open",
          signal_bucket: "zero_result",
          root_cause_category: "recall",
          root_cause_summary: "召回不足",
          case_count: 3,
          stored_affected_pv: 500,
          pv: 800,
          pv_source: "live",
          pv_share: 0.8,
          severity: "critical",
          representative_queries: [
            { case_id: "cas_1", query: "降噪耳机", query_hash: "h1", affected_pv: 300 },
          ],
          metrics: {
            known: true,
            coverage: 1,
            pv: 800,
            clicks: 8,
            conversions: 1,
            ctr: 0.01,
            cvr: 0.00125,
            zero_result_rate: 0.4,
            sources: ["embedded"],
            updated_at: "2026-12-24T12:00:00.000Z",
          },
          linked_ruleset_version: null,
          linked_experiment_id: null,
          updated_at: "2026-12-24T12:00:00.000Z",
        },
        {
          cluster_id: "clu_small",
          title: "机械键盘排序靠后",
          status: "attributed",
          signal_bucket: "low_relevance",
          root_cause_category: "ranking",
          root_cause_summary: "排序权重",
          case_count: 2,
          stored_affected_pv: 100,
          pv: 200,
          pv_source: "stored",
          pv_share: 0.2,
          severity: "medium",
          representative_queries: [
            { case_id: "cas_2", query: "机械键盘", query_hash: "h2", affected_pv: 100 },
          ],
          metrics: {
            known: false,
            coverage: 0,
            pv: null,
            clicks: null,
            conversions: null,
            ctr: null,
            cvr: null,
            zero_result_rate: null,
            sources: [],
            updated_at: null,
          },
          linked_ruleset_version: null,
          linked_experiment_id: null,
          updated_at: "2026-12-24T12:00:00.000Z",
        },
      ],
    };
    installFetchMock((url) => {
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectFixture] } };
      if (url.startsWith("/api/cases/overview")) {
        requests.push(url);
        return { body: overviewBody };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/cases/overview");
    expect(wrapper.find("h1").text()).toBe("问题概览");
    expect(wrapper.find('[data-test="overview-kpis"]').text()).toContain("1,000");
    expect(wrapper.find('[data-test="overview-kpis"]').text()).toContain("50.0%");
    expect(wrapper.find('[data-test="overview-live-meta"]').exists()).toBe(false);

    const bigBubble = wrapper.find('[data-test="overview-bubble-clu_big"]');
    const smallBubble = wrapper.find('[data-test="overview-bubble-clu_small"]');
    expect(bigBubble.exists()).toBe(true);
    expect(smallBubble.exists()).toBe(true);
    expect(bigBubble.classes()).toContain("severity-critical");
    expect(smallBubble.classes()).toContain("severity-medium");
    const bigWidth = Number.parseFloat(String(bigBubble.attributes("style") ?? "").match(/width:\s*([\d.]+)px/)?.[1] ?? "0");
    const smallWidth = Number.parseFloat(String(smallBubble.attributes("style") ?? "").match(/width:\s*([\d.]+)px/)?.[1] ?? "0");
    expect(bigWidth).toBeGreaterThan(smallWidth);
    expect(wrapper.find('[data-test="overview-legend"]').text()).toContain("气泡大小");
    expect(wrapper.find('[data-test="overview-legend"]').text()).toContain("严重程度");

    expect(wrapper.find('[data-test="overview-type-zero_result"]').text()).toContain("800");
    expect(wrapper.find('[data-test="overview-type-zero_result"]').text()).toContain("80.0%");
    expect(
      wrapper.find('[data-test="overview-stage-open"]').attributes("href"),
    ).toBe("/cases/clusters?status=open");
    expect(wrapper.find('[data-test="overview-pv-source-clu_big"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="overview-pv-source-clu_small"]').text()).toContain("快照");
    expect(wrapper.find('[data-test="overview-govern-clu_big"]').attributes("href")).toBe(
      "/cases/clusters/clu_big",
    );

    const overviewFilter = wrapper.find('[data-test="overview-window"]');
    expect(overviewFilter.exists()).toBe(true);
    expect(wrapper.find('.sl-page-header__actions [data-test="overview-window"]').exists()).toBe(
      false,
    );
    expect(overviewFilter.find('[data-test="time-range-option-7"]').exists()).toBe(true);
    expect(overviewFilter.find('[data-test="time-range-option-14"]').exists()).toBe(true);
    expect(overviewFilter.find('[data-test="time-range-option-30"]').exists()).toBe(true);
    expect(overviewFilter.find('[data-test="time-range-option-90"]').exists()).toBe(true);
    expect(overviewFilter.find('[data-test="time-range-option-180"]').exists()).toBe(false);
    expect(overviewFilter.find('[data-test="time-range-window"]').text()).toContain("近 7 天");
    expect(requests.some((url) => url.includes("days=7"))).toBe(true);
    expect(
      wrapper.find('[data-test="overview-kpi-pv"] [data-test="metric-window"]').exists(),
    ).toBe(false);

    await overviewFilter.find('[data-test="time-range-option-30"]').trigger("click");
    await flushPromises();
    expect(requests.some((url) => url.includes("days=30"))).toBe(true);
    expect(
      wrapper.find('[data-test="overview-window"] [data-test="time-range-window"]').text(),
    ).toContain("近 30 天");
    expect(
      wrapper.find('[data-test="overview-kpi-pv"] [data-test="metric-window"]').exists(),
    ).toBe(false);
  });

  it("shows empty overview with discovery and import actions", async () => {
    installFetchMock((url) => {
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectFixture] } };
      if (url.startsWith("/api/cases/overview")) {
        return {
          body: {
            project_id: "proj-1",
            generated_at: "2026-12-24T12:00:00.000Z",
            window: {
              from: "2026-12-18T00:00:00.000Z",
              to: "2026-12-25T00:00:00.000Z",
              days: 7,
              granularity: "day",
            },
            kpis: {
              active_clusters: 0,
              total_clusters: 0,
              active_badcases: 0,
              total_badcases: 0,
              clustered_badcases: 0,
              average_cases_per_cluster: 0,
              active_pv: 0,
              resolved_clusters: 0,
              resolution_rate: 0,
              live_metrics_clusters: 0,
              live_metrics_coverage: 0,
            },
            type_distribution: [],
            status_progress: [],
            top_clusters: [],
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/cases/overview");
    expect(wrapper.find('[data-test="overview-empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="overview-go-discover"]').attributes("href")).toBe("/cases/items");
    expect(wrapper.find('[data-test="overview-go-import"]').attributes("href")).toBe(
      "/cases/items?import=1",
    );
  });
});
