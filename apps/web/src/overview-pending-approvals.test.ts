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

function overviewResponse(options: { includeChangeRequests: boolean }) {
  const changeRequests = options.includeChangeRequests ? 2 : 0;
  const count = 3 + changeRequests;
  return {
    project_id: "proj_demo_main",
    scope: "project",
    generated_at: "2026-12-24T12:00:00.000Z",
    window: {
      from: "2026-12-18T00:00:00.000Z",
      to: "2026-12-25T00:00:00.000Z",
      days: 7,
      granularity: "day",
    },
    modules: { eval: true, cases: true, rules: true, experiments: true },
    health: {
      telemetry: {
        window: {
          from: "2026-12-18T00:00:00.000Z",
          to: "2026-12-25T00:00:00.000Z",
          days: 7,
          granularity: "day",
        },
        previous_window: {
          from: "2026-12-11T00:00:00.000Z",
          to: "2026-12-18T00:00:00.000Z",
          days: 7,
          granularity: "day",
        },
        known: false,
        metrics_known: false,
        latency_known: false,
        current: {
          known: false,
          pv: null,
          clicks: null,
          conversions: null,
          zero_results: null,
          ctr: null,
          cvr: null,
          zero_result_rate: null,
          p95_latency_ms: null,
          latency_known: false,
          latency_samples: 0,
          sources: [],
          updated_at: null,
        },
        previous: null,
        deltas: {
          pv: { absolute: null, percent: null },
          ctr: { absolute: null, percent: null },
          cvr: { absolute: null, percent: null },
          zero_result_rate: { absolute: null, percent: null },
          p95_latency_ms: { absolute: null, percent: null },
        },
        sources: [],
        updated_at: null,
      },
      offline_eval: {
        enabled: true,
        known: false,
        latest_ndcg: null,
        baseline_ndcg: null,
        ndcg_delta: null,
        gate_run_id: null,
        gate_status: null,
        verdict: null,
        created_at: null,
        tone: "neutral",
      },
    },
    funnel: { stages: [] },
    active_experiments: [],
    inbox: {
      items: [
        {
          key: "pending_approvals",
          count,
          route: "/rules/releases?status=pending_approval",
          tone: "warning",
          breakdown: {
            ruleset_releases: 2,
            pipeline_releases: 1,
            change_requests: changeRequests,
          },
          links: [
            { key: "releases", to: "/rules/releases?status=pending_approval", count: 3 },
            ...(options.includeChangeRequests
              ? [{ key: "change_requests", to: "/admin/approvals", count: changeRequests }]
              : []),
          ],
        },
      ],
      total: count,
    },
    degraded_sections: [],
    llm_available: false,
  };
}

function installOverviewMock(options: { includeChangeRequests: boolean }) {
  const requestedUrls: string[] = [];
  const fetchMock = installFetchMock((url) => {
    requestedUrls.push(url);
    if (url.startsWith("/api/overview")) {
      return { body: overviewResponse(options) };
    }
    return defaultMockHandler(url);
  });
  return { fetchMock, requestedUrls };
}

describe("overview pending approvals aggregate", () => {
  it("combines pending rule releases and admin change requests with clear links", async () => {
    const { requestedUrls } = installOverviewMock({ includeChangeRequests: true });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");
    await flushPromises();

    const row = wrapper.find('[data-test="inbox-pending-approvals"]');
    expect(row.exists()).toBe(true);
    expect(row.text()).toContain("待审批发布与变更");
    expect(row.text()).toContain("5");
    expect(row.find('[data-test="inbox-approvals-total"]').text()).toContain("5");
    expect(row.find('[data-test="inbox-approvals-releases-link"]').attributes("href")).toBe(
      "/rules/releases?status=pending_approval",
    );
    expect(
      row.find('[data-test="inbox-approvals-change-requests-link"]').attributes("href"),
    ).toBe("/admin/approvals");
    expect(row.text()).toContain("规则发布 3");
    expect(row.text()).toContain("变更审批 2");
    expect(wrapper.find(".overview__pending").text()).toContain("5");

    expect(requestedUrls.some((url) => url.startsWith("/api/overview"))).toBe(true);
    expect(
      requestedUrls.some(
        (url) =>
          url.startsWith("/api/platform/change-requests") ||
          url.startsWith("/api/rules/releases") ||
          url.startsWith("/api/rules/pipeline/releases"),
      ),
    ).toBe(false);
  });

  it("hides admin change requests and skips the change request API for non-admin roles", async () => {
    const { fetchMock, requestedUrls } = installOverviewMock({
      includeChangeRequests: false,
    });
    const ctx = createTestApp({ role: "editor" });
    const wrapper = await mountAt(ctx, "/overview");
    await flushPromises();

    const row = wrapper.find('[data-test="inbox-pending-approvals"]');
    expect(row.exists()).toBe(true);
    expect(row.text()).toContain("待审批发布与变更");
    expect(row.find('[data-test="inbox-approvals-total"]').text()).toContain("3");
    expect(row.text()).toContain("规则发布 3");
    expect(row.text()).not.toContain("变更审批");
    expect(row.find('[data-test="inbox-approvals-change-requests-link"]').exists()).toBe(false);
    expect(row.find('[data-test="inbox-approvals-releases-link"]').attributes("href")).toBe(
      "/rules/releases?status=pending_approval",
    );
    expect(wrapper.find(".overview__pending").text()).toContain("3");
    expect(requestedUrls.some((url) => url.startsWith("/api/overview"))).toBe(true);

    const calledChangeRequests = fetchMock.mock.calls.some(([url]) =>
      String(url).startsWith("/api/platform/change-requests"),
    );
    expect(calledChangeRequests).toBe(false);
  });
});
