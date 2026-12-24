import { flushPromises, DOMWrapper, type VueWrapper } from "@vue/test-utils";
import { ElPagination } from "element-plus";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestApp, defaultMockHandler, installFetchMock, mountAt } from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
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

const clusterBase = {
  cluster_id: "clu-1",
  project_id: "proj-1",
  title: "降噪耳机排序问题",
  status: "attributed",
  signal_bucket: "low_relevance",
  root_cause_category: "ranking",
  root_cause_summary: "排序权重不足",
  confidence: 82,
  recommendation: "调整排序权重",
  affected_pv: 1200,
  case_count: 2,
  representative_queries: [
    { case_id: "cas-1", query: "降噪耳机", query_hash: "h1", affected_pv: 1200, symptom_tags: [] },
  ],
  linked_ruleset_version: null,
  linked_experiment_id: null,
  assignee_id: null,
  severity: "high",
  severity_source: "derived",
  attributions: [
    {
      id: "att_ai",
      cluster_id: "clu-1",
      case_id: null,
      category: "ranking",
      hypothesis: "排序权重不足",
      confidence: 82,
      evidence: { fallback: false },
      status: "proposed",
      proposed_by: "agent",
      created_at: "2026-12-20T00:00:00.000Z",
    },
  ],
  created_at: "2026-12-15T00:00:00.000Z",
  updated_at: "2026-12-20T00:00:00.000Z",
};

const caseRow = {
  id: "cas_1",
  project_id: "proj-1",
  query: "降噪耳机",
  query_hash: "h1",
  title: "降噪耳机 · 排序",
  description: null,
  source: "manual",
  status: "new",
  severity: "high",
  signal_type: "low_ctr",
  affected_pv: 120,
  occurrence_count: 1,
  recurrence_count: 0,
  symptom_tags: [],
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
  created_at: "2026-12-20T00:00:00.000Z",
  updated_at: "2026-12-20T00:00:00.000Z",
};

const secondCaseRow = {
  ...caseRow,
  id: "cas_2",
  query: "机械键盘",
  query_hash: "h2",
  signal_type: "zero_result",
  title: "机械键盘",
};

function resolveElement(wrapper: VueWrapper, testId: string): Element | null {
  const inWrapper = wrapper.find(`[data-test="${testId}"]`);
  if (inWrapper.exists()) return inWrapper.element;
  return document.body.querySelector(`[data-test="${testId}"]`);
}

function field(wrapper: VueWrapper, testId: string): DOMWrapper<Element> {
  const target = resolveElement(wrapper, testId);
  expect(target, `missing field ${testId}`).not.toBeNull();
  const wrapped = new DOMWrapper(target as Element);
  const tag = (target as Element).tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return wrapped;
  const inner = wrapped.find("input, textarea, select");
  return inner.exists() ? inner : wrapped;
}

async function click(wrapper: VueWrapper, testId: string) {
  const target = resolveElement(wrapper, testId);
  expect(target, `missing clickable ${testId}`).not.toBeNull();
  await new DOMWrapper(target as Element).trigger("click");
}

describe("cases governance P0 features", () => {
  it("filters cases server-side, shows server total and runs batch operations", async () => {
    const requests: string[] = [];
    const batchBodies: Record<string, Record<string, unknown>> = {};
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectFixture] } };
      if (url.startsWith("/api/platform/members")) return { body: { items: [] } };
      if (url.startsWith("/api/platform/projects/proj-1/members")) return { body: { items: [] } };
      if (url.startsWith("/api/cases/cases?") && method === "GET") {
        requests.push(url);
        return {
          body: { items: [caseRow, secondCaseRow], total: 42, limit: 10, offset: 0 },
        };
      }
      if (url.startsWith("/api/cases/clusters?") && method === "GET") {
        return { body: { items: [clusterBase] } };
      }
      if (url === "/api/cases/cases/batch/assign-cluster" && method === "POST" && init.body) {
        batchBodies.assign = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          body: {
            batch_id: "bat_assign",
            target_cluster_id: "clu-1",
            updated: 2,
            skipped: 0,
            case_ids: ["cas_1", "cas_2"],
            affected_cluster_ids: ["clu-1"],
          },
        };
      }
      if (url === "/api/cases/cases/batch/close" && method === "POST" && init.body) {
        batchBodies.close = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          body: { batch_id: "bat_close", mode: "ignore", updated: 2, skipped: 0, case_ids: ["cas_1", "cas_2"] },
        };
      }
      if (url === "/api/cases/cases/batch/eval" && method === "POST" && init.body) {
        batchBodies.eval = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          body: { batch_id: "bat_eval", round_id: "evr_batch", query_count: 2, updated: 2, case_ids: ["cas_1", "cas_2"] },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/cases/items");
    expect(wrapper.find('[data-test="cases-items-table"]').text()).toContain("降噪耳机");
    expect(requests[0]).toContain("limit=10&offset=0");
    expect(wrapper.findComponent(ElPagination).props("total")).toBe(42);

    await field(wrapper, "cases-item-search").setValue("耳机");
    await wrapper.find('[data-test="cases-item-search"]').trigger("keyup", { key: "Enter" });
    await flushPromises();
    expect(requests.some((url) => url.includes(`search=${encodeURIComponent("耳机")}`))).toBe(true);

    await field(wrapper, "cases-item-signal-filter").setValue("low_ctr");
    await field(wrapper, "cases-item-severity-filter").setValue("high");
    await flushPromises();
    const lastUrl = requests[requests.length - 1]!;
    expect(lastUrl).toContain("signal_type=low_ctr");
    expect(lastUrl).toContain("severity=high");
    // Server response is trusted; both returned rows render even though one has another signal type.
    expect(wrapper.find('[data-test="cases-items-table"]').text()).toContain("机械键盘");

    const checkboxes = wrapper.findAll('[data-test="cases-items-table"] .el-table__body-wrapper input[type="checkbox"]');
    expect(checkboxes.length).toBeGreaterThanOrEqual(2);
    await checkboxes[0]!.setValue(true);
    await checkboxes[1]!.setValue(true);
    await flushPromises();
    expect(wrapper.find('[data-test="cases-batch-toolbar"]').text()).toContain("已选择 2 条");

    await click(wrapper, "cases-batch-assign");
    await flushPromises();
    await field(wrapper, "cases-batch-assign-cluster").setValue("clu-1");
    await click(wrapper, "cases-batch-assign-confirm");
    await flushPromises();
    expect(batchBodies.assign).toMatchObject({
      project_id: "proj-1",
      cluster_id: "clu-1",
      case_ids: ["cas_1", "cas_2"],
    });

    await checkboxes[0]!.setValue(true);
    await checkboxes[1]!.setValue(true);
    await flushPromises();
    await click(wrapper, "cases-batch-close");
    await flushPromises();
    await field(wrapper, "cases-batch-close-mode").setValue("ignore");
    await field(wrapper, "cases-batch-close-reason").setValue("重复反馈");
    await click(wrapper, "cases-batch-close-confirm");
    await flushPromises();
    expect(batchBodies.close).toMatchObject({
      project_id: "proj-1",
      mode: "ignore",
      reason: "重复反馈",
      case_ids: ["cas_1", "cas_2"],
    });

    await checkboxes[0]!.setValue(true);
    await checkboxes[1]!.setValue(true);
    await flushPromises();
    await click(wrapper, "cases-batch-eval");
    await flushPromises();
    await field(wrapper, "cases-batch-eval-name").setValue("批量回归");
    await click(wrapper, "cases-batch-eval-confirm");
    await flushPromises();
    expect(batchBodies.eval).toMatchObject({
      project_id: "proj-1",
      name: "批量回归",
      case_ids: ["cas_1", "cas_2"],
    });
    expect(resolveElement(wrapper, "cases-batch-eval-result")?.textContent ?? "").toContain("2");
  });

  it("scans telemetry from the scan dialog with dry-run preview and explicit no-data state", async () => {
    const scanBodies: Array<Record<string, unknown>> = [];
    let mode: "normal" | "nodata" = "normal";
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectFixture] } };
      if (url.startsWith("/api/platform/members")) return { body: { items: [] } };
      if (url === "/api/cases/scan/telemetry" && method === "POST" && init.body) {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        scanBodies.push(body);
        const base = {
          project_id: "proj-1",
          generated_at: "2026-12-24T12:00:00.000Z",
          window: { from: "2026-12-18T00:00:00.000Z", to: "2026-12-25T00:00:00.000Z", days: 7, granularity: "day" },
          thresholds: { zero_result_rate: 0.3, low_ctr_ratio: 0.5, high_rewrite_rate: 0.2 },
          baseline_ctr: 0.05,
          scan_key: "scan_1",
          ingested: 0,
          deduplicated: 0,
          skipped_duplicates: 0,
          skipped_unknown: 0,
          cluster_ids: [],
          batch_id: "telemetry_scan_1",
          dry_run: body.dry_run === true,
        };
        if (mode === "nodata") {
          return {
            body: {
              ...base,
              scan: { scanned: 0, known: 0, unknown: 0, skipped_no_query: 0, eligible: 0, skipped_duplicates: 0, reason: "no_metrics_reader" },
              candidates: [],
            },
          };
        }
        return {
          body: {
            ...base,
            ingested: body.dry_run ? 0 : 1,
            cluster_ids: body.dry_run ? [] : ["clu-1"],
            scan: { scanned: 5, known: 4, unknown: 1, skipped_no_query: 0, eligible: 1, skipped_duplicates: 0 },
            candidates: [
              {
                query: "零结果词",
                query_hash: "h1",
                signal_type: "zero_result",
                severity: "high",
                affected_pv: 1000,
                pv: 1000,
                clicks: 10,
                conversions: 0,
                zero_result_count: 400,
                ctr: 0.01,
                zero_result_rate: 0.4,
                rewrite_count: 0,
                rewrite_rate: 0,
                sources: ["embedded"],
                updated_at: "2026-12-23T12:00:00.000Z",
                anomaly_flags: [{ code: "zero_result_rate", value: 0.4, threshold: 0.3 }],
                reasons: ["零结果率偏高"],
                title: "零结果词",
                description: "",
                duplicate: false,
              },
            ],
          },
        };
      }
      if (url.startsWith("/api/cases/overview")) {
        return {
          body: {
            project_id: "proj-1",
            generated_at: "2026-12-24T12:00:00.000Z",
            window: { from: "2026-12-18T00:00:00.000Z", to: "2026-12-25T00:00:00.000Z", days: 7, granularity: "day" },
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
      if (url.startsWith("/api/cases/cases?")) {
        return { body: { items: [], total: 0, limit: 10, offset: 0 } };
      }
      if (url.startsWith("/api/cases/clusters?")) {
        return { body: { items: [], total: 0, limit: 100, offset: 0, queue_counts: { all: 0, pending_attribution: 0, merge_suggestion: 0, handoff_sent: 0, to_verify: 0 } } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/cases/overview");
    await click(wrapper, "cases-scan-open");
    await flushPromises();
    expect(resolveElement(wrapper, "telemetry-scan-dialog")).not.toBeNull();
    await field(wrapper, "telemetry-scan-zero-rate").setValue("25");
    await click(wrapper, "telemetry-scan-dry-run");
    await flushPromises();
    expect(scanBodies[0]).toMatchObject({
      project_id: "proj-1",
      days: 7,
      dry_run: true,
      min_pv: 100,
      thresholds: { zero_result_rate: 0.25, low_ctr_ratio: 0.5, high_rewrite_rate: 0.2 },
    });
    expect(resolveElement(wrapper, "telemetry-scan-result")?.textContent ?? "").toContain("零结果词");
    expect(resolveElement(wrapper, "telemetry-scan-result")?.textContent ?? "").toContain("扫描 5");
    await click(wrapper, "telemetry-scan-confirm");
    await flushPromises();
    expect(scanBodies[1]).toMatchObject({ dry_run: false });
    expect(resolveElement(wrapper, "telemetry-scan-result")?.textContent ?? "").toContain("已导入 1 条");
    (document.body.querySelector('[data-test="telemetry-scan-dialog"] .el-dialog__headerbtn') as HTMLButtonElement | null)?.click();
    await flushPromises();

    mode = "nodata";
    await click(wrapper, "cases-scan-open");
    await flushPromises();
    await click(wrapper, "telemetry-scan-dry-run");
    await flushPromises();
    expect(resolveElement(wrapper, "telemetry-scan-no-data")?.textContent ?? "").toContain("未配置遥测指标读取器");
  });

  it("shows queue counts and reviews paired merge suggestion cards", async () => {
    const calls: Array<{ url: string; method: string; body: Record<string, unknown> | null }> = [];
    let pendingSuggestions = [
      {
        suggestion_id: "msg_1",
        status: "pending",
        similarity: 0.93,
        reason_code: "high_centroid_similarity",
        reason: null,
        target_cluster_id: "clu-1",
        created_at: "2026-12-20T00:00:00.000Z",
        a: { ...clusterBase, cluster_id: "clu-1", title: "降噪耳机排序问题" },
        b: { ...clusterBase, cluster_id: "clu-2", title: "降噪耳机同义词问题", affected_pv: 800 },
      },
    ];
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectFixture] } };
      if (url.startsWith("/api/platform/members")) return { body: { items: [] } };
      if (url.startsWith("/api/cases/clusters/merge-suggestions?") && method === "GET") {
        return { body: { items: pendingSuggestions, total: pendingSuggestions.length } };
      }
      if (url.startsWith("/api/cases/clusters/merge-suggestions/refresh") && method === "POST") {
        calls.push({ url, method, body });
        return { body: { generated: 0, items: pendingSuggestions, total: pendingSuggestions.length, project_id: "proj-1" } };
      }
      if (url === "/api/cases/clusters/merge-suggestions/msg_1/confirm" && method === "POST") {
        calls.push({ url, method, body });
        pendingSuggestions = pendingSuggestions.filter((card) => card.suggestion_id !== "msg_1");
        return {
          body: {
            suggestion_id: "msg_1",
            status: "accepted",
            merge: { target: clusterBase, moved_cases: 1, source_cluster_ids: ["clu-2"] },
          },
        };
      }
      if (url.startsWith("/api/cases/clusters?") && method === "GET") {
        calls.push({ url, method, body });
        return {
          body: {
            items: url.includes("queue=merge_suggestion") ? [] : [clusterBase],
            total: url.includes("queue=merge_suggestion") ? 0 : 1,
            limit: 10,
            offset: 0,
            queue_counts: { all: 3, pending_attribution: 1, merge_suggestion: 1, handoff_sent: 0, to_verify: 1 },
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/cases/clusters");
    expect(wrapper.find('[data-test="cluster-queue-count-all"]').text()).toBe("3");
    expect(wrapper.find('[data-test="cluster-queue-count-merge_suggestion"]').text()).toBe("1");
    expect(wrapper.find('[data-test="cluster-queue-count-pending_attribution"]').text()).toBe("1");

    await field(wrapper, "cluster-signal-filter").setValue("zero_result");
    await field(wrapper, "cluster-root-cause-filter").setValue("synonym");
    await field(wrapper, "cluster-severity-filter").setValue("high");
    await flushPromises();
    const listCall = calls.filter((call) => call.url.startsWith("/api/cases/clusters?")).at(-1)!;
    expect(listCall.url).toContain("signal=zero_result");
    expect(listCall.url).toContain("root_cause=synonym");
    expect(listCall.url).toContain("severity=high");

    await wrapper.find("#tab-merge_suggestion").trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="merge-suggestions-list"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="merge-suggestion-card-msg_1"]').text()).toContain("降噪耳机排序问题");
    expect(wrapper.find('[data-test="merge-suggestion-card-msg_1"]').text()).toContain("降噪耳机同义词问题");
    expect(wrapper.find('[data-test="merge-suggestion-card-msg_1"]').text()).toContain("93%");
    expect(wrapper.find('[data-test="merge-suggestion-card-msg_1"]').text()).toContain("语义高度相似");

    await click(wrapper, "merge-suggestion-confirm-msg_1");
    await flushPromises();
    expect(resolveElement(wrapper, "merge-suggestion-dialog")).not.toBeNull();
    await click(wrapper, "merge-suggestion-dialog-confirm");
    await flushPromises();
    const confirmCall = calls.find((call) => call.url.endsWith("/confirm"));
    expect(confirmCall).toMatchObject({ method: "POST", body: { project_id: "proj-1" } });
  });

  it("confirms and overrides attribution through centered dialogs", async () => {
    const requests: Array<{ url: string; method: string; body: Record<string, unknown> | null }> = [];
    const cluster: Record<string, unknown> = { ...clusterBase };
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectFixture] } };
      if (url.startsWith("/api/platform/members") || url.includes("/members")) {
        return {
          body: {
            items: [
              {
                id: "pm_1",
                project_id: "proj-1",
                user_id: "u_algo",
                email: "algo@example.com",
                name: "算法负责人",
                role: "editor",
                created_at: "2026-12-15T00:00:00.000Z",
                updated_at: "2026-12-15T00:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url === "/api/cases/clusters/clu-1" && method === "GET") return { body: cluster };
      if (url === "/api/cases/clusters/clu-1/routing") {
        return {
          body: {
            cluster_id: "clu-1",
            project_id: "proj-1",
            status: cluster.status,
            root_cause_category: cluster.root_cause_category,
            severity: cluster.severity,
            severity_source: cluster.severity_source,
            assignee_id: cluster.assignee_id,
            affected_pv: 1200,
            routing: { track: "model", ready: true },
            rules: { handoff_available: true, sandbox_path: "/rules/sandbox?cluster_id=clu-1", autopilot_path: "/overview/autopilot?cluster_id=clu-1" },
            model_brief: {
              track: "model",
              problem_pattern: "排序问题",
              root_cause_category: "ranking",
              root_cause_summary: "排序权重不足",
              recommendation: "调整权重",
              representative_queries: clusterBase.representative_queries,
              sample_pairs: [],
              feature_evidence: [],
              expected_pv: 1200,
              sample_count: 0,
              query_count: 1,
            },
            data_brief: null,
            mitigation: { available: true, handoff_available: true, sandbox_path: "/rules/sandbox?cluster_id=clu-1", autopilot_path: "/overview/autopilot?cluster_id=clu-1" },
            tickets: [],
          },
        };
      }
      if (url.startsWith("/api/cases/clusters/clu-1/events")) {
        return {
          body: {
            items: [
              {
                id: "ev_1",
                actor_type: "assistant",
                actor_id: null,
                kind: "attribution",
                from_status: "open",
                to_status: "attributed",
                payload: {
                  type: "human_attribution_override",
                  category: "data",
                },
                created_at: "2026-12-21T00:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url.startsWith("/api/cases/cases?")) {
        return { body: { items: [caseRow], total: 1, limit: 200, offset: 0 } };
      }
      if (url === "/api/cases/clusters/clu-1/attribution/confirm" && method === "POST") {
        requests.push({ url, method, body });
        if (body && body.root_cause_category) {
          cluster.root_cause_category = body.root_cause_category;
          cluster.severity = body.severity;
          cluster.severity_source = "human";
          cluster.root_cause_summary = body.root_cause_summary;
          cluster.recommendation = body.recommendation;
          cluster.assignee_id = body.assignee_id;
          cluster.attributions = [
            {
              id: "att_human",
              cluster_id: "clu-1",
              case_id: null,
              category: body.root_cause_category,
              hypothesis: body.root_cause_summary,
              confidence: null,
              evidence: {
                type: "human_attribution_override",
                changed_fields: ["root_cause_category", "severity", "assignee_id"],
              },
              status: "confirmed",
              proposed_by: "human",
              created_at: "2026-12-22T00:00:00.000Z",
            },
            ...(cluster.attributions as unknown[]),
          ];
        } else {
          cluster.attributions = [
            {
              id: "att_human",
              cluster_id: "clu-1",
              case_id: null,
              category: cluster.root_cause_category,
              hypothesis: cluster.root_cause_summary,
              confidence: 82,
              evidence: { type: "human_attribution_confirmed", changed_fields: [] },
              status: "confirmed",
              proposed_by: "human",
              created_at: "2026-12-22T00:00:00.000Z",
            },
            ...(cluster.attributions as unknown[]),
          ];
        }
        return { body: { ...cluster, changed_fields: ["root_cause_category"], override: true } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/cases/clusters/clu-1");
    await flushPromises();
    expect(wrapper.find('[data-test="cluster-attribution-card"]').text()).toContain("AI 原始归因");
    expect(wrapper.find('[data-test="cluster-events"]').text()).toContain("人工修正归因：数据");

    await click(wrapper, "cluster-confirm-attribution");
    await flushPromises();
    expect(resolveElement(wrapper, "cluster-confirm-attribution-dialog")).not.toBeNull();
    await field(wrapper, "attribution-confirm-note").setValue("确认无误");
    await click(wrapper, "attribution-confirm-submit");
    await flushPromises();
    expect(requests.at(-1)?.body).toEqual({ note: "确认无误" });

    await click(wrapper, "cluster-edit-attribution");
    await flushPromises();
    expect(resolveElement(wrapper, "cluster-attribution-dialog")).not.toBeNull();
    await field(wrapper, "attribution-form-category").setValue("data");
    await field(wrapper, "attribution-form-severity").setValue("critical");
    await field(wrapper, "attribution-form-summary").setValue("人工确认是商品数据缺失");
    await field(wrapper, "attribution-form-recommendation").setValue("补齐商品属性");
    await field(wrapper, "attribution-form-owner").setValue("u_algo");
    await field(wrapper, "attribution-form-note").setValue("人工修正");
    await click(wrapper, "attribution-edit-submit");
    await flushPromises();
    expect(requests.at(-1)?.body).toMatchObject({
      root_cause_category: "data",
      severity: "critical",
      root_cause_summary: "人工确认是商品数据缺失",
      recommendation: "补齐商品属性",
      assignee_id: "u_algo",
      note: "人工修正",
    });
  });

  it("renders model routing brief, creates/updates tickets, exports samples and saves QuerySet", async () => {
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const calls: Array<{ url: string; method: string; body: Record<string, unknown> | null }> = [];
    let tickets: Array<Record<string, unknown>> = [];
    const routingBase = {
      cluster_id: "clu-1",
      project_id: "proj-1",
      status: "attributed",
      root_cause_category: "ranking",
      severity: "high",
      severity_source: "derived",
      assignee_id: "algo_owner",
      affected_pv: 1200,
      routing: { track: "model", ready: true },
      rules: { handoff_available: true, sandbox_path: "/rules/sandbox?cluster_id=clu-1", autopilot_path: "/overview/autopilot?cluster_id=clu-1" },
      model_brief: {
        track: "model",
        problem_pattern: "ranking：降噪耳机",
        root_cause_category: "ranking",
        root_cause_summary: "排序权重不足",
        recommendation: "调整排序权重",
        representative_queries: clusterBase.representative_queries,
        sample_pairs: [
          {
            case_id: "cas-1",
            query: "降噪耳机",
            query_hash: "h1",
            positive: [{ item_id: "sku_pos", title: "主动降噪耳机", rank: 1, score: 0.92, category: "数码", price: 299, grade: 3 }],
            negative: [{ item_id: "sku_neg", title: "耳机收纳盒", rank: 2, score: 0.31, category: "配件", price: 19, grade: 1 }],
            label_source: "grade",
          },
        ],
        feature_evidence: [
          { case_id: "cas-1", query: "降噪耳机", item_id: "sku_pos", title: "主动降噪耳机", rank: 1, score: 0.92, category: "数码", price: 299, sample_kind: "positive" },
        ],
        expected_pv: 1200,
        sample_count: 2,
        query_count: 1,
      },
      data_brief: null,
      mitigation: { available: true, handoff_available: true, sandbox_path: "/rules/sandbox?cluster_id=clu-1", autopilot_path: "/overview/autopilot?cluster_id=clu-1" },
      tickets: [] as Array<Record<string, unknown>>,
    };
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectFixture] } };
      if (url.startsWith("/api/platform/members") || url.includes("/members")) {
        return {
          body: {
            items: [
              {
                id: "pm_1",
                project_id: "proj-1",
                user_id: "u_algo",
                email: "algo@example.com",
                name: "算法负责人",
                role: "editor",
                created_at: "2026-12-15T00:00:00.000Z",
                updated_at: "2026-12-15T00:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url === "/api/cases/clusters/clu-1" && method === "GET") {
        return { body: { ...clusterBase, status: "attributed" } };
      }
      if (url === "/api/cases/clusters/clu-1/routing" && method === "GET") {
        return { body: { ...routingBase, tickets } };
      }
      if (url.startsWith("/api/cases/clusters/clu-1/events")) return { body: { items: [] } };
      if (url.startsWith("/api/cases/cases?")) {
        return { body: { items: [caseRow], total: 1, limit: 200, offset: 0 } };
      }
      if (url.startsWith("/api/cases/clusters/clu-1/exports/samples") && method === "GET") {
        calls.push({ url, method, body });
        return {
          body: {
            filename: "cluster-clu-1-samples.jsonl",
            format: "jsonl",
            content: JSON.stringify({ query: "降噪耳机", label: "positive" }),
            row_count: 1,
          },
        };
      }
      if (url === "/api/cases/clusters/clu-1/query-set" && method === "POST") {
        calls.push({ url, method, body });
        return { body: { query_set_id: "qset_1", name: "降噪耳机 QuerySet", item_count: 1 } };
      }
      if (url === "/api/cases/clusters/clu-1/tickets" && method === "POST") {
        calls.push({ url, method, body });
        const ticket = {
          id: "tkt_1",
          tenant_id: "tenant-1",
          project_id: "proj-1",
          cluster_id: "clu-1",
          kind: "model_optimization",
          title: String(body?.title ?? "算法优化任务单"),
          status: "open",
          assignee_id: body?.assignee_id ?? null,
          external_ref: null,
          brief: routingBase.model_brief,
          query_set_id: "qset_1",
          outbound_event_id: "evt_1",
          webhook_scheduled: 1,
          created_by: "u1",
          created_by_type: "user",
          created_at: "2026-12-22T00:00:00.000Z",
          updated_at: "2026-12-22T00:00:00.000Z",
        };
        tickets = [ticket];
        return {
          body: {
            ticket,
            routing: { ...routingBase, tickets },
            query_set: { query_set_id: "qset_1", name: "排序模型样本集", item_count: 1 },
            webhook: { event_id: "evt_1", scheduled: 1 },
          },
        };
      }
      if (url === "/api/cases/tickets/tkt_1" && method === "PATCH") {
        calls.push({ url, method, body });
        const updated = {
          ...tickets[0]!,
          status: body?.status ?? "open",
          external_ref: body?.external_ref ?? null,
          assignee_id: body?.assignee_id ?? null,
        };
        tickets = [updated];
        return { body: { ticket: updated } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/cases/clusters/clu-1");
    await flushPromises();
    const briefText = wrapper.find('[data-test="cluster-model-brief"]').text();
    expect(briefText).toContain("算法优化任务单 Brief");
    expect(briefText).toContain("主动降噪耳机");
    expect(briefText).toContain("耳机收纳盒");
    expect(briefText).toContain("1,200");

    await click(wrapper, "cluster-export-samples-jsonl");
    await flushPromises();
    expect(calls.some((call) => call.url.includes("/exports/samples?format=jsonl"))).toBe(true);
    await click(wrapper, "cluster-save-queryset");
    await flushPromises();
    expect(calls.some((call) => call.url.endsWith("/query-set"))).toBe(true);

    await click(wrapper, "cluster-create-ticket");
    await flushPromises();
    expect(resolveElement(wrapper, "cluster-ticket-dialog")).not.toBeNull();
    await field(wrapper, "ticket-form-title").setValue("排序模型优化任务单");
    await field(wrapper, "ticket-form-assignee").setValue("u_algo");
    await click(wrapper, "ticket-form-submit");
    await flushPromises();
    const createCall = calls.find((call) => call.url.endsWith("/tickets") && call.method === "POST")!;
    expect(createCall.body).toMatchObject({
      project_id: "proj-1",
      kind: "model_optimization",
      title: "排序模型优化任务单",
      assignee_id: "u_algo",
      persist_query_set: true,
    });
    expect(wrapper.find('[data-test="cluster-tickets"]').text()).toContain("排序模型优化任务单");

    await click(wrapper, "ticket-edit-tkt_1");
    await flushPromises();
    await field(wrapper, "ticket-update-status").setValue("in_progress");
    await field(wrapper, "ticket-update-ref").setValue("JIRA-42");
    await click(wrapper, "ticket-update-submit");
    await flushPromises();
    const patchCall = calls.find((call) => call.url === "/api/cases/tickets/tkt_1")!;
    expect(patchCall.body).toMatchObject({
      status: "in_progress",
      external_ref: "JIRA-42",
    });
  });

  it("renders data/engineering brief and exports markdown and retests snapshot", async () => {
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const calls: Array<{ url: string; method: string; body: Record<string, unknown> | null }> = [];
    const cluster = { ...clusterBase, root_cause_category: "data", root_cause_summary: "商品属性缺失" };
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectFixture] } };
      if (url.startsWith("/api/platform/members") || url.includes("/members")) return { body: { items: [] } };
      if (url === "/api/cases/clusters/clu-1" && method === "GET") return { body: cluster };
      if (url === "/api/cases/clusters/clu-1/routing") {
        return {
          body: {
            cluster_id: "clu-1",
            project_id: "proj-1",
            status: "attributed",
            root_cause_category: "data",
            severity: "high",
            severity_source: "human",
            assignee_id: null,
            affected_pv: 1200,
            routing: { track: "data_engineering", ready: true },
            rules: { handoff_available: true, sandbox_path: "/rules/sandbox?cluster_id=clu-1", autopilot_path: "/overview/autopilot?cluster_id=clu-1" },
            model_brief: null,
            data_brief: {
              track: "data_engineering",
              problem_pattern: "data：降噪耳机",
              root_cause_category: "data",
              root_cause_summary: "商品属性缺失",
              recommendation: "补齐属性",
              abnormal_items: [
                { case_id: "cas-1", query: "降噪耳机", item_id: "sku_bad", title: "缺失类目商品", rank: 2, score: 0.2, category: null },
              ],
              serp_snapshots: [
                { case_id: "cas-1", query: "降噪耳机", captured_at: "2026-12-20T00:00:00.000Z", snapshot_items: [{ item_id: "sku_bad" }] },
              ],
              repro_queries: [
                { case_id: "cas-1", query: "降噪耳机", query_hash: "h1", affected_pv: 1200, symptom_tags: [] },
              ],
              expected_pv: 1200,
              query_count: 1,
            },
            mitigation: { available: true, handoff_available: true, sandbox_path: "/rules/sandbox?cluster_id=clu-1", autopilot_path: "/overview/autopilot?cluster_id=clu-1" },
            tickets: [],
          },
        };
      }
      if (url.startsWith("/api/cases/clusters/clu-1/exports/brief") && method === "GET") {
        calls.push({ url, method, body });
        return { body: { filename: "cluster-clu-1-brief.md", format: "markdown", content: "# 数据排查单" } };
      }
      if (url === "/api/cases/clusters/clu-1/verification/serp" && method === "POST") {
        calls.push({ url, method, body });
        return {
          body: {
            query: "降噪耳机",
            query_hash: "h1",
            env: "primary",
            sampled_at: "2026-12-24T12:00:00.000Z",
            result_count: 0,
            snapshot_items: [],
          },
        };
      }
      if (url.startsWith("/api/cases/clusters/clu-1/events")) return { body: { items: [] } };
      if (url.startsWith("/api/cases/cases?")) return { body: { items: [caseRow], total: 1, limit: 200, offset: 0 } };
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/cases/clusters/clu-1");
    await flushPromises();
    const dataText = wrapper.find('[data-test="cluster-data-brief"]').text();
    expect(dataText).toContain("数据/工程排查单 Brief");
    expect(dataText).toContain("缺失类目商品");
    expect(dataText).toContain("降噪耳机");
    expect(dataText).toContain("1,200");
    await click(wrapper, "cluster-export-brief-markdown");
    await flushPromises();
    expect(calls.some((call) => call.url.includes("/exports/brief?format=markdown"))).toBe(true);
    await click(wrapper, "cluster-retest-serp");
    await flushPromises();
    expect(calls.some((call) => call.url.endsWith("/verification/serp"))).toBe(true);
  });

  it("shows verification trend, SERP sample and confirms closure with explicit unknown metrics", async () => {
    const calls: Array<{ url: string; method: string; body: Record<string, unknown> | null }> = [];
    const cluster: Record<string, unknown> = {
      ...clusterBase,
      status: "fixing",
      linked_ruleset_version: "rp-main-v1",
      linked_experiment_id: "exp_1",
    };
    const verification = {
      cluster_id: "clu-1",
      project_id: "proj-1",
      status: "fixing",
      root_cause_category: "ranking",
      severity: "high",
      assignee_id: null,
      stored_affected_pv: 1200,
      linked: {
        ruleset_version: "rp-main-v1",
        experiment_id: "exp_1",
        links: { ruleset_name: "主搜核心规则集", ruleset_status: "active", experiment_name: "排序实验" },
      },
      window: { from: "2026-12-18T00:00:00.000Z", to: "2026-12-25T00:00:00.000Z", days: 7, granularity: "day" },
      metrics: {
        known: true,
        coverage: 1,
        pv: 300,
        clicks: 15,
        conversions: 1,
        ctr: 0.05,
        cvr: 0.0033,
        zero_result_rate: 0.1,
        sources: ["embedded"],
        updated_at: "2026-12-23T12:00:00.000Z",
      },
      trend: [
        { date: "2026-12-22", known: true, pv: 300, clicks: 15, conversions: 1, zero_result_count: 30, ctr: 0.05, cvr: 0.0033, zero_result_rate: 0.1, sources: ["embedded"], updated_at: "2026-12-23T12:00:00.000Z" },
        { date: "2026-12-23", known: false, pv: null, clicks: null, conversions: null, zero_result_count: null, ctr: null, cvr: null, zero_result_rate: null, sources: [], updated_at: null },
      ],
      latest_serp_sample: null as Record<string, unknown> | null,
    };
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectFixture] } };
      if (url.startsWith("/api/platform/members") || url.includes("/members")) return { body: { items: [] } };
      if (url === "/api/cases/clusters/clu-1" && method === "GET") return { body: cluster };
      if (url === "/api/cases/clusters/clu-1/routing") {
        return {
          body: {
            cluster_id: "clu-1",
            project_id: "proj-1",
            status: cluster.status,
            root_cause_category: "ranking",
            severity: "high",
            severity_source: "derived",
            assignee_id: null,
            affected_pv: 1200,
            routing: { track: "model", ready: true },
            rules: { handoff_available: true, sandbox_path: "/rules/sandbox?cluster_id=clu-1", autopilot_path: "/overview/autopilot?cluster_id=clu-1" },
            model_brief: null,
            data_brief: null,
            mitigation: { available: true, handoff_available: true, sandbox_path: "/rules/sandbox?cluster_id=clu-1", autopilot_path: "/overview/autopilot?cluster_id=clu-1" },
            tickets: [],
          },
        };
      }
      if (url.startsWith("/api/cases/clusters/clu-1/verification?") && method === "GET") {
        calls.push({ url, method, body });
        return { body: { ...verification, status: cluster.status, latest_serp_sample: verification.latest_serp_sample } };
      }
      if (url === "/api/cases/clusters/clu-1/verification/serp" && method === "POST") {
        calls.push({ url, method, body });
        const sample = {
          type: "verification_serp_sample",
          query: "降噪耳机",
          query_hash: "h1",
          env: "primary",
          sampled_at: "2026-12-24T12:00:00.000Z",
          result_count: 1,
          connector: { name: "Demo", type: "demo" },
          ruleset_version: "rp-main-v1",
          snapshot_items: [{ rank: 1, item_id: "sku_1", title: "主动降噪耳机", score: 0.9, category: "数码", price: 299 }],
        };
        verification.latest_serp_sample = sample;
        return { body: sample };
      }
      if (url === "/api/cases/clusters/clu-1/confirm-closure" && method === "POST") {
        calls.push({ url, method, body });
        cluster.status = "closed";
        return { body: { cluster, verification: { ...verification, status: "closed" }, already_closed: false } };
      }
      if (url.startsWith("/api/cases/clusters/clu-1/events")) return { body: { items: [] } };
      if (url.startsWith("/api/cases/cases?")) return { body: { items: [caseRow], total: 1, limit: 200, offset: 0 } };
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/cases/clusters/clu-1");
    await flushPromises();
    const panel = wrapper.find('[data-test="cluster-verification-panel"]');
    expect(panel.exists()).toBe(true);
    expect(panel.text()).toContain("主搜核心规则集");
    expect(wrapper.find('[data-test="verification-experiment-link"]').attributes("href")).toBe("/experiments/exp_1");
    expect(wrapper.find('[data-test="verification-trend"]').text()).toContain("300");
    expect(wrapper.find('[data-test="verification-trend"]').text()).toContain("无数据");
    const verificationFilter = wrapper.find('[data-test="cluster-verification-window"]');
    expect(verificationFilter.exists()).toBe(true);
    expect(verificationFilter.find('[data-test="time-range-option-7"]').exists()).toBe(true);
    expect(verificationFilter.find('[data-test="time-range-option-14"]').exists()).toBe(true);
    expect(verificationFilter.find('[data-test="time-range-option-30"]').exists()).toBe(true);
    expect(verificationFilter.find('[data-test="time-range-option-90"]').exists()).toBe(true);
    expect(verificationFilter.find('[data-test="time-range-option-180"]').exists()).toBe(false);
    expect(
      wrapper.find('[data-test="verification-window-badge"]').text(),
    ).toContain("近 7 天");
    expect(
      wrapper.find('[data-test="verification-live-pv"] [data-test="metric-window"]').text(),
    ).toContain("近 7 天");
    expect(calls.some((call) => call.url.includes("/verification?days=7"))).toBe(true);
    expect(calls.some((call) => call.url.endsWith("/verification/serp"))).toBe(true);
    expect(wrapper.find('[data-test="cluster-serp-table"]').text()).toContain("主动降噪耳机");

    await verificationFilter.find('[data-test="time-range-option-14"]').trigger("click");
    await flushPromises();
    expect(calls.some((call) => call.url.includes("/verification?days=14"))).toBe(true);
    expect(
      wrapper.find('[data-test="verification-window-badge"]').text(),
    ).toContain("近 14 天");
    expect(
      wrapper.find('[data-test="verification-live-pv"] [data-test="metric-window"]').text(),
    ).toContain("近 14 天");

    await click(wrapper, "cluster-serp-refresh");
    await flushPromises();
    expect(calls.filter((call) => call.url.endsWith("/verification/serp")).length).toBeGreaterThanOrEqual(2);

    await click(wrapper, "cluster-confirm-closure");
    await flushPromises();
    expect(resolveElement(wrapper, "cluster-confirm-closure-dialog")).not.toBeNull();
    await field(wrapper, "cluster-closure-note").setValue("指标恢复，确认闭环");
    await click(wrapper, "cluster-confirm-closure-confirm");
    await flushPromises();
    const closureCall = calls.find((call) => call.url.endsWith("/confirm-closure"))!;
    expect(closureCall.body).toEqual({ note: "指标恢复，确认闭环" });
    expect(wrapper.find('[data-test="cluster-verification-panel"]').text()).toContain("已闭环");
    expect(wrapper.find('[data-test="cluster-confirm-closure"]').exists()).toBe(false);
  });

  it("renders explicit no-metrics verification state without fake zeros", async () => {
    const cluster = { ...clusterBase, status: "fixing", linked_ruleset_version: null, linked_experiment_id: null };
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: [projectFixture] } };
      if (url.startsWith("/api/platform/members") || url.includes("/members")) return { body: { items: [] } };
      if (url === "/api/cases/clusters/clu-1" && method === "GET") return { body: cluster };
      if (url === "/api/cases/clusters/clu-1/routing") {
        return {
          body: {
            cluster_id: "clu-1",
            project_id: "proj-1",
            status: "fixing",
            root_cause_category: "ranking",
            severity: "high",
            severity_source: "derived",
            assignee_id: null,
            affected_pv: 1200,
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
        return {
          body: {
            cluster_id: "clu-1",
            project_id: "proj-1",
            status: "fixing",
            root_cause_category: "ranking",
            severity: "high",
            assignee_id: null,
            stored_affected_pv: 1200,
            linked: { ruleset_version: null, experiment_id: null },
            window: { from: "2026-12-18T00:00:00.000Z", to: "2026-12-25T00:00:00.000Z", days: 7, granularity: "day" },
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
              reason: "no_metrics_reader",
            },
            trend: [
              { date: "2026-12-23", known: false, pv: null, clicks: null, conversions: null, zero_result_count: null, ctr: null, cvr: null, zero_result_rate: null, sources: [], updated_at: null },
            ],
            latest_serp_sample: null,
          },
        };
      }
      if (url.startsWith("/api/cases/clusters/clu-1/events")) return { body: { items: [] } };
      if (url.startsWith("/api/cases/cases?")) return { body: { items: [], total: 0, limit: 200, offset: 0 } };
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/cases/clusters/clu-1");
    await flushPromises();
    expect(wrapper.find('[data-test="verification-no-metrics"]').text()).toContain("不填充零值");
    expect(wrapper.find('[data-test="verification-live-pv"]').text()).toContain("—");
    expect(wrapper.find('[data-test="verification-zero-rate"]').text()).toContain("—");
  });
});
