import { getDemoCatalog, getDemoProduct } from "@verqua/demo-search";

export const DEMO_TENANT_SLUG = "demo";
export const DEMO_TENANT_NAME = "Verqua Demo";
export const DEMO_TENANT_ID = "ten_demo";
export const DEMO_ADMIN_EMAIL = "admin@verqua.dev";
export const DEMO_REVIEWER_EMAIL = "reviewer@verqua.dev";
export const DEMO_ANNOTATOR_EMAIL = "annotator@verqua.dev";
export const DEMO_OPS_EMAIL = "ops@verqua.dev";
export const DEMO_PASSWORD = "verqua123";
export const DEMO_ADMIN_PASSWORD = DEMO_PASSWORD;
export const DEMO_ENABLED_MODULES = ["eval", "cases", "rules", "experiments"] as const;
export const DEMO_CONNECTOR_URL = process.env.DEMO_SEARCH_URL ?? "http://127.0.0.1:7801";

export const DEMO_USER_IDS = {
  admin: "usr_demo_admin",
  reviewer: "usr_demo_reviewer",
  annotator: "usr_demo_annotator",
  ops: "usr_demo_ops",
} as const;

export const DEMO_PROJECT_ID = "proj_demo_main";
export const DEMO_SHOP_PROJECT_ID = "proj_demo_shop";
export const DEMO_MAIN_CONNECTOR_ID = "con_demo_main";
export const DEMO_STAGING_CONNECTOR_ID = "con_demo_staging";

export const DEMO_BASELINE_ROUND_ID = "evr_demo_baseline";
export const DEMO_CANDIDATE_ROUND_ID = "evr_demo_candidate";
export const DEMO_ACTIVE_ROUND_ID = "evr_demo_active";
export const DEMO_SHOP_ROUND_ID = "evr_demo_shop_base";

export const DEMO_QUERY_SET_ID = "qs_demo_main";
export const DEMO_ZERO_SYNONYM_QUERY_SET_ID = "qs_demo_zero_synonym";
export const DEMO_SHOP_QUERY_SET_ID = "qs_demo_shop";

export const DEMO_GATE_V1_PASS_ID = "gate_demo_v1_pass";
export const DEMO_GATE_V2_FAIL_ID = "gate_demo_v2_fail";
export const DEMO_GATE_V2_RETRY_PASS_ID = "gate_demo_v2_retry_pass";
/** Backwards-compatible alias used by older callers/tests. */
export const DEMO_GATE_ID = DEMO_GATE_V1_PASS_ID;

export const DEMO_RULESET_ID = "rs_demo_main";
export const DEMO_SHOP_RULESET_ID = "rs_demo_shop";
export const DEMO_RELEASE_V1 = "rp-main-search-main-v1";
export const DEMO_RELEASE_V2 = "rp-main-search-main-v2";
export const DEMO_RELEASE_V3 = "rp-main-search-main-v3";
export const DEMO_SHOP_RELEASE_V1 = "rp-shop-search-default-v1";

export const DEMO_OV_PHONE_RULESET_ID = "rs_demo_ov_phone";
export const DEMO_OV_PHONE_RELEASE_V1 = "rp-main-search-ov-phone-v1";
export const DEMO_OV_SYNONYM_RULESET_ID = "rs_demo_ov_synonym";
export const DEMO_OV_SYNONYM_RELEASE_V1 = "rp-main-search-ov-synonym-v1";
export const DEMO_OV_CAMPAIGN_RULESET_ID = "rs_demo_ov_campaign";
export const DEMO_OV_CAMPAIGN_RELEASE_V1 = "rp-main-search-ov-campaign-v1";
export const DEMO_OV_ARCHIVED_RULESET_ID = "rs_demo_ov_archived";
export const DEMO_MERGE_BATCH_SYNONYM_ID = "mb_demo_001";

export const DEMO_PIPELINE_SEMANTIC_PROFILE_ID = "rpp_demo_semantic";
export const DEMO_PIPELINE_FAST_PROFILE_ID = "rpp_demo_fast";
export const DEMO_PIPELINE_LTR_GMV_PROFILE_ID = "rpp_demo_ltr_gmv";
export const DEMO_PIPELINE_MULTI_RECALL_PROFILE_ID = "rpp_demo_multi_recall";
export const DEMO_PIPELINE_SEMANTIC_V1 = "pl-semantic-rerank-v1";
export const DEMO_PIPELINE_SEMANTIC_V2 = "pl-semantic-rerank-v2";
export const DEMO_PIPELINE_SEMANTIC_V3 = "pl-semantic-rerank-v3";
export const DEMO_PIPELINE_FAST_V1 = "pl-fast-lexical-v1";
export const DEMO_PIPELINE_LTR_GMV_V1 = "pl-ltr-gmv-rank-v1";
export const DEMO_PIPELINE_MULTI_RECALL_V1 = "pl-multi-recall-demo-v1";
export const DEMO_PIPELINE_MULTI_RECALL_V2 = "pl-multi-recall-demo-v2";

export const DEMO_RANKING_MODEL_GMV_ID = "rkm_demo_main_gmv";
export const DEMO_RANKING_MODEL_BGE_ID = "rkm_demo_bge_rerank";
export const DEMO_RANKING_MODEL_DIN_ID = "rkm_demo_din_deep";
export const DEMO_RANKING_MODEL_SHOP_ID = "rkm_demo_shop_flagship";

export const DEMO_RANKING_VERSION_GMV_V1_ID = "rmv_demo_gmv_v1";
export const DEMO_RANKING_VERSION_GMV_V2_ID = "rmv_demo_gmv_v2";
export const DEMO_RANKING_VERSION_GMV_V3_ID = "rmv_demo_gmv_v3";
export const DEMO_RANKING_VERSION_BGE_V1_ID = "rmv_demo_bge_v1";
export const DEMO_RANKING_VERSION_BGE_V2_ID = "rmv_demo_bge_v2";
export const DEMO_RANKING_VERSION_DIN_V1_ID = "rmv_demo_din_v1";
export const DEMO_RANKING_VERSION_SHOP_V1_ID = "rmv_demo_shop_v1";

export const DEMO_RANKING_JOB_GMV_V1_ID = "rtj_demo_gmv_v1";
export const DEMO_RANKING_JOB_GMV_V3_ID = "rtj_demo_gmv_v3";
export const DEMO_RANKING_JOB_GMV_FAIL_ID = "rtj_demo_gmv_fail";
export const DEMO_RANKING_JOB_SHOP_V1_ID = "rtj_demo_shop_v1";

export const DEMO_RANKING_ENDPOINT_GMV_ID = "rke_demo_main_gmv";
export const DEMO_RANKING_ENDPOINT_BGE_ID = "rke_demo_bge_rerank";
export const DEMO_RANKING_ENDPOINT_DIN_ID = "rke_demo_din_triton";
export const DEMO_RANKING_ENDPOINT_SHOP_ID = "rke_demo_shop_flagship";

export const DEMO_LAYER_MAIN_ID = "exp_layer_demo_main";
export const DEMO_LAYER_RERANK_ID = "exp_layer_demo_rerank";
export const DEMO_LAYER_PROMO_ID = "exp_layer_demo_promo";
export const DEMO_LAYER_SHOP_ID = "exp_layer_demo_shop";

export const DEMO_EXPERIMENT_ID = "exp_demo_search_rank";
export const DEMO_RERANK_EXPERIMENT_ID = "exp_demo_rerank_guardrail";
export const DEMO_SYNONYM_EXPERIMENT_ID = "exp_demo_synonym_v1";
export const DEMO_MOBILE_BOOST_EXPERIMENT_ID = "exp_demo_mobile_boost";
export const DEMO_SHOP_EXPERIMENT_ID = "exp_demo_shop_flagship";
export const DEMO_LTR_GMV_EXPERIMENT_ID = "exp_demo_ltr_gmv_v3";

export const DEMO_CLUSTER_PHONE_CASE = "clu_demo_phone_case";
export const DEMO_CLUSTER_ZERO_SLEEVE = "clu_demo_zero_sleeve";
export const DEMO_CLUSTER_SYNONYM = "clu_demo_synonym";
export const DEMO_CLUSTER_RANKING = "clu_demo_ranking";
export const DEMO_CLUSTER_RECALL = "clu_demo_recall";
export const DEMO_CLUSTER_FAKE_BLOCK = "clu_demo_fake_block";
export const DEMO_CLUSTER_TAIL_CTR = "clu_demo_tail_ctr";
export const DEMO_CLUSTER_SHOP_001 = "clu_demo_shop_001";
export const DEMO_CLUSTER_SHOP_002 = "clu_demo_shop_002";

export const DEMO_WAREHOUSE_SOURCE_ID = "tms_demo_warehouse";
export const DEMO_REALTIME_SOURCE_ID = "tms_demo_realtime";
export const DEMO_CHANGE_ACTIVATE_ID = "chr_demo_activate_realtime";
export const DEMO_CHANGE_SYNC_ID = "chr_demo_sync_warehouse";
export const DEMO_CHANGE_REJECT_ID = "chr_demo_disable_blocklist";

export const DEMO_FINGERPRINT_FIELDS = ["title", "category", "image_url", "price"] as const;

export interface DemoSeedIds {
  tenantId: string;
  adminId: string;
  reviewerId: string;
  annotatorId: string;
  opsId: string;
}

export interface DemoSeedContext {
  ids: DemoSeedIds;
  anchor: Date;
  at: string;
  demoSearchUrl: string;
  /** Base URL used for seeded ranking endpoint URLs; defaults to demoSearchUrl. */
  rankingBaseUrl?: string;
}

export interface SeedDemoOptions {
  now?: () => Date;
  demoSearchUrl?: string;
  /** Override the base URL embedded in seeded ranking endpoints (e.g. deployed worker origin). */
  rankingBaseUrl?: string;
}

export interface SeedDemoResult {
  seeded: boolean;
  tenantId: string;
  demoSearchUrl: string;
}

export interface DemoEvalQuerySeed {
  id: string;
  projectId: string;
  text: string;
  category: string;
  queryType: "head" | "mid" | "brand" | "category" | "tail";
  dailyPv: number;
}

export const DEMO_MAIN_EVAL_QUERIES: DemoEvalQuerySeed[] = [
  { id: "evq_demo_001", projectId: DEMO_PROJECT_ID, text: "无线降噪耳机", category: "数码", queryType: "head", dailyPv: 3200 },
  { id: "evq_demo_002", projectId: DEMO_PROJECT_ID, text: "儿童防晒衣", category: "服饰", queryType: "category", dailyPv: 1800 },
  { id: "evq_demo_003", projectId: DEMO_PROJECT_ID, text: "户外露营灯", category: "户外", queryType: "category", dailyPv: 950 },
  { id: "evq_demo_004", projectId: DEMO_PROJECT_ID, text: "机械键盘", category: "数码", queryType: "head", dailyPv: 2400 },
  { id: "evq_demo_005", projectId: DEMO_PROJECT_ID, text: "咖啡机", category: "家电", queryType: "head", dailyPv: 1500 },
  { id: "evq_demo_006", projectId: DEMO_PROJECT_ID, text: "蓝牙音箱", category: "数码", queryType: "head", dailyPv: 4100 },
  { id: "evq_demo_007", projectId: DEMO_PROJECT_ID, text: "运动跑鞋男", category: "运动", queryType: "head", dailyPv: 3800 },
  { id: "evq_demo_008", projectId: DEMO_PROJECT_ID, text: "便携烧水壶", category: "家电", queryType: "mid", dailyPv: 1450 },
  { id: "evq_demo_009", projectId: DEMO_PROJECT_ID, text: "人体工学椅", category: "家居", queryType: "head", dailyPv: 2900 },
  { id: "evq_demo_010", projectId: DEMO_PROJECT_ID, text: "索尼微单相机", category: "数码", queryType: "brand", dailyPv: 2150 },
  { id: "evq_demo_011", projectId: DEMO_PROJECT_ID, text: "德龙意式咖啡机", category: "家电", queryType: "brand", dailyPv: 1120 },
  { id: "evq_demo_012", projectId: DEMO_PROJECT_ID, text: "静音加湿器卧室", category: "家电", queryType: "mid", dailyPv: 860 },
  { id: "evq_demo_013", projectId: DEMO_PROJECT_ID, text: "冲锋衣三合一", category: "服饰", queryType: "category", dailyPv: 1950 },
  { id: "evq_demo_014", projectId: DEMO_PROJECT_ID, text: "颈椎按摩仪", category: "家电", queryType: "mid", dailyPv: 1300 },
  { id: "evq_demo_015", projectId: DEMO_PROJECT_ID, text: "旅行双肩包防盗", category: "箱包", queryType: "tail", dailyPv: 340 },
  { id: "evq_demo_016", projectId: DEMO_PROJECT_ID, text: "不粘锅电磁炉通用", category: "家居", queryType: "tail", dailyPv: 280 },
  { id: "evq_demo_017", projectId: DEMO_PROJECT_ID, text: "儿童平衡车三岁", category: "母婴", queryType: "tail", dailyPv: 190 },
  { id: "evq_demo_018", projectId: DEMO_PROJECT_ID, text: "折叠瑜伽垫加厚", category: "运动", queryType: "mid", dailyPv: 240 },
  { id: "evq_demo_019", projectId: DEMO_PROJECT_ID, text: "iphone16pro", category: "手机", queryType: "brand", dailyPv: 6200 },
  { id: "evq_demo_020", projectId: DEMO_PROJECT_ID, text: "防晒霜", category: "美妆", queryType: "head", dailyPv: 3600 },
  { id: "evq_demo_021", projectId: DEMO_PROJECT_ID, text: "Delonghi咖啡机", category: "家电", queryType: "brand", dailyPv: 900 },
  { id: "evq_demo_022", projectId: DEMO_PROJECT_ID, text: "高仿耳机", category: "数码", queryType: "head", dailyPv: 1250 },
  { id: "evq_demo_023", projectId: DEMO_PROJECT_ID, text: "防晒冰袖男", category: "服饰", queryType: "mid", dailyPv: 1200 },
  { id: "evq_demo_024", projectId: DEMO_PROJECT_ID, text: "主动降噪耳机", category: "数码", queryType: "mid", dailyPv: 1900 },
];

export const DEMO_SHOP_EVAL_QUERIES: DemoEvalQuerySeed[] = [
  { id: "evq_demo_shop_001", projectId: DEMO_SHOP_PROJECT_ID, text: "苹果官方旗舰店", category: "手机", queryType: "brand", dailyPv: 2200 },
  { id: "evq_demo_shop_002", projectId: DEMO_SHOP_PROJECT_ID, text: "索尼旗舰店", category: "数码", queryType: "brand", dailyPv: 1400 },
  { id: "evq_demo_shop_003", projectId: DEMO_SHOP_PROJECT_ID, text: "德龙官方店", category: "家电", queryType: "brand", dailyPv: 980 },
  { id: "evq_demo_shop_004", projectId: DEMO_SHOP_PROJECT_ID, text: "蕉下防晒旗舰店", category: "服饰", queryType: "brand", dailyPv: 760 },
  { id: "evq_demo_shop_005", projectId: DEMO_SHOP_PROJECT_ID, text: "官方旗舰店", category: "综合", queryType: "head", dailyPv: 3200 },
  { id: "evq_demo_shop_006", projectId: DEMO_SHOP_PROJECT_ID, text: "运动鞋专营店", category: "运动", queryType: "category", dailyPv: 520 },
];

export const DEMO_ALL_EVAL_QUERIES: DemoEvalQuerySeed[] = [
  ...DEMO_MAIN_EVAL_QUERIES,
  ...DEMO_SHOP_EVAL_QUERIES,
];

export function findDemoQueryByText(text: string): DemoEvalQuerySeed | undefined {
  return DEMO_ALL_EVAL_QUERIES.find((query) => query.text === text);
}

export function requireDemoProduct(itemId: string) {
  const product = getDemoProduct(itemId);
  if (!product) throw new Error(`demo-v2 catalog missing item ${itemId}`);
  return product;
}

export const DEMO_CATALOG_PRODUCTS = getDemoCatalog();
