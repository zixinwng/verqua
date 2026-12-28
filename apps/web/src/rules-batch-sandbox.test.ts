import { flushPromises, type DOMWrapper, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { rulesApi, setStoredToken } from "./api/client";
import { createTestApp, defaultMockHandler, installFetchMock, mountAt, setControlValue, controlValue } from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
  document.body.innerHTML = "";
});

function field(wrapper: VueWrapper, testId: string): DOMWrapper<Element> {
  const root = wrapper.find(`[data-test="${testId}"]`);
  if (root.exists()) {
    const tag = root.element.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return root;
    const inner = root.find("input, textarea, select");
    return inner.exists() ? inner : root;
  }
  const teleported = document.body.querySelector(`[data-test="${testId}"]`);
  expect(teleported, `missing field ${testId}`).not.toBeNull();
  const wrapped = new DOMWrapper(teleported as Element);
  const tag = (teleported as Element).tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return wrapped;
  const inner = wrapped.find("input, textarea, select");
  return inner.exists() ? inner : wrapped;
}

async function click(wrapper: VueWrapper, testId: string) {
  const target = wrapper.find(`[data-test="${testId}"]`);
  const element = target.exists()
    ? target
    : new DOMWrapper(document.body.querySelector(`[data-test="${testId}"]`) as Element);
  await element.trigger("click");
}

function batchFixture() {
  return {
    source: {
      type: "cluster",
      id: "clu_1",
      title: "耳机簇",
      project_id: "proj_demo_main",
      query_count: 3,
      requested_limit: 10,
    },
    pipeline: { pipeline_id: "default", pipeline_version: "pl-default-v1" },
    applied_rulesets: [
      { ruleset_id: "rs-1", ruleset_slug: "main", ruleset_version: "draft:main", binding_order: 0 },
    ],
    conflicts: { blocking: [], warnings: [], conflicts: [] },
    summary: {
      total: 3,
      improved: 1,
      unchanged: 1,
      regressed: 1,
      conflict_queries: 1,
      coverage: { changed_queries: 2, rewritten_queries: 1, matched_queries: 2, expanded_queries: 1 },
      totals: { up: 1, down: 0, new: 0, dropped: 1, blocked: 0 },
    },
    queries: [
      {
        index: 0,
        query: "耳机",
        effective_query: "降噪耳机",
        expanded_queries: ["降噪耳机"],
        outcome: "improved",
        has_conflict: false,
        conflict_codes: [],
        counts: { up: 1, down: 0, new: 0, dropped: 0, blocked: 0 },
        coverage: { rewritten: true, expanded: true, applied_rules_count: 1 },
        applied_rules: [
          {
            rule_id: "rul-1",
            type: "rewrite",
            match: { mode: "contains", pattern: "耳机" },
            priority: 100,
            group_name: null,
            ruleset_id: "rs-1",
            ruleset_slug: "main",
            ruleset_version: "draft:main",
          },
        ],
        items: [
          {
            item_id: "sku-1",
            title: "主动降噪耳机",
            category: "数码",
            brand: "品牌",
            price: 299,
            before_rank: 2,
            after_rank: 1,
            rank_delta: 1,
            before_score: 0.5,
            after_score: 1.2,
            score_delta: 0.7,
            movement: "up",
          },
        ],
        blocked_item_ids: [],
        warnings: [],
      },
      {
        index: 1,
        query: "蓝牙耳机",
        effective_query: "蓝牙耳机",
        expanded_queries: [],
        outcome: "unchanged",
        has_conflict: true,
        conflict_codes: ["rule_expiring_soon"],
        counts: { up: 0, down: 0, new: 0, dropped: 0, blocked: 0 },
        coverage: { rewritten: false, expanded: false, applied_rules_count: 0 },
        applied_rules: [],
        items: [
          {
            item_id: "sku-2",
            title: "蓝牙耳机",
            category: "数码",
            brand: "品牌",
            price: 199,
            before_rank: 1,
            after_rank: 1,
            rank_delta: 0,
            before_score: 1,
            after_score: 1,
            score_delta: 0,
            movement: "same",
          },
        ],
        blocked_item_ids: [],
        warnings: [],
      },
      {
        index: 2,
        query: "完全无关",
        effective_query: "完全无关",
        expanded_queries: [],
        outcome: "regressed",
        has_conflict: false,
        conflict_codes: [],
        counts: { up: 0, down: 0, new: 0, dropped: 1, blocked: 0 },
        coverage: { rewritten: false, expanded: false, applied_rules_count: 0 },
        applied_rules: [],
        items: [
          {
            item_id: "sku-3",
            title: "旧结果",
            category: "数码",
            brand: "品牌",
            price: 99,
            before_rank: 1,
            after_rank: null,
            rank_delta: null,
            before_score: 1,
            after_score: null,
            score_delta: null,
            movement: "dropped",
          },
        ],
        blocked_item_ids: [],
        warnings: [],
      },
    ],
    generated_at: "2026-12-24T00:00:00.000Z",
  };
}

function previewFixture(conflicts?: Record<string, unknown>) {
  return {
    ruleset: {},
    applied_rulesets: [
      { ruleset_id: "rs-1", ruleset_slug: "main", ruleset_version: "rp-main-v1", binding_order: 0 },
    ],
    applied_rules: [
      {
        rule_id: "rul-1",
        type: "rewrite",
        match: { mode: "contains", pattern: "耳机" },
        priority: 100,
        group_name: "音频组",
        ruleset_id: "rs-1",
        ruleset_slug: "main",
        ruleset_version: "rp-main-v1",
      },
    ],
    blocklist: {
      schema_version: "2.0",
      blocklist_version: "gb-v1",
      compiled_at: "",
      blocked_queries: [],
      blocked_items: [],
      blocked_categories: [],
      blocked_shops: [],
    },
    conflicts: conflicts ?? { blocking: [], warnings: [], conflicts: [] },
    before_items: [
      { item_id: "sku-1", title: "旧商品一", rank: 1, score: 1, category: "数码", brand: "", price: 1, attributes: {}, raw: {} },
      { item_id: "sku-2", title: "旧商品二", rank: 2, score: 0.5, category: "数码", brand: "", price: 1, attributes: {}, raw: {} },
    ],
    result: {
      items: [
        { item_id: "sku-2", title: "新第一", rank: 1, score: 0.9, category: "数码", brand: "", price: 1, attributes: {}, raw: {} },
        { item_id: "sku-1", title: "新第二", rank: 2, score: 0.8, category: "数码", brand: "", price: 1, attributes: {}, raw: {} },
      ],
      effective_query: "降噪耳机",
      expanded_queries: [],
      blocked_item_ids: [],
      warnings: [],
      pipeline_id: "default",
      pipeline_version: "pl-default-v1",
      stage_traces: [
        { stage_id: "query_rules", kind: "rule_hook", status: "ok", duration_ms: 1, input_count: 0, output_count: 0 },
      ],
    },
  };
}

function suggestionFixture() {
  return {
    suggestion_id: "sug-1",
    source_cluster_id: "clu_1",
    source_case_id: null,
    source_query: "耳机",
    ruleset_id: "rs-1",
    provider: "heuristic",
    model: "rule-fallback",
    confidence_max: 0.9,
    status: "pending",
    rules: [
      {
        index: 0,
        type: "rewrite",
        match: { mode: "contains", pattern: "耳机" },
        priority: 100,
        payload: { target_query: "降噪耳机" },
        confidence: 0.9,
        needs_review: false,
        reason: "改写",
        source_case_id: null,
      },
    ],
    warnings: [],
    created_by: "u1",
    created_at: "2026-12-24T00:00:00.000Z",
  };
}

describe("rules API client batch/handoff methods", () => {
  it("posts to batch-preview and sandbox release endpoints with the expected bodies", async () => {
    setStoredToken("tok-123");
    const fetchMock = installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/rules/sandbox/batch-preview" && method === "POST") {
        return { body: batchFixture() };
      }
      if (url === "/api/rules/sandbox/release" && method === "POST") {
        return {
          body: {
            release: { ruleset_version: "rp-main-v1", status: "pending_gate" },
            reused_release: false,
            gate_already_requested: false,
            source: { cluster_id: "clu_1", query_count: 2, kind: "cluster" },
            event_id: "evt-1",
          },
        };
      }
      return defaultMockHandler(url);
    });

    const batch = await rulesApi.batchPreviewSandbox({
      project_id: "proj-1",
      cluster_id: "clu_1",
      ruleset_id: "rs-1",
      limit: 5,
      top_k: 5,
      pipeline_profile_id: "rpp-1",
      pipeline_mode: "active",
    });
    expect(batch.summary.total).toBe(3);
    const batchCall = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(batchCall[0]).toBe("/api/rules/sandbox/batch-preview");
    expect(JSON.parse(String(batchCall[1].body))).toEqual({
      project_id: "proj-1",
      cluster_id: "clu_1",
      ruleset_id: "rs-1",
      limit: 5,
      top_k: 5,
      pipeline_profile_id: "rpp-1",
      pipeline_mode: "active",
    });

    const handoff = await rulesApi.sandboxRelease({
      project_id: "proj-1",
      ruleset_id: "rs-1",
      cluster_id: "clu_1",
      pipeline_version: "pl-default-v1",
    });
    expect(handoff.release.ruleset_version).toBe("rp-main-v1");
    const releaseCall = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(releaseCall[0]).toBe("/api/rules/sandbox/release");
    expect(JSON.parse(String(releaseCall[1].body))).toEqual({
      project_id: "proj-1",
      ruleset_id: "rs-1",
      cluster_id: "clu_1",
      pipeline_version: "pl-default-v1",
    });
  });
});

describe("RulesSandboxPage batch replay and structured diff", () => {
  it("loads the cluster from ?cluster_id= and runs filtered batch replay with structured diff cards", async () => {
    let batchBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/cases/clusters") && method === "GET") {
        return {
          body: {
            items: [
              {
                cluster_id: "clu_1",
                title: "耳机簇",
                status: "open",
                signal_bucket: "zero_result",
                representative_queries: [
                  { case_id: "c1", query: "耳机", query_hash: "h1", affected_pv: 100, symptom_tags: [] },
                  { case_id: "c2", query: "蓝牙耳机", query_hash: "h2", affected_pv: 50, symptom_tags: [] },
                ],
              },
            ],
          },
        };
      }
      if (url === "/api/rules/sandbox/batch-preview" && method === "POST" && init.body) {
        batchBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return { body: batchFixture() };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/sandbox?cluster_id=clu_1");
    await flushPromises();
    expect(wrapper.find("h1").text()).toBe("沙箱测试");
    await wrapper.find("#tab-replay").trigger("click");
    await flushPromises();

    expect(controlValue(wrapper, 'sandbox-replay-mode')).toBe("cluster");
    expect(wrapper.find('[data-test="sandbox-batch-auto-hint"]').text()).toContain("2");
    expect(wrapper.find('[data-test="sandbox-batch-cluster"]').exists()).toBe(true);

    await click(wrapper, "sandbox-batch-run");
    await flushPromises();
    expect(batchBody).toMatchObject({
      cluster_id: "clu_1",
      env: "primary",
      top_k: 10,
      limit: 10,
      pipeline_version: "pl-default-v1",
    });

    const summary = wrapper.find('[data-test="sandbox-batch-summary"]').text();
    expect(summary).toContain("改进 1");
    expect(summary).toContain("无变化 1");
    expect(summary).toContain("疑似退化 1");
    expect(summary).toContain("冲突 1");
    expect(summary).toContain("覆盖 2/3");
    expect(wrapper.find('[data-test="sandbox-batch-coverage"]').text()).toContain("改写 1");
    expect(wrapper.find('[data-test="sandbox-batch-query-0"]').exists()).toBe(true);

    await click(wrapper, "sandbox-batch-query-toggle-0");
    await flushPromises();
    const card = wrapper.find('[data-test="sandbox-batch-query-0"]');
    expect(card.text()).toContain("↑ +1");
    expect(card.text()).toContain("Δ +0.7");
    expect(card.find('[data-test="serp-rule-rul-1"]').text()).toContain("查询改写");
    expect(card.find('[data-test="serp-rule-rul-1"]').text()).toContain("draft:main");
    expect(card.find('[data-test="serp-diff-panel"]').exists()).toBe(true);

    await setControlValue(wrapper, "sandbox-batch-filter", "regressed");
    await flushPromises();
    expect(wrapper.find('[data-test="sandbox-batch-query-2"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="sandbox-batch-query-0"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="sandbox-batch-query-1"]').exists()).toBe(false);

    await setControlValue(wrapper, "sandbox-batch-filter", "conflict");
    await flushPromises();
    expect(wrapper.find('[data-test="sandbox-batch-query-1"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="sandbox-batch-conflict-1"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="sandbox-batch-query-2"]').exists()).toBe(false);
  });

  it("supports ?query_set_id= batch replay prefill", async () => {
    let batchBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/query-sets") && method === "GET") {
        return {
          body: {
            items: [{ id: "qset_1", name: "回归词集", slug: "regression", kind: "regression", version: 1, item_count: 2 }],
          },
        };
      }
      if (url === "/api/rules/sandbox/batch-preview" && method === "POST" && init.body) {
        batchBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return { body: { ...batchFixture(), source: { type: "query_set", id: "qset_1", name: "回归词集", query_count: 3, requested_limit: 10 } } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/sandbox?query_set_id=qset_1");
    await flushPromises();
    await wrapper.find("#tab-replay").trigger("click");
    await flushPromises();
    expect(controlValue(wrapper, 'sandbox-replay-mode')).toBe("query_set");
    expect(wrapper.find('[data-test="sandbox-batch-query-set"]').exists()).toBe(true);
    await click(wrapper, "sandbox-batch-run");
    await flushPromises();
    expect(batchBody).toMatchObject({ query_set_id: "qset_1", limit: 10 });
  });

  it("renders structured single-query diff with applied rule provenance", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/rules/sandbox/preview" && method === "POST") {
        return { body: previewFixture() };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/sandbox");
    await flushPromises();
    await field(wrapper, "sandbox-query").setValue("耳机");
    await click(wrapper, "sandbox-run");
    await flushPromises();
    const result = wrapper.find('[data-test="sandbox-result"]');
    expect(result.find(".diff-panel").exists()).toBe(true);
    expect(result.find('[data-test="serp-diff-panel"]').text()).toContain("新第一");
    expect(result.find('[data-test="serp-diff-panel"]').text()).toContain("旧商品一");
    expect(result.find('[data-test="serp-diff-before-sku-1"]').text()).toContain("#1");
    expect(result.find('[data-test="serp-diff-after-sku-2"]').text()).toContain("↑ +1");
    expect(result.find('[data-test="serp-rule-rul-1"]').text()).toContain("rp-main-v1");
  });
});

describe("RulesSandboxPage release handoff CTA", () => {
  it("adopts rules, replays, and hands off release draft + gate with context", async () => {
    let handoffBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/rules/ai/suggestions" && method === "POST") {
        return { body: suggestionFixture(), status: 201 };
      }
      if (url === "/api/rules/ai/suggestions/sug-1/accept" && method === "POST") {
        return {
          body: {
            suggestion_id: "sug-1",
            ruleset_id: "rs-1",
            accepted_rule_ids: ["rul-new"],
            rules: [],
            duplicate: false,
          },
        };
      }
      if (url === "/api/rules/sandbox/preview" && method === "POST") {
        return { body: previewFixture() };
      }
      if (url === "/api/rules/sandbox/release" && method === "POST" && init.body) {
        handoffBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          body: {
            release: { ruleset_version: "rp-main-v2", status: "pending_gate" },
            reused_release: false,
            gate_already_requested: false,
            source: { cluster_id: "clu_1", query_count: 2, kind: "cluster" },
            event_id: "evt-1",
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/sandbox?cluster_id=clu_1");
    await flushPromises();
    await click(wrapper, "sandbox-ai-generate");
    await flushPromises();
    await click(wrapper, "sandbox-accept");
    await flushPromises();
    expect(wrapper.find('[data-test="sandbox-go-replay"]').exists()).toBe(true);
    await click(wrapper, "sandbox-go-replay");
    await flushPromises();

    const handoffButton = wrapper.find('[data-test="sandbox-release-handoff"]');
    expect(handoffButton.exists()).toBe(true);
    expect(handoffButton.attributes("disabled")).toBeDefined();
    expect(wrapper.find('[data-test="sandbox-release-blocked-hint"]').text()).toContain("回放");

    await field(wrapper, "sandbox-query").setValue("耳机");
    await click(wrapper, "sandbox-run");
    await flushPromises();
    const enabled = wrapper.find('[data-test="sandbox-release-handoff"]');
    expect(enabled.attributes("disabled")).toBeUndefined();

    await click(wrapper, "sandbox-release-handoff");
    await flushPromises();
    expect(handoffBody).toMatchObject({
      ruleset_id: "rs-1",
      cluster_id: "clu_1",
      env: "primary",
      top_k: 10,
      pipeline_version: "pl-default-v1",
    });
    const result = wrapper.find('[data-test="sandbox-release-result"]');
    expect(result.text()).toContain("rp-main-v2");
    expect(result.text()).toContain("待门禁");
    expect(result.find('[data-test="sandbox-release-link"]').attributes("href")).toBe(
      "/rules/releases?ruleset_version=rp-main-v2",
    );
  });

  it("disables handoff on blocking conflicts and surfaces errors", async () => {
    let handoffCalled = false;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/rules/ai/suggestions" && method === "POST") {
        return { body: suggestionFixture(), status: 201 };
      }
      if (url === "/api/rules/ai/suggestions/sug-1/accept" && method === "POST") {
        return {
          body: {
            suggestion_id: "sug-1",
            ruleset_id: "rs-1",
            accepted_rule_ids: ["rul-new"],
            rules: [],
            duplicate: false,
          },
        };
      }
      if (url === "/api/rules/sandbox/preview" && method === "POST") {
        return {
          body: previewFixture({
            blocking: [
              {
                severity: "blocking",
                code: "rewrite_target_conflict",
                rule_ids: ["rul-1"],
                match: { mode: "contains", pattern: "耳机" },
                detail: {},
              },
            ],
            warnings: [],
            conflicts: [],
          }),
        };
      }
      if (url === "/api/rules/sandbox/release" && method === "POST") {
        handoffCalled = true;
        return { status: 409, body: { error: "blocking_conflicts" } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/sandbox?cluster_id=clu_1");
    await flushPromises();
    await click(wrapper, "sandbox-ai-generate");
    await flushPromises();
    await click(wrapper, "sandbox-accept");
    await flushPromises();
    await click(wrapper, "sandbox-go-replay");
    await flushPromises();
    await field(wrapper, "sandbox-query").setValue("耳机");
    await click(wrapper, "sandbox-run");
    await flushPromises();
    expect(wrapper.find('[data-test="sandbox-release-handoff"]').attributes("disabled")).toBeDefined();
    expect(wrapper.find('[data-test="sandbox-release-blocked-hint"]').text()).toContain("阻塞冲突");
    expect(handoffCalled).toBe(false);
  });

  it("shows a localized error when handoff request fails", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/rules/ai/suggestions" && method === "POST") {
        return { body: suggestionFixture(), status: 201 };
      }
      if (url === "/api/rules/ai/suggestions/sug-1/accept" && method === "POST") {
        return {
          body: {
            suggestion_id: "sug-1",
            ruleset_id: "rs-1",
            accepted_rule_ids: ["rul-new"],
            rules: [],
            duplicate: false,
          },
        };
      }
      if (url === "/api/rules/sandbox/preview" && method === "POST") {
        return { body: previewFixture() };
      }
      if (url === "/api/rules/sandbox/release" && method === "POST") {
        return { status: 500, body: { error: "internal_error" } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/sandbox?cluster_id=clu_1");
    await flushPromises();
    await click(wrapper, "sandbox-ai-generate");
    await flushPromises();
    await click(wrapper, "sandbox-accept");
    await flushPromises();
    await click(wrapper, "sandbox-go-replay");
    await flushPromises();
    await field(wrapper, "sandbox-query").setValue("耳机");
    await click(wrapper, "sandbox-run");
    await flushPromises();
    await click(wrapper, "sandbox-release-handoff");
    await flushPromises();
    expect(wrapper.find('[data-test="sandbox-release-error"]').text()).toContain("失败");
    expect(wrapper.find('[data-test="sandbox-release-result"]').exists()).toBe(false);
  });

  it("opens directly on the replay tab, loads suggestion rules as JSON, and auto-triggers batch preview when tab=replay and suggestion_id are provided", async () => {
    let batchBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/rules/rulesets") && method === "GET") {
        return { body: { items: RULESETS } };
      }
      if (url.startsWith("/api/rules/pipeline/profiles") && method === "GET") {
        return { body: { items: [] } };
      }
      if (url.startsWith("/api/cases/clusters") && method === "GET") {
        return { body: { items: CLUSTERS } };
      }
      if (url.startsWith("/api/platform/query-sets") && method === "GET") {
        return { body: { items: [] } };
      }
      if (url === "/api/rules/ai/suggestions/sug_1" && method === "GET") {
        return {
          body: {
            suggestion_id: "sug_1",
            source_cluster_id: "clu_1",
            source_case_id: null,
            source_query: "降噪耳机",
            ruleset_id: "rs-1",
            provider: "llm",
            model: "test-model",
            rules: [
              {
                index: 0,
                type: "synonym",
                match: { mode: "contains", pattern: "降噪耳机" },
                priority: 100,
                payload: { direction: "two_way", terms: ["降噪耳机", "ANC"] },
                confidence: 0.9,
                needs_review: false,
                reason: "同义词缺失",
                source_case_id: null,
              },
            ],
            warnings: [],
            confidence_max: 0.9,
            status: "ready",
            created_by: "u1",
            created_at: "2026-12-28T00:00:00.000Z",
          },
        };
      }
      if (url === "/api/rules/sandbox/batch-preview" && method === "POST" && init.body) {
        batchBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return { body: batchFixture() };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(
      ctx,
      "/rules/sandbox?tab=replay&cluster_id=clu_1&suggestion_id=sug_1",
    );
    await flushPromises();

    // Replay tab is active immediately (not AI tab)
    expect(wrapper.find("#tab-replay").attributes("aria-selected")).toBe("true");
    expect(controlValue(wrapper, "sandbox-replay-mode")).toBe("cluster");
    expect(controlValue(wrapper, "sandbox-ruleset-mode")).toBe("json");
    expect(batchBody).not.toBeNull();
    expect(batchBody).toMatchObject({
      cluster_id: "clu_1",
      rules: [
        {
          type: "synonym",
          match: { mode: "contains", pattern: "降噪耳机" },
          priority: 100,
          payload: { direction: "two_way", terms: ["降噪耳机", "ANC"] },
          enabled: true,
        },
      ],
    });
  });
});
