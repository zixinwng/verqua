import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "vue-i18n";
import RankingEndpointOrOnnxDialog from "./components/ranking/RankingEndpointOrOnnxDialog.vue";
import SerpDiffPanel from "./components/rules/SerpDiffPanel.vue";
import enUS from "./locales/en-US";
import zhCN from "./locales/zh-CN";
import { createTestApp, defaultMockHandler, installFetchMock, mountAt, controlValue } from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

const SAMPLE_MODEL = {
  id: "rkm_1",
  tenant_id: "tenant-1",
  project_id: "proj_demo_main",
  name: "Main Search GMV Ranker",
  slug: "gmv-ranker",
  description: "Auto-LTR LightGBM",
  source_type: "auto_ltr",
  framework: "lightgbm",
  objective_preset: "gmv",
  active_version_id: "rmv_1",
  latest_version: {
    id: "rmv_1",
    tenant_id: "tenant-1",
    model_id: "rkm_1",
    version: "v1",
    artifact_format: "onnx",
    artifact_uri: null,
    artifact_sha256: "abcdef0123456789",
    has_artifact_blob: true,
    feature_schema: [{ name: "ctr_7d", label: "近7天点击率" }],
    metrics: {
      ndcg_5: 0.78,
      ndcg_10: 0.84,
      baseline_ndcg_10: 0.75,
      mrr: 0.69,
      auc_ctr: 0.81,
      auc_cvr: 0.79,
      expected_gmv_lift: 12.0,
      feature_importances: [{ name: "ctr_7d", label: "近7天点击率", importance: 0.42 }],
    },
    training_job_id: "rtj_1",
    status: "ready",
    created_by: "u1",
    created_at: "2026-12-25T00:00:00.000Z",
  },
  created_by: "u1",
  created_at: "2026-12-25T00:00:00.000Z",
  updated_at: "2026-12-25T00:00:00.000Z",
};

const SAMPLE_ENDPOINT = {
  id: "rke_1",
  tenant_id: "tenant-1",
  project_id: "proj_demo_main",
  name: "DeepFM Service",
  slug: "deepfm-v1",
  stage_kind: "rank",
  provider_mode: "verqua_ranker",
  endpoint_url: "https://ranker.internal/v1/score",
  has_auth_secret: true,
  timeout_ms: 150,
  failure_policy: "fail_open",
  feature_fields: ["sales_30d", "ctr_7d"],
  transform_config: {},
  bound_model_id: "rkm_1",
  bound_version_id: "rmv_1",
  status: "active",
  last_health_status: "healthy",
  last_latency_ms: 12,
  last_checked_at: "2026-12-25T00:00:00.000Z",
  created_by: "u1",
  created_at: "2026-12-25T00:00:00.000Z",
  updated_at: "2026-12-25T00:00:00.000Z",
};

describe("ranking models console & closed-loop UI", () => {
  it("renders ranking models and endpoints on /rules/models", async () => {
    installFetchMock((url) => {
      if (url.includes("/ranking/models")) return { body: { items: [SAMPLE_MODEL] } };
      if (url.includes("/ranking/endpoints")) return { body: { items: [SAMPLE_ENDPOINT] } };
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/models");

    expect(wrapper.find('[data-test="rules-ranking-models-page"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("Main Search GMV Ranker");
    expect(wrapper.text()).toContain("0.8400");
    expect(wrapper.find('[data-test="ranking-train-btn"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="ranking-register-btn"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="ranking-export-dataset-btn"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="ranking-kpi-row"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="ranking-kpi-row"]').text()).toContain("已注册模型数");
    expect(wrapper.find('[data-test="ranking-kpi-row"]').text()).toContain("平均推理延迟");
    expect(wrapper.text()).toContain("DeepFM Service");
    expect(wrapper.text()).toContain("150ms · Fail-Open 降级");
  });

  it("renders model offline metrics, feature importances and version actions on /rules/models/:id", async () => {
    installFetchMock((url) => {
      if (url.includes("/api/platform/ranking/models/rkm_1")) {
        return {
          body: {
            item: SAMPLE_MODEL,
            versions: [SAMPLE_MODEL.latest_version],
            training_jobs: [],
            bound_endpoints: [SAMPLE_ENDPOINT],
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/models/rkm_1");

    expect(wrapper.find('[data-test="rules-ranking-model-detail-page"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("0.8400");
    expect(wrapper.text()).toContain("0.7900");
    expect(wrapper.text()).toContain("+12.00%");
    expect(wrapper.text()).toContain("近7天点击率");
    expect(wrapper.find('[data-test="model-auc-cvr"]').text()).toContain("AUC (CVR)");
    expect(wrapper.find('[data-test="model-launch-experiment-btn"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="model-version-active-badge"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="model-version-download-rmv_1"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="model-deploy-wizard-btn"]').exists()).toBe(true);
  });

  it("prefills ranking-model experiment context and links bound pipeline from model detail", async () => {
    const versionTwo = {
      ...SAMPLE_MODEL.latest_version,
      id: "rmv_2",
      version: "v2",
      artifact_format: "lightgbm_txt",
      has_artifact_blob: false,
      metrics: { ...SAMPLE_MODEL.latest_version!.metrics, ndcg_10: 0.91, auc_cvr: 0.84 },
    };
    const detailModel = { ...SAMPLE_MODEL, active_version_id: "rmv_1" };
    const patchCalls: Array<{ url: string; method: string; body: unknown }> = [];
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.includes("/api/platform/ranking/models/rkm_1") && method === "GET") {
        return {
          body: {
            item: detailModel,
            versions: [SAMPLE_MODEL.latest_version, versionTwo],
            training_jobs: [
              {
                id: "rtj_queued",
                tenant_id: "tenant-1",
                project_id: "proj_demo_main",
                model_id: "rkm_1",
                config: {},
                dataset_stats: {},
                status: "queued",
                progress_pct: 0,
                logs_tail: null,
                result_version_id: null,
                error_message: null,
                created_by: "u1",
                created_at: "2026-12-25T00:00:00.000Z",
                finished_at: null,
              },
            ],
            bound_endpoints: [SAMPLE_ENDPOINT],
            bound_pipelines: [
              {
                profile_id: "rpp_demo_ltr_gmv",
                profile_slug: "ltr-gmv-rank",
                profile_name: "GMV 精排 + 语义重排管线",
                pipeline_version: "pl-ltr-gmv-rank-v1",
                status: "published_experiment",
                endpoint_slugs: ["deepfm-v1"],
              },
            ],
            trainer_configured: false,
          },
        };
      }
      if (url.includes("/api/platform/ranking/models/rkm_1") && method === "PATCH") {
        patchCalls.push({ url, method, body: init.body ? JSON.parse(String(init.body)) : null });
        return { body: { item: { ...detailModel, active_version_id: "rmv_2" } } };
      }
      if (url.includes("/api/rules/eligible-options")) {
        return {
          body: {
            pipelines: [
              {
                profile_id: "rpp_demo_ltr_gmv",
                slug: "ltr-gmv-rank",
                name: "GMV 精排 + 语义重排管线",
                version: "pl-ltr-gmv-rank-v1",
                status: "published_experiment",
                is_system_preset: false,
                is_default: false,
                tunables_by_stage: {},
              },
            ],
            rulesets: [],
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/models/rkm_1");

    const trainerAlert = wrapper.find('[data-test="model-trainer-alert"]');
    expect(trainerAlert.exists()).toBe(true);
    expect(trainerAlert.text()).toContain("docker run ghcr.io/verqua/verqua-trainer:latest");
    expect(wrapper.find('[data-test="model-training-jobs-table"]').text()).toContain("排队中");

    // 4 standard ElTabs, model config summary, and bindings tab with endpoints & pipelines.
    const tabs = wrapper.find('[data-test="ranking-model-detail-tabs"]');
    expect(tabs.exists()).toBe(true);
    expect(tabs.classes()).toContain("el-tabs");
    const configSummary = wrapper.find('[data-test="model-config-summary"]');
    expect(configSummary.text()).toContain("gmv-ranker");
    expect(configSummary.text()).toContain("lightgbm");
    await wrapper.find('[data-test="ranking-model-tab-bindings"]').trigger("click");
    await flushPromises();
    expect(ctx.router.currentRoute.value.query.tab).toBe("bindings");
    expect(wrapper.find('[data-test="model-bound-endpoints"]').text()).toContain("DeepFM Service");
    expect(wrapper.find('[data-test="model-bound-endpoints"]').text()).toContain("deepfm-v1");
    expect(wrapper.find('[data-test="model-bound-pipelines"]').text()).toContain("GMV 精排 + 语义重排管线");
    expect(
      wrapper.find('[data-test="model-bound-pipeline-link-rpp_demo_ltr_gmv"]').attributes("href"),
    ).toBe("/rules/pipelines/rpp_demo_ltr_gmv");

    await wrapper.find('[data-test="model-version-activate-rmv_2"]').trigger("click");
    await flushPromises();
    expect(patchCalls).toHaveLength(1);
    expect(patchCalls[0]!.body).toEqual({ active_version_id: "rmv_2" });

    await wrapper.find('[data-test="model-launch-experiment-btn"]').trigger("click");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/experiments/list");
    expect(ctx.router.currentRoute.value.query).toMatchObject({
      create: "1",
      project_id: "proj_demo_main",
      model_id: "rkm_1",
      model_name: "Main Search GMV Ranker",
      model_slug: "gmv-ranker",
      endpoint_slug: "deepfm-v1",
      pipeline_profile: "ltr-gmv-rank",
      pipeline_version: "pl-ltr-gmv-rank-v1",
    });
    expect(wrapper.text()).toContain("关联排序模型");
    expect(wrapper.text()).toContain("Main Search GMV Ranker");
    expect(wrapper.text()).toContain("ltr-gmv-rank::pl-ltr-gmv-rank-v1");
    const nameRoot = wrapper.find('[data-test="experiment-name"]');
    expect(nameRoot.exists()).toBe(true);
    const nameInput = (
      nameRoot.element.tagName === "INPUT" ? nameRoot.element : nameRoot.find("input").element
    ) as HTMLInputElement;
    expect(nameInput.value).toBe("排序模型实验：Main Search GMV Ranker");
    const pipelineRoot = wrapper.find('[data-test="experiment-variant-pipeline-profile-1"]');
    expect(pipelineRoot.exists()).toBe(true);
    expect(controlValue(wrapper, "experiment-variant-pipeline-profile-1")).toBe(
      "ltr-gmv-rank::pl-ltr-gmv-rank-v1",
    );
    const controlPipelineField = wrapper.find('[data-test="experiment-variant-pipeline-0"]');
    expect(controlPipelineField.text()).toContain("更换实验管线");
    expect(controlPipelineField.text()).toContain("当前复用线上管线");
    expect(
      wrapper.find('[data-test="experiment-variant-pipeline-profile-0"]').exists(),
    ).toBe(false);
    expect(wrapper.find('[data-test="experiment-variant-pipeline-1"]').text()).not.toContain(
      "复用线上管线",
    );
  });

  it("shows bind/deploy endpoint CTA when a model has no bound endpoint", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.includes("/api/platform/ranking/models/rkm_1") && method === "GET") {
        return {
          body: {
            item: SAMPLE_MODEL,
            versions: [SAMPLE_MODEL.latest_version],
            training_jobs: [],
            bound_endpoints: [],
            bound_pipelines: [],
            trainer_configured: true,
          },
        };
      }
      if (url.includes("/api/platform/projects/proj_demo_main/ranking/models") && method === "GET") {
        return { body: { items: [SAMPLE_MODEL] } };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/models/rkm_1");
    expect(wrapper.find('[data-test="model-deploy-wizard-btn"]').exists()).toBe(false);
    const bindButton = wrapper.find('[data-test="model-bind-endpoint-btn"]');
    expect(bindButton.exists()).toBe(true);
    await bindButton.trigger("click");
    await flushPromises();
    const dialog = wrapper.find('[data-test="ranking-register-dialog"]');
    expect(dialog.exists()).toBe(true);
    expect(dialog.text()).toContain("绑定排序模型（可选）");
    expect(dialog.text()).toContain("Main Search GMV Ranker (gmv-ranker)");
  });

  it("submits bound model on endpoint creation and supports bound version selector", async () => {
    const endpointBodies: Array<Record<string, unknown>> = [];
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.includes("/api/platform/projects/proj_demo_main/ranking/models") && method === "GET") {
        return { body: { items: [SAMPLE_MODEL] } };
      }
      if (url.includes("/api/platform/ranking/models/rkm_1") && method === "GET") {
        return {
          body: {
            item: SAMPLE_MODEL,
            versions: [SAMPLE_MODEL.latest_version],
            training_jobs: [],
            bound_endpoints: [],
          },
        };
      }
      if (
        url.includes("/api/platform/projects/proj_demo_main/ranking/endpoints") &&
        method === "POST"
      ) {
        endpointBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return {
          status: 201,
          body: { item: { ...SAMPLE_ENDPOINT, bound_model_id: "rkm_1" } },
        };
      }
      return defaultMockHandler(url);
    });
    const i18n = createI18n({
      legacy: false,
      locale: "zh-CN",
      messages: { "zh-CN": zhCN, "en-US": enUS },
    });
    const wrapper = mount(RankingEndpointOrOnnxDialog, {
      global: { plugins: [i18n] },
      props: {
        modelValue: true,
        projectId: "proj_demo_main",
        initialModelId: "rkm_1",
      },
    });
    await flushPromises();
    const findInput = (testId: string) => {
      const root = wrapper.find(`[data-test="${testId}"]`);
      expect(root.exists()).toBe(true);
      return root.element.tagName === "INPUT" ? root : root.find("input");
    };
    await findInput("endpoint-name-input").setValue("Bound Ranker");
    await findInput("endpoint-url-input").setValue("http://ranker.internal/v1/score");
    await wrapper.find('[data-test="save-endpoint-btn"]').trigger("click");
    await flushPromises();
    expect(endpointBodies).toHaveLength(1);
    expect(endpointBodies[0]).toMatchObject({
      name: "Bound Ranker",
      endpoint_url: "http://ranker.internal/v1/score",
      bound_model_id: "rkm_1",
      bound_version_id: null,
    });
  });

  it("shows endpoint configuration hint in sandbox when no active endpoints exist", async () => {
    installFetchMock((url) => {
      if (url.includes("/ranking/endpoints")) return { body: { items: [] } };
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/sandbox");
    await flushPromises();
    expect(wrapper.find('[data-test="sandbox-ranking-model-field"]').exists()).toBe(false);
    const hint = wrapper.find('[data-test="sandbox-ranking-endpoints-empty"]');
    expect(hint.exists()).toBe(true);
    expect(wrapper.find('[data-test="sandbox-configure-models-link"]').attributes("href")).toBe(
      "/rules/models?tab=endpoints",
    );
  });

  it("shows a yellow fail-open warning when the candidate ranking model degrades", async () => {
    const previewBodies: Array<Record<string, unknown>> = [];
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.includes("/ranking/endpoints") && method === "GET") {
        return { body: { items: [SAMPLE_ENDPOINT] } };
      }
      if (url === "/api/rules/sandbox/preview" && method === "POST") {
        previewBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return {
          body: {
            result: {
              pipeline_id: "sandbox-model-preview",
              pipeline_version: "pl-sandbox-model-v1",
              effective_query: "蓝牙音箱",
              expanded_queries: [],
              items: [],
              blocked_item_ids: [],
              warnings: [],
              stage_traces: [
                {
                  stage_id: "candidate_rank",
                  kind: "rank",
                  status: "failed_open",
                  duration_ms: 1500,
                  input_count: 10,
                  output_count: 10,
                  warning_code: "provider_failed",
                },
              ],
            },
            before_items: [],
            conflicts: { blocking: [], warnings: [], conflicts: [] },
            applied_rulesets: [],
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/sandbox");
    await flushPromises();
    const select = wrapper.find('[data-test="sandbox-ranking-endpoint-select"]');
    expect(select.exists()).toBe(true);
    await select.trigger("click");
    await flushPromises();
    const option = Array.from(document.body.querySelectorAll(".el-select-dropdown__item")).find(
      (element) => element.textContent?.includes("deepfm-v1"),
    );
    expect(option).toBeTruthy();
    option!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await flushPromises();
    await wrapper.find('[data-test="sandbox-query"]').setValue("蓝牙音箱");
    await wrapper.find('[data-test="sandbox-run"]').trigger("click");
    await flushPromises();
    expect(previewBodies).toHaveLength(1);
    expect(previewBodies[0]).toMatchObject({
      ranking_endpoint_slug: "deepfm-v1",
      ranking_stage_kind: "rank",
    });
    const alert = wrapper.find('[data-test="sandbox-model-fail-open-alert"]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain("deepfm-v1");
    expect(alert.text()).toContain("Fail-Open");
  });

  it("renders ranking sub_scores chips in SerpDiffPanel after column", () => {
    const i18n = createI18n({
      legacy: false,
      locale: "zh-CN",
      messages: { "zh-CN": zhCN, "en-US": enUS },
    });
    const wrapper = mount(SerpDiffPanel, {
      global: { plugins: [i18n] },
      props: {
        queries: [
          {
            query: "headphones",
            effective_query: "headphones",
            expanded_queries: [],
            items: [
              {
                item_id: "sku_1",
                title: "Sony XM5",
                category: "headphones",
                brand: "Sony",
                shop_id: "s1",
                price: 2199,
                image_url: "",
                before_rank: 2,
                after_rank: 1,
                movement: "up",
                rank_delta: 1,
                before_score: 0.5,
                after_score: 0.91,
                score_delta: 0.41,
                sub_scores: { ctr: 0.18, cvr: 0.05 },
                matched_rules: [],
              },
            ],
            blocked_items: [],
            matched_rules: [],
            conflicts: { blocking: [], warnings: [], conflicts: [] },
            warnings: [],
            policy_blocked: false,
          },
        ],
      },
    });
    const chips = wrapper.find('[data-test="serp-item-sub-scores"]');
    expect(chips.exists()).toBe(true);
    expect(chips.text()).toContain("ctr: 0.180");
    expect(chips.text()).toContain("cvr: 0.050");
  });
  it("endpoint dialog sends supports_personalization and profile_fields whitelist on create", async () => {
    const endpointBodies: Array<Record<string, unknown>> = [];
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.includes("/ranking/models")) return { body: { items: [] } };
      if (url.includes("/ranking/endpoints") && method === "POST") {
        endpointBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return { body: { item: { id: "re_new" } }, status: 201 };
      }
      if (url.includes("/connectors")) return { body: { items: [] } };
      return defaultMockHandler(url);
    });
    const i18n = createI18n({
      legacy: false,
      locale: "zh-CN",
      messages: { "zh-CN": zhCN, "en-US": enUS },
    });
    const wrapper = mount(RankingEndpointOrOnnxDialog, {
      global: { plugins: [i18n] },
      props: { modelValue: true, projectId: "proj_demo_main" },
      attachTo: document.body,
    });
    await flushPromises();
    const root = wrapper.find('[data-test="endpoint-name-input"]');
    await (root.element.tagName === "INPUT" ? root : root.find("input")).setValue("Personalized Rerank");
    const urlRoot = wrapper.find('[data-test="endpoint-url-input"]');
    await (urlRoot.element.tagName === "INPUT" ? urlRoot : urlRoot.find("input")).setValue("https://pers.example.com/v1/score");

    const sw = wrapper.find('[data-test="endpoint-supports-personalization-switch"]');
    expect(sw.exists()).toBe(true);
    await sw.trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="endpoint-profile-fields-input"]').exists()).toBe(true);
    const pfRoot = wrapper.find('[data-test="endpoint-profile-fields-input"]');
    await (pfRoot.element.tagName === "INPUT" ? pfRoot : pfRoot.find("input")).setValue("preferred_brands,price_band");
    await flushPromises();

    await wrapper.find('[data-test="save-endpoint-btn"]').trigger("click");
    await flushPromises();
    expect(endpointBodies).toHaveLength(1);
    expect(endpointBodies[0]).toMatchObject({
      supports_personalization: true,
      profile_fields: ["preferred_brands", "price_band"],
    });
    wrapper.unmount();
  });


});
