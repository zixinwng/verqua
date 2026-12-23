import { flushPromises, type DOMWrapper, type VueWrapper } from "@vue/test-utils";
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
  expect(teleported, `missing field ${testId}`).not.toBeNull();
  const wrapped = new DOMWrapper(teleported as Element);
  const tag = (teleported as Element).tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return wrapped;
  const inner = wrapped.find("input, textarea, select");
  return inner.exists() ? inner : wrapped;
}

function jsonBody(init: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

const catalog = {
  source: "builtin",
  default_profile: "default",
  profiles: [
    {
      schema_version: "1.0",
      pipeline_id: "default",
      pipeline_version: "pl-default-v1",
      stages: [
        { stage_id: "query_rules", kind: "rule_hook", hook: "pre_recall" },
        { stage_id: "primary_recall", kind: "recall", provider: "adapter" },
        { stage_id: "recall_rules", kind: "rule_hook", hook: "post_recall" },
        { stage_id: "score_rules", kind: "rule_hook", hook: "score_adjust" },
        {
          stage_id: "baseline_rank",
          kind: "rank",
          provider: "baseline",
          timeout_ms: 80,
          tunables: { top_n: { type: "number", default: 20, min: 1, max: 100 } },
        },
        { stage_id: "finalize_rules", kind: "rule_hook", hook: "finalize" },
      ],
    },
  ],
  stage_kinds: ["recall", "rank", "rerank", "ad_mix", "rule_hook"],
  hooks: [
    { hook: "pre_recall", rule_types: ["rewrite", "synonym"] },
    { hook: "post_recall", rule_types: ["block", "fallback"] },
    { hook: "score_adjust", rule_types: ["boost", "bury"] },
    { hook: "finalize", rule_types: ["pin"] },
  ],
  rule_hook_for_type: {
    rewrite: "pre_recall",
    synonym: "pre_recall",
    block: "post_recall",
    fallback: "post_recall",
    boost: "score_adjust",
    bury: "score_adjust",
    pin: "finalize",
  },
  provider_slots: [
    { kind: "recall", builtin: ["adapter"], external: [] },
    { kind: "rank", builtin: ["baseline"], external: ["rest_json"] },
    { kind: "rerank", builtin: [], external: ["rest_json"] },
    { kind: "ad_mix", builtin: [], external: ["rest_json"] },
  ],
  config_source: "gateway_yaml",
};

describe("pipeline visibility in the intervention console", () => {
  it("renders the read-only pipeline page with catalog topology, hook counts and provider slots", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/rules/pipeline/catalog" && method === "GET") return { body: catalog };
      if (url.startsWith("/api/rules/rulesets?") && method === "GET") {
        return {
          body: {
            items: [
              {
                id: "rs-1",
                slug: "main",
                name: "主搜规则集",
                active_ruleset_version: "rp-main-v1",
                next_seq: 2,
                created_at: "2026-12-15T00:00:00.000Z",
                updated_at: "2026-12-15T00:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url === "/api/rules/rulesets/rs-1/rules" && method === "GET") {
        return {
          body: {
            items: [
              { id: "r1", type: "rewrite", match: { mode: "exact", pattern: "a" }, priority: 10, payload: {} },
              { id: "r2", type: "boost", match: { mode: "any", pattern: "" }, priority: 10, payload: {} },
              { id: "r3", type: "pin", match: { mode: "any", pattern: "" }, priority: 10, payload: {} },
            ],
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/pipeline");
    await flushPromises();

    expect(wrapper.find("h1").text()).toBe("阶段管线");
    expect(wrapper.find('[data-test="pipeline-summary-profile"]').text()).toBe("default");
    expect(wrapper.find('[data-test="pipeline-summary-version"]').text()).toBe("pl-default-v1");
    expect(wrapper.find('[data-test="pipeline-stage-query_rules"]').text()).toContain("召回前");
    expect(wrapper.find('[data-test="pipeline-stage-baseline_rank"]').text()).toContain("top_n=20");
    expect(wrapper.find('[data-test="pipeline-hook-pre_recall"]').find('[data-test="pipeline-hook-count"]').text()).toBe("1");
    expect(wrapper.find('[data-test="pipeline-hook-pre_recall"]').text()).toContain("查询改写");
    expect(wrapper.find('[data-test="pipeline-hook-score_adjust"]').find('[data-test="pipeline-hook-count"]').text()).toBe("1");
    expect(wrapper.find('[data-test="pipeline-hook-finalize"]').text()).toContain("置顶固定");
    expect(wrapper.find('[data-test="pipeline-provider-rank"]').text()).toContain("基线分数排序");
    expect(wrapper.find('[data-test="pipeline-provider-rank"]').text()).toContain("HTTP JSON Provider");
  });

  it("creates a draft profile, publishes it and shows version history", async () => {
    let profiles: any[] = [];
    let versions: any[] = [];
    let lastPatch: any = null;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/rules/pipeline/catalog") return { body: catalog };
      if (url.startsWith("/api/rules/pipeline/profiles?") && method === "GET") {
        return { body: { items: profiles } };
      }
      if (url === "/api/rules/pipeline/profiles" && method === "POST" && init.body) {
        const body = jsonBody(init) as any;
        const created = {
          id: "rpp_1",
          project_id: "proj_demo_main",
          slug: body.slug,
          name: body.name ?? body.slug,
          description: body.description ?? null,
          active_version: null,
          draft_version: `pl-${body.slug}-v1`,
          next_seq: 1,
          draft: {
            schema_version: "1.0",
            pipeline_id: body.slug,
            pipeline_version: `pl-${body.slug}-v1`,
            stages: body.stages ?? [],
          },
          created_at: "2026-12-23T00:00:00.000Z",
          updated_at: "2026-12-23T00:00:00.000Z",
        };
        profiles = [created];
        return { body: created, status: 201 };
      }
      if (url === "/api/rules/pipeline/profiles/rpp_1" && method === "PATCH" && init.body) {
        lastPatch = jsonBody(init);
        profiles = profiles.map((profile) => ({
          ...profile,
          name: lastPatch.name ?? profile.name,
          draft: { ...profile.draft, stages: lastPatch.stages ?? profile.draft.stages },
        }));
        return { body: profiles[0] };
      }
      if (url === "/api/rules/pipeline/profiles/rpp_1/publish" && method === "POST") {
        const profile = profiles[0];
        const version = {
          id: "rpv_1",
          profile_id: "rpp_1",
          project_id: "proj_demo_main",
          slug: profile.slug,
          pipeline_version: profile.draft_version,
          seq: profile.next_seq,
          status: "active",
          definition: profile.draft,
          created_by: "u1",
          created_at: "2026-12-23T00:00:00.000Z",
          activated_at: "2026-12-23T00:00:00.000Z",
        };
        versions = versions.map((entry) => ({ ...entry, status: "superseded" }));
        versions = [version, ...versions];
        profiles = profiles.map((entry) => ({
          ...entry,
          active_version: version.pipeline_version,
          draft_version: `pl-${entry.slug}-v${entry.next_seq + 1}`,
          next_seq: entry.next_seq + 1,
        }));
        return { body: { profile: profiles[0], version }, status: 201 };
      }
      if (url === "/api/rules/pipeline/profiles/rpp_1/versions" && method === "GET") {
        return { body: { items: versions } };
      }
      if (url.startsWith("/api/rules/rulesets?") && method === "GET") {
        return {
          body: {
            items: [
              {
                id: "rs-1",
                slug: "main",
                name: "主搜规则集",
                active_ruleset_version: "rp-main-v1",
                next_seq: 1,
                created_at: "2026-12-15T00:00:00.000Z",
                updated_at: "2026-12-15T00:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url === "/api/rules/rulesets/rs-1/rules" && method === "GET") {
        return {
          body: {
            items: [
              { id: "r-pin", type: "pin", match: { mode: "any", pattern: "" }, priority: 10, payload: {} },
            ],
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/pipeline");
    await flushPromises();

    await wrapper.find('[data-test="pipeline-create-button"]').trigger("click");
    expect(wrapper.find('[data-test="pipeline-editor"]').exists()).toBe(true);
    await field(wrapper, "pipeline-editor-slug").setValue("rerank-v2");
    await field(wrapper, "pipeline-editor-name").setValue("Rerank V2");
    await field(wrapper, "pipeline-add-stage-kind").setValue("rerank");
    await wrapper.find('[data-test="pipeline-add-stage"]').trigger("click");
    await field(wrapper, "pipeline-editor-stage-id-6").setValue("rerank");
    await field(wrapper, "pipeline-editor-stage-provider-6").setValue("model_rerank");
    await field(wrapper, "pipeline-editor-stage-timeout-6").setValue("150");
    await wrapper.find('[data-test="pipeline-save-draft"]').trigger("click");
    await flushPromises();

    expect(lastPatch).toBeNull();
    expect(profiles).toHaveLength(1);
    expect(profiles[0].draft.stages[6]).toMatchObject({
      stage_id: "rerank",
      kind: "rerank",
      provider: "model_rerank",
      timeout_ms: 150,
    });
    expect(wrapper.find('[data-test="pipeline-editor-notice"]').text()).toContain("草稿已保存");

    await wrapper.find('[data-test="pipeline-editor-publish"]').trigger("click");
    await flushPromises();
    expect(profiles[0].active_version).toBe("pl-rerank-v2-v1");
    expect(wrapper.find('[data-test="pipeline-summary-version"]').text()).toBe("pl-rerank-v2-v1");
    const versionRow = wrapper.find('[data-test="pipeline-version-pl-rerank-v2-v1"]');
    expect(versionRow.exists()).toBe(true);
    expect(versionRow.text()).toContain("生效中");
    expect(wrapper.find('[data-test="pipeline-hook-finalize"]').text()).toContain("置顶固定");
  });

  it("renders the traffic-to-pipeline flow board with experiments, hook rules and skipped hooks", async () => {
    const overview = {
      project_id: "proj_demo_main",
      generated_at: "2026-12-23T00:00:00.000Z",
      active_ruleset_version: "rp-main-v1",
      layers: [
        {
          layer_id: "layer-1",
          layer_name: "主搜实验层",
          branches: [
            {
              branch_id: "exp:exp1:treatment",
              layer_id: "layer-1",
              layer_name: "主搜实验层",
              source: "experiment",
              experiment_id: "exp1",
              experiment_name: "同义词实验",
              experiment_status: "running",
              variant_key: "treatment",
              variant_name: "实验组",
              is_control: false,
              share_pct: 30,
              requested_profile: "rerank-v2",
              pipeline_profile: "rerank-v2",
              pipeline_version: "pl-rerank-v2-v1",
              pipeline_name: "重排实验管线",
              pipeline_origin: "control_plane",
              fallback_reason: null,
              ruleset_version: "rp-main-v2",
              ruleset_source: "variant",
              ruleset_rule_count: 2,
            },
            {
              branch_id: "default:layer-1",
              layer_id: "layer-1",
              layer_name: "主搜实验层",
              source: "default",
              experiment_id: null,
              experiment_name: null,
              experiment_status: null,
              variant_key: null,
              variant_name: null,
              is_control: null,
              share_pct: 70,
              requested_profile: null,
              pipeline_profile: "default",
              pipeline_version: "pl-default-v1",
              pipeline_name: "Default pipeline",
              pipeline_origin: "system_preset",
              fallback_reason: null,
              ruleset_version: "rp-main-v1",
              ruleset_source: "active_ruleset",
              ruleset_rule_count: 1,
            },
          ],
        },
      ],
      branches: [],
      pipelines: [
        {
          slug: "default",
          name: "Default pipeline",
          origin: "system_preset",
          is_system_preset: true,
          overrides_system_default: false,
          pipeline_version: "pl-default-v1",
          active_version: null,
          draft_version: null,
          stages: [
            {
              stage_id: "query_rules",
              kind: "rule_hook",
              hook: "pre_recall",
              rules: [
                {
                  ruleset_version: "rp-main-v1",
                  rules: [
                    {
                      rule_id: "r-syn",
                      type: "synonym",
                      match_mode: "contains",
                      match_pattern: "耳机",
                      priority: 100,
                      group_name: null,
                    },
                  ],
                },
              ],
            },
            { stage_id: "primary_recall", kind: "recall", provider: "adapter", rules: [] },
            { stage_id: "finalize_rules", kind: "rule_hook", hook: "finalize", rules: [] },
          ],
          skipped_hooks: [],
          referenced_branches: 1,
          referenced_share_pct: 70,
        },
        {
          slug: "rerank-v2",
          name: "重排实验管线",
          origin: "control_plane",
          is_system_preset: false,
          overrides_system_default: false,
          pipeline_version: "pl-rerank-v2-v1",
          active_version: "pl-rerank-v2-v1",
          draft_version: "pl-rerank-v2-v2",
          stages: [
            { stage_id: "recall", kind: "recall", provider: "adapter", rules: [] },
            {
              stage_id: "score_rules",
              kind: "rule_hook",
              hook: "score_adjust",
              rules: [
                {
                  ruleset_version: "rp-main-v2",
                  rules: [
                    {
                      rule_id: "r-boost",
                      type: "boost",
                      match_mode: "contains",
                      match_pattern: "耳机",
                      priority: 100,
                      group_name: null,
                    },
                  ],
                },
              ],
            },
            { stage_id: "rerank", kind: "rerank", provider: "model_rerank", rules: [] },
          ],
          skipped_hooks: [
            {
              hook: "finalize",
              ruleset_version: "rp-main-v2",
              rules: [
                {
                  rule_id: "r-pin",
                  type: "pin",
                  match_mode: "any",
                  match_pattern: "",
                  priority: 100,
                  group_name: null,
                },
              ],
            },
          ],
          referenced_branches: 1,
          referenced_share_pct: 30,
        },
      ],
    };
    installFetchMock((url) => {
      if (url === "/api/rules/pipeline/catalog") return { body: catalog };
      if (url === "/api/rules/pipeline/overview?project_id=proj_demo_main") {
        return { body: overview };
      }
      if (url.startsWith("/api/rules/pipeline/profiles")) return { body: { items: [] } };
      if (url.startsWith("/api/rules/rulesets?") || url === "/api/rules/rulesets") {
        return { body: { items: [] } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/pipeline");
    await flushPromises();

    const flow = wrapper.find('[data-test="pipeline-flow-overview"]');
    expect(flow.exists()).toBe(true);
    expect(flow.text()).toContain("主搜实验层");
    expect(wrapper.find('[data-test="flow-segment-exp:exp1:treatment"]').text()).toBe("30%");
    expect(wrapper.find('[data-test="flow-segment-default:layer-1"]').text()).toBe("70%");
    const customBranch = wrapper.find('[data-test="pipeline-flow-branch-exp:exp1:treatment"]');
    expect(customBranch.text()).toContain("同义词实验");
    expect(customBranch.text()).toContain("实验组");
    expect(customBranch.text()).toContain("rerank-v2");
    expect(customBranch.text()).toContain("pl-rerank-v2-v1");
    expect(customBranch.text()).toContain("自定义");
    expect(customBranch.text()).toContain("自定义");
    expect(
      wrapper.find('[data-test="flow-rule-exp:exp1:treatment-score_rules-r-boost"]').text(),
    ).toContain("加权提升");
    expect(customBranch.find('[data-test="pipeline-flow-skipped"]').text()).toContain(
      "收尾置顶",
    );
    const defaultBranch = wrapper.find('[data-test="pipeline-flow-branch-default:layer-1"]');
    expect(defaultBranch.text()).toContain("默认流量");
    expect(defaultBranch.text()).toContain("系统预设");
    expect(
      wrapper.find('[data-test="flow-rule-default:layer-1-query_rules-r-syn"]').text(),
    ).toContain("同义词");
    expect(wrapper.find('[data-test="pipeline-status-rerank-v2"]').text()).toContain(
      "1 个流量分支 · 30% 配置流量",
    );
  });

  it("shows rule hook badges and readable conditions in the ruleset drawer", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/rules/rulesets?") && method === "GET") {
        return {
          body: {
            items: [
              {
                id: "rs-1",
                slug: "main",
                name: "主搜规则集",
                active_ruleset_version: "rp-main-v1",
                next_seq: 1,
                created_at: "2026-12-15T00:00:00.000Z",
                updated_at: "2026-12-15T00:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url === "/api/rules/rulesets/rs-1/rules" && method === "GET") {
        return {
          body: {
            items: [
              {
                id: "r1",
                ruleset_id: "rs-1",
                type: "rewrite",
                match: { mode: "exact", pattern: "a" },
                priority: 100,
                payload: { target_query: "b" },
                conditions: { device: ["ios"] },
                enabled: true,
                starts_at: null,
                expires_at: null,
                source_cluster_id: null,
                source_case_id: null,
                created_at: "2026-12-15T00:00:00.000Z",
                updated_at: "2026-12-15T00:00:00.000Z",
              },
              {
                id: "r2",
                ruleset_id: "rs-1",
                type: "pin",
                match: { mode: "any", pattern: "" },
                priority: 100,
                payload: { pins: [] },
                enabled: true,
                starts_at: null,
                expires_at: null,
                source_cluster_id: null,
                source_case_id: null,
                created_at: "2026-12-15T00:00:00.000Z",
                updated_at: "2026-12-15T00:00:00.000Z",
              },
            ],
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/rulesets");
    expect(wrapper.find('[data-test="rulesets-view-pipeline"]').exists()).toBe(true);
    await wrapper.find('[data-test="ruleset-detail-rs-1"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="rule-hook-r1"]').text()).toContain("召回前");
    expect(wrapper.find('[data-test="rule-conditions-r1"]').text()).toContain("device: ios");
    expect(wrapper.find('[data-test="rule-hook-r2"]').text()).toContain("收尾置顶");
    expect(wrapper.find('[data-test="ruleset-pipeline-hint"]').text()).toContain(
      "规则类型固定落到管线 Hook",
    );
  });

  it("renders pipeline identity and ordered stage traces in sandbox preview", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/rules/rulesets?") && method === "GET") {
        return {
          body: {
            items: [
              {
                id: "rs-1",
                slug: "main",
                name: "主搜规则集",
                active_ruleset_version: "rp-main-v1",
                next_seq: 1,
                created_at: "2026-12-15T00:00:00.000Z",
                updated_at: "2026-12-15T00:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url === "/api/rules/sandbox/preview" && method === "POST") {
        return {
          body: {
            ruleset: {},
            blocklist: { schema_version: "2.0", blocklist_version: "gb-v1", compiled_at: "", blocked_queries: [], blocked_items: [], blocked_categories: [], blocked_shops: [] },
            conflicts: { blocking: [], warnings: [], conflicts: [] },
            result: {
              items: [{ item_id: "a", title: "A", score: 2, rank: 1 }],
              effective_query: "phone",
              expanded_queries: [],
              blocked_item_ids: [],
              warnings: [{ code: "STAGE_FAILED_OPEN" }],
              pipeline_id: "default",
              pipeline_version: "pl-default-v1@deadbeef",
              stage_traces: [
                {
                  stage_id: "query_rules",
                  kind: "rule_hook",
                  status: "ok",
                  duration_ms: 0,
                  input_count: 0,
                  output_count: 0,
                },
                {
                  stage_id: "rerank",
                  kind: "rerank",
                  status: "failed_open",
                  duration_ms: 12,
                  input_count: 1,
                  output_count: 1,
                  warning_code: "STAGE_FAILED_OPEN",
                },
              ],
            },
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/sandbox");
    await flushPromises();
    await field(wrapper, "sandbox-query").setValue("phone");
    await wrapper.find('[data-test="sandbox-run"]').trigger("click");
    await flushPromises();

    const trace = wrapper.find('[data-test="sandbox-pipeline-trace"]');
    expect(trace.exists()).toBe(true);
    expect(trace.text()).toContain("default · pl-default-v1@deadbeef");
    expect(trace.find('[data-test="sandbox-stage-trace-query_rules"]').text()).toContain("正常");
    expect(trace.find('[data-test="sandbox-stage-trace-rerank"]').text()).toContain("失败已放行");
    expect(trace.find('[data-test="sandbox-stage-trace-rerank"]').text()).toContain("STAGE_FAILED_OPEN");
  });

  it("serializes structured pipeline profile and tunable rows into algorithm_params while preserving other keys", async () => {
    let createdBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/experiments/layers") && method === "GET") {
        return {
          body: {
            items: [
              {
                id: "layer-1",
                tenant_id: "tenant-1",
                name: "搜索层",
                description: null,
                salt: "0123456789abcdef",
                allocation_version: 0,
                created_at: "2026-12-15T00:00:00.000Z",
                updated_at: "2026-12-15T00:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url.startsWith("/api/platform/query-sets")) return { body: { items: [] } };
      if (url === "/api/experiments/experiments" && method === "POST" && init.body) {
        createdBody = jsonBody(init);
        return { body: { id: "exp-2", ...createdBody } };
      }
      if (url.startsWith("/api/experiments/experiments") && method === "GET") {
        return { body: { items: [] } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/new");
    await field(wrapper, "experiment-layer").setValue("layer-1");
    await field(wrapper, "experiment-name").setValue("管线绑定实验");
    await field(wrapper, "experiment-variant-algorithm-params-0").setValue('{"other":true}');
    await field(wrapper, "experiment-variant-pipeline-profile-0").setValue("alt");
    await wrapper.find('[data-test="experiment-variant-add-tunable-0"]').trigger("click");
    await field(wrapper, "experiment-variant-tunable-stage-0-0").setValue("rerank");
    await field(wrapper, "experiment-variant-tunable-key-0-0").setValue("top_n");
    await field(wrapper, "experiment-variant-tunable-value-0-0").setValue("30");
    await wrapper.find('[data-test="experiment-create-button"]').trigger("click");
    await flushPromises();

    expect(createdBody).not.toBeNull();
    const variants = createdBody!.variants as Array<Record<string, unknown>>;
    expect(variants[0]).toMatchObject({
      variant_key: "control",
      algorithm_params: {
        other: true,
        pipeline: { profile: "alt", tunables: { rerank: { top_n: 30 } } },
      },
    });
  });

  it("blocks submission when a pipeline tunable row is incomplete", async () => {
    let created = false;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/experiments/layers") && method === "GET") {
        return {
          body: {
            items: [
              {
                id: "layer-1",
                tenant_id: "tenant-1",
                name: "搜索层",
                description: null,
                salt: "0123456789abcdef",
                allocation_version: 0,
                created_at: "2026-12-15T00:00:00.000Z",
                updated_at: "2026-12-15T00:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url.startsWith("/api/platform/query-sets")) return { body: { items: [] } };
      if (url === "/api/experiments/experiments" && method === "POST") {
        created = true;
        return { body: { id: "exp-3" } };
      }
      if (url.startsWith("/api/experiments/experiments") && method === "GET") {
        return { body: { items: [] } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/new");
    await field(wrapper, "experiment-layer").setValue("layer-1");
    await field(wrapper, "experiment-name").setValue("不完整参数实验");
    await wrapper.find('[data-test="experiment-variant-add-tunable-0"]').trigger("click");
    await field(wrapper, "experiment-variant-tunable-stage-0-0").setValue("rerank");
    await wrapper.find('[data-test="experiment-create-button"]').trigger("click");
    await flushPromises();

    expect(created).toBe(false);
    expect(wrapper.find('[data-test="experiment-create-error"]').text()).toContain(
      "阶段参数覆盖必须填写",
    );
  });
});
