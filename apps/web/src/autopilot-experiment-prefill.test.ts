import { flushPromises, DOMWrapper, type VueWrapper } from "@vue/test-utils";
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

function field(wrapper: VueWrapper, testId: string): DOMWrapper<Element> {
  const root = wrapper.find(`[data-test="${testId}"]`);
  expect(root.exists(), `missing field ${testId}`).toBe(true);
  const target = root.element;
  if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT") {
    return root;
  }
  const inner = root.find("input, textarea, select");
  return inner.exists() ? inner : root;
}

const LAYER = {
  id: "layer-1",
  tenant_id: "tenant-1",
  name: "默认实验层",
  description: "搜索主链路流量层",
  salt: "0123456789abcdef",
  allocation_version: 0,
  created_at: "2026-12-15T08:00:00.000Z",
  updated_at: "2026-12-15T08:00:00.000Z",
};

const QUERY_SET = {
  id: "qs_1",
  tenant_id: "tenant-1",
  project_id: "proj_demo_main",
  name: "同义词实验查询集",
  slug: "autopilot-cluster-clu-syn",
  kind: "manual",
  version: 1,
  method: "manual",
  spec: null,
  description: null,
  created_by: "u1",
  item_count: 2,
  created_at: "2026-12-15T08:00:00.000Z",
  updated_at: "2026-12-15T08:00:00.000Z",
};

const QUERY_SET_ITEMS = [
  {
    id: "qsi_1",
    query_set_id: "qs_1",
    query: "降噪耳机",
    query_hash: "h1",
    category: "耳机",
    daily_pv: 1200,
    tags: [],
    created_at: "2026-12-15T08:00:00.000Z",
  },
  {
    id: "qsi_2",
    query_set_id: "qs_1",
    query: "主动降噪耳机",
    query_hash: "h2",
    category: "耳机",
    daily_pv: 800,
    tags: [],
    created_at: "2026-12-15T08:00:00.000Z",
  },
];

const CLUSTER = {
  cluster_id: "clu-syn",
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
};

function experimentFixture() {
  return {
    id: "exp-created",
    tenant_id: "tenant-1",
    layer_id: "layer-1",
    name: "降噪耳机同义词实验",
    description: null,
    status: "draft",
    range_start: 0,
    range_end: 10000,
    unallocated: "control",
    assignment_unit: "user",
    targeting: {},
    trigger: { type: "always" },
    query_set: {},
    config_version: 1,
    guardrail_zero_result_max: null,
    decision: null,
    created_by: "u1",
    started_at: null,
    concluded_at: null,
    created_at: "2026-12-15T08:00:00.000Z",
    updated_at: "2026-12-15T08:00:00.000Z",
    variants: [],
  };
}

function installPrefillMock(options: { failLink?: boolean } = {}) {
  let createBody: Record<string, unknown> | null = null;
  const linkCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
  installFetchMock((url, init) => {
    const method = init.method ?? "GET";
    if (url.startsWith("/api/experiments/layers") && method === "GET") {
      return { body: { items: [LAYER] } };
    }
    if (url.startsWith("/api/platform/query-sets/qs_1") && method === "GET") {
      return { body: { item: QUERY_SET, items: QUERY_SET_ITEMS } };
    }
    if (url.startsWith("/api/platform/query-sets") && method === "GET") {
      return { body: { items: [QUERY_SET] } };
    }
    if (url.startsWith("/api/cases/clusters/clu-syn") && method === "GET") {
      return { body: CLUSTER };
    }
    if (url.startsWith("/api/rules/eligible-options") && method === "GET") {
      return {
        body: {
          pipelines: [
            {
              profile_id: "pl_1",
              slug: "main",
              name: "主搜管线",
              version: "pl-main-v2",
              status: "published_experiment",
              is_system_preset: false,
              tunables_by_stage: {},
            },
          ],
          rulesets: [
            {
              ruleset_id: "rs_1",
              ruleset_slug: "main",
              ruleset_name: "主搜核心规则集",
              ruleset_version: "rp-main-v1",
              status: "published_experiment",
            },
          ],
        },
      };
    }
    if (url === "/api/experiments/experiments" && method === "POST" && init.body) {
      createBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      return { body: experimentFixture(), status: 201 };
    }
    if (url.endsWith("/experiment-link") && method === "POST") {
      linkCalls.push({
        url,
        body: JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>,
      });
      if (options.failLink) {
        return { status: 500, body: { error: "internal_error" } };
      }
      return { body: { run_id: "run-gate-eligible", experiment_id: "exp-created" } };
    }
    return defaultMockHandler(url);
  });
  return { getCreateBody: () => createBody, linkCalls };
}

const PREFILL_PATH =
  "/experiments/new?ruleset_version=rp-main-v1&cluster_id=clu-syn&query_set_id=qs_1&pipeline_profile=main&pipeline_version=pl-main-v2&autopilot_run_id=run-gate-eligible";

async function fillRequiredFields(wrapper: VueWrapper) {
  await field(wrapper, "experiment-name").setValue("降噪耳机同义词实验");
  await field(wrapper, "experiment-layer").setValue("layer-1");
}

describe("Autopilot experiment prefill", () => {
  it("prefills treatment ruleset, pipeline, cluster context and query set, then links created experiment", async () => {
    const mock = installPrefillMock();
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, PREFILL_PATH);
    await flushPromises();

    const clusterContext = wrapper.find('[data-test="experiment-cluster-context"]');
    expect(clusterContext.exists()).toBe(true);
    expect(clusterContext.text()).toContain("降噪耳机同义词缺失");
    expect(clusterContext.text()).toContain("影响 PV 3200");
    expect(clusterContext.text()).toContain("Badcase 2");
    expect(clusterContext.text()).toContain("clu-syn");

    const querySet = wrapper.find('[data-test="experiment-query-set"]');
    expect(querySet.exists()).toBe(true);
    expect(querySet.text()).toContain("同义词实验查询集");
    expect(querySet.text()).toContain("2");
    expect(querySet.text()).toContain("降噪耳机");
    expect(querySet.text()).toContain("主动降噪耳机");
    const rawDebug = querySet.find('[data-test="experiment-query-set-raw"]');
    expect(rawDebug.element.tagName).toBe("DETAILS");
    expect(rawDebug.attributes("open")).toBeUndefined();
    expect(rawDebug.text()).toContain('"query_set_id": "qs_1"');
    expect((field(wrapper, "experiment-query-set-import").element as HTMLSelectElement).value).toBe(
      "qs_1",
    );

    expect((field(wrapper, "experiment-ruleset-version").element as HTMLInputElement).value).toBe(
      "rp-main-v1",
    );
    expect((field(wrapper, "experiment-variant-ruleset-0").element as HTMLInputElement).value).toBe(
      "",
    );
    expect((field(wrapper, "experiment-variant-ruleset-1").element as HTMLInputElement).value).toBe(
      "rp-main-v1",
    );
    expect(
      (field(wrapper, "experiment-variant-pipeline-profile-1").element as HTMLSelectElement).value,
    ).toBe("main::pl-main-v2");

    await fillRequiredFields(wrapper);
    await wrapper.find('[data-test="experiment-mode-manual"]').trigger("click");
    await wrapper.find('[data-test="experiment-wizard-step-3"]').trigger("click");
    await wrapper.find('[data-test="experiment-create-button"]').trigger("click");
    await flushPromises();

    const body = mock.getCreateBody();
    expect(body).not.toBeNull();
    expect(body).toMatchObject({
      layer_id: "layer-1",
      name: "降噪耳机同义词实验",
      ruleset_version: "rp-main-v1",
      query_set: {
        query_set_id: "qs_1",
        name: "同义词实验查询集",
        version: 1,
        queries: [
          { query: "降噪耳机", category: "耳机", daily_pv: 1200 },
          { query: "主动降噪耳机", category: "耳机", daily_pv: 800 },
        ],
      },
    });
    const variants = body?.variants as Array<Record<string, unknown>>;
    expect(variants[0]).toMatchObject({ ruleset_version: null });
    expect(variants[1]).toMatchObject({
      ruleset_version: "rp-main-v1",
      algorithm_params: {
        pipeline: { profile: "main", version: "pl-main-v2" },
      },
    });
    expect(mock.linkCalls).toHaveLength(1);
    expect(mock.linkCalls[0]?.url).toBe(
      "/api/rules/autopilot/runs/run-gate-eligible/experiment-link",
    );
    expect(mock.linkCalls[0]?.body).toEqual({
      experiment_id: "exp-created",
      project_id: "proj_demo_main",
    });
    expect(ctx.router.currentRoute.value.path).toBe("/experiments/list");
  });

  it("still creates and navigates when best-effort autopilot linking fails", async () => {
    const mock = installPrefillMock({ failLink: true });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, PREFILL_PATH);
    await flushPromises();

    await fillRequiredFields(wrapper);
    await wrapper.find('[data-test="experiment-mode-manual"]').trigger("click");
    await wrapper.find('[data-test="experiment-wizard-step-3"]').trigger("click");
    await wrapper.find('[data-test="experiment-create-button"]').trigger("click");
    await flushPromises();

    expect(mock.getCreateBody()).not.toBeNull();
    expect(mock.linkCalls).toHaveLength(1);
    expect(ctx.router.currentRoute.value.path).toBe("/experiments/list");
  });

  it("does not call cases cluster API when the cases module is disabled", async () => {
    const requestedUrls: string[] = [];
    installFetchMock((url, init) => {
      requestedUrls.push(url);
      const method = init.method ?? "GET";
      if (url.startsWith("/api/experiments/layers") && method === "GET") {
        return { body: { items: [LAYER] } };
      }
      if (url.startsWith("/api/platform/query-sets/qs_1")) {
        return { body: { item: QUERY_SET, items: QUERY_SET_ITEMS } };
      }
      if (url.startsWith("/api/platform/query-sets")) {
        return { body: { items: [QUERY_SET] } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp({ enabledModules: ["eval", "rules", "experiments"] });
    const wrapper = await mountAt(ctx, PREFILL_PATH);
    await flushPromises();

    expect(requestedUrls.some((url) => url.startsWith("/api/cases/clusters/clu-syn"))).toBe(false);
    expect(wrapper.find('[data-test="experiment-cluster-context"]').text()).toContain("clu-syn");
  });
});
