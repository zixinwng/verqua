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

const CLUSTER = {
  cluster_id: "clu-rank",
  title: "机械键盘排序靠后",
  status: "attributed",
  signal_bucket: "low_relevance",
  root_cause_category: "ranking",
  root_cause_summary: "排序模型偏好旧商品",
  confidence: 74,
  recommendation: "模型优化",
  affected_pv: 1500,
  case_count: 2,
  representative_queries: [],
  linked_ruleset_version: null,
  linked_experiment_id: null,
  assignee_id: null,
  created_at: "2026-12-15T08:00:00.000Z",
  updated_at: "2026-12-15T08:00:00.000Z",
};

const EVENTS = [
  {
    id: "ev-model",
    cluster_id: "clu-rank",
    kind: "brief",
    actor_type: "system",
    actor_id: null,
    from_status: null,
    to_status: null,
    payload: {
      type: "autopilot.triage_brief",
      brief_id: "bri_1",
      run_id: "run-model",
      track: "model",
      title: "机械键盘排序靠后",
      summary: "Model optimization brief for ranking issue",
      root_cause_category: "ranking",
      affected_pv: 1500,
      recommended_actions: ["Retrain ranking model"],
      source: "heuristic",
      detail: { brief_id: "bri_1", track: "model" },
    },
    created_at: "2026-12-24T12:00:00.000Z",
  },
  {
    id: "ev-eng",
    cluster_id: "clu-rank",
    kind: "brief",
    actor_type: "system",
    actor_id: null,
    from_status: null,
    to_status: null,
    payload: {
      type: "autopilot.triage_brief",
      brief_id: "bri_2",
      run_id: "run-eng",
      track: "engineering",
      title: "属性索引不一致",
      summary: "Engineering investigation brief",
      root_cause_category: "data",
      affected_pv: 900,
      recommended_actions: ["Check index pipeline"],
      source: "llm",
      detail: { brief_id: "bri_2", track: "engineering" },
    },
    created_at: "2026-12-24T12:05:00.000Z",
  },
];

describe("Cases cluster timeline brief events", () => {
  it("renders readable Autopilot brief summaries with collapsed raw JSON", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/cases/clusters/clu-rank/events" && method === "GET") {
        return { body: { items: EVENTS } };
      }
      if (url === "/api/cases/clusters/clu-rank" && method === "GET") {
        return { body: CLUSTER };
      }
      if (url.startsWith("/api/cases/cases") && method === "GET") {
        return { body: { items: [] } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/cases/clusters/clu-rank");
    await flushPromises();

    const modelEvent = wrapper.find('[data-test="cluster-event-ev-model"]');
    expect(modelEvent.exists()).toBe(true);
    expect(modelEvent.text()).toContain("优化建议单");
    expect(modelEvent.text()).toContain(
      "已同步 Autopilot 优化建议单（模型优化轨 · 根因 排序）",
    );
    const briefCard = modelEvent.find('[data-test="cluster-event-brief-card-ev-model"]');
    expect(briefCard.exists()).toBe(true);
    expect(briefCard.text()).toContain("Model optimization brief for ranking issue");
    expect(briefCard.text()).toContain("Retrain ranking model");
    expect(briefCard.text()).toContain("规则兜底");
    const raw = modelEvent.find("details.cluster-event-raw");
    expect(raw.exists()).toBe(true);
    expect(raw.attributes("open")).toBeUndefined();
    expect(raw.find("summary").text()).toContain("原始事件 JSON");
    expect(raw.text()).toContain('"brief_id": "bri_1"');
    expect(raw.text()).toContain('"recommended_actions"');

    const engineeringEvent = wrapper.find('[data-test="cluster-event-ev-eng"]');
    expect(engineeringEvent.text()).toContain(
      "已同步 Autopilot 优化建议单（数据与工程轨 · 根因 数据）",
    );

    // Routing tab also surfaces synced Autopilot brief
    const routingBrief = wrapper.find('[data-test="cluster-routing-autopilot-brief"]');
    expect(routingBrief.exists()).toBe(true);
    expect(routingBrief.text()).toContain("Autopilot 同步的优化单");
    expect(routingBrief.text()).toContain("Model optimization brief for ranking issue");
  });
});
