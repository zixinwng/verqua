import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "vue-i18n";
import SerpDiffPanel from "./components/rules/SerpDiffPanel.vue";
import enUS from "./locales/en-US";
import zhCN from "./locales/zh-CN";
import {
  createTestApp,
  defaultMockHandler,
  installFetchMock,
  mountAt,
} from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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
  });

  it("renders model offline metrics and feature importances on /rules/models/:id", async () => {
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
    expect(wrapper.text()).toContain("+12.00%");
    expect(wrapper.text()).toContain("近7天点击率");
    expect(wrapper.find('[data-test="model-launch-experiment-btn"]').exists()).toBe(true);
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
});
