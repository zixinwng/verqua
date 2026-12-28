import { flushPromises, DOMWrapper, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestApp, defaultMockHandler, installFetchMock, mountAt, setControlValue, controlValue } from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function resolveElement(wrapper: VueWrapper, testId: string): Element | null {
  const inWrapper = wrapper.find(`[data-test="${testId}"]`);
  if (inWrapper.exists()) return inWrapper.element;
  return document.body.querySelector(`[data-test="${testId}"]`);
}

function field(wrapper: VueWrapper, testId: string): DOMWrapper<Element> {
  const root = wrapper.find(`[data-test="${testId}"]`);
  const target = root.exists() ? root.element : resolveElement(wrapper, testId);
  expect(target, `missing field ${testId}`).not.toBeNull();
  const wrapped = root.exists() ? root : new DOMWrapper(target as Element);
  const tag = (target as Element).tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return wrapped;
  const inner = wrapped.find("input, textarea, select");
  if (inner.exists()) return inner;
  return wrapped;
}

async function setField(wrapper: VueWrapper, testId: string, value: string | boolean) {
  await setControlValue(wrapper, testId, value);
}

async function click(wrapper: VueWrapper, testId: string) {
  const root = wrapper.find(`[data-test="${testId}"]`);
  if (root.exists()) {
    await root.trigger("click");
    return;
  }
  const element = resolveElement(wrapper, testId);
  expect(element, `missing clickable ${testId}`).not.toBeNull();
  await new DOMWrapper(element as Element).trigger("click");
}

function globalText(wrapper: VueWrapper): string {
  return `${wrapper.text()} ${document.body.textContent ?? ""}`;
}

const projectFixture = {
  id: "proj-1",
  tenant_id: "tenant-1",
  name: "电商主搜相关性评测",
  grading_levels: 4,
  fingerprint_fields: ["title"],
  qc_ratio: 0.2,
  symptom_tags_config: { enabled: true, require_below_grade: 2, tags: [] },
  created_at: "2026-12-15T08:00:00.000Z",
  updated_at: "2026-12-15T08:00:00.000Z",
};

const clusterFixture = {
  cluster_id: "clu-1",
  title: "降噪耳机同义词缺失",
  status: "open",
  signal_bucket: "zero_result",
  root_cause_category: null,
  root_cause_summary: null,
  confidence: null,
  recommendation: null,
  affected_pv: 3200,
  case_count: 2,
  representative_queries: [
    {
      case_id: "cas-1",
      query: "降噪耳机",
      query_hash: "hash-1",
      affected_pv: 3200,
      symptom_tags: ["zero_result"],
    },
  ],
  linked_ruleset_version: null,
  linked_experiment_id: null,
  assignee_id: null,
  created_at: "2026-12-15T08:00:00.000Z",
  updated_at: "2026-12-15T08:00:00.000Z",
};

const attributedClusterFixture = {
  ...clusterFixture,
  status: "attributed",
  root_cause_category: "synonym",
  root_cause_summary: "用户口语化表达「降噪耳机」未扩展至「主动降噪耳机」",
  confidence: 86,
  recommendation: "建立双向同义词并配置保底召回",
};

const membersFixture = [
  {
    id: "cas-1",
    query: "降噪耳机",
    query_hash: "hash-1",
    title: "降噪耳机零结果",
    description: null,
    source: "manual",
    status: "new",
    severity: "high",
    signal_type: "zero_result",
    affected_pv: 3200,
    occurrence_count: 1,
    recurrence_count: 0,
    symptom_tags: ["zero_result"],
    reasons: [],
    snapshot_items: [],
    metadata: null,
    batch_id: null,
    cluster_id: "clu-1",
    source_round_id: null,
    experiment_id: null,
    variant_key: null,
    linked_ruleset_version: null,
    linked_experiment_id: null,
    created_at: "2026-12-15T08:00:00.000Z",
    updated_at: "2026-12-15T08:00:00.000Z",
  },
  {
    id: "cas-2",
    query: "主动降噪耳机",
    query_hash: "hash-2",
    title: "主动降噪耳机召回不足",
    description: null,
    source: "manual",
    status: "new",
    severity: "medium",
    signal_type: "zero_result",
    affected_pv: 1600,
    occurrence_count: 1,
    recurrence_count: 0,
    symptom_tags: ["zero_result"],
    reasons: [],
    snapshot_items: [],
    metadata: null,
    batch_id: null,
    cluster_id: "clu-1",
    source_round_id: null,
    experiment_id: null,
    variant_key: null,
    linked_ruleset_version: null,
    linked_experiment_id: null,
    created_at: "2026-12-15T08:00:00.000Z",
    updated_at: "2026-12-15T08:00:00.000Z",
  },
];

function suggestionFixture() {
  return {
    suggestion_id: "sug-1",
    source_cluster_id: "clu-1",
    source_case_id: null,
    source_query: "降噪耳机",
    ruleset_id: "rs-1",
    provider: "rule-fallback",
    model: "deterministic-v1",
    rules: [
      {
        index: 0,
        type: "synonym",
        match: { mode: "contains", pattern: "降噪耳机" },
        priority: 100,
        payload: { direction: "two_way", terms: ["降噪耳机", "主动降噪耳机"] },
        confidence: 0.9,
        needs_review: false,
        reason: "建立双向同义词",
        source_case_id: null,
      },
      {
        index: 1,
        type: "boost",
        match: { mode: "contains", pattern: "降噪耳机" },
        priority: 90,
        payload: { scope: "categories", values: ["数码/耳机"], mode: "multiply", weight: 1.5 },
        confidence: 0.4,
        needs_review: true,
        reason: "低置信度加权建议",
        source_case_id: null,
      },
    ],
    warnings: ["llm_not_configured:rule_fallback"],
    confidence_max: 0.9,
    status: "ready",
    created_by: "usr-1",
    created_at: "2026-12-15T08:00:00.000Z",
  };
}

const releaseFixture = {
  id: "rel-1",
  project_id: "proj-1",
  ruleset_id: "rs-1",
  ruleset_slug: "main",
  ruleset_version: "rp-main-v1",
  seq: 1,
  target: "trafficlab",
  status: "draft",
  compiled_payload: {
    schema_version: "2.0",
    ruleset_id: "rs-1",
    ruleset_slug: "main",
    ruleset_version: "rp-main-v1",
    status: "draft",
    compiled_at: "2026-12-15T08:00:00.000Z",
    rules: [
      {
        rule_id: "rul-1",
        type: "synonym",
        match: { mode: "contains", pattern: "降噪耳机" },
        priority: 100,
        starts_at: null,
        expires_at: null,
        payload: { direction: "two_way", terms: ["降噪耳机", "主动降噪耳机"] },
      },
    ],
  },
  conflict_summary: {
    blocking: [],
    warnings: [
      {
        severity: "warning",
        code: "rule_expiring_soon",
        rule_ids: ["rul-1"],
        match: { mode: "contains", pattern: "降噪耳机" },
        detail: { expires_at: "2026-12-31T00:00:00.000Z" },
      },
    ],
    conflicts: [],
  },
  preview_snapshot: null,
  gate_run_id: null,
  gate_mode: null,
  gate_verdict: null,
  gate_result: null,
  linked_experiment_id: null,
  approval_requested_by: null,
  approved_by: null,
  published_by: null,
  approval_status: null,
  approval: null,
  created_at: "2026-12-15T08:00:00.000Z",
  published_at: null,
  rolled_back_at: null,
};

describe("Cases closed-loop flows (Wave 6D)", () => {
  it("imports cases through dry-run preview with row issues and skip_invalid", async () => {
    const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchMock = installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/cases/ingest/import" && method === "POST" && init.body) {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        requests.push({ url, body });
        if (body.dry_run === true) {
          return {
            body: {
              dry_run: true,
              total: 2,
              valid: 1,
              invalid: 1,
              created: 0,
              deduplicated: 0,
              issues: [{ line: 3, field: "query", message: "query is required" }],
              cluster_ids: [],
              batch_id: "imp-1",
              preview: [
                {
                  query: "蓝牙耳机",
                  signal_type: "low_relevance",
                  severity: "high",
                  affected_pv: 100,
                  symptom_tags: ["zero_result"],
                },
              ],
            },
          };
        }
        return {
          body: {
            dry_run: false,
            total: 2,
            valid: 1,
            invalid: 1,
            created: 1,
            deduplicated: 0,
            issues: [{ line: 3, field: "query", message: "query is required" }],
            cluster_ids: ["clu-import-1"],
            batch_id: "imp-1",
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/cases/import");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/cases/items");
    expect(ctx.router.currentRoute.value.query.import).toBe("1");
    expect(wrapper.find("h1").text()).toBe("Badcase 明细");
    expect(wrapper.find('[data-test="cases-import-dialog"]').exists()).toBe(true);
    await click(wrapper, "import-source-file");
    await flushPromises();

    await setField(wrapper, "import-format", "csv");
    await setField(wrapper, "import-content", "query,affected_pv\n蓝牙耳机,100\n,50");
    await setField(wrapper, "import-skip-invalid", true);
    await click(wrapper, "import-dry-run");
    await flushPromises();

    expect(requests[0]!.body).toMatchObject({
      format: "csv",
      content: "query,affected_pv\n蓝牙耳机,100\n,50",
      dry_run: true,
      skip_invalid: true,
    });
    expect(requests[0]!.body.format).not.toBe("source");
    const previewText = globalText(wrapper);
    expect(previewText).toContain("蓝牙耳机");
    expect(previewText).toContain("query is required");
    expect(wrapper.find('[data-test="import-preview"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="import-issues"]').exists()).toBe(true);

    await click(wrapper, "import-confirm");
    await flushPromises();
    expect(requests[1]!.body).toMatchObject({
      format: "csv",
      dry_run: false,
      skip_invalid: true,
    });
    expect(globalText(wrapper)).toContain("新增");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/cases/ingest/import",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("runs cluster detail closed-loop: attribution, handoff, status, split, recluster and eval round prefill", async () => {
    let attributed = false;
    let currentStatus = "open";
    let splitBody: Record<string, unknown> | null = null;
    let statusBody: Record<string, unknown> | null = null;
    const clusterCalls: string[] = [];

    const fetchMock = installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/cases/clusters/clu-1" && method === "GET") {
        clusterCalls.push(url);
        const base = attributed ? attributedClusterFixture : clusterFixture;
        return { body: { ...base, status: currentStatus } };
      }
      if (url === "/api/cases/clusters/clu-1/attribute" && method === "POST") {
        attributed = true;
        currentStatus = "attributed";
        return {
          body: {
            ...attributedClusterFixture,
            attribution: {
              id: "att-1",
              cluster_id: "clu-1",
              case_id: null,
              category: "synonym",
              hypothesis: attributedClusterFixture.root_cause_summary,
              confidence: 86,
              evidence: {},
              status: "proposed",
              proposed_by: "agent",
              created_at: "2026-12-15T08:00:00.000Z",
            },
            fallback: false,
          },
        };
      }
      if (url === "/api/cases/clusters/clu-1/handoff" && method === "POST") {
        return {
          body: {
            cluster_id: "clu-1",
            payload: { event: "cluster.handoff" },
            published: true,
            event_id: "evt-handoff",
          },
        };
      }
      if (url === "/api/cases/clusters/clu-1/status" && method === "POST" && init.body) {
        statusBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        currentStatus = String(statusBody.status);
        return { body: { ...attributedClusterFixture, status: currentStatus } };
      }
      if (url === "/api/cases/clusters/clu-1/split" && method === "POST" && init.body) {
        splitBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          body: { cluster_id: "clu-new", created_cluster_id: "clu-new", moved_cases: 1 },
        };
      }
      if (url === "/api/cases/clusters/clu-1/recluster" && method === "POST") {
        return { body: { cluster_id: "clu-1", moved_cases: 0, processed: 2 } };
      }
      if (url.startsWith("/api/cases/clusters/clu-1/events")) {
        return {
          body: {
            items: [
              {
                id: "ev-1",
                actor_type: "system",
                actor_id: null,
                kind: "note",
                from_status: null,
                to_status: null,
                payload: { type: "cluster_created" },
                created_at: "2026-12-15T08:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url.startsWith("/api/cases/cases?") && url.includes("cluster_id=clu-1")) {
        return { body: { items: membersFixture } };
      }
      if (url.startsWith("/api/eval/projects") && !url.includes("/rounds")) {
        return { body: { items: [projectFixture] } };
      }
      if (url === "/api/eval/rounds") {
        return { body: { items: [] } };
      }
      if (url.startsWith("/api/cases/cases")) {
        return { body: { items: membersFixture } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/cases/clusters/clu-1");
    await flushPromises();

    expect(wrapper.find('[data-test="cases-cluster-detail-page"]').exists()).toBe(true);
    expect(globalText(wrapper)).toContain("降噪耳机同义词缺失");
    expect(wrapper.find('[data-test="cluster-events"]').text()).toContain("cluster_created");

    // AI attribution.
    await click(wrapper, "cluster-run-attribution");
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/cases/clusters/clu-1/attribute",
      expect.objectContaining({ method: "POST" }),
    );
    const attributionText = wrapper.find('[data-test="cluster-attribution-card"]').text();
    expect(attributionText).toContain("用户口语化表达");
    expect(attributionText).toContain("同义词");
    expect(wrapper.find('[data-test="cluster-kpi-confidence"]').text()).toContain("86%");

    // Handoff to rules and link targets with cluster_id.
    await click(wrapper, "cluster-handoff");
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/cases/clusters/clu-1/handoff",
      expect.objectContaining({ method: "POST" }),
    );
    const sandboxLink = wrapper.find('[data-test="cluster-handoff-sandbox-link"]');
    expect(sandboxLink.exists()).toBe(true);
    expect(sandboxLink.attributes("href")).toBe("/rules/sandbox?cluster_id=clu-1");
    const autopilotLink = wrapper.find('[data-test="cluster-handoff-autopilot-link"]');
    expect(autopilotLink.attributes("href")).toBe("/overview/autopilot?cluster_id=clu-1");

    // Status transition via dialog.
    await click(wrapper, "cluster-change-status");
    await flushPromises();
    await setField(wrapper, "cluster-status-select", "fixing");
    await click(wrapper, "cluster-status-confirm");
    await flushPromises();
    expect(statusBody).toEqual({ status: "fixing" });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/cases/clusters/clu-1/status",
      expect.objectContaining({ method: "POST" }),
    );

    // Member selection + split via dialog.
    const table = wrapper.find('[data-test="cluster-members-table"]');
    const checkbox = table.find('.el-table__body-wrapper input[type="checkbox"]');
    expect(checkbox.exists()).toBe(true);
    await checkbox.setValue(true);
    await flushPromises();
    await click(wrapper, "cluster-split");
    await flushPromises();
    await click(wrapper, "cluster-split-confirm");
    await flushPromises();
    expect(splitBody).toMatchObject({ case_ids: ["cas-1"] });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/cases/clusters/clu-1/split",
      expect.objectContaining({ method: "POST" }),
    );

    await click(wrapper, "cluster-recluster");
    await flushPromises();
    await click(wrapper, "cluster-recluster-confirm");
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/cases/clusters/clu-1/recluster",
      expect.objectContaining({ method: "POST" }),
    );

    // Create regression eval round link prefills wizard queries from cluster.
    await click(wrapper, "cluster-create-eval");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/eval/rounds");
    expect(ctx.router.currentRoute.value.query.cluster_id).toBe("clu-1");
    const wizardText = `${wrapper.text()} ${document.body.textContent ?? ""}`;
    expect(wizardText).toContain("新建评测轮次");
    const queriesField = document.body.querySelector('[data-test="wizard-queries"]') as
      | HTMLTextAreaElement
      | HTMLInputElement
      | null;
    const wrapperQueries = wrapper.find('[data-test="wizard-queries"]');
    const value =
      queriesField?.value ??
      (wrapperQueries.exists()
        ? (wrapperQueries.element as HTMLTextAreaElement).value
        : "");
    expect(value).toContain("降噪耳机");
  });
});

describe("Rules and Autopilot closed-loop flows (Wave 6D)", () => {
  it("creates a ruleset, adds all 7 rule types, deletes a rule and creates a release snapshot", async () => {
    const rulesets: Array<Record<string, unknown>> = [
      {
        id: "rs-1",
        slug: "main",
        name: "主搜核心规则集",
        active_ruleset_version: null,
        next_seq: 1,
        rule_count: 1,
        created_at: "2026-12-15T08:00:00.000Z",
        updated_at: "2026-12-15T08:00:00.000Z",
      },
    ];
    const rules: Array<Record<string, unknown>> = [
      {
        id: "rul-existing",
        ruleset_id: "rs-1",
        type: "rewrite",
        match: { mode: "contains", pattern: "旧规则" },
        priority: 10,
        payload: { target_query: "旧查询" },
        starts_at: null,
        expires_at: null,
        enabled: true,
        source_cluster_id: null,
        source_case_id: null,
        created_at: "2026-12-15T08:00:00.000Z",
        updated_at: "2026-12-15T08:00:00.000Z",
      },
    ];
    const addedRules: Array<Record<string, unknown>> = [];
    let createdRulesetBody: Record<string, unknown> | null = null;
    let deletedRulePath = "";
    let releaseCalled = false;

    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/rules/rulesets" && method === "POST" && init.body) {
        createdRulesetBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        const created = {
          id: "rs-2",
          slug: createdRulesetBody.slug,
          name: createdRulesetBody.name,
          active_ruleset_version: null,
          next_seq: 1,
          rule_count: 0,
          created_at: "2026-12-16T08:00:00.000Z",
          updated_at: "2026-12-16T08:00:00.000Z",
        };
        rulesets.push(created);
        return { body: created, status: 201 };
      }
      if (url.startsWith("/api/rules/rulesets") && !url.includes("/rulesets/") && method === "GET") {
        return { body: { items: rulesets } };
      }
      if (url === "/api/rules/rulesets/rs-1" && method === "GET") {
        return { body: rulesets[0] };
      }
      if (url === "/api/rules/rulesets/rs-2" && method === "GET") {
        return { body: rulesets[1] ?? rulesets[0] };
      }
      if (url === "/api/rules/rulesets/rs-1/rules" && method === "GET") {
        return { body: { items: rules } };
      }
      if (url === "/api/rules/rulesets/rs-1/rules" && method === "POST" && init.body) {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        addedRules.push(body);
        const created = {
          id: `rul-new-${addedRules.length}`,
          ruleset_id: "rs-1",
          type: body.type,
          match: body.match,
          priority: body.priority,
          payload: body.payload,
          starts_at: null,
          expires_at: null,
          enabled: true,
          source_cluster_id: body.source_cluster_id ?? null,
          source_case_id: null,
          created_at: "2026-12-16T08:00:00.000Z",
          updated_at: "2026-12-16T08:00:00.000Z",
        };
        rules.push(created);
        return { body: created, status: 201 };
      }
      if (url.startsWith("/api/rules/rulesets/rs-1/rules/") && method === "DELETE") {
        deletedRulePath = url;
        return { body: { deleted: true } };
      }
      if (url === "/api/rules/rulesets/rs-1/releases" && method === "POST") {
        releaseCalled = true;
        return {
          body: {
            ...releaseFixture,
            id: "rel-2",
            ruleset_version: "rp-main-v2",
            seq: 2,
          },
          status: 201,
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/rulesets");
    expect(wrapper.find("h1").text()).toBe("规则集管理");
    expect(wrapper.text()).toContain("主搜核心规则集");

    await click(wrapper, "ruleset-create-button");
    await flushPromises();
    await setField(wrapper, "ruleset-name-input", "新版规则集");
    await setField(wrapper, "ruleset-slug-input", "new-main");
    await click(wrapper, "ruleset-create-submit");
    await flushPromises();
    expect(createdRulesetBody).toMatchObject({ name: "新版规则集", slug: "new-main" });
    expect(globalText(wrapper)).toContain("新版规则集");

    await ctx.router.push("/rules/rulesets");
    await flushPromises();
    await click(wrapper, "ruleset-detail-rs-1");
    await flushPromises();
    expect(globalText(wrapper)).toContain("旧规则");

    const cases: Array<{
      type: string;
      fill: (w: VueWrapper) => Promise<void>;
    }> = [
      {
        type: "synonym",
        fill: async (w) => {
          await setField(w, "rule-payload-direction", "two_way");
          await setField(w, "rule-payload-terms", "降噪耳机,主动降噪耳机");
        },
      },
      {
        type: "rewrite",
        fill: async (w) => {
          await setField(w, "rule-payload-target-query", "苹果16 pro");
        },
      },
      {
        type: "boost",
        fill: async (w) => {
          await setField(w, "rule-payload-mode", "multiply");
          await setField(w, "rule-payload-scope", "categories");
          await setField(w, "rule-payload-values", "数码/耳机");
          await setField(w, "rule-payload-weight", "1.5");
        },
      },
      {
        type: "bury",
        fill: async (w) => {
          await setField(w, "rule-payload-mode", "multiply");
          await setField(w, "rule-payload-scope", "items");
          await setField(w, "rule-payload-values", "sku_bad");
          await setField(w, "rule-payload-weight", "0.5");
        },
      },
      {
        type: "pin",
        fill: async (w) => {
          await setField(w, "rule-payload-pins", "sku_1:1\nsku_2:3");
        },
      },
      {
        type: "block",
        fill: async (w) => {
          await setField(w, "rule-payload-scope", "items");
          await setField(w, "rule-payload-values", "sku_fake");
        },
      },
      {
        type: "filter",
        fill: async (w) => {
          await setField(w, "rule-payload-scope", "attr");
          await setField(w, "rule-payload-attr-key", "brand");
          await setField(w, "rule-payload-values", "Apple");
        },
      },
    ];

    for (const [index, entry] of cases.entries()) {
      await click(wrapper, "ruleset-add-rule");
      await flushPromises();
      await setField(wrapper, "rule-form-type", entry.type);
      await flushPromises();
      await setField(wrapper, "rule-form-match-mode", "contains");
      await setField(wrapper, "rule-form-pattern", `pattern-${index + 1}`);
      await setField(wrapper, "rule-form-priority", "100");
      await entry.fill(wrapper);
      await click(wrapper, "rule-form-submit");
      await flushPromises();
    }

    expect(addedRules).toHaveLength(7);
    expect(addedRules.map((body) => body.type)).toEqual([
      "synonym",
      "rewrite",
      "boost",
      "bury",
      "pin",
      "block",
      "filter",
    ]);
    expect(addedRules[0]!.payload).toEqual({
      direction: "two_way",
      terms: ["降噪耳机", "主动降噪耳机"],
    });
    expect(addedRules[1]!.payload).toEqual({ target_query: "苹果16 pro" });
    expect(addedRules[2]!.payload).toMatchObject({
      scope: "categories",
      values: ["数码/耳机"],
      mode: "multiply",
      weight: 1.5,
    });
    expect(addedRules[3]!.payload).toMatchObject({
      scope: "items",
      values: ["sku_bad"],
      mode: "multiply",
      weight: 0.5,
    });
    expect(addedRules[4]!.payload).toEqual({
      pins: [
        { item_id: "sku_1", position: 1 },
        { item_id: "sku_2", position: 3 },
      ],
    });
    expect(addedRules[5]!.payload).toMatchObject({ scope: "items", values: ["sku_fake"] });
    expect(addedRules[6]!.payload).toMatchObject({
      scope: "attr",
      attr_key: "brand",
      values: ["Apple"],
    });

    await click(wrapper, "rule-delete-rul-existing");
    await flushPromises();
    await click(wrapper, "rule-delete-confirm");
    await flushPromises();
    expect(deletedRulePath).toBe("/api/rules/rulesets/rs-1/rules/rul-existing");

    await click(wrapper, "ruleset-create-release");
    await flushPromises();
    await click(wrapper, "ruleset-release-confirm");
    await flushPromises();
    expect(releaseCalled).toBe(true);
    expect(globalText(wrapper)).toContain("rp-main-v2");
  });

  it("generates AI rule suggestions, requires low-confidence confirmation, accepts them, and renders sandbox DiffPanel + conflicts", async () => {
    let generateBody: Record<string, unknown> | null = null;
    let acceptBody: Record<string, unknown> | null = null;
    let dismissCalled = false;
    let previewBody: Record<string, unknown> | null = null;

    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/rules/rulesets") && method === "GET") {
        return {
          body: {
            items: [
              {
                id: "rs-1",
                slug: "main",
                name: "主搜核心规则集",
                active_ruleset_version: "rp-main-v1",
                next_seq: 2,
                rule_count: 2,
                created_at: "2026-12-15T08:00:00.000Z",
                updated_at: "2026-12-15T08:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url.startsWith("/api/cases/clusters") && method === "GET") {
        return {
          body: {
            items: [
              {
                cluster_id: "clu-1",
                title: "降噪耳机同义词缺失",
                status: "attributed",
                signal_bucket: "zero_result",
                root_cause_category: "synonym",
                root_cause_summary: "同义词缺失",
                confidence: 86,
                recommendation: "建立同义词",
                affected_pv: 3200,
                case_count: 2,
                representative_queries: [],
                linked_ruleset_version: null,
                linked_experiment_id: null,
                assignee_id: null,
                created_at: "2026-12-15T08:00:00.000Z",
                updated_at: "2026-12-15T08:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url === "/api/rules/ai/suggestions" && method === "POST" && init.body) {
        generateBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return { body: suggestionFixture(), status: 201 };
      }
      if (url === "/api/rules/ai/suggestions/sug-1/accept" && method === "POST" && init.body) {
        acceptBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          body: {
            suggestion_id: "sug-1",
            ruleset_id: "rs-1",
            accepted_rule_ids: ["rul-a", "rul-b"],
            rules: [],
            duplicate: false,
          },
        };
      }
      if (url === "/api/rules/ai/suggestions/sug-1/dismiss" && method === "POST") {
        dismissCalled = true;
        return { body: { ...suggestionFixture(), status: "dismissed" } };
      }
      if (url === "/api/rules/sandbox/preview" && method === "POST" && init.body) {
        previewBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          body: {
            ruleset: {
              schema_version: "2.0",
              ruleset_id: "rs-1",
              ruleset_slug: "main",
              ruleset_version: "rp-main-v1",
              status: "draft",
              compiled_at: "2026-12-15T08:00:00.000Z",
              rules: [
                {
                  rule_id: "rul-1",
                  type: "synonym",
                  match: { mode: "contains", pattern: "降噪耳机" },
                  priority: 100,
                  starts_at: null,
                  expires_at: null,
                  payload: { direction: "two_way", terms: ["降噪耳机", "主动降噪耳机"] },
                },
              ],
            },
            blocklist: {
              schema_version: "2.0",
              blocklist_version: "gb-v0",
              compiled_at: "2026-12-15T08:00:00.000Z",
              blocked_queries: [],
              blocked_items: [],
              blocked_categories: [],
              blocked_shops: [],
            },
            conflicts: {
              blocking: [],
              warnings: [
                {
                  severity: "warning",
                  code: "rule_expiring_soon",
                  rule_ids: ["rul-1"],
                  match: { mode: "contains", pattern: "降噪耳机" },
                  detail: { expires_at: "2026-12-31T00:00:00.000Z" },
                },
              ],
              conflicts: [],
            },
            result: {
              items: [
                {
                  item_id: "sku-1",
                  title: "主动降噪蓝牙耳机",
                  score: 1.2,
                  rank: 1,
                  previous_rank: 2,
                  category: "数码/耳机",
                  brand: "",
                  shop_id: "",
                  price: 299,
                  image_url: "",
                  attributes: {},
                  raw: {},
                },
                {
                  item_id: "sku-2",
                  title: "耳机收纳盒",
                  score: 0.6,
                  rank: 2,
                  previous_rank: 1,
                  category: "数码/配件",
                  brand: "",
                  shop_id: "",
                  price: 39,
                  image_url: "",
                  attributes: {},
                  raw: {},
                },
                {
                  item_id: "sku-3",
                  title: "头戴式降噪耳机",
                  score: 0.5,
                  rank: 3,
                  category: "数码/耳机",
                  brand: "",
                  shop_id: "",
                  price: 499,
                  image_url: "",
                  attributes: {},
                  raw: {},
                },
              ],
              total: 3,
              policy_blocked: false,
              blocklist_version: "gb-v0",
              ruleset_version: "rp-main-v1",
              effective_query: "主动降噪耳机",
              expanded_queries: ["降噪耳机"],
              warnings: [
                {
                  code: "fallback_secondary_recall",
                  item_id: "sku-3",
                  detail: {},
                },
              ],
              simulated_mode: "connector_query",
              blocked_item_ids: ["sku-bad"],
            },
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/sandbox?cluster_id=clu-1");
    await flushPromises();
    expect(wrapper.find("h1").text()).toBe("沙箱测试");

    // AI Rule Suggestion tab is retired and replaced by a guidance link to Autopilot.
    expect(wrapper.find('[data-test="sandbox-tabs"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="sandbox-ai-section"]').exists()).toBe(false);
    const autopilotLink = wrapper.find('[data-test="sandbox-go-autopilot"]');
    expect(autopilotLink.exists()).toBe(true);
    expect(autopilotLink.attributes("href")).toContain("/overview/autopilot");
    expect(autopilotLink.attributes("href")).toContain("cluster_id=clu-1");
    expect(autopilotLink.attributes("href")).toContain("action=start");
    expect(controlValue(wrapper, "sandbox-replay-mode")).toBe("cluster");
    expect(controlValue(wrapper, "sandbox-batch-cluster")).toBe("clu-1");

    // Switch to single-query replay mode: cross-link to Query Diagnosis appears.
    await setField(wrapper, "sandbox-replay-mode", "single");
    await flushPromises();
    await setField(wrapper, "sandbox-query", "降噪耳机");
    await setField(wrapper, "sandbox-top-k", "5");
    const workbenchLink = wrapper.find('[data-test="sandbox-go-workbench"]');
    expect(workbenchLink.exists()).toBe(true);
    expect(workbenchLink.attributes("href")).toContain("/overview/workbench");
    expect(workbenchLink.attributes("href")).toContain("query=");

    await setField(wrapper, "sandbox-ruleset-mode", "main");
    await flushPromises();
    await click(wrapper, "sandbox-run");
    await flushPromises();
    expect(generateBody).toBeNull();
    expect(acceptBody).toBeNull();
    expect(dismissCalled).toBe(false);
    expect(previewBody).toMatchObject({
      query: "降噪耳机",
      top_k: 5,
    });
    const resultText = wrapper.find('[data-test="sandbox-result"]').text();
    expect(resultText).toContain("规则前");
    expect(resultText).toContain("规则后");
    expect(resultText).toContain("生效查询");
    expect(resultText).toContain("主动降噪耳机");
    expect(resultText).toContain("新增商品");
    expect(resultText).toContain("排名上升");
    expect(resultText).toContain("排名下降");
    expect(resultText).toContain("被屏蔽商品");
    expect(resultText).toContain("头戴式降噪耳机");
    expect(resultText).toContain("耳机收纳盒");
    expect(resultText).toContain("sku-bad");
    expect(resultText).toContain("规则即将过期");
    expect(resultText).toContain("警告");
    expect(wrapper.find(".diff-panel").exists()).toBe(true);
  });

  it("drives release detail, eval gate request, approve and activate using ruleset_version keys", async () => {
    let releases = [{ ...releaseFixture }];
    let gateBodies: Array<Record<string, unknown>> = [];
    let approveBody: Record<string, unknown> | null = null;
    const actionUrls: string[] = [];

    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (
        (url === "/api/rules/releases" || url.startsWith("/api/rules/releases?")) &&
        method === "GET"
      ) {
        return { body: { items: releases } };
      }
      if (url === "/api/rules/releases/rp-main-v1" && method === "GET") {
        return { body: releases[0] };
      }
      if (
        url.startsWith("/api/rules/releases/rp-main-v1/gate/request") &&
        method === "POST" &&
        init.body
      ) {
        actionUrls.push(url);
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        gateBodies.push(body);
        releases = [{ ...releases[0]!, status: "pending_gate", approval_requested_by: "usr-1" }];
        return { body: { release: releases[0], event_id: "evt-gate" } };
      }
      if (url === "/api/rules/releases/rp-main-v1/approve" && method === "POST" && init.body) {
        actionUrls.push(url);
        approveBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        releases = [
          {
            ...releases[0]!,
            status: "published_experiment",
            approved_by: "usr-reviewer",
            published_by: "usr-reviewer",
            published_at: "2026-12-16T08:00:00.000Z",
            approval_status: "approved",
            approval: {
              id: "apr-1",
              status: "approved",
              requested_by: "usr-1",
              requested_at: "2026-12-16T07:00:00.000Z",
              approver_id: "usr-reviewer",
              decided_at: "2026-12-16T08:00:00.000Z",
              comment: "LGTM",
            },
          },
        ];
        return { body: { release: releases[0], event_id: "evt-pub" } };
      }
      if (url === "/api/rules/releases/rp-main-v1/activate" && method === "POST") {
        actionUrls.push(url);
        releases = [{ ...releases[0]!, status: "active" }];
        return { body: { release: releases[0] } };
      }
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
      if (url === "/api/eval/projects/proj-1/rounds" && method === "GET") {
        return {
          body: {
            items: [
              {
                id: "evr-0",
                tenant_id: "tenant-1",
                project_id: "proj-1",
                name: "基线评测",
                status: "done",
                mode: "llm_cascade",
                config: "{}",
                created_at: "2026-12-14T08:00:00.000Z",
                completed_at: "2026-12-14T09:00:00.000Z",
              },
            ],
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/releases");
    await flushPromises();
    expect(wrapper.find("h1").text()).toBe("版本与发布");
    const rulesetsTab = wrapper.find("#tab-rulesets");
    if (rulesetsTab.exists()) {
      await rulesetsTab.trigger("click");
      await flushPromises();
    }
    expect(wrapper.text()).toContain("rp-main-v1");

    await click(wrapper, "release-detail-rp-main-v1");
    await flushPromises();
    const drawerText = globalText(wrapper);
    expect(drawerText).toContain("编译产物");
    expect(drawerText).toContain("冲突摘要");
    expect(drawerText).toContain("rule_expiring_soon");
    expect(drawerText).toContain("门禁信息");
    expect(drawerText).toContain("审批信息");
    // Close review dialog before clicking table row actions
    const closeDialog = document.body.querySelector(".el-dialog__headerbtn") as HTMLButtonElement | null;
    closeDialog?.click();
    await flushPromises();

    // Draft -> request gate
    await click(wrapper, "release-request-gate-rp-main-v1");
    await flushPromises();
    expect(wrapper.find('[data-test="release-gate-project"]').exists()).toBe(false);
    // Queries auto-assembled from compiled release rules.
    const queriesValue = (field(wrapper, "release-gate-queries").element as HTMLTextAreaElement)
      .value;
    expect(queriesValue).toContain("降噪耳机");
    await setField(wrapper, "release-gate-baseline", "evr-0");
    await click(wrapper, "release-gate-submit");
    await flushPromises();

    expect(gateBodies).toHaveLength(1);
    expect(gateBodies[0]).toMatchObject({
      project_id: "proj-1",
      request: {
        mode: "fast_llm",
        baseline_round_id: "evr-0",
        source_ref: {
          system: "rulepilot",
          ruleset_id: "rs-1",
          ruleset_version: "rp-main-v1",
        },
      },
    });
    const request = gateBodies[0]!.request as Record<string, unknown>;
    expect(typeof request.idempotency_key).toBe("string");
    expect(request.queries).toEqual([
      {
        query: "降噪耳机",
        role: "target",
        baseline_items: [],
        candidate_items: [],
      },
    ]);

    // Simulate gate passed -> pending_approval
    releases = [{ ...releases[0]!, status: "pending_approval", gate_verdict: "pass" }];
    await rulesetsTab.trigger("click");
    await ctx.router.push("/rules/releases?refresh=1");
    await flushPromises();
    await wrapper.find("#tab-rulesets").trigger("click");
    await flushPromises();
    // Re-mount cleanly to fetch updated pending_approval status
    const w2 = await mountAt(ctx, "/rules/releases");
    await w2.find("#tab-rulesets").trigger("click");
    await flushPromises();
    await click(w2, "release-approve-rp-main-v1");
    await flushPromises();
    await setField(w2, "release-decision-comment", "LGTM");
    await click(w2, "release-decision-submit");
    await flushPromises();
    expect(approveBody).toMatchObject({ comment: "LGTM" });

    // Now status is published_experiment -> secondary actions live in the unified More menu
    expect(w2.find('[data-test="release-more-rp-main-v1"]').exists()).toBe(true);
    expect(w2.find('[data-test="release-create-experiment-rp-main-v1"]').exists()).toBe(false);
    await click(w2, "release-more-rp-main-v1");
    await flushPromises();
    expect(
      resolveElement(w2, "release-create-experiment-rp-main-v1")?.getAttribute("href"),
    ).toBe("/experiments/new?ruleset_version=rp-main-v1&project_id=proj-1");
    const rollbackItem = resolveElement(w2, "release-rollback-rp-main-v1");
    expect(rollbackItem).not.toBeNull();
    await new DOMWrapper(rollbackItem as Element).trigger("click");
    await flushPromises();
    expect(w2.find('[data-test="release-rollback-dialog"]').exists()).toBe(true);
    await w2.find('[data-test="release-rollback-dialog"] .el-dialog__headerbtn').trigger("click");
    await flushPromises();
    await click(w2, "release-activate-rp-main-v1");
    await flushPromises();
    await click(w2, "release-activate-confirm");
    await flushPromises();
    expect(actionUrls.some((url) => url.endsWith("/activate"))).toBe(true);
    expect(actionUrls.every((url) => !url.includes("rel-1"))).toBe(true);
    expect(globalText(w2)).toContain("生效中");
  });

  it("shows blocklist versions, four dimension tabs and adds a typed blocklist entry", async () => {
    let addedEntries: Array<Record<string, unknown>> = [];
    let envelope = {
      schema_version: "2.0",
      blocklist_version: "gb-v1",
      compiled_at: "2026-12-15T08:00:00.000Z",
      blocked_queries: [{ entry_id: "gbq-1", mode: "exact", pattern: "违规查询" }],
      blocked_items: ["sku_bad"],
      blocked_categories: ["违禁类目"],
      blocked_shops: ["shop_bad"],
    };

    const fetchMock = installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/rules/blocklist/active") && method === "GET") {
        return { body: envelope };
      }
      if (url === "/api/rules/blocklist/entries" && method === "POST" && init.body) {
        const body = JSON.parse(String(init.body)) as {
          entries: Array<Record<string, unknown>>;
        };
        addedEntries = body.entries;
        envelope = {
          ...envelope,
          blocklist_version: "gb-v2",
          blocked_items: [...envelope.blocked_items, String(body.entries[0]!.value)],
        };
        return {
          body: { blocklist_version: "gb-v2", envelope, entry_ids: ["gbe-new"] },
          status: 201,
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/blocklist");
    expect(wrapper.find("h1").text()).toBe("全局黑名单");
    const activeText = wrapper.find('[data-test="blocklist-active"]').text();
    expect(activeText).not.toContain("gb-v1");
    expect(activeText).toContain("4");
    expect(wrapper.find('[data-test="blocklist-fingerprint-disclosure"]').text()).toContain("gb-v1");
    expect(wrapper.text()).toContain("违规查询");

    // Four dimension tabs switch the displayed entries.
    const tabs = wrapper.findAll(".el-tabs__item");
    expect(tabs.length).toBeGreaterThanOrEqual(4);
    await tabs[2]!.trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("shop_bad");
    await tabs[1]!.trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("sku_bad");

    await click(wrapper, "blocklist-add");
    await flushPromises();
    await setField(wrapper, "blocklist-form-dimension", "blocked_item");
    await setField(wrapper, "blocklist-form-value", "sku_new_bad");
    await setField(wrapper, "blocklist-form-mode", "exact");
    await setField(wrapper, "blocklist-form-reason", "人工屏蔽");
    await click(wrapper, "blocklist-form-submit");
    await flushPromises();

    expect(addedEntries).toEqual([
      {
        dimension: "blocked_item",
        value: "sku_new_bad",
        match_mode: "exact",
        reason: "人工屏蔽",
      },
    ]);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/rules/blocklist/entries",
      expect.objectContaining({ method: "POST" }),
    );
    expect(globalText(wrapper)).toContain("sku_new_bad");
  });

  it("starts, inspects, resumes and cancels autopilot runs with run_id/suggestion_id bindings", async () => {
    let startBody: Record<string, unknown> | null = null;
    let resumedRunId = "";
    let cancelledRunId = "";

    const runs = [
      {
        run_id: "run-1",
        ruleset_id: "rs-1",
        suggestion_id: "sug-auto-1",
        status: "validation_failed",
        current_step: "validating",
        steps: [
          {
            name: "generating",
            status: "succeeded",
            started_at: "2026-12-15T08:00:00.000Z",
            finished_at: "2026-12-15T08:00:01.000Z",
            attempts: 1,
            output_ref: "sug-auto-1",
          },
          {
            name: "validating",
            status: "failed",
            started_at: "2026-12-15T08:00:01.000Z",
            finished_at: "2026-12-15T08:00:02.000Z",
            attempts: 1,
            error_code: "blocking_conflicts",
            error_message: "blocking conflicts",
          },
        ],
        source: { cluster_id: "clu-1", request_gate: true },
        preview_snapshot: { query: "降噪耳机" },
        ruleset_version: null,
        gate_run_id: null,
        experiment_id: null,
        error: { code: "blocking_conflicts", message: "blocking conflicts" },
        created_by: "usr-1",
        created_at: "2026-12-15T08:00:00.000Z",
        updated_at: "2026-12-15T08:00:02.000Z",
      },
      {
        run_id: "run-2",
        ruleset_id: "rs-1",
        suggestion_id: "sug-auto-2",
        status: "waiting_gate",
        current_step: "gate",
        steps: [
          {
            name: "gate",
            status: "running",
            started_at: "2026-12-15T08:00:00.000Z",
            finished_at: null,
            attempts: 1,
          },
        ],
        source: { query: "机械键盘", request_gate: true },
        preview_snapshot: null,
        ruleset_version: "rp-main-v1",
        gate_run_id: "gate-1",
        experiment_id: null,
        error: null,
        created_by: "usr-1",
        created_at: "2026-12-15T08:00:00.000Z",
        updated_at: "2026-12-15T08:00:02.000Z",
      },
    ];

    const fetchMock = installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/rules/rulesets") && !url.includes("/rulesets/") && method === "GET") {
        return {
          body: {
            items: [
              {
                id: "rs-1",
                slug: "main",
                name: "主搜核心规则集",
                active_ruleset_version: null,
                next_seq: 1,
                created_at: "2026-12-15T08:00:00.000Z",
                updated_at: "2026-12-15T08:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url.startsWith("/api/cases/clusters") && method === "GET") {
        return {
          body: {
            items: [
              {
                cluster_id: "clu-1",
                title: "降噪耳机同义词缺失",
                status: "attributed",
                signal_bucket: "zero_result",
                root_cause_category: "synonym",
                root_cause_summary: "同义词缺失",
                confidence: 86,
                recommendation: "建立同义词",
                affected_pv: 3200,
                case_count: 2,
                representative_queries: [],
                linked_ruleset_version: null,
                linked_experiment_id: null,
                assignee_id: null,
                created_at: "2026-12-15T08:00:00.000Z",
                updated_at: "2026-12-15T08:00:00.000Z",
              },
            ],
          },
        };
      }
      if (
        (url === "/api/rules/autopilot/runs" || url.startsWith("/api/rules/autopilot/runs?")) &&
        method === "GET"
      ) {
        return { body: { items: runs } };
      }
      if (url === "/api/rules/autopilot/runs" && method === "POST" && init.body) {
        startBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        const created = {
          ...runs[0]!,
          run_id: "run-new",
          status: "waiting_gate",
          current_step: "gate",
          suggestion_id: "sug-new",
          ruleset_version: "rp-main-v1",
          steps: [
            {
              name: "gate",
              status: "running",
              started_at: "2026-12-15T08:00:00.000Z",
              finished_at: null,
              attempts: 1,
            },
          ],
        };
        runs.unshift(created);
        return { body: created, status: 201 };
      }
      if (url === "/api/rules/autopilot/runs/run-1" && method === "GET") {
        return { body: runs.find((run) => run.run_id === "run-1") ?? runs[0] };
      }
      if (url === "/api/rules/autopilot/runs/run-1/resume" && method === "POST") {
        resumedRunId = url.split("/")[5] ?? "";
        return { body: { ...runs[0], status: "waiting_gate", current_step: "gate" } };
      }
      if (url === "/api/rules/autopilot/runs/run-2/cancel" && method === "POST") {
        cancelledRunId = url.split("/")[5] ?? "";
        return { body: { ...runs[1], status: "cancelled", current_step: "cancelled" } };
      }
      if (url.startsWith("/api/rules/ai/suggestions") && method === "GET") {
        return {
          body: {
            items: [
              {
                suggestion_id: "sug-auto-1",
                source_cluster_id: "clu-1",
                source_case_id: null,
                source_query: "降噪耳机",
                ruleset_id: "rs-1",
                provider: "rule-fallback",
                model: "deterministic-v1",
                rules: [],
                warnings: [],
                confidence_max: 0.4,
                status: "ready",
                created_by: "usr-1",
                created_at: "2026-12-15T08:00:00.000Z",
              },
            ],
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/autopilot?cluster_id=clu-1");
    await flushPromises();
    expect(wrapper.find('[data-test="autopilot-page"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="autopilot-run-run-1"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="autopilot-run-run-2"]').exists()).toBe(true);
    // Technical IDs are hidden from card headers and shown in the detail dialog
    expect(wrapper.find('[data-test="autopilot-run-run-1"]').text()).not.toContain("run-1");
    expect(wrapper.find('[data-test="autopilot-run-run-1"]').text()).not.toContain("sug-auto-1");

    await click(wrapper, "autopilot-start");
    await flushPromises();
    const clusterValue = (controlValue(wrapper, "autopilot-form-cluster"));
    expect(clusterValue).toBe("clu-1");
    await setField(wrapper, "autopilot-form-ruleset", "rs-1");
    await setField(wrapper, "autopilot-form-query", "降噪耳机");
    await setField(wrapper, "autopilot-form-request-gate", true);
    await click(wrapper, "autopilot-form-submit");
    await flushPromises();
    expect(startBody).toMatchObject({
      ruleset_id: "rs-1",
      source_cluster_id: "clu-1",
      query: "降噪耳机",
      request_gate: true,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/rules/autopilot/runs",
      expect.objectContaining({ method: "POST" }),
    );

    await click(wrapper, "autopilot-detail-run-1");
    await flushPromises();
    const detailText = globalText(wrapper);
    expect(detailText).toContain("sug-auto-1");
    expect(detailText).toContain("校验失败");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/rules/autopilot/runs/run-1",
      expect.objectContaining({ method: "GET" }),
    );

    await click(wrapper, "autopilot-resume-run-1");
    await flushPromises();
    expect(resumedRunId).toBe("run-1");

    await click(wrapper, "autopilot-cancel-run-2");
    await flushPromises();
    expect(cancelledRunId).toBe("run-2");
    wrapper.unmount();
  });
});
