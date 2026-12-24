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

describe("pipeline visibility & IA overhaul in the intervention console", () => {
  it("renders the pipeline overview with global guardrail strip, clickable flow drilldown, and directory table", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/rules/pipeline/catalog" && method === "GET") return { body: catalog };
      if (url.startsWith("/api/rules/blocklist/active")) {
        return {
          body: {
            schema_version: "2.0",
            blocklist_version: "gb-org1-p1",
            compiled_at: "2026-12-23T00:00:00.000Z",
            blocked_queries: [{ entry_id: "q1", mode: "exact", pattern: "违禁" }],
            blocked_items: ["sku-bad"],
            blocked_categories: [],
            blocked_shops: [],
          },
        };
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
                next_seq: 2,
                rule_count: 2,
                referencing_pipelines: [
                  { profile_id: "rpp_1", slug: "rerank-v2", name: "重排管线", active_version: "pl-rerank-v2-v1", priority_order: 0 },
                ],
                created_at: "2026-12-15T00:00:00.000Z",
                updated_at: "2026-12-15T00:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url.startsWith("/api/rules/pipeline/profiles?") && method === "GET") {
        return {
          body: {
            items: [
              {
                id: "rpp_1",
                project_id: "proj_demo_main",
                slug: "rerank-v2",
                name: "重排管线",
                description: null,
                active_version: "pl-rerank-v2-v1",
                draft_version: "pl-rerank-v2-v2",
                next_seq: 2,
                draft: catalog.profiles[0],
                ruleset_bindings: [
                  { id: "b1", ruleset_id: "rs-1", ruleset_slug: "main", ruleset_name: "主搜规则集", active_ruleset_version: "rp-main-v1", rule_count: 2, priority_order: 0 },
                ],
                created_at: "2026-12-23T00:00:00.000Z",
                updated_at: "2026-12-23T00:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url.startsWith("/api/rules/pipeline/overview?")) {
        return {
          body: {
            project_id: "proj_demo_main",
            generated_at: "2026-12-23T00:00:00.000Z",
            active_ruleset_version: "rp-main-v1",
            layers: [
              {
                layer_id: "layer-1",
                layer_name: "主搜索层",
                branches: [
                  {
                    branch_id: "exp:e1:treatment",
                    layer_id: "layer-1",
                    layer_name: "主搜索层",
                    source: "experiment",
                    experiment_id: "e1",
                    experiment_name: "重排实验",
                    experiment_status: "running",
                    variant_key: "treatment",
                    variant_name: "实验组",
                    is_control: false,
                    share_pct: 50,
                    requested_profile: "rerank-v2",
                    pipeline_profile_id: "rpp_1",
                    pipeline_profile: "rerank-v2",
                    pipeline_version: "pl-rerank-v2-v1",
                    pipeline_name: "重排管线",
                    pipeline_origin: "control_plane",
                    fallback_reason: null,
                    ruleset_id: "rs-1",
                    ruleset_version: "rp-main-v1",
                    ruleset_versions: ["rp-main-v1"],
                    ruleset_source: "variant",
                    ruleset_rule_count: 1,
                  },
                ],
              },
            ],
            branches: [],
            pipelines: [
              {
                profile_id: "rpp_1",
                slug: "rerank-v2",
                name: "重排管线",
                origin: "control_plane",
                is_system_preset: false,
                overrides_system_default: false,
                pipeline_version: "pl-rerank-v2-v1",
                active_version: "pl-rerank-v2-v1",
                draft_version: "pl-rerank-v2-v2",
                bound_rulesets: [
                  { ruleset_id: "rs-1", ruleset_slug: "main", ruleset_name: "主搜规则集", active_ruleset_version: "rp-main-v1", priority_order: 0 },
                ],
                pending_versions_count: 1,
                stages: [
                  {
                    stage_id: "query_rules",
                    kind: "rule_hook",
                    hook: "pre_recall",
                    rules: [
                      {
                        ruleset_id: "rs-1",
                        ruleset_name: "主搜规则集",
                        ruleset_version: "rp-main-v1",
                        rules: [
                          { rule_id: "r1", type: "rewrite", match_mode: "exact", match_pattern: "耳机", priority: 10, group_name: null },
                        ],
                      },
                    ],
                  },
                ],
                skipped_hooks: [],
                referenced_branches: 1,
                referenced_share_pct: 50,
              },
            ],
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/pipeline");
    await flushPromises();

    expect(wrapper.find("h1").text()).toBe("管线总览");
    const strip = wrapper.find('[data-test="pipeline-guardrail-strip"]').text();
    expect(strip).toContain("gb-org1-p1");
    expect(strip).toContain("2");

    // Stage click opens stage inspection modal
    await wrapper.find('[data-test="flow-branch-stage-exp:e1:treatment-query_rules"]').trigger("click");
    await flushPromises();
    const foundStageDialog = wrapper.find('[data-test="pipeline-stage-dialog"]');
    const stageDialog = foundStageDialog.exists()
      ? foundStageDialog.element
      : document.body.querySelector('[data-test="pipeline-stage-dialog"]');
    expect(stageDialog?.textContent).toContain("query_rules");

    // Pipeline link navigates to detail page
    await wrapper.find('[data-test="flow-pipeline-link-exp:e1:treatment"]').trigger("click");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/rules/pipelines/rpp_1");
  });

  it("creates a pipeline via modal dialog and navigates to its detail page to edit stages, bindings, and releases", async () => {
    let createdBody: Record<string, unknown> | null = null;
    let savedBindings: string[] = [];
    let released = false;
    let submitted = false;

    const profile = {
      id: "rpp_1",
      project_id: "proj_demo_main",
      slug: "rerank-v2",
      name: "Rerank V2",
      description: null,
      active_version: null,
      draft_version: "pl-rerank-v2-v1",
      next_seq: 1,
      draft: catalog.profiles[0],
      ruleset_bindings: [],
      created_at: "2026-12-23T00:00:00.000Z",
      updated_at: "2026-12-23T00:00:00.000Z",
    };

    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/rules/pipeline/catalog") return { body: catalog };
      if (url.startsWith("/api/rules/pipeline/profiles?") && method === "GET") {
        return { body: { items: [profile] } };
      }
      if (url === "/api/rules/pipeline/profiles" && method === "POST" && init.body) {
        createdBody = jsonBody(init);
        return { body: { ...profile, ...createdBody }, status: 201 };
      }
      if (url === "/api/rules/pipeline/profiles/rpp_1" && method === "GET") {
        return { body: profile };
      }
      if (url === "/api/rules/pipeline/profiles/rpp_1/rulesets" && method === "PUT" && init.body) {
        savedBindings = (jsonBody(init).ruleset_ids ?? []) as string[];
        return {
          body: {
            items: savedBindings.map((id, idx) => ({
              id: `b-${idx}`,
              ruleset_id: id,
              ruleset_slug: "main",
              ruleset_name: "主搜规则集",
              active_ruleset_version: "rp-main-v1",
              rule_count: 1,
              priority_order: idx,
            })),
          },
        };
      }
      if (url === "/api/rules/pipeline/profiles/rpp_1/releases" && method === "POST") {
        released = true;
        return {
          status: 201,
          body: {
            profile,
            version: {
              id: "rpv_1",
              profile_id: "rpp_1",
              project_id: "proj_demo_main",
              slug: "rerank-v2",
              pipeline_version: "pl-rerank-v2-v1",
              seq: 1,
              status: "draft",
              definition: profile.draft,
              ruleset_bindings: savedBindings,
              created_by: "u1",
              created_at: "2026-12-23T00:00:00.000Z",
              activated_at: null,
            },
          },
        };
      }
      if (url === "/api/rules/pipeline/profiles/rpp_1/versions" && method === "GET") {
        return {
          body: {
            items: released
              ? [
                  {
                    id: "rpv_1",
                    profile_id: "rpp_1",
                    project_id: "proj_demo_main",
                    slug: "rerank-v2",
                    pipeline_version: "pl-rerank-v2-v1",
                    seq: 1,
                    status: submitted ? "pending_approval" : "draft",
                    definition: profile.draft,
                    ruleset_bindings: savedBindings,
                    created_by: "u1",
                    created_at: "2026-12-23T00:00:00.000Z",
                    activated_at: null,
                  },
                ]
              : [],
          },
        };
      }
      if (url === "/api/rules/pipeline/versions/pl-rerank-v2-v1/submit-approval" && method === "POST") {
        submitted = true;
        return { body: { version: { pipeline_version: "pl-rerank-v2-v1", status: "pending_approval" } } };
      }
      if (url.startsWith("/api/rules/rulesets?")) {
        return {
          body: {
            items: [
              { id: "rs-1", slug: "main", name: "主搜规则集", active_ruleset_version: "rp-main-v1", next_seq: 1, rule_count: 1, created_at: "", updated_at: "" },
            ],
          },
        };
      }
      if (url === "/api/rules/rulesets/rs-1/rules") {
        return { body: { items: [{ id: "r1", type: "rewrite", match: { mode: "exact", pattern: "foo" }, priority: 10, payload: {} }] } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/pipeline");
    await flushPromises();

    await wrapper.find('[data-test="pipeline-create-button"]').trigger("click");
    await flushPromises();
    const foundCreateDialog = wrapper.find('[data-test="pipeline-create-dialog"]');
    const createDialog = foundCreateDialog.exists()
      ? foundCreateDialog.element
      : document.body.querySelector('[data-test="pipeline-create-dialog"]');
    expect(createDialog).not.toBeNull();
    await field(wrapper, "pipeline-create-slug").setValue("rerank-v2");
    await field(wrapper, "pipeline-create-name").setValue("Rerank V2");
    await field(wrapper, "pipeline-create-submit").trigger("click");
    await flushPromises();
    expect(createdBody).toMatchObject({ slug: "rerank-v2", name: "Rerank V2" });
    expect(ctx.router.currentRoute.value.path).toBe("/rules/pipelines/rpp_1");

    // Create release snapshot via modal
    await wrapper.find('[data-test="pipeline-detail-create-release"]').trigger("click");
    await flushPromises();
    const foundReleaseDialog = wrapper.find('[data-test="pipeline-release-dialog"]');
    const releaseDialog = foundReleaseDialog.exists()
      ? foundReleaseDialog.element
      : document.body.querySelector('[data-test="pipeline-release-dialog"]');
    expect(releaseDialog).not.toBeNull();
    await field(wrapper, "pipeline-release-confirm").trigger("click");
    await flushPromises();
    expect(released).toBe(true);

    // Submit approval via modal
    await wrapper.find('[data-test="pipeline-submit-approval-pl-rerank-v2-v1"]').trigger("click");
    await flushPromises();
    await field(wrapper, "pipeline-submit-approval-confirm").trigger("click");
    await flushPromises();
    expect(submitted).toBe(true);

    // Jump to sandbox preselecting this pipeline
    await wrapper.find('[data-test="pipeline-detail-sandbox"]').trigger("click");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/rules/sandbox");
    expect(ctx.router.currentRoute.value.query.pipeline_profile_id).toBe("rpp_1");
  });

  it("shows rule hook badges, readable conditions, and referencing pipelines in ruleset detail page", async () => {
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
                rule_count: 2,
                referencing_pipelines: [
                  { profile_id: "rpp_1", slug: "rerank-v2", name: "重排管线", active_version: "pl-rerank-v2-v1", priority_order: 0 },
                ],
                created_at: "2026-12-15T00:00:00.000Z",
                updated_at: "2026-12-15T00:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url === "/api/rules/rulesets/rs-1" && method === "GET") {
        return {
          body: {
            id: "rs-1",
            slug: "main",
            name: "主搜规则集",
            active_ruleset_version: "rp-main-v1",
            next_seq: 1,
            rule_count: 2,
            referencing_pipelines: [
              { profile_id: "rpp_1", slug: "rerank-v2", name: "重排管线", active_version: "pl-rerank-v2-v1", priority_order: 0 },
            ],
            created_at: "2026-12-15T00:00:00.000Z",
            updated_at: "2026-12-15T00:00:00.000Z",
          },
        };
      }
      if (url === "/api/rules/rulesets/rs-1/rules" && method === "GET") {
        return {
          body: {
            items: [
              {
                id: "r1",
                type: "rewrite",
                match: { mode: "exact", pattern: "iphone" },
                priority: 10,
                payload: { target_query: "apple phone" },
                conditions: { device: ["ios"] },
                enabled: true,
              },
              {
                id: "r2",
                type: "pin",
                match: { mode: "any", pattern: "" },
                priority: 20,
                payload: { pins: [{ item_id: "a", position: 1 }] },
                conditions: {},
                enabled: true,
              },
            ],
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/rulesets");
    await wrapper.find('[data-test="ruleset-detail-rs-1"]').trigger("click");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/rules/rulesets/rs-1");
    expect(wrapper.find('[data-test="rule-hook-r1"]').text()).toContain("召回前");
    expect(wrapper.find('[data-test="rule-conditions-r1"]').text()).toContain("device: ios");
    expect(wrapper.find('[data-test="rule-hook-r2"]').text()).toContain("收尾置顶");
    expect(wrapper.find('[data-test="ruleset-referencing-pipelines"]').text()).toContain("重排管线");
  });

  it("renders pipeline identity, applied rulesets, and ordered localized stage traces in sandbox preview", async () => {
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
            applied_rulesets: [{ ruleset_id: "rs-1", ruleset_slug: "main", ruleset_version: "rp-main-v1", binding_order: 0 }],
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
                { stage_id: "query_rules", kind: "rule_hook", status: "ok", duration_ms: 0, input_count: 0, output_count: 0 },
                { stage_id: "rerank", kind: "rerank", status: "failed_open", duration_ms: 12, input_count: 1, output_count: 1, warning_code: "STAGE_FAILED_OPEN" },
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

    expect(wrapper.find('[data-test="sandbox-applied-rulesets"]').text()).toContain("rp-main-v1");
    const trace = wrapper.find('[data-test="sandbox-pipeline-trace"]');
    expect(trace.text()).toContain("default · pl-default-v1@deadbeef");
    expect(trace.find('[data-test="sandbox-stage-trace-query_rules"]').text()).toContain("正常");
    expect(trace.find('[data-test="sandbox-stage-trace-rerank"]').text()).toContain("失败已放行");
  });

  it("populates approved-only dropdowns in experiment creation and serializes profile, version, and tunables", async () => {
    let createdBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/experiments/layers") && method === "GET") {
        return {
          body: {
            items: [{ id: "layer-1", tenant_id: "tenant-1", name: "搜索层", description: null, salt: "0123456789abcdef", allocation_version: 0, created_at: "", updated_at: "" }],
          },
        };
      }
      if (url.startsWith("/api/rules/eligible-options")) {
        return {
          body: {
            pipelines: [
              { profile_id: null, slug: "default", name: "系统默认管线", version: "pl-default-v1", status: "system_preset", is_system_preset: true, tunables_by_stage: {} },
              { profile_id: "rpp_1", slug: "alt", name: "重排管线", version: "pl-alt-v2", status: "published_experiment", is_system_preset: false, tunables_by_stage: {} },
            ],
            rulesets: [
              { ruleset_id: "rs-1", ruleset_slug: "main", ruleset_name: "主搜规则集", ruleset_version: "rp-main-v1", status: "active" },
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
    await flushPromises();
    await field(wrapper, "experiment-layer").setValue("layer-1");
    await field(wrapper, "experiment-name").setValue("管线绑定实验");
    await field(wrapper, "experiment-variant-algorithm-params-0").setValue('{"other":true}');
    await field(wrapper, "experiment-variant-pipeline-profile-0").setValue("alt::pl-alt-v2");
    await field(wrapper, "experiment-variant-ruleset-0").setValue("rp-main-v1");
    await wrapper.find('[data-test="experiment-variant-add-tunable-0"]').trigger("click");
    await field(wrapper, "experiment-variant-tunable-stage-0-0").setValue("rerank");
    await field(wrapper, "experiment-variant-tunable-key-0-0").setValue("top_n");
    await field(wrapper, "experiment-variant-tunable-value-0-0").setValue("30");
    await wrapper.find('[data-test="experiment-mode-manual"]').trigger("click");
    await wrapper.find('[data-test="experiment-wizard-step-3"]').trigger("click");
    await wrapper.find('[data-test="experiment-create-button"]').trigger("click");
    await flushPromises();

    expect(createdBody).not.toBeNull();
    const variants = createdBody!.variants as Array<Record<string, unknown>>;
    expect(variants[0]).toMatchObject({
      variant_key: "control",
      ruleset_version: "rp-main-v1",
      algorithm_params: {
        other: true,
        pipeline: { profile: "alt", version: "pl-alt-v2", tunables: { rerank: { top_n: 30 } } },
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
            items: [{ id: "layer-1", tenant_id: "tenant-1", name: "搜索层", description: null, salt: "0123456789abcdef", allocation_version: 0, created_at: "", updated_at: "" }],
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
    await wrapper.find('[data-test="experiment-mode-manual"]').trigger("click");
    await wrapper.find('[data-test="experiment-wizard-step-3"]').trigger("click");
    await wrapper.find('[data-test="experiment-create-button"]').trigger("click");
    await flushPromises();

    expect(created).toBe(false);
    expect(wrapper.find('[data-test="experiment-create-error"]').text()).toContain("阶段参数覆盖必须填写");
  });
});
