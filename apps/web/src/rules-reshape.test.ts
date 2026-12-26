import { DOMWrapper, flushPromises, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestApp, defaultMockHandler, installFetchMock, mountAt, setControlValue } from "./test/helpers";

function jsonBody(init: RequestInit): Record<string, unknown> {
  return JSON.parse(String(init.body)) as Record<string, unknown>;
}

function field(wrapper: VueWrapper, testId: string): DOMWrapper<Element> {
  const root = wrapper.find(`[data-test="${testId}"]`);
  if (root.exists()) {
    const tag = root.element.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return root;
    const inner = root.find("input, textarea, select");
    return inner.exists() ? inner : root;
  }
  const teleported = document.body.querySelector(`[data-test="${testId}"]`);
  expect(teleported, `missing ${testId}`).not.toBeNull();
  const wrapped = new DOMWrapper(teleported as Element);
  const tag = (teleported as Element).tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return wrapped;
  const inner = wrapped.find("input, textarea, select");
  return inner.exists() ? inner : wrapped;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("rules & pipeline architecture reshape (RP-01..RP-06)", () => {
  it("renders strategy overview with baseline, reuse/diff badges, hook dialog, and no gb-* version", async () => {
    installFetchMock((url) => {
      if (url.startsWith("/api/rules/pipeline/overview")) {
        return {
          body: {
            project_id: "proj_demo_main",
            generated_at: "2026-12-25T00:00:00.000Z",
            active_ruleset_version: "rp-main-v1",
            default_pipeline: {
              profile_id: "rpp_1",
              slug: "semantic-rerank",
              name: "语义重排",
              version: "pl-semantic-rerank-v1",
              origin: "control_plane",
              is_system_preset: false,
            },
            main_ruleset: {
              ruleset_id: "rs_main",
              slug: "main",
              name: "主搜核心规则集",
              active_version: "rp-main-v1",
              rule_count: 10,
            },
            blocklist_summary: {
              total_entries: 4,
              org_entries: 1,
              project_entries: 3,
              updated_at: "2026-12-20T00:00:00.000Z",
            },
            layers: [
              {
                layer_id: "layer-1",
                layer_name: "主搜索层",
                branches: [
                  {
                    branch_id: "exp:e1:control",
                    layer_id: "layer-1",
                    layer_name: "主搜索层",
                    source: "experiment",
                    experiment_id: "e1",
                    experiment_name: "手机调优实验",
                    experiment_status: "running",
                    variant_key: "control",
                    variant_name: "对照组",
                    is_control: true,
                    share_pct: 50,
                    pipeline_profile: "semantic-rerank",
                    pipeline_version: "pl-semantic-rerank-v1",
                    pipeline_name: "语义重排",
                    pipeline_origin: "control_plane",
                    reuses_default_pipeline: true,
                    ruleset_version: "rp-main-v1",
                    main_ruleset_version: "rp-main-v1",
                    overlay_ruleset_version: null,
                    ruleset_source: "active",
                    ruleset_rule_count: 10,
                  },
                  {
                    branch_id: "exp:e1:treat",
                    layer_id: "layer-1",
                    layer_name: "主搜索层",
                    source: "experiment",
                    experiment_id: "e1",
                    experiment_name: "手机调优实验",
                    experiment_status: "running",
                    variant_key: "treat",
                    variant_name: "实验组",
                    is_control: false,
                    share_pct: 50,
                    pipeline_profile: "fast-lexical",
                    pipeline_version: "pl-fast-lexical-v1",
                    pipeline_name: "极速词法",
                    pipeline_origin: "control_plane",
                    reuses_default_pipeline: false,
                    ruleset_version: "rp-main-v1",
                    main_ruleset_version: "rp-main-v1",
                    overlay_ruleset_version: "rp-ov-phone-v1",
                    overlay_ruleset_name: "手机壳优化包",
                    ruleset_source: "variant",
                    ruleset_rule_count: 12,
                    stage_rule_counts: [{ hook: "score_adjust", main_count: 3, overlay_count: 2 }],
                  },
                ],
              },
            ],
            branches: [],
            pipelines: [
              {
                profile_id: "rpp_1",
                slug: "semantic-rerank",
                name: "语义重排",
                origin: "control_plane",
                is_system_preset: false,
                overrides_system_default: false,
                pipeline_version: "pl-semantic-rerank-v1",
                active_version: "pl-semantic-rerank-v1",
                draft_version: null,
                pending_versions_count: 0,
                stages: [
                  {
                    stage_id: "score_rules",
                    kind: "rule_hook",
                    hook: "score_adjust",
                    rules: [],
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
    const wrapper = await mountAt(ctx, "/rules/overview");
    await flushPromises();

    expect(wrapper.find('[data-test="overview-baseline-card"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("复用线上管线");
    expect(wrapper.text()).toContain("fast-lexical@pl-fast-lexical-v1");
    expect(wrapper.text()).not.toMatch(/gb-[a-z0-9-]+/i);

    await wrapper.find('[data-test="overview-branch-hooks-exp:e1:treat"]').trigger("click");
    await flushPromises();
    const hasHookDialog =
      wrapper.find('[data-test="overview-hook-dialog"]').exists() ||
      document.body.querySelector('[data-test="overview-hook-dialog"]') !== null;
    expect(hasHookDialog).toBe(true);
  });

  it("renders 4 business pipeline templates and clones without ruleset bindings", async () => {
    let createdPayload: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      if (url === "/api/rules/pipeline/catalog") {
        return {
          body: {
            source: "builtin",
            default_profile: "default",
            profiles: [],
            templates: [
              { id: "ecommerce-standard", name: "电商标准", description: "desc1", definition: { stages: [{ stage_id: "recall", kind: "recall" }] } },
              { id: "content-retrieval", name: "内容检索", description: "desc2", definition: { stages: [{ stage_id: "recall", kind: "recall" }] } },
              { id: "multi-recall-fusion", name: "多路召回融合", description: "desc3", definition: { stages: [{ stage_id: "recall", kind: "recall" }] } },
              { id: "ad-mix-search", name: "混排搜索", description: "desc4", definition: { stages: [{ stage_id: "recall", kind: "recall" }] } },
            ],
            stage_kinds: [],
            hooks: [],
            rule_hook_for_type: {},
            provider_slots: [],
            config_source: "gateway_yaml",
          },
        };
      }
      if (url.startsWith("/api/rules/pipeline/profiles") && (init.method ?? "GET") === "GET") {
        return { body: { items: [] } };
      }
      if (url === "/api/rules/pipeline/profiles" && init.method === "POST") {
        createdPayload = jsonBody(init);
        return { body: { id: "rpp_new", slug: "tpl", name: "tpl" }, status: 201 };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/pipelines");
    await flushPromises();

    expect(wrapper.find('[data-test="pipeline-template-ecommerce-standard"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="pipeline-template-content-retrieval"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="pipeline-template-multi-recall-fusion"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="pipeline-template-ad-mix-search"]').exists()).toBe(true);

    await wrapper.find('[data-test="pipeline-template-clone-ecommerce-standard"]').trigger("click");
    await flushPromises();
    await field(wrapper, "pipeline-create-submit").trigger("click");
    await flushPromises();

    expect(createdPayload).toMatchObject({ template_id: "ecommerce-standard" });
    expect(createdPayload?.ruleset_ids).toBeUndefined();
  });

  it("renders pinned Main hero card, overlay lifecycle tabs, and ephemeral toggle in create dialog", async () => {
    installFetchMock((url) => {
      if (url.startsWith("/api/rules/rulesets")) {
        return {
          body: {
            items: [
              { id: "rs_main", slug: "main", name: "Main Rules", kind: "main", lifecycle_status: "active", active_ruleset_version: "rp-main-v1", next_seq: 2, rule_count: 10, created_at: "", updated_at: "" },
              { id: "rs_ov1", slug: "ov-1", name: "Active Overlay", kind: "overlay", lifecycle_status: "active", base_main_version: "rp-main-v1", active_ruleset_version: null, next_seq: 1, rule_count: 2, created_at: "", updated_at: "" },
              { id: "rs_ov2", slug: "ov-2", name: "Absorbed Overlay", kind: "overlay", lifecycle_status: "absorbed", base_main_version: "rp-main-v1", absorbed_into_version: "rp-main-v2", active_ruleset_version: null, next_seq: 1, rule_count: 1, created_at: "", updated_at: "" },
              { id: "rs_ov3", slug: "ov-3", name: "Archived Overlay", kind: "overlay", lifecycle_status: "archived", is_ephemeral: true, active_ruleset_version: null, next_seq: 1, rule_count: 1, created_at: "", updated_at: "" },
            ],
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/rulesets");
    await flushPromises();

    expect(wrapper.find('[data-test="rulesets-main-card"]').text()).toContain("rp-main-v1");
    expect(wrapper.find('[data-test="rulesets-overlay-tabs"]').exists()).toBe(true);

    await wrapper.find('[data-test="ruleset-create-button"]').trigger("click");
    await flushPromises();
    const ephemeral =
      wrapper.find('[data-test="ruleset-ephemeral-switch"]').exists() ||
      document.body.querySelector('[data-test="ruleset-ephemeral-switch"]') !== null;
    expect(ephemeral).toBe(true);
  });

  it("hides blocklist version fingerprint in collapsed disclosure", async () => {
    installFetchMock((url) => {
      if (url.startsWith("/api/rules/blocklist")) {
        return {
          body: {
            blocklist_version: "gb-secret-v9",
            compiled_at: "2026-12-20T00:00:00.000Z",
            entries: [],
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/blocklist");
    await flushPromises();

    expect(wrapper.find('[data-test="blocklist-active"]').text()).not.toContain("gb-secret-v9");
    const disclosure = wrapper.find('[data-test="blocklist-fingerprint-disclosure"]');
    expect(disclosure.exists()).toBe(true);
    expect(disclosure.attributes("open")).toBeUndefined();
    expect(disclosure.text()).toContain("gb-secret-v9");
  });

  it("defaults experiment creation to reusing live pipeline and serializes overlay_ruleset_version", async () => {
    let createdBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/experiments/layers") && method === "GET") {
        return {
          body: {
            items: [{ id: "layer-1", tenant_id: "t1", name: "搜索层", description: null, salt: "0123456789abcdef", allocation_version: 0, created_at: "", updated_at: "" }],
          },
        };
      }
      if (url.startsWith("/api/rules/eligible-options")) {
        return {
          body: {
            pipelines: [{ profile_id: "p1", slug: "fast", name: "Fast", version: "pl-fast-v1", status: "active", is_system_preset: false, tunables_by_stage: {} }],
            rulesets: [
              { ruleset_id: "rs_main", ruleset_slug: "main", ruleset_name: "Main", ruleset_version: "rp-main-v1", status: "active", kind: "main", lifecycle_status: "active" },
              { ruleset_id: "rs_ov", ruleset_slug: "ov-phone", ruleset_name: "Phone Overlay", ruleset_version: "rp-ov-phone-v1", status: "published_experiment", kind: "overlay", lifecycle_status: "active" },
            ],
          },
        };
      }
      if (url.startsWith("/api/platform/query-sets")) return { body: { items: [] } };
      if (url === "/api/experiments/experiments" && method === "POST") {
        createdBody = jsonBody(init);
        return { body: { id: "exp_new" }, status: 201 };
      }
      if (url.startsWith("/api/experiments/experiments") && method === "GET") {
        return { body: { items: [] } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/experiments/new");
    await flushPromises();

    // Pipeline select hidden by default (reuses live pipeline)
    expect(document.body.querySelector('[data-test="experiment-variant-pipeline-profile-1"]')).toBeNull();
    await setControlValue(wrapper, "experiment-layer", "layer-1");
    await field(wrapper, "experiment-name").setValue("Overlay 实验");
    await setControlValue(wrapper, "experiment-variant-ruleset-1", "rp-main-v1");
    await setControlValue(wrapper, "experiment-variant-overlay-1", "rp-ov-phone-v1");
    await wrapper.find('[data-test="experiment-mode-manual"]').trigger("click");
    await field(wrapper, "experiment-wizard-step-3").trigger("click");
    await field(wrapper, "experiment-create-button").trigger("click");
    await flushPromises();

    expect(createdBody).not.toBeNull();
    const variants = createdBody!.variants as Array<Record<string, unknown>>;
    expect(variants[1]).toMatchObject({
      ruleset_version: "rp-main-v1",
      algorithm_params: {
        overlay_ruleset_version: "rp-ov-phone-v1",
      },
    });
  });
});
