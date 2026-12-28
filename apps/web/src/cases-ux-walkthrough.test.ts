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

const windowOf = (days = 7) => ({
  from: days === 14 ? "2026-12-11T00:00:00.000Z" : "2026-12-18T00:00:00.000Z",
  to: "2026-12-25T00:00:00.000Z",
  days,
  granularity: "day" as const,
});

const onlineKnown = {
  known: true,
  coverage: 1,
  pv: 800,
  clicks: 64,
  conversions: 8,
  ctr: 0.08,
  cvr: 0.01,
  zero_result_rate: 0.2,
  sources: ["embedded"],
  updated_at: "2026-12-24T08:00:00.000Z",
};

const onlineUnknown = {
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
};

function clusterFixture(overrides: Record<string, unknown> = {}) {
  return {
    cluster_id: "clu-1",
    project_id: "proj-1",
    title: "降噪耳机召回不足",
    status: "fixing",
    signal_bucket: "zero_result",
    root_cause_category: "recall",
    root_cause_summary: "召回链缺失同义词",
    confidence: 86,
    recommendation: "补充同义词规则",
    affected_pv: 500,
    case_count: 2,
    representative_queries: [
      { case_id: "cas_1", query: "降噪耳机", query_hash: "h1", affected_pv: 300, symptom_tags: [] },
    ],
    linked_ruleset_version: "rp-main-v1",
    linked_experiment_id: "exp_1",
    assignee_id: null,
    severity: "high",
    severity_source: "derived",
    attributions: [],
    created_at: "2026-12-15T08:00:00.000Z",
    updated_at: "2026-12-24T08:00:00.000Z",
    stored_affected_pv: 500,
    pv: 800,
    pv_source: "live",
    metrics: onlineKnown,
    metrics_window: windowOf(7),
    offline_metrics: {
      known: true,
      coverage: 1,
      case_count: 2,
      known_case_count: 2,
      avg_ndcg: 0.78,
      avg_relevance_score: 1.6,
      low_score_rate: 0.35,
      low_score_count: 2,
      topk_avg_score: 1.5,
      round_ids: ["round_1"],
      rounds: [{ round_id: "round_1", round_name: "核心回归轮次", status: "done", href: "/eval/rounds/round_1" }],
    },
    stage: {
      key: "rule_gate_running",
      track: "rules",
      main_status: "fixing",
      sub_stage: "gate_running",
      reason: null,
      target_cluster_id: null,
      target_cluster_title: null,
      ticket_status: null,
      links: [
        {
          kind: "ruleset",
          target_id: "rp-main-v1",
          label: "主搜核心规则集",
          to: "/rules/releases?ruleset_version=rp-main-v1",
        },
        { kind: "gate_run", target_id: "gate_1", label: "gate_1", to: "/eval/gates/gate_1" },
        { kind: "experiment", target_id: "exp_1", label: "排序优化实验", to: "/experiments/exp_1" },
        { kind: "ticket", target_id: "tkt_1", label: "算法单", to: "/cases/clusters/clu-1#cluster-tickets" },
      ],
    },
    attribution_meta: {
      source: "llm",
      model: "gpt-4o-mini",
      provider: "openai",
      attributed_at: "2026-12-23T10:00:00.000Z",
      confidence: 86,
    },
    provenance: {
      source_type: "experiment",
      experiment: {
        experiment_id: "exp_1",
        name: "排序优化实验",
        status: "running",
        variant_key: "treat",
        arm: "treatment",
        href: "/experiments/exp_1",
      },
      round: {
        round_id: "round_1",
        name: "核心回归轮次",
        status: "done",
        href: "/eval/rounds/round_1",
      },
      pipeline: {
        profile_id: "pipe_1",
        slug: "main",
        name: "主搜管线",
        version: "pl-v3",
        href: "/rules/pipelines/pipe_1",
      },
      ruleset: {
        ruleset_id: "rs_1",
        slug: "main",
        version: "rp-main-v1",
        name: "主搜核心规则集",
        status: "draft",
        href: "/rules/releases?ruleset_version=rp-main-v1",
      },
      disposition_links: [
        {
          kind: "ruleset",
          target_id: "rp-main-v1",
          label: "主搜核心规则集",
          to: "/rules/releases?ruleset_version=rp-main-v1",
        },
        { kind: "gate_run", target_id: "gate_1", label: "gate_1", to: "/eval/gates/gate_1" },
        { kind: "experiment", target_id: "exp_1", label: "排序优化实验", to: "/experiments/exp_1" },
        { kind: "eval_round", target_id: "round_1", label: "核心回归轮次", to: "/eval/rounds/round_1" },
      ],
    },
    ...overrides,
  };
}

function caseFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "cas_1",
    project_id: "proj-1",
    query: "降噪耳机",
    query_hash: "h1",
    title: "降噪耳机 · 召回不足",
    description: null,
    source: "online_signal",
    status: "new",
    severity: "high",
    signal_type: "zero_result",
    affected_pv: 120,
    occurrence_count: 1,
    recurrence_count: 0,
    symptom_tags: [],
    reasons: ["召回不足"],
    snapshot_items: [
      { rank: 1, item_id: "sku_1", title: "主动降噪耳机", score: 0.9, category: "数码", price: 299 },
    ],
    metadata: {
      analysis_source: "heuristic",
      analysis_model: "heuristic-rules",
      analysis_provider: "heuristic",
      analyzed_at: "2026-12-24T08:00:00.000Z",
      metrics: onlineKnown,
    },
    batch_id: null,
    cluster_id: "clu-1",
    source_round_id: "round_1",
    experiment_id: "exp_1",
    variant_key: "treat",
    linked_ruleset_version: "rp-main-v1",
    linked_experiment_id: "exp_1",
    created_at: "2026-12-24T08:00:00.000Z",
    updated_at: "2026-12-24T08:00:00.000Z",
    stored_affected_pv: 120,
    pv: 500,
    pv_source: "live",
    metrics: { ...onlineKnown, pv: 500, clicks: 50, conversions: 5, ctr: 0.1, cvr: 0.01, zero_result_rate: 0.2 },
    metrics_window: windowOf(7),
    offline_metrics: {
      known: true,
      round_id: "round_1",
      round_name: "核心回归轮次",
      round_status: "done",
      gate_run_id: "gate_1",
      ndcg: 0.82,
      topk_avg_score: 1.5,
      low_score_count: 1,
      low_score_rate: 0.5,
      avg_relevance_score: 1.5,
      item_count: 2,
      source: "eval_round",
    },
    provenance: {
      source_type: "online_signal",
      round: { round_id: "round_1", name: "核心回归轮次", status: "done", href: "/eval/rounds/round_1" },
      experiment: {
        experiment_id: "exp_1",
        name: "排序优化实验",
        status: "running",
        variant_key: "treat",
        arm: "treatment",
        href: "/experiments/exp_1",
      },
      pipeline: {
        profile_id: "pipe_1",
        slug: "main",
        name: "主搜管线",
        version: "pl-v3",
        href: "/rules/pipelines/pipe_1",
      },
      ruleset: {
        ruleset_id: "rs_1",
        slug: "main",
        version: "rp-main-v1",
        name: "主搜核心规则集",
        status: "draft",
        href: "/rules/releases?ruleset_version=rp-main-v1",
      },
      disposition_links: [
        { kind: "cluster", target_id: "clu-1", label: "降噪耳机召回不足", to: "/cases/clusters/clu-1" },
        { kind: "experiment", target_id: "exp_1", label: "排序优化实验", to: "/experiments/exp_1" },
        { kind: "eval_round", target_id: "round_1", label: "核心回归轮次", to: "/eval/rounds/round_1" },
      ],
      attribution: {
        source: "heuristic",
        model: "heuristic-rules",
        provider: "heuristic",
        attributed_at: "2026-12-24T08:00:00.000Z",
        confidence: null,
      },
    },
    ...overrides,
  };
}

function verificationFixture(days = 7) {
  return {
    cluster_id: "clu-1",
    project_id: "proj-1",
    status: "fixing",
    root_cause_category: "recall",
    severity: "high",
    assignee_id: null,
    stored_affected_pv: 500,
    linked: { ruleset_version: "rp-main-v1", experiment_id: "exp_1" },
    window: windowOf(days),
    metrics: {
      known: true,
      coverage: 1,
      pv: 800,
      clicks: 64,
      conversions: 8,
      ctr: 0.08,
      cvr: 0.01,
      zero_result_rate: 0.2,
      sources: ["embedded"],
      updated_at: "2026-12-24T08:00:00.000Z",
    },
    trend: [
      {
        date: "2026-12-23",
        known: true,
        pv: 800,
        clicks: 64,
        conversions: 8,
        zero_result_count: 160,
        ctr: 0.08,
        cvr: 0.01,
        zero_result_rate: 0.2,
        sources: ["embedded"],
        updated_at: "2026-12-24T08:00:00.000Z",
      },
    ],
    latest_serp_sample: null,
  };
}

function discoveryFixture(overrides: Record<string, unknown> = {}) {
  return {
    project_id: "proj-1",
    cluster_id: "clu-1",
    case_id: null,
    seed_queries: ["降噪耳机"],
    expansion_source: "heuristic",
    fallback: true,
    llm_error: "llm_not_configured",
    window: windowOf(7),
    scanned_library: 4,
    probed: 2,
    probe_errors: 0,
    candidates: [
      {
        query: "降噪耳机 推荐",
        query_hash: "h_high",
        origin: "heuristic",
        origins: ["heuristic"],
        reasons: ["常见长尾修饰：推荐"],
        real_pv: 320,
        real_pv_known: true,
        real_pv_source: "live",
        exists_as_case: false,
        high_risk: true,
        risk_flags: ["zero_result"],
        top3: [],
        probe: {
          available: true,
          env: "primary",
          result_count: 0,
          effective_query: "降噪耳机 推荐",
          snapshot_items: [],
          matched_rule_ids: [],
          metrics_known: true,
          online_pv: 320,
          reason: null,
        },
        suggested_signal_type: "zero_result",
        suggested_severity: "high",
      },
      {
        query: "蓝牙耳机 降噪",
        query_hash: "h_lib",
        origin: "library",
        origins: ["library", "online_log"],
        reasons: ["项目查询库相似词"],
        real_pv: 150,
        real_pv_known: false,
        real_pv_source: "snapshot",
        exists_as_case: false,
        high_risk: true,
        risk_flags: ["low_relevance", "same_false_positive_rule"],
        top3: [
          { rank: 1, item_id: "sku_low", title: "相关性偏低的商品", score: 0.2, category: "数码", price: 99 },
        ],
        probe: {
          available: true,
          env: "primary",
          result_count: 1,
          effective_query: "蓝牙耳机 降噪",
          snapshot_items: [
            { rank: 1, item_id: "sku_low", title: "相关性偏低的商品", score: 0.2, category: "数码", price: 99 },
          ],
          matched_rule_ids: ["rule_fp"],
          metrics_known: false,
          online_pv: null,
          reason: null,
        },
        suggested_signal_type: "low_relevance",
        suggested_severity: "high",
      },
    ],
    ...overrides,
  };
}

describe("UX-CA cases walkthrough frontend", () => {
  it("CA-01/CA-03 aligns overview top clusters with cluster list PV and shows detailed stage links", async () => {
    const overviewRequests: string[] = [];
    const clusterRequests: string[] = [];
    const overviewBody = {
      project_id: "proj-1",
      generated_at: "2026-12-24T12:00:00.000Z",
      window: windowOf(7),
      kpis: {
        active_clusters: 2,
        total_clusters: 2,
        active_badcases: 4,
        total_badcases: 4,
        clustered_badcases: 4,
        average_cases_per_cluster: 2,
        active_pv: 800,
        resolved_clusters: 0,
        resolution_rate: 0,
        live_metrics_clusters: 2,
        live_metrics_coverage: 1,
      },
      type_distribution: [],
      status_progress: [],
      top_clusters: [
        {
          ...clusterFixture(),
          pv: 800,
          pv_share: 0.8,
          case_count: 2,
          root_cause_summary: "召回链缺失同义词",
        },
        {
          ...clusterFixture({
            cluster_id: "clu-2",
            title: "机械键盘排序靠后",
            status: "attributed",
            signal_bucket: "low_relevance",
            root_cause_category: "ranking",
            severity: "medium",
            pv: 200,
            pv_source: "stored",
            stored_affected_pv: 200,
            metrics: onlineUnknown,
            offline_metrics: {
              known: false,
              coverage: 0,
              case_count: 1,
              known_case_count: 0,
              avg_ndcg: null,
              avg_relevance_score: null,
              low_score_rate: null,
              low_score_count: 0,
              topk_avg_score: null,
              round_ids: [],
              rounds: [],
            },
            stage: {
              key: "pending_human_confirmation",
              track: "model",
              main_status: "attributed",
              sub_stage: "human_confirmation",
              links: [],
              reason: null,
              target_cluster_id: null,
              target_cluster_title: null,
              ticket_status: null,
            },
          }),
          pv: 200,
          pv_share: 0.2,
          case_count: 2,
        },
      ],
    };
    const clusterBody = {
      items: [
        clusterFixture(),
        clusterFixture({
          cluster_id: "clu-2",
          title: "机械键盘排序靠后",
          status: "attributed",
          signal_bucket: "low_relevance",
          root_cause_category: "ranking",
          severity: "medium",
          pv: 200,
          pv_source: "stored",
          stored_affected_pv: 200,
          metrics: onlineUnknown,
          offline_metrics: {
            known: false,
            coverage: 0,
            case_count: 1,
            known_case_count: 0,
            avg_ndcg: null,
            avg_relevance_score: null,
            low_score_rate: null,
            low_score_count: 0,
            topk_avg_score: null,
            round_ids: [],
            rounds: [],
          },
          stage: {
            key: "pending_human_confirmation",
            track: "model",
            main_status: "attributed",
            sub_stage: "human_confirmation",
            links: [],
            reason: null,
            target_cluster_id: null,
            target_cluster_title: null,
            ticket_status: null,
          },
        }),
      ],
      total: 2,
      limit: 10,
      offset: 0,
      queue_counts: { all: 2, pending_attribution: 1, merge_suggestion: 0, handoff_sent: 0, to_verify: 1 },
      pending_unclustered_badcases: 4,
      window: windowOf(7),
    };
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectFixture] } };
      if (url.startsWith("/api/cases/overview") && method === "GET") {
        overviewRequests.push(url);
        return { body: overviewBody };
      }
      if (url.startsWith("/api/cases/clusters?") && method === "GET") {
        clusterRequests.push(url);
        return { body: clusterBody };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const overview = await mountAt(ctx, "/cases/overview");
    expect(overview.text()).toContain("高优待治理问题簇（Top 2）");
    expect(overview.find('[data-test="overview-all-clusters-link"]').attributes("href")).toBe(
      "/cases/clusters?days=7",
    );
    expect(overview.find('[data-test="overview-pv-source-clu-1"]').exists()).toBe(false);
    expect(overview.find('[data-test="overview-pv-source-clu-2"]').text()).toContain("快照");
    expect(overview.find('[data-test="overview-stage-cell-clu-1"]').text()).toContain("离线回归门禁中");
    expect(overview.find('[data-test="overview-stage-cell-clu-2"]').text()).toContain("待人工确认根因");
    expect(overviewRequests.some((url) => url.includes("days=7"))).toBe(true);

    const wrapper = await mountAt(ctx, "/cases/clusters");
    await flushPromises();
    expect(wrapper.find('[data-test="clusters-active-window"]').exists()).toBe(false);
    expect(wrapper.find('.sl-page-header__actions [data-test="cases-clusters-window"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="cases-clusters-window"] [data-test="time-range-window"]').text()).toContain("近 7 天");
    expect(wrapper.find('[data-test="cluster-pv-source-clu-1"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="cluster-pv-source-clu-2"]').text()).toContain("快照");
    const stage = wrapper.find('[data-test="cluster-stage-clu-1"]');
    expect(stage.text()).toContain("离线回归门禁中");
    expect(stage.text()).toContain("规则轨");
    expect(wrapper.find('[data-test="cluster-stage-link-clu-1-ruleset"]').attributes("href")).toBe(
      "/rules/releases?ruleset_version=rp-main-v1",
    );
    expect(wrapper.find('[data-test="cluster-stage-link-clu-1-gate_run"]').attributes("href")).toBe(
      "/eval/gates/gate_1",
    );
    expect(wrapper.find('[data-test="cluster-stage-link-clu-1-experiment"]').attributes("href")).toBe(
      "/experiments/exp_1",
    );
    expect(wrapper.find('[data-test="cluster-stage-link-clu-1-ticket"]').attributes("href")).toBe(
      "/cases/clusters/clu-1#cluster-tickets",
    );
    expect(wrapper.find('[data-test="cluster-online-metrics-clu-1"]').text()).toContain("CTR 8.0%");
    expect(wrapper.find('[data-test="cluster-online-metrics-clu-1"]').text()).toContain("零结果 20.0%");
    expect(wrapper.find('[data-test="cluster-offline-metrics-clu-1"]').text()).toContain("NDCG 0.78");
    expect(wrapper.find('[data-test="cluster-offline-metrics-clu-2"]').text()).toContain("暂无离线评测数据");
    const clustersPageRequest = clusterRequests.find(
      (url) => new URL(url, "http://localhost").searchParams.get("limit") === "10",
    );
    expect(clustersPageRequest).toBeTruthy();
    expect(clustersPageRequest).toContain("days=7");

    await wrapper.find('[data-test="cases-clusters-window"] [data-test="time-range-option-14"]').trigger("click");
    await flushPromises();
    expect(clusterRequests.some((url) => url.includes("days=14"))).toBe(true);
  });

  it("CA-02 triggers AI organize for pending unclustered badcases without leaving the clusters page and aliases badcases route", async () => {
    const requests: Array<{ url: string; method: string; body: Record<string, unknown> | null }> = [];
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectFixture] } };
      if (url === "/api/cases/organize" && method === "POST") {
        const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
        requests.push({ url, method, body });
        return {
          body: {
            applied: true,
            source: "deterministic",
            fallback: false,
            clusters: [{ cluster_id: "clu-1", title: "降噪耳机", case_ids: ["cas_9"], created: false }],
          },
        };
      }
      if (url.startsWith("/api/cases/clusters?") && method === "GET") {
        requests.push({ url, method, body: null });
        return {
          body: {
            items: [clusterFixture()],
            total: 1,
            limit: 10,
            offset: 0,
            queue_counts: { all: 1, pending_attribution: 0, merge_suggestion: 0, handoff_sent: 0, to_verify: 1 },
            pending_unclustered_badcases: 4,
            window: windowOf(7),
          },
        };
      }
      if (url.startsWith("/api/cases/cases?") && method === "GET") {
        return { body: { items: [], total: 0, limit: 10, offset: 0 } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/cases/clusters");
    await flushPromises();
    const organizeButton = wrapper.find('[data-test="clusters-organize-pending"]');
    expect(organizeButton.text()).toContain("当前有 4 条待归簇");
    await organizeButton.trigger("click");
    await flushPromises();
    const organizeCall = requests.find((call) => call.url === "/api/cases/organize");
    expect(organizeCall?.method).toBe("POST");
    expect(organizeCall?.body).toMatchObject({ project_id: "proj-1", use_ai: true });
    expect(ctx.router.currentRoute.value.path).toBe("/cases/clusters");
    expect(requests.filter((call) => call.url.startsWith("/api/cases/clusters?")).length).toBeGreaterThanOrEqual(2);

    await ctx.router.push("/cases/badcases");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/cases/items");
  });

  it("CA-03 labels convergence and verification stages distinctly", async () => {
    const items = [
      clusterFixture({
        cluster_id: "clu-merged",
        status: "closed",
        stage: {
          key: "merged",
          track: "convergence",
          main_status: "closed",
          sub_stage: "merged",
          reason: null,
          target_cluster_id: "clu-target",
          target_cluster_title: "目标簇标题",
          ticket_status: null,
          links: [{ kind: "cluster", target_id: "clu-target", label: "目标簇标题", to: "/cases/clusters/clu-target" }],
        },
      }),
      clusterFixture({
        cluster_id: "clu-ignored",
        status: "closed",
        stage: {
          key: "ignored",
          track: "convergence",
          main_status: "closed",
          sub_stage: "ignored",
          reason: "重复反馈",
          target_cluster_id: null,
          target_cluster_title: null,
          ticket_status: null,
          links: [],
        },
      }),
      clusterFixture({
        cluster_id: "clu-ai",
        status: "fixing",
        stage: {
          key: "rule_ai_draft",
          track: "rules",
          main_status: "fixing",
          sub_stage: "ai_draft",
          reason: null,
          target_cluster_id: null,
          target_cluster_title: null,
          ticket_status: null,
          links: [],
        },
      }),
      clusterFixture({
        cluster_id: "clu-model",
        status: "fixing",
        stage: {
          key: "model_ticket_in_progress",
          track: "model",
          main_status: "fixing",
          sub_stage: "in_progress",
          reason: null,
          target_cluster_id: null,
          target_cluster_title: null,
          ticket_status: "in_progress",
          links: [],
        },
      }),
      clusterFixture({
        cluster_id: "clu-online",
        status: "verified",
        stage: {
          key: "online_experiment_running",
          track: "verification",
          main_status: "verified",
          sub_stage: "online_experiment",
          reason: null,
          target_cluster_id: null,
          target_cluster_title: null,
          ticket_status: null,
          links: [],
        },
      }),
    ];
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectFixture] } };
      if (url.startsWith("/api/cases/clusters?") && method === "GET") {
        return {
          body: {
            items,
            total: items.length,
            limit: 10,
            offset: 0,
            queue_counts: { all: 5, pending_attribution: 0, merge_suggestion: 0, handoff_sent: 0, to_verify: 2 },
            pending_unclustered_badcases: 0,
            window: windowOf(7),
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/cases/clusters");
    await flushPromises();
    expect(wrapper.find('[data-test="cluster-stage-clu-merged"]').text()).toContain("已合并至「目标簇标题」");
    expect(wrapper.find('[data-test="cluster-stage-clu-ignored"]').text()).toContain("已忽略（重复反馈）");
    expect(wrapper.find('[data-test="cluster-stage-clu-ai"]').text()).toContain("AI 已生成规则草稿（待采纳）");
    expect(wrapper.find('[data-test="cluster-stage-clu-model"]').text()).toContain("已转算法优化单（迭代中）");
    expect(wrapper.find('[data-test="cluster-stage-clu-online"]').text()).toContain("线上 A/B 实验中（待实验验证）");
  });

  it("CA-04/05/06/07 syncs cluster detail windows, aggregates, provenance and clickable Badcase KPI", async () => {
    const calls: string[] = [];
    const scrollMock = vi.fn();
    Element.prototype.scrollIntoView = scrollMock as unknown as typeof Element.prototype.scrollIntoView;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectFixture] } };
      if (url.startsWith("/api/platform/members") || url.includes("/members")) return { body: { items: [] } };
      if (url.startsWith("/api/cases/clusters/clu-1?") && method === "GET") {
        calls.push(url);
        const days = Number(new URL(url, "http://localhost").searchParams.get("days") ?? "7");
        return { body: clusterFixture({ metrics_window: windowOf(days) }) };
      }
      if (url === "/api/cases/clusters/clu-1" && method === "GET") {
        calls.push(url);
        return { body: clusterFixture() };
      }
      if (url === "/api/cases/clusters/clu-1/routing") {
        return {
          body: {
            cluster_id: "clu-1",
            project_id: "proj-1",
            status: "fixing",
            root_cause_category: "recall",
            severity: "high",
            severity_source: "derived",
            assignee_id: null,
            affected_pv: 500,
            routing: { track: "model", ready: true },
            rules: { handoff_available: true, sandbox_path: "/rules/sandbox?cluster_id=clu-1", autopilot_path: "/overview/autopilot?cluster_id=clu-1" },
            model_brief: null,
            data_brief: null,
            mitigation: { available: true, handoff_available: true, sandbox_path: "/rules/sandbox?cluster_id=clu-1", autopilot_path: "/overview/autopilot?cluster_id=clu-1" },
            tickets: [],
          },
        };
      }
      if (url.startsWith("/api/cases/cases?") && method === "GET") {
        calls.push(url);
        return {
          body: {
            items: [caseFixture()],
            total: 1,
            limit: 200,
            offset: 0,
            window: windowOf(7),
          },
        };
      }
      if (url.startsWith("/api/cases/clusters/clu-1/verification?") && method === "GET") {
        calls.push(url);
        const days = Number(new URL(url, "http://localhost").searchParams.get("days") ?? "7");
        return { body: verificationFixture(days) };
      }
      if (url.startsWith("/api/cases/clusters/clu-1/events")) return { body: { items: [] } };
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/cases/clusters/clu-1");
    await flushPromises();

    expect(wrapper.find('[data-test="cluster-detail-window"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="cluster-detail-window-badge"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="cluster-detail-window"] [data-test="time-range-window"]').text()).toContain("近 7 天");
    expect(wrapper.find('[data-test="cluster-online-aggregate"]').text()).toContain("800");
    expect(wrapper.find('[data-test="cluster-online-ctr"]').text()).toBe("8.0%");
    expect(wrapper.find('[data-test="cluster-online-zero"]').text()).toBe("20.0%");
    expect(wrapper.find('[data-test="cluster-offline-aggregate"]').text()).toContain("0.78");
    expect(wrapper.find('[data-test="cluster-offline-low-count"]').text()).toBe("2");
    expect(wrapper.find('[data-test="cluster-kpi-confidence"]').text()).toContain("gpt-4o-mini");
    expect(
      wrapper
        .find('[data-test="cluster-kpi-cases"] .metric-tile [data-test="cluster-kpi-view-members"]')
        .text(),
    ).toContain("查看明细");
    expect(wrapper.find('[data-test="cluster-attribution-meta"]').text()).toContain("openai");
    expect(wrapper.find('[data-test="cluster-provenance-source"]').text()).toContain("排序优化实验");
    expect(wrapper.find('[data-test="cluster-provenance-source"]').text()).toContain("实验组");
    expect(wrapper.find('[data-test="cluster-provenance-pipeline"]').text()).toContain("主搜管线");
    expect(wrapper.find('[data-test="cluster-provenance-pipeline"]').text()).toContain("pl-v3");
    expect(wrapper.find('[data-test="cluster-provenance-ruleset"]').text()).toContain("主搜核心规则集");
    expect(wrapper.find('[data-test="cluster-provenance-ruleset"]').text()).toContain("rp-main-v1");
    expect(wrapper.find('[data-test="cluster-members-section"]').text()).toContain("降噪耳机");
    expect(wrapper.find('[data-test="cluster-members-section"]').text()).toContain("NDCG 0.82");
    expect(wrapper.find('[data-test="cluster-verification-window"]').exists()).toBe(false);

    const clusterTabs = wrapper.find('[data-test="cluster-detail-tabs"]');
    expect(clusterTabs.exists()).toBe(true);
    expect(clusterTabs.classes()).toContain("el-tabs");

    await wrapper.find('[data-test="cluster-kpi-cases"]').trigger("click");
    await flushPromises();
    expect(ctx.router.currentRoute.value.query.tab).toBe("samples");
    expect(scrollMock).toHaveBeenCalled();
    expect(wrapper.find('[data-test="cluster-members-section"]').classes()).toContain(
      "cluster-members-section--highlight",
    );

    await wrapper.find('[data-test="cluster-detail-window"] [data-test="time-range-option-14"]').trigger("click");
    await flushPromises();
    expect(calls.some((url) => url.includes("/clusters/clu-1?days=14"))).toBe(true);
    expect(calls.some((url) => url.includes("/api/cases/cases?") && url.includes("days=14"))).toBe(true);
    expect(calls.some((url) => url.includes("/verification?days=14"))).toBe(true);
    expect(wrapper.find('[data-test="cluster-detail-window"] [data-test="time-range-window"]').text()).toContain("近 14 天");
    expect(wrapper.find('[data-test="cluster-online-window"]').exists()).toBe(false);
  });

  it("CA-04/05/07/08 renders case list online+offline columns, detail window, provenance and case-scoped discovery", async () => {
    const calls: string[] = [];
    const discoverBodies: Array<Record<string, unknown>> = [];
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectFixture] } };
      if (url.startsWith("/api/cases/clusters?") && method === "GET") {
        return { body: { items: [clusterFixture()], total: 1, limit: 100, offset: 0 } };
      }
      if (url.startsWith("/api/cases/cases?") && method === "GET") {
        calls.push(url);
        const days = Number(new URL(url, "http://localhost").searchParams.get("days") ?? "7");
        return {
          body: {
            items: [caseFixture({ metrics_window: windowOf(days) })],
            total: 1,
            limit: 10,
            offset: 0,
            window: windowOf(days),
          },
        };
      }
      if (url.startsWith("/api/cases/cases/cas_1") && method === "GET" && !url.includes("discover-similar")) {
        calls.push(url);
        const days = Number(new URL(url, "http://localhost").searchParams.get("days") ?? "7");
        return { body: caseFixture({ metrics_window: windowOf(days) }) };
      }
      if (url === "/api/cases/cases/cas_1/discover-similar" && method === "POST") {
        discoverBodies.push(init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {});
        return { body: discoveryFixture({ case_id: "cas_1" }) };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/cases/items");
    await flushPromises();
    expect(wrapper.find('[data-test="cases-items-window"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="cases-items-window-badge"]').exists()).toBe(false);
    expect(wrapper.find('.sl-page-header__actions [data-test="cases-items-window"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="cases-items-table"]').text()).toContain("降噪耳机");
    expect(wrapper.find('[data-test="case-pv-source-cas_1"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="case-ctr-cas_1"]').text()).toBe("10.0%");
    expect(wrapper.find('[data-test="case-zero-rate-cas_1"]').text()).toBe("20.0%");
    expect(wrapper.find('[data-test="case-ndcg-cas_1"]').text()).toBe("0.82");
    expect(wrapper.find('[data-test="case-topk-cas_1"]').text()).toBe("1.50");
    expect(wrapper.find('[data-test="case-low-score-cas_1"]').text()).toBe("1");

    await wrapper.find('[data-test="case-detail-cas_1"]').trigger("click");
    await flushPromises();
    const inBody = (testId: string): Element | null =>
      wrapper.find(`[data-test="${testId}"]`).exists()
        ? wrapper.find(`[data-test="${testId}"]`).element
        : document.body.querySelector(`[data-test="${testId}"]`);
    const search = inBody("case-detail-dialog");
    expect(search).not.toBeNull();
    expect(inBody("case-detail-window")).not.toBeNull();
    expect(inBody("case-detail-window-badge")).toBeNull();
    expect(inBody("case-detail-metrics")?.textContent ?? "").toContain("10.00%");
    expect(inBody("case-detail-offline")?.textContent ?? "").toContain("0.82");
    expect(inBody("case-detail-offline")?.textContent ?? "").toContain("1.50");
    const roundLink = inBody("case-offline-round-link");
    expect(roundLink?.getAttribute("href")).toBe("/eval/rounds/round_1");
    const provenanceText = inBody("case-detail-provenance")?.textContent ?? "";
    expect(provenanceText).toContain("排序优化实验");
    expect(provenanceText).toContain("实验组");
    expect(provenanceText).toContain("主搜管线");
    expect(provenanceText).toContain("主搜核心规则集");
    expect(provenanceText).toContain("heuristic-rules");
    expect(inBody("case-provenance-experiment")?.getAttribute("href")).toBe("/experiments/exp_1");

    const dialogWindowFilter = inBody("case-detail-window")?.querySelector(
      '[data-test="time-range-option-30"]',
    ) as HTMLElement | null;
    expect(dialogWindowFilter).not.toBeNull();
    dialogWindowFilter?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flushPromises();
    expect(calls.some((url) => url.includes("/api/cases/cases?") && url.includes("days=30"))).toBe(true);
    expect(calls.some((url) => url.includes("/api/cases/cases/cas_1?days=30"))).toBe(true);
    expect(inBody("case-detail-window")?.querySelector('[data-test="time-range-window"]')?.textContent ?? "").toContain("近 30 天");

    const runButton = inBody("case-detail-discover-similar")?.querySelector(
      '[data-test="similar-run-button"]',
    ) as HTMLElement | null;
    expect(runButton).not.toBeNull();
    runButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flushPromises();
    expect(discoverBodies.length).toBe(1);
    expect(discoverBodies[0]).toMatchObject({ days: 30 });
    expect(inBody("case-detail-discover-similar")?.textContent ?? "").toContain("降噪耳机 推荐");
  });

  it("CA-08 runs cluster discovery, previews Top3 and batch imports selected Badcases into cluster and query set", async () => {
    const calls: Array<{ url: string; method: string; body: Record<string, unknown> | null }> = [];
    const scrollMock = vi.fn();
    Element.prototype.scrollIntoView = scrollMock as unknown as typeof Element.prototype.scrollIntoView;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectFixture] } };
      if (url.startsWith("/api/platform/members") || url.includes("/members")) return { body: { items: [] } };
      if (url === "/api/cases/clusters/clu-1/discover-similar" && method === "POST") {
        calls.push({ url, method, body });
        return { body: discoveryFixture() };
      }
      if (url === "/api/cases/clusters/clu-1/expanded-badcases" && method === "POST") {
        calls.push({ url, method, body });
        return {
          status: 201,
          body: {
            cluster_id: "clu-1",
            created: 1,
            deduplicated: 0,
            assigned: 1,
            skipped_existing: 0,
            case_ids: ["cas_new_1"],
            queries: ["降噪耳机 推荐"],
            query_set: { query_set_id: "qset_new", name: "拓词回归集", item_count: 1 },
            cluster: { cluster_id: "clu-1", case_count: 3, affected_pv: 820 },
          },
        };
      }
      if (url === "/api/cases/clusters/clu-1" && method === "GET") {
        calls.push({ url, method, body: null });
        return { body: clusterFixture() };
      }
      if (url === "/api/cases/clusters/clu-1/routing") {
        return {
          body: {
            cluster_id: "clu-1",
            project_id: "proj-1",
            status: "fixing",
            root_cause_category: "recall",
            severity: "high",
            severity_source: "derived",
            assignee_id: null,
            affected_pv: 500,
            routing: { track: "model", ready: true },
            rules: { handoff_available: true, sandbox_path: "/rules/sandbox?cluster_id=clu-1", autopilot_path: "/overview/autopilot?cluster_id=clu-1" },
            model_brief: null,
            data_brief: null,
            mitigation: { available: true, handoff_available: true, sandbox_path: "/rules/sandbox?cluster_id=clu-1", autopilot_path: "/overview/autopilot?cluster_id=clu-1" },
            tickets: [],
          },
        };
      }
      if (url.startsWith("/api/cases/clusters/clu-1/verification?")) {
        return { body: verificationFixture(7) };
      }
      if (url.startsWith("/api/cases/clusters/clu-1/events")) return { body: { items: [] } };
      if (url.startsWith("/api/cases/cases?")) {
        return { body: { items: [caseFixture()], total: 1, limit: 200, offset: 0 } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/cases/clusters/clu-1");
    await flushPromises();
    const section = wrapper.find('[data-test="cluster-discover-similar"]');
    expect(section.exists()).toBe(true);
    await section.find('[data-test="similar-run-button"]').trigger("click");
    await flushPromises();
    expect(calls.some((call) => call.url === "/api/cases/clusters/clu-1/discover-similar")).toBe(true);
    expect(section.text()).toContain("拓词探测完成：共 2 个候选，2 个高危");
    expect(section.text()).toContain("LLM 不可用");
    const first = section.find('[data-test="similar-candidate-0"]');
    expect(first.text()).toContain("降噪耳机 推荐");
    expect(first.text()).toContain("高危");
    expect(first.text()).toContain("零结果");
    expect(first.text()).toContain("实时 PV 320");
    const second = section.find('[data-test="similar-candidate-1"]');
    expect(second.text()).toContain("蓝牙耳机 降噪");
    expect(second.text()).toContain("项目查询库");
    expect(second.text()).toContain("低相关性");
    expect(second.text()).toContain("命中相同误伤规则");
    expect(second.text()).toContain("相关性偏低的商品");
    expect(second.text()).toContain("存量 PV 150");
    expect(section.text()).toContain("已选 2 条");

    await section.find('[data-test="similar-add-queryset"]').setValue(true);
    await section.find('[data-test="similar-queryset-name"]').setValue("拓词回归集");
    await section.find('[data-test="similar-import-button"]').trigger("click");
    await flushPromises();
    const importCall = calls.find((call) => call.url === "/api/cases/clusters/clu-1/expanded-badcases");
    expect(importCall?.method).toBe("POST");
    expect(importCall?.body).toMatchObject({
      project_id: "proj-1",
      add_to_query_set: true,
      query_set_name: "拓词回归集",
    });
    const queries = importCall?.body?.queries as Array<Record<string, unknown>>;
    expect(queries).toHaveLength(2);
    expect(queries[0]).toMatchObject({
      query: "降噪耳机 推荐",
      signal_type: "zero_result",
      severity: "high",
      affected_pv: 320,
    });
    expect(queries[1]).toMatchObject({
      query: "蓝牙耳机 降噪",
      signal_type: "low_relevance",
      severity: "high",
      affected_pv: 150,
    });
    expect(section.text()).toContain("已创建 1 条 Badcase");
    expect(section.text()).toContain("拓词回归集");
    expect(calls.filter((call) => call.url === "/api/cases/clusters/clu-1").length).toBeGreaterThanOrEqual(2);
  });
});
