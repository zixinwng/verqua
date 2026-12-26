import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "vue-i18n";
import PipelineSwimlane from "./components/rules/PipelineSwimlane.vue";
import enUS from "./locales/en-US";
import zhCN from "./locales/zh-CN";
import type { PipelineStageDefinition } from "./api/types";
import {
  createTestApp,
  defaultMockHandler,
  installFetchMock,
  mountAt,
} from "./test/helpers";
import {
  analyzePipelineWarnings,
  buildSwimlaneDiffColumns,
  computeConnectorPaths,
  createSmartStageDefault,
  deriveSlugFromName,
  generateUniqueStageId,
  groupStagesIntoColumns,
} from "./utils/pipelineSwimlane";

function createTestI18n() {
  return createI18n({
    legacy: false,
    locale: "zh-CN",
    fallbackLocale: "en-US",
    messages: { "zh-CN": zhCN, "en-US": enUS },
  });
}

describe("pipelineSwimlane pure helpers", () => {
  it("groups contiguous recall stages sharing parallel_group into one column", () => {
    const stages: PipelineStageDefinition[] = [
      { stage_id: "q", kind: "rule_hook", hook: "pre_recall" },
      { stage_id: "p1", kind: "recall", provider: "adapter", parallel_group: "main_recall" },
      { stage_id: "p2", kind: "recall", provider: "adapter_broad", parallel_group: "main_recall" },
      { stage_id: "f", kind: "fusion", provider: "rrf" },
    ];
    const cols = groupStagesIntoColumns(stages);
    expect(cols).toHaveLength(3);
    expect(cols[1]?.parallelGroup).toBe("main_recall");
    expect(cols[1]?.stages.map((s) => s.stage.stage_id)).toEqual(["p1", "p2"]);
  });

  it("computes fan-out and fan-in SVG bezier paths", () => {
    const fanOut = computeConnectorPaths(1, 2, 230, false);
    expect(fanOut.paths).toHaveLength(2);
    expect(fanOut.paths[0]).toMatch(/^M 0 .* C /);
    const fanIn = computeConnectorPaths(2, 1, 230, false);
    expect(fanIn.paths).toHaveLength(2);
  });

  it("builds diff columns identifying added, modified, removed, and unchanged stages", () => {
    const base: PipelineStageDefinition[] = [
      { stage_id: "q", kind: "rule_hook", hook: "pre_recall" },
      { stage_id: "fuse", kind: "fusion", provider: "rrf", config: { rrf_k: 60 } },
      { stage_id: "old_rank", kind: "rank", provider: "baseline" },
    ];
    const cand: PipelineStageDefinition[] = [
      { stage_id: "q", kind: "rule_hook", hook: "pre_recall" },
      { stage_id: "fuse", kind: "fusion", provider: "rrf", config: { rrf_k: 45 } },
      { stage_id: "rerank", kind: "rerank", provider: "bge" },
    ];
    const cols = buildSwimlaneDiffColumns(base, cand);
    const flat = cols.flatMap((c) => c.items);
    expect(flat.find((i) => i.stage_id === "q")?.status).toBe("unchanged");
    expect(flat.find((i) => i.stage_id === "fuse")).toMatchObject({
      status: "modified",
      changedFields: ["config"],
    });
    expect(flat.find((i) => i.stage_id === "old_rank")?.status).toBe("removed");
    expect(flat.find((i) => i.stage_id === "rerank")?.status).toBe("added");
  });

  it("generates unique semantic stage IDs and smart prefilled defaults", () => {
    expect(generateUniqueStageId("recall", [], { provider: "adapter" })).toBe("primary_recall");
    expect(generateUniqueStageId("recall", ["primary_recall"], { provider: "adapter" })).toBe(
      "primary_recall_2",
    );
    expect(generateUniqueStageId("recall", [], { provider: "adapter_broad" })).toBe("broad_recall");
    expect(generateUniqueStageId("fusion", [])).toBe("recall_fusion");

    const adMix = createSmartStageDefault("ad_mix", []);
    expect(adMix.config).toEqual({ slots: [2, 5], max_ads: 2 });
    expect(adMix.failure_policy).toBe("fail_open");

    const hook = createSmartStageDefault("rule_hook", [], { hook: "pre_recall" });
    expect(hook.stage_id).toBe("query_rules");
    expect(hook.timeout_ms).toBeUndefined();
    expect(hook.config).toBeUndefined();
  });

  it("reports misplaced pre_recall, missing hook, parallel without fusion, and duplicates", () => {
    const warnings = analyzePipelineWarnings(
      [
        { stage_id: "r1", kind: "recall", provider: "adapter", parallel_group: "g" },
        { stage_id: "r1", kind: "recall", provider: "adapter_broad", parallel_group: "g" },
        { stage_id: "late_pre", kind: "rule_hook", hook: "pre_recall" },
      ],
      ["finalize"],
    );
    const codes = warnings.map((w) => w.code);
    expect(codes).toContain("duplicate_stage_id");
    expect(codes).toContain("misplaced_pre_recall");
    expect(codes).toContain("missing_required_hook");
    expect(codes).toContain("parallel_recall_without_fusion");
  });

  it("derives kebab-case slugs from ASCII names or falls back to template", () => {
    expect(deriveSlugFromName("Semantic Rerank V2")).toBe("semantic-rerank-v2");
    expect(deriveSlugFromName("多路召回管线", "multi-recall-fusion")).toBe(
      "multi-recall-fusion-custom",
    );
    expect(deriveSlugFromName("中文管线")).toBe("custom-pipeline");
  });
});

describe("PipelineSwimlane component", () => {
  const sampleStages: PipelineStageDefinition[] = [
    { stage_id: "query_rules", kind: "rule_hook", hook: "pre_recall" },
    { stage_id: "primary_recall", kind: "recall", provider: "adapter", parallel_group: "main_recall" },
    { stage_id: "broad_recall", kind: "recall", provider: "adapter_broad", parallel_group: "main_recall", failure_policy: "fail_open" },
    { stage_id: "recall_fusion", kind: "fusion", provider: "rrf", config: { rrf_k: 60 } },
    { stage_id: "finalize_rules", kind: "rule_hook", hook: "finalize" },
  ];

  it("renders edit mode with parallel lane, add-parallel button, and SVG connectors", async () => {
    const wrapper = mount(PipelineSwimlane, {
      props: { stages: sampleStages, mode: "edit", selectedStageId: "recall_fusion" },
      global: { plugins: [createTestI18n()] },
    });
    expect(wrapper.find('[data-test="swimlane-parallel-main_recall"]').exists()).toBe(true);
    expect(wrapper.findAll("svg.sw-connector path").length).toBeGreaterThanOrEqual(4);
    await wrapper.find('[data-test="swimlane-add-parallel-recall"]').trigger("click");
    expect(wrapper.emitted("addParallelRecall")?.[0]?.[0]).toMatchObject({
      parallelGroup: "main_recall",
    });
  });

  it("renders trace mode preserving sandbox-stage-trace-<stageId> selectors", () => {
    const wrapper = mount(PipelineSwimlane, {
      props: {
        stages: sampleStages,
        mode: "trace",
        traces: [
          { stage_id: "query_rules", kind: "rule_hook", status: "ok", duration_ms: 1, input_count: 0, output_count: 0 },
          { stage_id: "broad_recall", kind: "recall", status: "failed_open", duration_ms: 350, input_count: 0, output_count: 0, parallel_group: "main_recall", warning_code: "STAGE_FAILED_OPEN" },
        ],
      },
      global: { plugins: [createTestI18n()] },
    });
    expect(wrapper.find('[data-test="sandbox-stage-trace-query_rules"]').text()).toContain("正常");
    expect(wrapper.find('[data-test="sandbox-stage-trace-broad_recall"]').text()).toContain(
      "失败已放行",
    );
  });

  it("renders diff mode highlighting added and modified nodes", () => {
    const nextStages = [
      ...sampleStages.slice(0, 3),
      { stage_id: "recall_fusion", kind: "fusion" as const, provider: "rrf", config: { rrf_k: 45 } },
      { stage_id: "semantic_rerank", kind: "rerank" as const, provider: "bge-semantic-rerank" },
      sampleStages[4]!,
    ];
    const wrapper = mount(PipelineSwimlane, {
      props: { stages: nextStages, baselineStages: sampleStages, mode: "diff" },
      global: { plugins: [createTestI18n()] },
    });
    expect(wrapper.find('[data-test="swimlane-diff-node-recall_fusion"]').text()).toContain("已修改");
    expect(wrapper.find('[data-test="swimlane-diff-node-semantic_rerank"]').text()).toContain("新增");
    // Parallel label sits directly inside .sw-col (not inside centered .sw-col__stack)
    const parallelLabel = wrapper.find(".sw-parallel-label");
    expect(parallelLabel.exists()).toBe(true);
    expect(parallelLabel.element.parentElement?.classList.contains("sw-col")).toBe(true);
    // Stack height matches lane height so single-row nodes align with SVG bezier midpoints
    const stackEl = wrapper.find(".sw-col__stack").element as HTMLElement;
    expect(stackEl.style.height).not.toBe("");

    // Baseline-less v1 release renders all nodes as added
    const v1Wrapper = mount(PipelineSwimlane, {
      props: { stages: sampleStages.slice(0, 2), baselineStages: [], mode: "diff" },
      global: { plugins: [createTestI18n()] },
    });
    expect(v1Wrapper.find('[data-test="swimlane-diff-node-query_rules"]').text()).toContain("新增");
    expect(v1Wrapper.find('[data-test="swimlane-diff-node-primary_recall"]').text()).toContain("新增");
  });

  it("renders trace hook rule counts and omits placeholder dash when provider is absent", () => {
    const wrapper = mount(PipelineSwimlane, {
      props: {
        stages: [
          { stage_id: "query_rules", kind: "rule_hook", hook: "pre_recall" },
          { stage_id: "custom_rank", kind: "rank" },
        ],
        mode: "trace",
        hookRuleCounts: { pre_recall: { main: 2, overlay: 0, total: 2 } },
        traces: [
          { stage_id: "query_rules", kind: "rule_hook", status: "ok", duration_ms: 1, input_count: 0, output_count: 0 },
          { stage_id: "custom_rank", kind: "rank", status: "ok", duration_ms: 5, input_count: 10, output_count: 10 },
        ],
      },
      global: { plugins: [createTestI18n()] },
    });
    expect(wrapper.find('[data-test="sandbox-stage-trace-query_rules"]').text()).toContain("2 条生效规则");
    expect(wrapper.find('[data-test="sandbox-stage-trace-custom_rank"] .sw-node__provider').exists()).toBe(false);
  });

  it("renders readonly mode with hook rule counts and emits drilldownHook", async () => {
    const wrapper = mount(PipelineSwimlane, {
      props: {
        stages: sampleStages,
        mode: "readonly",
        compact: true,
        hookRuleCounts: { pre_recall: { main: 2, overlay: 1, total: 3 } },
      },
      global: { plugins: [createTestI18n()] },
    });
    const hookNode = wrapper.find('[data-test="pipeline-editor-stage-0"]');
    expect(hookNode.text()).toContain("Main 2 / Overlay 1");
    await hookNode.trigger("click");
    expect(wrapper.emitted("drilldownHook")?.[0]).toEqual(["pre_recall"]);
  });
});

describe("RulesPipelineDetailPage swimlane & structured stage inspector", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  function mockDetailApi(stages: PipelineStageDefinition[]) {
    let savedBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/rules/pipeline/profiles/rpp_test" && method === "GET") {
        return {
          body: {
            id: "rpp_test",
            project_id: "proj_1",
            slug: "multi-test",
            name: "Multi Recall Test",
            description: "Test profile",
            active_version: "pl-multi-test-v1",
            is_default: false,
            draft_version: "pl-multi-test-v2",
            next_seq: 2,
            draft: {
              schema_version: "1.0",
              pipeline_id: "multi-test",
              pipeline_version: "pl-multi-test-v2",
              budget: { timeout_ms: 900, max_candidates: 150 },
              stages,
            },
            created_at: "2026-12-20T00:00:00.000Z",
            updated_at: "2026-12-20T00:00:00.000Z",
          },
        };
      }
      if (url === "/api/rules/pipeline/profiles/rpp_test" && method === "PATCH") {
        savedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          body: {
            id: "rpp_test",
            project_id: "proj_1",
            slug: "multi-test",
            name: "Multi Recall Test",
            description: "Test profile",
            active_version: "pl-multi-test-v1",
            is_default: false,
            draft_version: "pl-multi-test-v2",
            next_seq: 2,
            draft: {
              schema_version: "1.0",
              pipeline_id: "multi-test",
              pipeline_version: "pl-multi-test-v2",
              stages: savedBody.stages,
            },
            created_at: "2026-12-20T00:00:00.000Z",
            updated_at: "2026-12-20T00:00:00.000Z",
          },
        };
      }
      if (url.startsWith("/api/rules/pipeline/catalog")) {
        return {
          body: {
            source: "builtin",
            default_profile: "default",
            profiles: [],
            stage_kinds: ["recall", "fusion", "rank", "rerank", "ad_mix", "rule_hook"],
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
              { kind: "recall", builtin: ["adapter", "adapter_broad"], external: [] },
              { kind: "fusion", builtin: ["rrf", "weighted", "max_score"], external: [] },
              { kind: "rank", builtin: ["baseline"], external: ["rest_json"] },
              { kind: "rerank", builtin: [], external: ["rest_json"] },
              { kind: "ad_mix", builtin: [], external: ["rest_json"] },
            ],
            config_source: "gateway_yaml",
          },
        };
      }
      if (url === "/api/rules/pipeline/profiles/rpp_test/versions") {
        return { body: { items: [] } };
      }
      if (url === "/api/rules/rulesets" || url.startsWith("/api/rules/rulesets?")) {
        return {
          body: {
            items: [
              {
                id: "rs_main",
                slug: "main",
                name: "Main Rules",
                kind: "main",
                active_ruleset_version: "rp-main-v1",
                next_seq: 1,
                rule_count: 1,
                created_at: "",
                updated_at: "",
              },
            ],
          },
        };
      }
      if (url === "/api/rules/rulesets/rs_main/rules") {
        return {
          body: {
            items: [
              {
                id: "rul_1",
                type: "rewrite",
                match: { mode: "exact", pattern: "防晒冰袖男" },
                priority: 99,
                payload: { target_query: "冰袖" },
              },
            ],
          },
        };
      }
      return defaultMockHandler(url);
    });
    return () => savedBody;
  }

  it("hides budget inputs and rule_hook execution fields while previewing active Main rules", async () => {
    mockDetailApi([
      { stage_id: "query_rules", kind: "rule_hook", hook: "pre_recall" },
      { stage_id: "primary_recall", kind: "recall", provider: "adapter" },
      { stage_id: "finalize_rules", kind: "rule_hook", hook: "finalize" },
    ]);
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/pipelines/rpp_test");
    await flushPromises();

    // No pipeline-level budget inputs exist in the editor UI.
    expect(wrapper.text()).not.toContain("总超时预算");
    expect(wrapper.text()).not.toContain("总候选数预算");

    // Initially selected node is query_rules (rule_hook): shows active Main rule preview,
    // hides timeout, max_candidates, tunables, and raw JSON disclosure.
    const inspector = wrapper.find('[data-test="pipeline-stage-inspector"]');
    expect(inspector.find('[data-test="inspector-hook-rules-section"]').text()).toContain("防晒冰袖男");
    expect(inspector.text()).not.toContain("A/B 实验可调参数");
    expect(inspector.text()).not.toContain("高级 / 扩展 Config JSON");
    expect(inspector.text()).not.toContain("超时");
    expect(inspector.text()).not.toContain("最大候选");
  });

  it("auto-groups parallel recall, auto-inserts RRF fusion, exposes presets, and prefills ad_mix", async () => {
    const getSaved = mockDetailApi([
      { stage_id: "query_rules", kind: "rule_hook", hook: "pre_recall" },
      { stage_id: "primary_recall", kind: "recall", provider: "adapter" },
      { stage_id: "baseline_rank", kind: "rank", provider: "baseline" },
    ]);
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/pipelines/rpp_test");
    await flushPromises();

    // Click "+ 添加并行召回路" on primary_recall column -> auto-creates broad_recall + recall_fusion.
    await wrapper.find('[data-test="swimlane-add-parallel-recall"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="swimlane-parallel-main_recall"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("recall_fusion");

    // Select recall_fusion -> verify rrf_k, upstream branch weights, and preset toggle.
    const fusionNode = wrapper
      .findAll('[data-test^="pipeline-editor-stage-"]')
      .find((el) => el.text().includes("recall_fusion"));
    expect(fusionNode).toBeDefined();
    await fusionNode!.trigger("click");
    await flushPromises();

    const inspector = wrapper.find('[data-test="pipeline-stage-inspector"]');
    expect(inspector.find('[data-test="inspector-fusion-rrf-k"]').exists()).toBe(true);
    expect(inspector.text()).toContain("primary_recall");
    expect(inspector.text()).toContain("broad_recall");
    const rrfPreset = inspector.find('[data-test="inspector-preset-rrf_k"]');
    expect(rrfPreset.exists()).toBe(true);

    // Move baseline_rank left across the parallel recall group (must NOT split main_recall).
    const rankMoveLeft = wrapper
      .findAll('[data-test^="pipeline-editor-stage-"]')
      .find((el) => el.text().includes("baseline_rank"))!
      .find('[data-test^="pipeline-stage-up-"]');
    await rankMoveLeft.trigger("click");
    await flushPromises();

    // Insert ad_mix stage at end and verify prefilled slots [2, 5] & max_ads = 2.
    await wrapper.find('[data-test="swimlane-insert-end"]').trigger("click");
    await flushPromises();
    const adMixOpt = document.body.querySelector('[data-test="swimlane-insert-option-ad_mix"]') ??
      document.body.querySelectorAll(".sw-insert-menu__item")[7];
    expect(adMixOpt).not.toBeNull();
    (adMixOpt as HTMLElement).click();
    await flushPromises();
    expect(wrapper.find('[data-test="inspector-ad-max-ads"]').exists()).toBe(true);
    const maxAdsEl = wrapper.find('[data-test="inspector-ad-max-ads"]');
    const maxAdsInput =
      maxAdsEl.element.tagName === "INPUT" ? maxAdsEl : maxAdsEl.find("input");
    expect((maxAdsInput.element as HTMLInputElement).value).toBe("2");
    expect(wrapper.find('[data-test="pipeline-stage-inspector"]').text()).toContain("#2");
    expect(wrapper.find('[data-test="pipeline-stage-inspector"]').text()).toContain("#5");

    // Save draft and verify payload stays contiguous with valid fusion + ad_mix config.
    await wrapper.find('[data-test="pipeline-save-draft"]').trigger("click");
    await flushPromises();
    const saved = getSaved();
    expect(saved).not.toBeNull();
    const savedStages = saved!.stages as PipelineStageDefinition[];
    const recallIndices = savedStages
      .map((s, i) => (s.parallel_group === "main_recall" ? i : -1))
      .filter((i) => i >= 0);
    expect(recallIndices).toHaveLength(2);
    expect(recallIndices[1]! - recallIndices[0]!).toBe(1);
    const adMixStage = savedStages.find((s) => s.kind === "ad_mix");
    expect(adMixStage?.config).toMatchObject({ slots: [2, 5], max_ads: 2 });

    // Removing one branch from a 2-branch parallel recall clears orphan parallel_group on survivor.
    const broadRemoveBtn = wrapper
      .findAll('[data-test^="pipeline-editor-stage-"]')
      .find((el) => el.text().includes("broad_recall"))!
      .find('[data-test^="pipeline-stage-remove-"]');
    await broadRemoveBtn.trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="swimlane-parallel-main_recall"]').exists()).toBe(false);
  });
});
