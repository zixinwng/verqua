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
  if (root.exists()) {
    const tag = root.element.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return root;
    const inner = root.find("input, textarea, select");
    return inner.exists() ? inner : root;
  }
  const teleported = document.body.querySelector(`[data-test="${testId}"]`);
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

function projectsFixture(mode?: string) {
  return [
    {
      id: "proj_demo_main",
      tenant_id: "tenant-1",
      slug: "main-search",
      name: "主搜",
      description: null,
      primary_connector_id: null,
      staging_connector_id: null,
      field_mapping: {},
      ...(mode ? { approval_policy: { mode } } : {}),
      status: "active",
      is_default: true,
      created_at: "2026-12-24T00:00:00.000Z",
      updated_at: "2026-12-24T00:00:00.000Z",
    },
  ];
}

function releaseFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "rel-2",
    project_id: "proj_demo_main",
    ruleset_id: "rs-1",
    ruleset_slug: "main",
    ruleset_version: "rp-main-v2",
    seq: 2,
    target: "trafficlab",
    status: "pending_approval",
    compiled_payload: { rules: [] },
    conflict_summary: { blocking: [], warnings: [], conflicts: [] },
    gate_verdict: "pass",
    approval_requested_by: "u1",
    approved_by: null,
    published_by: null,
    created_at: "2026-12-24T00:00:00.000Z",
    ...overrides,
  };
}

describe("RulesReleasesPage approval policy awareness", () => {
  it("defaults to the ruleset releases tab first and honors ?tab=pipelines", async () => {
    const pipelineRow = {
      id: "pv-1",
      profile_id: "rpp-1",
      project_id: "proj_demo_main",
      slug: "default",
      profile_name: "默认管线",
      pipeline_version: "pl-main-v1",
      seq: 1,
      status: "pending_approval",
      definition: {
        schema_version: "1.0",
        pipeline_id: "default",
        pipeline_version: "pl-main-v1",
        stages: [],
      },
      ruleset_bindings: [],
      approval_requested_by: "u1",
      created_by: "u1",
      created_at: "2026-12-24T00:00:00.000Z",
      activated_at: null,
    };
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: projectsFixture() } };
      if (url.startsWith("/api/rules/pipeline/releases") && method === "GET") {
        return { body: { items: [pipelineRow] } };
      }
      if (url.startsWith("/api/rules/releases") && method === "GET") {
        return { body: { items: [releaseFixture()] } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/releases");
    await flushPromises();
    expect(
      wrapper
        .findAll('[data-test="releases-tabs"] .el-tabs__item')
        .map((tab) => tab.text().replace(/\s*\(\d+.*\)$/, "")),
    ).toEqual(["规则集发布", "管线发布"]);
    expect(wrapper.find('[data-test="rules-releases-table"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="pipeline-releases-table"]').exists()).toBe(false);

    const deepCtx = createTestApp();
    const deepWrapper = await mountAt(deepCtx, "/rules/releases?tab=pipelines");
    await flushPromises();
    expect(deepWrapper.find('[data-test="pipeline-releases-table"]').exists()).toBe(true);
    expect(deepWrapper.find('[data-test="rules-releases-table"]').exists()).toBe(false);
    expect(deepWrapper.text()).toContain("pl-main-v1");
  });

  it("keeps self-approval disabled under default dual_review and shows the policy label", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: projectsFixture() } };
      if (url.startsWith("/api/rules/pipeline/releases")) return { body: { items: [] } };
      if (url.startsWith("/api/rules/releases") && method === "GET") {
        return { body: { items: [releaseFixture()] } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/releases");
    await flushPromises();
    expect(wrapper.find('[data-test="releases-approval-policy"]').text()).toContain("双人复核");
    await wrapper.find("#tab-rulesets").trigger("click");
    await flushPromises();
    const approve = wrapper.find('[data-test="release-approve-rp-main-v2"]');
    expect(approve.attributes("disabled")).toBeDefined();
    expect(wrapper.text()).toContain("本人提交");
  });

  it("enables self-approval for ruleset and pipeline releases under self_review", async () => {
    let approvedUrl = "";
    const pipelineRow = {
      id: "pv-1",
      profile_id: "rpp-1",
      project_id: "proj_demo_main",
      slug: "default",
      profile_name: "默认管线",
      pipeline_version: "pl-main-v1",
      seq: 1,
      status: "pending_approval",
      definition: { schema_version: "1.0", pipeline_id: "default", pipeline_version: "pl-main-v1", stages: [] },
      ruleset_bindings: [],
      approval_requested_by: "u1",
      created_by: "u1",
      created_at: "2026-12-24T00:00:00.000Z",
      activated_at: null,
    };
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: projectsFixture("self_review") } };
      if (url.startsWith("/api/rules/pipeline/releases") && method === "GET") {
        return { body: { items: [pipelineRow] } };
      }
      if (url === "/api/rules/releases/rp-main-v2" && method === "GET") {
        return { body: releaseFixture() };
      }
      if (url.startsWith("/api/rules/releases") && method === "GET") {
        return { body: { items: [releaseFixture()] } };
      }
      if (url === "/api/rules/releases/rp-main-v2/approve" && method === "POST") {
        approvedUrl = url;
        return { body: { release: releaseFixture({ status: "published_experiment" }) } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/releases");
    await flushPromises();
    expect(wrapper.find('[data-test="releases-approval-policy"]').text()).toContain("允许自审");
    await wrapper.find("#tab-pipelines").trigger("click");
    await flushPromises();
    const pipelineApprove = wrapper.find('[data-test="pipeline-release-approve-pl-main-v1"]');
    expect(pipelineApprove.attributes("disabled")).toBeUndefined();

    await wrapper.find("#tab-rulesets").trigger("click");
    await flushPromises();
    const approve = wrapper.find('[data-test="release-approve-rp-main-v2"]');
    expect(approve.attributes("disabled")).toBeUndefined();
    await approve.trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="release-decision-dialog"]').exists()).toBe(true);
    await field(wrapper, "release-decision-comment").setValue("self approved");
    await click(wrapper, "release-decision-submit");
    await flushPromises();
    expect(approvedUrl).toBe("/api/rules/releases/rp-main-v2/approve");
  });

  it("localizes human-only approval errors from the backend", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: projectsFixture("self_review") } };
      if (url.startsWith("/api/rules/pipeline/releases")) return { body: { items: [] } };
      if (url === "/api/rules/releases/rp-main-v2" && method === "GET") {
        return { body: releaseFixture() };
      }
      if (url.startsWith("/api/rules/releases") && method === "GET") {
        return { body: { items: [releaseFixture()] } };
      }
      if (url === "/api/rules/releases/rp-main-v2/approve" && method === "POST") {
        return {
          status: 403,
          body: { error: "human_approval_required", message: "Release approvals require a human user" },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/releases");
    await flushPromises();
    await wrapper.find("#tab-rulesets").trigger("click");
    await flushPromises();
    await click(wrapper, "release-approve-rp-main-v2");
    await flushPromises();
    await click(wrapper, "release-decision-submit");
    await flushPromises();
    expect(wrapper.find('[data-test="release-decision-dialog"]').text()).toContain("仅人工用户可审批");
  });

  it("renders gate_auto_admit policy hints and auto-admitted release badges", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) {
        return { body: { items: projectsFixture("gate_auto_admit") } };
      }
      if (url.startsWith("/api/rules/pipeline/releases")) return { body: { items: [] } };
      if (url === "/api/rules/releases/rp-main-v2" && method === "GET") {
        return {
          body: releaseFixture({
            status: "published_experiment",
            auto_admitted: true,
            approval_status: "auto_admitted",
          }),
        };
      }
      if (url.startsWith("/api/rules/releases") && method === "GET") {
        return {
          body: {
            items: [
              releaseFixture({
                status: "published_experiment",
                auto_admitted: true,
                approval_status: "auto_admitted",
              }),
            ],
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/releases");
    await flushPromises();
    const policy = wrapper.find('[data-test="releases-approval-policy"]').text();
    expect(policy).toContain("门禁通过自动准入");
    expect(policy).toContain("管线版本仍需人工审批");
    await wrapper.find("#tab-rulesets").trigger("click");
    await flushPromises();
    const badge = wrapper.find('[data-test="release-auto-admitted-rp-main-v2"]');
    expect(badge.exists()).toBe(true);
    expect(badge.text()).toContain("门禁通过自动准入");
  });

  it("opens the matching release detail from ?ruleset_version=", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: projectsFixture() } };
      if (url.startsWith("/api/rules/pipeline/releases")) return { body: { items: [] } };
      if (url === "/api/rules/releases/rp-main-v2" && method === "GET") {
        return { body: releaseFixture() };
      }
      if (url.startsWith("/api/rules/releases") && method === "GET") {
        return { body: { items: [releaseFixture()] } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/releases?ruleset_version=rp-main-v2");
    await flushPromises();
    expect(wrapper.find('[data-test="release-detail-dialog"]').text()).toContain("rp-main-v2");
  });
});
