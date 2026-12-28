import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestApp, defaultMockHandler, installFetchMock, mountAt, setControlValue, controlOptions } from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

const diagnosis = {
  project_id: "proj_demo_main",
  query: "蓝牙耳机",
  query_hash: "hash1",
  env: "primary",
  engine: {
    connector: { id: "con_1", name: "Demo Search", type: "demo" },
    ruleset_version: "rp-main-v1",
    blocklist_version: "gb-v1",
    matched_rules: [
      {
        id: "rul_1",
        type: "synonym",
        match_mode: "contains",
        match_pattern: "耳机",
        priority: 10,
      },
    ],
    blocklist_blocked: false,
    blocked_item_ids: [],
    before_items: [
      { item_id: "sku_1", title: "蓝牙耳机 Pro", score: 9, rank: 1, category: "耳机", price: 199 },
    ],
    after_items: [
      { item_id: "sku_2", title: "降噪耳机", score: 9, rank: 1, category: "耳机", price: 299 },
    ],
    effective_query: "蓝牙耳机 耳麦",
    expanded_queries: ["耳麦"],
    warnings: [],
  },
  cases: {
    enabled: true,
    items: [
      {
        id: "case_1",
        query: "蓝牙耳机",
        status: "new",
        affected_pv: 120,
        cluster_id: "cluster_1",
      },
    ],
    clusters: [{ cluster_id: "cluster_1", title: "品牌词召回不足" }],
  },
  experiments: {
    enabled: true,
    items: [
      {
        id: "exp_1",
        name: "同义词排序实验",
        status: "running",
        variants: [{ variant_key: "control" }, { variant_key: "treatment" }],
      },
    ],
  },
  eval: {
    enabled: true,
    queries: [{ id: "evq_1", text: "蓝牙耳机" }],
    judgments: [
      {
        id: "jud_1",
        round_id: "round_1",
        query_id: "evq_1",
        item_row_id: "item_1",
        source: "human",
        grade: 1,
        reason: "召回偏差",
        created_at: "2026-12-16T08:00:00.000Z",
      },
    ],
  },
};

function buildRichDiagnosis(overrides: Record<string, unknown> = {}) {
  const selection = {
    mode: "online",
    pipeline: {
      profile_id: "rpp_demo_semantic",
      profile_slug: "semantic-rerank",
      profile_name: "语义重排管线",
      version: "pl-semantic-rerank-v1",
      status: "active",
      source: "online",
    },
    ruleset: {
      ruleset_id: "rs_demo_main",
      ruleset_slug: "main",
      ruleset_name: "主搜核心规则集",
      version: "rp-main-search-main-v1",
      status: "active",
      source: "online",
    },
    applied_rulesets: [
      {
        ruleset_id: "rs_demo_main",
        ruleset_slug: "main",
        ruleset_version: "rp-main-search-main-v1",
        binding_order: 0,
      },
    ],
  };
  const ruleDetails = [
    {
      rule_id: "rul_syn",
      type: "synonym",
      match_mode: "contains",
      match_pattern: "耳机",
      priority: 100,
      payload: { direction: "two_way", terms: ["耳机", "耳麦"] },
      group_name: "同义词与改写",
      ruleset_id: "rs_demo_main",
      ruleset_slug: "main",
      ruleset_version: "rp-main-search-main-v1",
    },
    {
      rule_id: "rul_boost",
      type: "boost",
      match_mode: "contains",
      match_pattern: "耳机",
      priority: 80,
      payload: { scope: "categories", values: ["耳机"], mode: "multiply", weight: 1.5 },
      group_name: "流量扶持与打压",
      ruleset_id: "rs_demo_main",
      ruleset_slug: "main",
      ruleset_version: "rp-main-search-main-v1",
    },
  ];
  const matchedRules = ruleDetails.map((rule) => ({
    id: rule.rule_id,
    type: rule.type,
    match_mode: rule.match_mode,
    match_pattern: rule.match_pattern,
    priority: rule.priority,
    payload: rule.payload,
    group_name: rule.group_name,
    ruleset_id: rule.ruleset_id,
    ruleset_slug: rule.ruleset_slug,
    ruleset_version: rule.ruleset_version,
  }));
  return {
    project_id: "proj_demo_main",
    query: "蓝牙耳机",
    query_hash: "hash1",
    env: "primary",
    selection,
    engine: {
      connector: { id: "con_1", name: "Demo Search", type: "demo" },
      ruleset_version: "rp-main-search-main-v1",
      blocklist_version: "gb-v1",
      matched_rules: matchedRules,
      rule_details: ruleDetails,
      applied_rules: [
        {
          rule_id: "rul_syn",
          type: "synonym",
          match: { mode: "contains", pattern: "耳机" },
          priority: 100,
          group_name: "同义词与改写",
          ruleset_id: "rs_demo_main",
          ruleset_slug: "main",
          ruleset_version: "rp-main-search-main-v1",
        },
      ],
      applied_rulesets: selection.applied_rulesets,
      selection,
      blocklist_blocked: true,
      blocked_item_ids: ["sku_blocked"],
      before_items: [
        { item_id: "sku_1", title: "蓝牙耳机 Pro", score: 0.9, rank: 1, category: "耳机", price: 199 },
        { item_id: "sku_2", title: "降噪耳机", score: 0.6, rank: 2, category: "耳机", price: 299 },
        { item_id: "sku_blocked", title: "被拦截耳机", score: 0.5, rank: 3, category: "耳机", price: 59 },
      ],
      after_items: [
        { item_id: "sku_2", title: "降噪耳机", score: 1.2, rank: 1, category: "耳机", price: 299 },
        { item_id: "sku_new", title: "耳麦新品", score: 0.8, rank: 2, category: "耳机", price: 99 },
      ],
      effective_query: "蓝牙耳机 耳麦",
      expanded_queries: ["耳麦"],
      warnings: [],
      serp_diff: {
        query: "蓝牙耳机",
        effective_query: "蓝牙耳机 耳麦",
        expanded_queries: ["耳麦"],
        items: [
          {
            item_id: "sku_2",
            title: "降噪耳机",
            category: "耳机",
            brand: "",
            shop_id: "",
            price: 299,
            image_url: "",
            before_rank: 2,
            after_rank: 1,
            movement: "up",
            rank_delta: 1,
            before_score: 0.6,
            after_score: 1.2,
            score_delta: 0.6,
            matched_rules: [
              {
                rule_id: "rul_boost",
                type: "boost",
                match_mode: "contains",
                match_pattern: "耳机",
                priority: 80,
                scope: "item",
              },
              {
                rule_id: "rul_syn",
                type: "synonym",
                match_mode: "contains",
                match_pattern: "耳机",
                priority: 100,
                scope: "query",
              },
            ],
          },
          {
            item_id: "sku_new",
            title: "耳麦新品",
            category: "耳机",
            brand: "",
            shop_id: "",
            price: 99,
            image_url: "",
            before_rank: null,
            after_rank: 2,
            movement: "new",
            rank_delta: null,
            before_score: null,
            after_score: 0.8,
            score_delta: null,
            matched_rules: [
              {
                rule_id: "rul_syn",
                type: "synonym",
                match_mode: "contains",
                match_pattern: "耳机",
                priority: 100,
                scope: "query",
              },
            ],
          },
        ],
        blocked_items: [
          {
            item_id: "sku_blocked",
            title: "被拦截耳机",
            category: "耳机",
            brand: "",
            shop_id: "",
            price: 59,
            image_url: "",
            before_rank: 3,
            after_rank: null,
            movement: "blocked",
            rank_delta: null,
            before_score: 0.5,
            after_score: null,
            score_delta: null,
            matched_rules: [],
          },
        ],
        matched_rules: [
          {
            rule_id: "rul_syn",
            type: "synonym",
            match_mode: "contains",
            match_pattern: "耳机",
            priority: 100,
            scope: "query",
          },
        ],
        conflicts: { blocking: [], warnings: [], conflicts: [] },
        warnings: [],
        policy_blocked: false,
      },
    },
    cases: { enabled: true, items: [], clusters: [] },
    experiments: { enabled: true, items: [] },
    eval: { enabled: true, queries: [], judgments: [] },
    ...overrides,
  };
}

const optionsFixture = {
  project_id: "proj_demo_main",
  online: {
    pipeline: {
      profile_id: "rpp_demo_semantic",
      profile_slug: "semantic-rerank",
      profile_name: "语义重排管线",
      version: "pl-semantic-rerank-v1",
      status: "active",
    },
    ruleset: {
      ruleset_id: "rs_demo_main",
      ruleset_slug: "main",
      ruleset_name: "主搜核心规则集",
      version: "rp-main-search-main-v1",
      status: "active",
    },
  },
  pipelines: [
    {
      profile_id: "rpp_demo_semantic",
      profile_slug: "semantic-rerank",
      profile_name: "语义重排管线",
      active_version: "pl-semantic-rerank-v1",
      draft_version: "pl-semantic-rerank-v4",
      versions: [
        {
          version: "pl-semantic-rerank-v3",
          status: "draft",
          created_at: "2026-12-15T08:00:00.000Z",
          is_active: false,
        },
        {
          version: "pl-semantic-rerank-v2",
          status: "pending_approval",
          created_at: "2026-12-13T16:00:00.000Z",
          is_active: false,
        },
        {
          version: "pl-semantic-rerank-v1",
          status: "active",
          created_at: "2026-12-03T10:00:00.000Z",
          is_active: true,
        },
      ],
    },
  ],
  rulesets: [
    {
      ruleset_id: "rs_demo_main",
      ruleset_slug: "main",
      ruleset_name: "主搜核心规则集",
      active_ruleset_version: "rp-main-search-main-v1",
      versions: [
        {
          version: "rp-main-search-main-v2",
          status: "pending_approval",
          created_at: "2026-12-14T10:00:00.000Z",
          is_active: false,
        },
        {
          version: "rp-main-search-main-v1",
          status: "active",
          created_at: "2026-12-08T10:00:00.000Z",
          is_active: true,
        },
      ],
    },
  ],
};

const aiDiagnosisResult = {
  project_id: "proj_demo_main",
  query: "蓝牙耳机",
  query_hash: "hash1",
  env: "primary",
  selection: buildRichDiagnosis().engine.selection,
  engine: buildRichDiagnosis().engine,
  diagnosis: {
    summary:
      "查询「蓝牙耳机」干预后头部结果与查询相关性下降，根因倾向改写或同义词规则导致相关性漂移。",
    root_cause: "relevance_drift",
    root_cause_inclination: "rule",
    issues: ["relevance_drift"],
    evidence: ["干预前 3 条结果，干预后 2 条结果", "查询命中 2 条规则"],
    suggested_tags: ["ai_diagnosed", "relevance_drift"],
    suggested_signal_type: "low_relevance",
    suggested_severity: "medium",
    suggested_rule: {
      type: "rewrite",
      match: { mode: "contains", pattern: "蓝牙耳机" },
      priority: 100,
      payload: { target_query: "蓝牙耳机" },
      reason: "结果相关性漂移，建议规范查询改写目标",
    },
  },
  source: "heuristic",
  fallback: true,
  llm_available: false,
  llm_error: "llm_not_configured",
};

const ruleSuggestionFixture = {
  suggestion_id: "sug_wb_1",
  source_cluster_id: null,
  source_case_id: null,
  source_query: "蓝牙耳机",
  ruleset_id: "rs_demo_main",
  provider: "rule-fallback",
  model: "deterministic-v1",
  rules: [
    {
      index: 0,
      type: "rewrite",
      match: { mode: "contains", pattern: "蓝牙耳机" },
      priority: 100,
      payload: { target_query: "蓝牙耳机" },
      confidence: 0.4,
      needs_review: true,
      reason: "基于问题上下文的确定性降级建议",
      source_case_id: null,
    },
  ],
  warnings: [],
  confidence_max: 0.4,
  status: "pending",
  created_by: "usr_1",
  created_at: "2026-12-16T08:00:00.000Z",
};

describe("query workbench page", () => {
  it("renders diagnosis sections and supports archive and sandbox actions", async () => {
    let badcaseBody: Record<string, unknown> | null = null;
    const fetchMock = installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/workbench/query")) {
        return { body: diagnosis };
      }
      if (url === "/api/cases/ingest/badcases" && method === "POST" && init.body) {
        badcaseBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          body: { ingested: 1, deduplicated: 0, cluster_ids: ["cluster_2"], batch_id: "ing_1" },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/workbench");
    expect(wrapper.find('[data-test="workbench-page"]').exists()).toBe(true);
    expect(wrapper.find("h1").text()).toBe("Query 诊断");
    expect(wrapper.text()).toContain("单搜索词全景排查 · 任意版本 A/B 对比");

    await wrapper.find('[data-test="workbench-query"]').setValue("蓝牙耳机");
    await wrapper.find('[data-test="workbench-run"]').trigger("click");
    await flushPromises();

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/api/platform/workbench/query"),
      expect.objectContaining({ method: "GET" }),
    );
    const text = wrapper.text();
    expect(text).toContain("Demo Search");
    expect(text).toContain("蓝牙耳机 Pro");
    expect(text).toContain("降噪耳机");
    expect(wrapper.find('[data-test="workbench-engine"] .metric-tile').exists()).toBe(false);
    expect(wrapper.find('[data-test="workbench-summary-bar"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="workbench-rules-toggle"]').text()).toContain("命中 1 条规则");
    await wrapper.find('[data-test="workbench-rules-toggle"]').trigger("click");
    expect(wrapper.find('[data-test="workbench-rules-drawer"]').text()).toContain("contains · 耳机");
    expect(text).toContain("同义词排序实验");
    expect(text).toContain("召回偏差");
    expect(wrapper.find('[data-test="workbench-case-item"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="workbench-eval-judgment"]').exists()).toBe(true);

    await wrapper.find('[data-test="workbench-archive-badcase"]').trigger("click");
    await flushPromises();
    expect(badcaseBody).toMatchObject({
      project_id: "proj_demo_main",
      items: [expect.objectContaining({ query: "蓝牙耳机" })],
    });
    const goSandbox = wrapper.find('[data-test="workbench-go-sandbox"]');
    expect(goSandbox.attributes("href")).toContain("/rules/sandbox?query=");
    expect(goSandbox.text()).toContain("前往沙箱回归验证");
    const goAutopilot = wrapper.find('[data-test="workbench-go-autopilot"]');
    expect(goAutopilot.exists()).toBe(true);
    expect(goAutopilot.text()).toContain("发起 AI 修复");
    expect(goAutopilot.attributes("href")).toContain("/overview/autopilot");
    expect(goAutopilot.attributes("href")).toContain("action=start");
  });

  it("prefills query from ?query= route param when navigating from sandbox", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/workbench?query=%E9%99%8D%E5%99%AA%E8%80%B3%E6%9C%BA");
    await flushPromises();
    const input = wrapper.find('[data-test="workbench-query"]');
    const el = input.element.tagName === "INPUT" ? input.element : input.find("input").element;
    expect((el as HTMLInputElement).value).toBe("降噪耳机");
  });

  it("shows validation error when diagnosis is run without a query", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/workbench");
    await wrapper.find('[data-test="workbench-run"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="workbench-error"]').text()).toContain("请输入");
  });

  it("renders structured interactive SERP comparison with rule attribution and version combination", async () => {
    installFetchMock((url) => {
      if (url.startsWith("/api/platform/workbench/options")) {
        return { body: optionsFixture };
      }
      if (url.startsWith("/api/platform/workbench/query")) {
        return { body: buildRichDiagnosis() };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/workbench");
    await wrapper.find('[data-test="workbench-query"]').setValue("蓝牙耳机");
    await wrapper.find('[data-test="workbench-run"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="workbench-engine"] .metric-tile').exists()).toBe(false);
    const summaryBar = wrapper.find('[data-test="workbench-summary-bar"]');
    expect(summaryBar.exists()).toBe(true);
    expect(summaryBar.text()).not.toContain("gb-v1");
    expect(summaryBar.text()).toContain("命中 2 条规则");

    const panel = wrapper.find('[data-test="serp-diff-panel"]');
    expect(panel.exists()).toBe(true);
    expect(panel.text()).toContain("版本 A");
    expect(panel.text()).toContain("版本 B");
    expect(panel.text()).toContain("semantic-rerank@pl-semantic-rerank-v1");
    expect(panel.text()).toContain("main@rp-main-search-main-v1");
    const afterRows = panel.findAll('[data-test="serp-after-item"]');
    expect(afterRows[0]?.attributes("data-item-id")).toBe("sku_2");
    expect(afterRows[0]?.text()).toContain("↑1");
    expect(afterRows[0]?.text()).toContain("加权 ×1.5");
    expect(afterRows[0]?.text()).toContain("同义词扩展");
    expect(afterRows[1]?.text()).toContain("+新增");
    const blockedRow = panel.find('[data-test="serp-blocked-item"]');
    expect(blockedRow.text()).toContain("✕被拦截");
    expect(blockedRow.text()).toContain("黑名单拦截");

    const boostChip = panel.find('[data-test="serp-rule-chip-rul_boost"]');
    expect(boostChip.exists()).toBe(true);
    expect(boostChip.text()).toContain("加权 ×1.5");
    await boostChip.trigger("mouseenter");
    expect(afterRows[0]?.attributes("data-highlighted")).toBe("true");
    expect(afterRows[1]?.attributes("data-highlighted")).toBeUndefined();
    await boostChip.trigger("mouseleave");

    await afterRows[0]?.trigger("mouseenter");
    expect(panel.find('[data-test="serp-item-rule-detail"]').exists()).toBe(false);
    await afterRows[0]?.trigger("click");
    const detail = panel.find('[data-test="serp-item-rule-detail"]');
    expect(detail.exists()).toBe(true);
    expect(detail.text()).toContain("加权提升");
    expect(detail.text()).toContain("加权 ×1.5");
    expect(detail.text()).toContain("×1.5");
    expect(detail.text()).toContain("main · rp-main-search-main-v1");
    expect(detail.text()).toContain("rul_boost");
    expect(detail.text()).toContain("排名 #2 → #1");
  });

  it("switches pipeline and ruleset versions and reruns comparison immediately", async () => {
    const queryCalls: string[] = [];
    installFetchMock((url) => {
      if (url.startsWith("/api/platform/workbench/options")) {
        return { body: optionsFixture };
      }
      if (url.startsWith("/api/platform/workbench/query")) {
        queryCalls.push(url);
        const parsed = new URL(url, "http://localhost");
        const diagnosis = buildRichDiagnosis();
        const selection = diagnosis.engine.selection;
        const baselineSelection = {
          mode: "custom" as const,
          pipeline: {
            profile_id: null,
            profile_slug: "default",
            profile_name: null,
            version: "v1",
            status: "system_preset",
            source: "default" as const,
          },
          ruleset: {
            ruleset_id: null,
            ruleset_slug: null,
            ruleset_name: null,
            version: null,
            status: "bare",
            source: "none" as const,
          },
          applied_rulesets: [],
        };
        if (parsed.searchParams.get("candidate_pipeline_profile_id") === "rpp_demo_semantic") {
          selection.pipeline = {
            profile_id: "rpp_demo_semantic",
            profile_slug: "semantic-rerank",
            profile_name: "语义重排管线",
            version: "pl-semantic-rerank-v4",
            status: "draft",
            source: "draft",
          } as never;
        }
        if (parsed.searchParams.get("candidate_pipeline_version") === "pl-semantic-rerank-v3") {
          selection.pipeline = {
            profile_id: "rpp_demo_semantic",
            profile_slug: "semantic-rerank",
            profile_name: "语义重排管线",
            version: "pl-semantic-rerank-v3",
            status: "draft",
            source: "version",
          } as never;
        }
        if (
          parsed.searchParams.get("candidate_ruleset_id") === "rs_demo_main" &&
          parsed.searchParams.get("candidate_ruleset_mode") === "draft"
        ) {
          selection.ruleset = {
            ruleset_id: "rs_demo_main",
            ruleset_slug: "main",
            ruleset_name: "主搜核心规则集",
            version: "draft:main",
            status: "draft",
            source: "draft",
          } as never;
        }
        if (parsed.searchParams.get("candidate_ruleset_version") === "rp-main-search-main-v2") {
          selection.ruleset = {
            ruleset_id: "rs_demo_main",
            ruleset_slug: "main",
            ruleset_name: "主搜核心规则集",
            version: "rp-main-search-main-v2",
            status: "pending_approval",
            source: "version",
          } as never;
        }
        diagnosis.selection = selection;
        (diagnosis.engine as Record<string, unknown>).baseline_selection = baselineSelection;
        (diagnosis.engine as Record<string, unknown>).candidate_selection = selection;
        return { body: diagnosis };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/workbench");
    await flushPromises();
    expect(controlOptions(wrapper, "workbench-candidate-pipeline").map((o) => o.label).join(" ")).toContain("语义重排管线");
    expect(controlOptions(wrapper, "workbench-candidate-pipeline").map((o) => o.label).join(" ")).toContain("pl-semantic-rerank-v3");
    expect(controlOptions(wrapper, "workbench-candidate-ruleset").map((o) => o.label).join(" ")).toContain("rp-main-search-main-v2");
    expect(controlOptions(wrapper, "workbench-baseline-ruleset").map((o) => o.label).join(" ")).toContain("无规则裸引擎");

    // Selecting a version before running does not trigger a query request.
    await setControlValue(wrapper, 'workbench-baseline-ruleset', "bare");
    await setControlValue(wrapper, 'workbench-candidate-pipeline', "pipeline:rpp_demo_semantic:draft");
    await flushPromises();
    expect(queryCalls).toHaveLength(0);

    await wrapper.find('[data-test="workbench-query"]').setValue("蓝牙耳机");
    await wrapper.find('[data-test="workbench-run"]').trigger("click");
    await flushPromises();
    expect(queryCalls).toHaveLength(1);
    expect(queryCalls[0]).toContain("baseline_bare=true");
    expect(queryCalls[0]).toContain("candidate_pipeline_profile_id=rpp_demo_semantic");
    expect(queryCalls[0]).toContain("candidate_pipeline_mode=draft");
    expect(wrapper.find('[data-test="serp-diff-panel"]').text()).toContain("无规则裸引擎");
    expect(wrapper.find('[data-test="serp-diff-panel"]').text()).toContain("pl-semantic-rerank-v4");

    // Switching the candidate ruleset version reruns immediately and updates the column header.
    await setControlValue(wrapper, 'workbench-candidate-ruleset', "ruleset:rs_demo_main:draft");
    await flushPromises();
    expect(queryCalls).toHaveLength(2);
    expect(queryCalls[1]).toContain("candidate_ruleset_id=rs_demo_main");
    expect(queryCalls[1]).toContain("candidate_ruleset_mode=draft");
    expect(wrapper.find('[data-test="serp-diff-panel"]').text()).toContain("draft:main");

    await setControlValue(wrapper, 'workbench-candidate-pipeline', "version:pl-semantic-rerank-v3");
    await flushPromises();
    expect(queryCalls).toHaveLength(3);
    expect(queryCalls[2]).toContain("candidate_pipeline_version=pl-semantic-rerank-v3");
    expect(wrapper.find('[data-test="serp-diff-panel"]').text()).toContain("pl-semantic-rerank-v3");

    await setControlValue(wrapper, 'workbench-candidate-ruleset', "release:rs_demo_main:rp-main-search-main-v2");
    await flushPromises();
    expect(queryCalls).toHaveLength(4);
    expect(queryCalls[3]).toContain("candidate_ruleset_version=rp-main-search-main-v2");
    expect(wrapper.find('[data-test="serp-diff-panel"]').text()).toContain("rp-main-search-main-v2");
  });

  it("runs AI diagnosis, archives badcase with AI tags and generates fix rules", async () => {
    let badcaseBody: Record<string, unknown> | null = null;
    let suggestionBody: Record<string, unknown> | null = null;
    let aiBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/workbench/options")) {
        return { body: optionsFixture };
      }
      if (url.startsWith("/api/platform/workbench/query")) {
        return { body: buildRichDiagnosis() };
      }
      if (url === "/api/platform/workbench/ai-diagnose" && method === "POST" && init.body) {
        aiBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return { body: aiDiagnosisResult };
      }
      if (url === "/api/cases/ingest/badcases" && method === "POST" && init.body) {
        badcaseBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          body: { ingested: 1, deduplicated: 0, cluster_ids: ["cluster_ai"], batch_id: "ing_ai" },
        };
      }
      if (url === "/api/rules/ai/suggestions" && method === "POST" && init.body) {
        suggestionBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return { body: ruleSuggestionFixture, status: 201 };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/workbench");
    await wrapper.find('[data-test="workbench-query"]').setValue("蓝牙耳机");
    await wrapper.find('[data-test="workbench-run"]').trigger("click");
    await flushPromises();

    await wrapper.find('[data-test="workbench-ai-diagnose"]').trigger("click");
    await flushPromises();
    expect(aiBody).toMatchObject({
      query: "蓝牙耳机",
      project_id: "proj_demo_main",
      env: "primary",
    });
    expect(wrapper.find('[data-test="workbench-ai-summary"]').text()).toContain("相关性下降");
    expect(wrapper.find('[data-test="workbench-ai-result"]').text()).toContain("相关性偏差");
    expect(wrapper.find('[data-test="workbench-ai-result"]').text()).toContain("根因倾向：规则干预");
    expect(wrapper.find('[data-test="workbench-ai-fallback"]').text()).toContain("启发式诊断");
    expect(wrapper.find('[data-test="workbench-ai-suggested-rule"]').text()).toContain("查询改写");
    expect(wrapper.find('[data-test="workbench-ai-llm-link"]').attributes("href")).toBe("/admin/llm");

    await wrapper.find('[data-test="workbench-ai-archive-badcase"]').trigger("click");
    await flushPromises();
    expect(badcaseBody).toMatchObject({
      project_id: "proj_demo_main",
      items: [
        expect.objectContaining({
          query: "蓝牙耳机",
          signal_type: "low_relevance",
          severity: "medium",
          symptom_tags: expect.arrayContaining(["ai_diagnosed", "relevance_drift"]),
          metadata: expect.objectContaining({
            ai_workbench_diagnosis: expect.objectContaining({
              root_cause: "relevance_drift",
              root_cause_inclination: "rule",
              issues: ["relevance_drift"],
            }),
          }),
        }),
      ],
    });
    const archivedItem = (badcaseBody as { items: Array<Record<string, unknown>> }).items[0]!;
    expect((archivedItem.snapshot_items as unknown[]).length).toBeGreaterThan(0);
    const archiveResult = wrapper.find('[data-test="workbench-ai-archive-result"]');
    expect(archiveResult.exists()).toBe(true);
    expect(archiveResult.text()).toContain("已归档 1 条 Badcase");
    expect(wrapper.find('[data-test="workbench-ai-cases-link"]').attributes("href")).toBe(
      "/cases/items",
    );
    expect(wrapper.find('[data-test="workbench-ai-cluster-link"]').attributes("href")).toBe(
      "/cases/clusters/cluster_ai",
    );

    await wrapper.find('[data-test="workbench-ai-generate-rule"]').trigger("click");
    await flushPromises();
    expect(suggestionBody).toMatchObject({
      project_id: "proj_demo_main",
      query: "蓝牙耳机",
      ruleset_id: "rs_demo_main",
      anomalies: ["relevance_drift"],
      cluster_context: expect.objectContaining({
        query: "蓝牙耳机",
        root_cause_category: "synonym",
      }),
    });
    const suggestionResult = wrapper.find('[data-test="workbench-ai-suggestion-result"]');
    expect(suggestionResult.exists()).toBe(true);
    expect(wrapper.find('[data-test="workbench-ai-rule-0"]').text()).toContain("查询改写");
    const sandboxLink = wrapper.find('[data-test="workbench-ai-go-sandbox"]').attributes("href");
    expect(sandboxLink).toContain("/rules/sandbox?");
    expect(sandboxLink).toContain("query=");
    expect(sandboxLink).toContain("ruleset_id=rs_demo_main");
    expect(wrapper.find('[data-test="workbench-ai-go-ruleset"]').attributes("href")).toBe(
      "/rules/rulesets/rs_demo_main",
    );
    expect(wrapper.find('[data-test="workbench-ai-go-autopilot"]').attributes("href")).toBe(
      "/overview/autopilot",
    );
  });

  it("shows AI diagnosis errors and hides the fallback note for LLM results", async () => {
    let failNext = true;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/workbench/options")) {
        return { body: optionsFixture };
      }
      if (url.startsWith("/api/platform/workbench/query")) {
        return { body: buildRichDiagnosis() };
      }
      if (url === "/api/platform/workbench/ai-diagnose" && method === "POST") {
        if (failNext) {
          return { status: 502, body: { error: "engine_error", message: "engine unavailable" } };
        }
        return {
          body: {
            ...aiDiagnosisResult,
            source: "llm",
            fallback: false,
            llm_available: true,
            diagnosis: {
              ...aiDiagnosisResult.diagnosis,
              summary: "LLM 结论：同义词扩展导致头部结果相关性下降。",
            },
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/workbench");
    await wrapper.find('[data-test="workbench-query"]').setValue("蓝牙耳机");
    await wrapper.find('[data-test="workbench-run"]').trigger("click");
    await flushPromises();

    await wrapper.find('[data-test="workbench-ai-diagnose"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="workbench-ai-error"]').text()).toContain("AI 诊断失败");
    expect(wrapper.find('[data-test="workbench-ai-error"]').text()).toContain("engine unavailable");

    failNext = false;
    await wrapper.find('[data-test="workbench-ai-diagnose"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="workbench-ai-summary"]').text()).toBe(
      "LLM 结论：同义词扩展导致头部结果相关性下降。",
    );
    expect(wrapper.find('[data-test="workbench-ai-fallback"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="workbench-ai-result"]').text()).toContain("LLM 诊断");
  });
});

describe("query sets page", () => {
  it("creates a query set and imports batch queries into items", async () => {
    let createdBody: Record<string, unknown> | null = null;
    let importBody: Record<string, unknown> | null = null;
    const sets: Array<Record<string, unknown>> = [];
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/query-sets?") || url === "/api/platform/query-sets") {
        if (method === "POST" && init.body) {
          createdBody = JSON.parse(String(init.body)) as Record<string, unknown>;
          const item = {
            id: "qset_1",
            project_id: "proj_demo_main",
            name: createdBody.name,
            slug: "qset-1",
            kind: createdBody.kind,
            version: 1,
            description: null,
            item_count: 0,
            created_at: "2026-12-16T08:00:00.000Z",
            updated_at: "2026-12-16T08:00:00.000Z",
          };
          sets.push(item);
          return { body: { item, items: [] } };
        }
        return { body: { items: sets } };
      }
      if (url === "/api/platform/query-sets/qset_1" && method === "GET") {
        return { body: { item: sets[0], items: [] } };
      }
      if (url === "/api/platform/query-sets/qset_1/items" && method === "POST" && init.body) {
        importBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        const items = [
          {
            id: "qsi_1",
            query_set_id: "qset_1",
            query: "蓝牙耳机",
            query_hash: "h1",
            category: null,
            daily_pv: null,
            tags: [],
            created_at: "2026-12-16T08:00:00.000Z",
          },
        ];
        sets[0] = { ...sets[0], version: 2, item_count: 1 };
        return {
          body: { item: sets[0], items, added: 1, updated: 0, version: 2 },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/eval/query-sets");
    expect(wrapper.find("h1").text()).toBe("查询集");
    expect(wrapper.find('[data-test="query-set-name"]').exists()).toBe(false);

    await wrapper.find('[data-test="open-manual-create"]').trigger("click");
    await flushPromises();

    const nameInput =
      wrapper.find('[data-test="query-set-name"]').element as HTMLElement;
    const realNameInput =
      nameInput.tagName === "INPUT"
        ? wrapper.find('[data-test="query-set-name"]')
        : wrapper.find('[data-test="query-set-name"] input');
    await realNameInput.setValue("核心回归集");

    const kindComponent = wrapper.findComponent('[data-test="query-set-kind"]');
    if (kindComponent.exists()) {
      kindComponent.vm.$emit("update:modelValue", "regression");
      await flushPromises();
    } else {
      await wrapper.find('[data-test="query-set-kind"]').setValue("regression");
    }

    await wrapper.find('[data-test="query-set-create"]').trigger("click");
    await flushPromises();
    expect(createdBody).toMatchObject({
      name: "核心回归集",
      kind: "regression",
    });
    expect(wrapper.text()).toContain("核心回归集");

    const itemsInput = wrapper.find('[data-test="query-set-items-input"]');
    const realItemsInput =
      itemsInput.element.tagName === "TEXTAREA"
        ? itemsInput
        : itemsInput.find("textarea");
    await realItemsInput.setValue("蓝牙耳机\n降噪耳机,数码,120");
    await wrapper.find('[data-test="query-set-items-submit"]').trigger("click");
    await flushPromises();
    expect(importBody).toMatchObject({
      queries: [
        "蓝牙耳机",
        { query: "降噪耳机", category: "数码", daily_pv: 120 },
      ],
    });
  });
});
