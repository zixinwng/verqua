import {
  ECOMMERCE_SYMPTOM_TAGS,
  productFingerprint,
  queryHash,
} from "@verqua/eval";
import {
  hashPassword,
  randomId,
  type PlatformDatabase,
} from "@verqua/platform";
import {
  compileRuleset,
  detectConflicts,
  type AuthoringPayload,
  type RuleSource,
} from "@verqua/rules";
import { sha256Hex } from "@verqua/shared";

export const DEMO_TENANT_SLUG = "demo";
export const DEMO_TENANT_NAME = "Verqua Demo";
export const DEMO_ADMIN_EMAIL = "admin@verqua.dev";
export const DEMO_REVIEWER_EMAIL = "reviewer@verqua.dev";
export const DEMO_PASSWORD = "verqua123";
export const DEMO_ADMIN_PASSWORD = DEMO_PASSWORD;
export const DEMO_ENABLED_MODULES = ["eval", "cases", "rules", "experiments"] as const;
export const DEMO_CONNECTOR_URL = process.env.DEMO_SEARCH_URL ?? "http://127.0.0.1:7801";

export interface SeedDemoOptions {
  now?: () => Date;
  demoSearchUrl?: string;
}

export interface SeedDemoResult {
  seeded: boolean;
  tenantId: string;
  demoSearchUrl: string;
}

interface DemoConnectorConfig {
  baseUrl: string;
  mode: "http";
}

const DEMO_FINGERPRINT_FIELDS = ["title", "category", "image_url", "price"];

const DEMO_PROJECT_ID = "proj_demo_main";
const DEMO_SHOP_PROJECT_ID = "proj_demo_shop";
const DEMO_MAIN_CONNECTOR_ID = "con_demo_main";
const DEMO_STAGING_CONNECTOR_ID = "con_demo_staging";
const DEMO_BASELINE_ROUND_ID = "evr_demo_baseline";
const DEMO_CANDIDATE_ROUND_ID = "evr_demo_candidate";
const DEMO_ACTIVE_ROUND_ID = "evr_demo_active";
const DEMO_QUERY_SET_ID = "qs_demo_main";
const DEMO_GATE_ID = "gate_demo_wave6b";

const DEMO_RULESET_ID = "rs_demo_main";
const DEMO_SHOP_RULESET_ID = "rs_demo_shop";
const DEMO_RELEASE_V1 = "rp-main-search-main-v1";
const DEMO_RELEASE_V2 = "rp-main-search-main-v2";
const DEMO_EXPERIMENT_ID = "exp_demo_search_rank";

const DEMO_CLUSTER_SYNONYM = "clu_demo_synonym";
const DEMO_CLUSTER_RANKING = "clu_demo_ranking";
const DEMO_CLUSTER_RECALL = "clu_demo_recall";

interface DemoEvalItem {
  itemId: string;
  title: string;
  category: string;
  price: string;
}

interface DemoEvalQuery {
  id: string;
  text: string;
  category: string;
  dailyPv: number;
  items: [DemoEvalItem, DemoEvalItem];
}

const DEMO_EVAL_QUERIES: DemoEvalQuery[] = [
  {
    id: "evq_demo_001",
    text: "无线降噪耳机",
    category: "数码/耳机",
    dailyPv: 3200,
    items: [
      {
        itemId: "sku_anc_001",
        title: "主动降噪蓝牙耳机 Pro",
        category: "数码/耳机",
        price: "299",
      },
      {
        itemId: "sku_anc_002",
        title: "头戴式无线降噪耳机",
        category: "数码/耳机",
        price: "499",
      },
    ],
  },
  {
    id: "evq_demo_002",
    text: "儿童防晒衣",
    category: "服饰/童装",
    dailyPv: 1800,
    items: [
      {
        itemId: "sku_sun_001",
        title: "儿童冰丝防晒衣 UPF50+",
        category: "服饰/童装",
        price: "89",
      },
      {
        itemId: "sku_sun_002",
        title: "男童轻薄防晒外套",
        category: "服饰/童装",
        price: "129",
      },
    ],
  },
  {
    id: "evq_demo_003",
    text: "户外露营灯",
    category: "户外/照明",
    dailyPv: 950,
    items: [
      {
        itemId: "sku_camp_001",
        title: "充电式露营氛围灯",
        category: "户外/照明",
        price: "59",
      },
      {
        itemId: "sku_camp_002",
        title: "便携折叠露营灯",
        category: "户外/照明",
        price: "79",
      },
    ],
  },
  {
    id: "evq_demo_004",
    text: "机械键盘",
    category: "数码/外设",
    dailyPv: 2400,
    items: [
      {
        itemId: "sku_kb_001",
        title: "热插拔机械键盘 87 键",
        category: "数码/外设",
        price: "239",
      },
      {
        itemId: "sku_kb_002",
        title: "无线机械键盘 茶轴",
        category: "数码/外设",
        price: "319",
      },
    ],
  },
  {
    id: "evq_demo_005",
    text: "咖啡机",
    category: "家电/厨房",
    dailyPv: 1500,
    items: [
      {
        itemId: "sku_coffee_001",
        title: "全自动意式咖啡机",
        category: "家电/厨房",
        price: "1699",
      },
      {
        itemId: "sku_coffee_002",
        title: "小型胶囊咖啡机",
        category: "家电/厨房",
        price: "399",
      },
    ],
  },
];

const BASELINE_GRADES: number[][] = [
  [2, 2],
  [2, 2],
  [1, 2],
  [2, 3],
  [2, 2],
];
const CANDIDATE_GRADES: number[][] = [
  [3, 3],
  [3, 3],
  [2, 3],
  [3, 3],
  [3, 2],
];

const BASELINE_REASONS: string[][] = [
  ["标题含降噪关键词，但型号与卖点描述不足", "降噪参数描述不完整"],
  ["版型与防晒等级描述不清晰", "类目匹配但属性信息不足"],
  ["露营灯标题偏离照明意图", "露营灯续航属性缺失"],
  ["机械键盘关键词匹配良好", "轴体描述与需求一致"],
  ["咖啡机类目相符但品牌型号不明确", "胶囊咖啡机描述较泛"],
];
const BASELINE_TAGS: string[][][] = [
  [["intent_mismatch"], ["attribute_mismatch"]],
  [["attribute_mismatch"], ["attribute_mismatch"]],
  [["intent_mismatch"], ["attribute_mismatch"]],
  [[], []],
  [["brand_model_mismatch"], ["intent_mismatch"]],
];

interface DemoCaseSeed {
  id: string;
  clusterId: string;
  query: string;
  title: string;
  description: string;
  source: "queryjudge" | "online_signal" | "feedback";
  status: "attributed" | "fixing";
  severity: "medium" | "high";
  signalType: "zero_result" | "low_relevance";
  affectedPv: number;
  symptomTags: string[];
  reasons: string[];
  linkedRulesetVersion: string | null;
  linkedExperimentId: string | null;
}

const DEMO_CASES: DemoCaseSeed[] = [
  {
    id: "cas_demo_001",
    clusterId: DEMO_CLUSTER_SYNONYM,
    query: "降噪耳机",
    title: "降噪耳机零结果",
    description: "口语化降噪耳机查询召回为空，缺少同义词扩展。",
    source: "queryjudge",
    status: "attributed",
    severity: "high",
    signalType: "zero_result",
    affectedPv: 3200,
    symptomTags: ["zero_result", "synonym_missing"],
    reasons: ["零结果", "同义词缺失"],
    linkedRulesetVersion: DEMO_RELEASE_V1,
    linkedExperimentId: null,
  },
  {
    id: "cas_demo_002",
    clusterId: DEMO_CLUSTER_SYNONYM,
    query: "主动降噪耳机",
    title: "主动降噪耳机召回不足",
    description: "主动降噪表达未与降噪耳机建立双向同义词。",
    source: "online_signal",
    status: "attributed",
    severity: "high",
    signalType: "zero_result",
    affectedPv: 1600,
    symptomTags: ["zero_result", "synonym_missing"],
    reasons: ["零结果", "同义词缺失"],
    linkedRulesetVersion: DEMO_RELEASE_V1,
    linkedExperimentId: null,
  },
  {
    id: "cas_demo_003",
    clusterId: DEMO_CLUSTER_RANKING,
    query: "儿童防晒衣",
    title: "儿童防晒衣头部相关性偏差",
    description: "头部结果混入低相关配件，目标童装防晒衣排序靠后。",
    source: "online_signal",
    status: "attributed",
    severity: "medium",
    signalType: "low_relevance",
    affectedPv: 1800,
    symptomTags: ["low_relevance", "ranking_bias"],
    reasons: ["相关性排序偏差", "低质类目靠前"],
    linkedRulesetVersion: DEMO_RELEASE_V1,
    linkedExperimentId: null,
  },
  {
    id: "cas_demo_004",
    clusterId: DEMO_CLUSTER_RANKING,
    query: "户外露营灯",
    title: "户外露营灯排序偏差",
    description: "露营灯类目商品曝光不足，低相关户外配件占据首屏。",
    source: "online_signal",
    status: "attributed",
    severity: "medium",
    signalType: "low_relevance",
    affectedPv: 950,
    symptomTags: ["low_relevance", "ranking_bias"],
    reasons: ["相关性排序偏差", "首屏曝光不足"],
    linkedRulesetVersion: DEMO_RELEASE_V1,
    linkedExperimentId: null,
  },
  {
    id: "cas_demo_005",
    clusterId: DEMO_CLUSTER_RANKING,
    query: "机械键盘",
    title: "机械键盘排序偏差",
    description: "机械键盘热销款未置顶，低相关键帽配件排名靠前。",
    source: "feedback",
    status: "attributed",
    severity: "medium",
    signalType: "low_relevance",
    affectedPv: 2400,
    symptomTags: ["low_relevance", "ranking_bias"],
    reasons: ["相关性排序偏差", "目标商品未置顶"],
    linkedRulesetVersion: DEMO_RELEASE_V1,
    linkedExperimentId: null,
  },
  {
    id: "cas_demo_006",
    clusterId: DEMO_CLUSTER_RECALL,
    query: "德龙咖啡机",
    title: "德龙咖啡机品牌词召回不全",
    description: "品牌词与品类组合查询召回商品不足，品牌别名未覆盖。",
    source: "online_signal",
    status: "fixing",
    severity: "high",
    signalType: "zero_result",
    affectedPv: 1300,
    symptomTags: ["zero_result", "recall_gap"],
    reasons: ["品牌词召回不全", "品牌别名缺失"],
    linkedRulesetVersion: DEMO_RELEASE_V2,
    linkedExperimentId: DEMO_EXPERIMENT_ID,
  },
  {
    id: "cas_demo_007",
    clusterId: DEMO_CLUSTER_RECALL,
    query: "飞利浦咖啡机",
    title: "飞利浦咖啡机召回不足",
    description: "品牌词召回结果稀少，缺少保底召回策略。",
    source: "feedback",
    status: "fixing",
    severity: "medium",
    signalType: "zero_result",
    affectedPv: 1100,
    symptomTags: ["zero_result", "recall_gap"],
    reasons: ["品牌词召回不全", "缺少保底召回"],
    linkedRulesetVersion: DEMO_RELEASE_V2,
    linkedExperimentId: DEMO_EXPERIMENT_ID,
  },
];

interface DemoRuleSeed {
  id: string;
  type: "synonym" | "boost" | "pin" | "block";
  matchMode: "contains";
  matchPattern: string;
  priority: number;
  payload: AuthoringPayload;
  sourceClusterId: string | null;
  sourceCaseId: string | null;
}

const DEMO_RULES: DemoRuleSeed[] = [
  {
    id: "rul_demo_synonym",
    type: "synonym",
    matchMode: "contains",
    matchPattern: "降噪耳机",
    priority: 100,
    payload: {
      direction: "two_way",
      terms: ["降噪耳机", "主动降噪耳机"],
    },
    sourceClusterId: DEMO_CLUSTER_SYNONYM,
    sourceCaseId: "cas_demo_001",
  },
  {
    id: "rul_demo_boost",
    type: "boost",
    matchMode: "contains",
    matchPattern: "防晒衣",
    priority: 80,
    payload: {
      scope: "categories",
      values: ["服饰/童装"],
      mode: "multiply",
      weight: 1.5,
    },
    sourceClusterId: DEMO_CLUSTER_RANKING,
    sourceCaseId: "cas_demo_003",
  },
  {
    id: "rul_demo_pin",
    type: "pin",
    matchMode: "contains",
    matchPattern: "露营灯",
    priority: 70,
    payload: {
      pins: [{ item_id: "sku_camp_001", position: 1 }],
    },
    sourceClusterId: DEMO_CLUSTER_RANKING,
    sourceCaseId: "cas_demo_004",
  },
  {
    id: "rul_demo_block",
    type: "block",
    matchMode: "contains",
    matchPattern: "高仿",
    priority: 60,
    payload: {
      scope: "items",
      values: ["sku_fake_001", "sku_fake_002"],
    },
    sourceClusterId: null,
    sourceCaseId: null,
  },
];

interface DemoTelemetrySeed {
  variantKey: "control" | "v2";
  eventName: "exposure" | "click" | "conversion" | "zero_result";
  unitId: string;
  rulesetVersion: string;
  resultCount?: number;
  itemId?: string;
}

const DEMO_TELEMETRY_EVENTS: DemoTelemetrySeed[] = [
  { variantKey: "control", eventName: "exposure", unitId: "demo-user-1", rulesetVersion: DEMO_RELEASE_V1, resultCount: 10 },
  { variantKey: "control", eventName: "exposure", unitId: "demo-user-2", rulesetVersion: DEMO_RELEASE_V1, resultCount: 10 },
  { variantKey: "control", eventName: "exposure", unitId: "demo-user-3", rulesetVersion: DEMO_RELEASE_V1, resultCount: 10 },
  { variantKey: "control", eventName: "exposure", unitId: "demo-user-4", rulesetVersion: DEMO_RELEASE_V1, resultCount: 10 },
  { variantKey: "control", eventName: "click", unitId: "demo-user-1", rulesetVersion: DEMO_RELEASE_V1, itemId: "sku_anc_001" },
  { variantKey: "control", eventName: "click", unitId: "demo-user-2", rulesetVersion: DEMO_RELEASE_V1, itemId: "sku_kb_001" },
  { variantKey: "control", eventName: "conversion", unitId: "demo-user-1", rulesetVersion: DEMO_RELEASE_V1, itemId: "sku_anc_001" },
  { variantKey: "v2", eventName: "exposure", unitId: "demo-user-5", rulesetVersion: DEMO_RELEASE_V2, resultCount: 10 },
  { variantKey: "v2", eventName: "exposure", unitId: "demo-user-6", rulesetVersion: DEMO_RELEASE_V2, resultCount: 10 },
  { variantKey: "v2", eventName: "exposure", unitId: "demo-user-7", rulesetVersion: DEMO_RELEASE_V2, resultCount: 10 },
  { variantKey: "v2", eventName: "exposure", unitId: "demo-user-8", rulesetVersion: DEMO_RELEASE_V2, resultCount: 10 },
  { variantKey: "v2", eventName: "click", unitId: "demo-user-5", rulesetVersion: DEMO_RELEASE_V2, itemId: "sku_sun_001" },
  { variantKey: "v2", eventName: "click", unitId: "demo-user-6", rulesetVersion: DEMO_RELEASE_V2, itemId: "sku_camp_001" },
  { variantKey: "v2", eventName: "click", unitId: "demo-user-7", rulesetVersion: DEMO_RELEASE_V2, itemId: "sku_kb_002" },
  { variantKey: "v2", eventName: "conversion", unitId: "demo-user-5", rulesetVersion: DEMO_RELEASE_V2, itemId: "sku_sun_001" },
  { variantKey: "v2", eventName: "zero_result", unitId: "demo-user-6", rulesetVersion: DEMO_RELEASE_V2, resultCount: 0 },
  { variantKey: "v2", eventName: "zero_result", unitId: "demo-user-8", rulesetVersion: DEMO_RELEASE_V2, resultCount: 0 },
];

const DEMO_EXTRA_EVAL_QUERIES: Array<{
  id: string;
  text: string;
  category: string;
  queryType: string;
  dailyPv: number;
}> = [
  { id: "evq_demo_006", text: "蓝牙音箱", category: "数码/音频", queryType: "head", dailyPv: 4100 },
  { id: "evq_demo_007", text: "运动跑鞋男", category: "服饰/鞋靴", queryType: "head", dailyPv: 3800 },
  { id: "evq_demo_008", text: "便携烧水壶", category: "家电/厨房", queryType: "mid", dailyPv: 1450 },
  { id: "evq_demo_009", text: "人体工学椅", category: "家居/办公", queryType: "head", dailyPv: 2900 },
  { id: "evq_demo_010", text: "索尼微单相机", category: "数码/摄影", queryType: "brand", dailyPv: 2150 },
  { id: "evq_demo_011", text: "德龙意式咖啡机", category: "家电/厨房", queryType: "brand", dailyPv: 1120 },
  { id: "evq_demo_012", text: "静音加湿器卧室", category: "家电/生活", queryType: "mid", dailyPv: 860 },
  { id: "evq_demo_013", text: "冲锋衣三合一", category: "户外/服饰", queryType: "category", dailyPv: 1950 },
  { id: "evq_demo_014", text: "颈椎按摩仪", category: "家电/个护", queryType: "mid", dailyPv: 1300 },
  { id: "evq_demo_015", text: "旅行双肩包防盗", category: "箱包/旅行", queryType: "tail", dailyPv: 340 },
  { id: "evq_demo_016", text: "不粘锅电磁炉通用", category: "家居/厨具", queryType: "tail", dailyPv: 280 },
  { id: "evq_demo_017", text: "儿童平衡车三岁", category: "母婴/玩具", queryType: "tail", dailyPv: 190 },
  { id: "evq_demo_018", text: "折叠瑜伽垫加厚", category: "运动/健身", queryType: "tail", dailyPv: 240 },
];

const DEMO_STANDARD_BANK: Array<{
  id: string;
  queryId: string;
  itemId: string;
  title: string;
  category: string;
  price: string;
  grade: number;
  symptomTags: string[];
  rationale: string;
}> = [
  {
    id: "evg_std_001",
    queryId: "evq_demo_001",
    itemId: "sku_std_anc_001",
    title: "旗舰无线主动降噪头戴耳机 40dB",
    category: "数码/耳机",
    price: "699",
    grade: 3,
    symptomTags: [],
    rationale: "核心词、无线与主动降噪属性全部命中，类目完全匹配。",
  },
  {
    id: "evg_std_002",
    queryId: "evq_demo_002",
    itemId: "sku_std_sun_001",
    title: "儿童轻薄透气防晒皮肤衣 UPF50+",
    category: "服饰/童装",
    price: "99",
    grade: 2,
    symptomTags: [],
    rationale: "商品主体与人群相符，但尺码和颜色说明略简略。",
  },
  {
    id: "evg_std_003",
    queryId: "evq_demo_003",
    itemId: "sku_std_camp_001",
    title: "户外防水露营帐篷支架配件",
    category: "户外/配件",
    price: "39",
    grade: 1,
    symptomTags: ["intent_mismatch"],
    rationale: "属于露营相关配件而非露营灯主体，仅边缘相关。",
  },
  {
    id: "evg_std_004",
    queryId: "evq_demo_004",
    itemId: "sku_std_kb_001",
    title: "电脑键盘清洁软胶刷套装",
    category: "数码/清洁",
    price: "19",
    grade: 0,
    symptomTags: ["intent_mismatch", "category_mismatch"],
    rationale: "清洁配件与搜索机械键盘的购买意图完全不符。",
  },
  {
    id: "evg_std_005",
    queryId: "evq_demo_005",
    itemId: "sku_std_coffee_001",
    title: "全自动家用研磨意式浓缩咖啡机",
    category: "家电/厨房",
    price: "1899",
    grade: 3,
    symptomTags: [],
    rationale: "核心品类、使用场景与关键卖点均高度一致。",
  },
];

const DEMO_QC_CONFIG = {
  kappa_threshold: 0.6,
  require_exam: true,
  exam_size: 5,
  exam_pass_score: 0.8,
  golden_mix_ratio: 0.1,
  breaker_consecutive_wrong: 2,
  breaker_window_size: 20,
  breaker_min_accuracy: 0.7,
  breaker_action: "suspend",
};

async function insertEvalDemoData(
  tx: PlatformDatabase,
  tenantId: string,
  adminId: string,
  at: string,
): Promise<void> {
  const existing = await tx.get<{ id: string }>(
    "SELECT id FROM eval_project_configs WHERE tenant_id = ? LIMIT 1",
    [tenantId],
  );
  if (existing) return;

  await tx.run(
    `INSERT INTO eval_project_configs
      (id, tenant_id, project_id, grading_levels, fingerprint_fields, qc_ratio, symptom_tags_config, qc_config, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      "evc_demo_main",
      tenantId,
      DEMO_PROJECT_ID,
      4,
      JSON.stringify(DEMO_FINGERPRINT_FIELDS),
      0.2,
      JSON.stringify({
        enabled: true,
        require_below_grade: 2,
        tags: ECOMMERCE_SYMPTOM_TAGS,
      }),
      JSON.stringify(DEMO_QC_CONFIG),
      at,
      at,
    ],
  );
  await tx.run(
    `INSERT INTO eval_project_configs
      (id, tenant_id, project_id, grading_levels, fingerprint_fields, qc_ratio, symptom_tags_config, qc_config, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      "evc_demo_shop",
      tenantId,
      DEMO_SHOP_PROJECT_ID,
      4,
      JSON.stringify(DEMO_FINGERPRINT_FIELDS),
      0.1,
      JSON.stringify({
        enabled: true,
        require_below_grade: 2,
        tags: ECOMMERCE_SYMPTOM_TAGS,
      }),
      JSON.stringify(DEMO_QC_CONFIG),
      at,
      at,
    ],
  );

  for (const query of DEMO_EVAL_QUERIES) {
    await tx.run(
      `INSERT INTO eval_queries
        (id, tenant_id, project_id, text, query_hash, category, query_type, daily_pv, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        query.id,
        tenantId,
        DEMO_PROJECT_ID,
        query.text,
        queryHash(query.text),
        query.category,
        query.dailyPv >= 2000 ? "head" : "mid",
        query.dailyPv,
        at,
      ],
    );
  }
  for (const query of DEMO_EXTRA_EVAL_QUERIES) {
    await tx.run(
      `INSERT INTO eval_queries
        (id, tenant_id, project_id, text, query_hash, category, query_type, daily_pv, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        query.id,
        tenantId,
        DEMO_PROJECT_ID,
        query.text,
        queryHash(query.text),
        query.category,
        query.queryType,
        query.dailyPv,
        at,
      ],
    );
  }

  await tx.run(
    `INSERT INTO query_sets
      (id, tenant_id, project_id, name, slug, kind, version, method, spec_json, description, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      DEMO_QUERY_SET_ID,
      tenantId,
      DEMO_PROJECT_ID,
      "主搜核心回归词集",
      "main-core-regression",
      "eval",
      1,
      "manual",
      null,
      "覆盖主搜核心高频查询，用于回归评测与门禁验证。",
      adminId,
      at,
      at,
    ],
  );
  for (let i = 0; i < DEMO_EVAL_QUERIES.length; i += 1) {
    const query = DEMO_EVAL_QUERIES[i]!;
    await tx.run(
      `INSERT INTO query_set_items
        (id, tenant_id, query_set_id, query, query_hash, category, daily_pv, stratum, inclusion_prob, tags_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `qsi_demo_${String(i + 1).padStart(3, "0")}`,
        tenantId,
        DEMO_QUERY_SET_ID,
        query.text,
        queryHash(query.text),
        query.category,
        query.dailyPv,
        query.dailyPv >= 2000 ? "head" : "mid",
        null,
        "[]",
        at,
      ],
    );
  }

  const queryIds = DEMO_EVAL_QUERIES.map((query) => query.id);
  await tx.run(
    `INSERT INTO eval_rounds
      (id, tenant_id, project_id, name, status, mode, config, created_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      DEMO_BASELINE_ROUND_ID,
      tenantId,
      DEMO_PROJECT_ID,
      "v1-基线评测",
      "done",
      "llm",
      JSON.stringify({ query_ids: queryIds, demo_seed: true }),
      at,
      at,
    ],
  );
  await tx.run(
    `INSERT INTO eval_rounds
      (id, tenant_id, project_id, name, status, mode, config, created_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      DEMO_CANDIDATE_ROUND_ID,
      tenantId,
      DEMO_PROJECT_ID,
      "v2-规则优化评测",
      "done",
      "llm",
      JSON.stringify({ query_ids: queryIds, demo_seed: true }),
      at,
      at,
    ],
  );

  let itemSeq = 0;
  for (let roundIndex = 0; roundIndex < 2; roundIndex += 1) {
    const roundKey = roundIndex === 0 ? "base" : "cand";
    const roundId = roundIndex === 0 ? DEMO_BASELINE_ROUND_ID : DEMO_CANDIDATE_ROUND_ID;
    const grades = roundIndex === 0 ? BASELINE_GRADES : CANDIDATE_GRADES;
    for (let queryIndex = 0; queryIndex < DEMO_EVAL_QUERIES.length; queryIndex += 1) {
      const query = DEMO_EVAL_QUERIES[queryIndex]!;
      for (let itemIndex = 0; itemIndex < query.items.length; itemIndex += 1) {
        itemSeq += 1;
        const item = query.items[itemIndex]!;
        const itemRowId = `evi_demo_${roundKey}_${String(itemSeq).padStart(3, "0")}`;
        const fingerprint = productFingerprint(DEMO_FINGERPRINT_FIELDS, {
          title: item.title,
          category: item.category,
          image_url: null,
          price: item.price,
          attrs: null,
          item_id: item.itemId,
        });
        await tx.run(
          `INSERT INTO eval_items
            (id, tenant_id, round_id, query_id, item_id, title, category, image_url, price, attrs, rank, fingerprint, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            itemRowId,
            tenantId,
            roundId,
            query.id,
            item.itemId,
            item.title,
            item.category,
            null,
            item.price,
            null,
            itemIndex + 1,
            fingerprint,
            at,
          ],
        );
        const grade = grades[queryIndex]![itemIndex]!;
        const reason =
          roundIndex === 0
            ? BASELINE_REASONS[queryIndex]![itemIndex]!
            : "标题、类目与查询意图高度一致";
        const tags =
          roundIndex === 0 ? BASELINE_TAGS[queryIndex]![itemIndex]! : [];
        const confidence =
          roundIndex === 0
            ? 0.78 + ((queryIndex + itemIndex) % 4) * 0.03
            : 0.9 + ((queryIndex + itemIndex) % 3) * 0.02;
        await tx.run(
          `INSERT INTO eval_judgments
            (id, tenant_id, round_id, query_id, item_row_id, source, grade, reason, confidence, symptom_tags, annotator_id, llm_config_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            `evj_demo_${roundKey}_${String(itemSeq).padStart(3, "0")}`,
            tenantId,
            roundId,
            query.id,
            itemRowId,
            "llm",
            grade,
            reason,
            Number(confidence.toFixed(2)),
            JSON.stringify(tags),
            null,
            "demo-llm-judge",
            at,
          ],
        );
      }
    }
  }

  // Materialized gold labels derived from the candidate round consensus.
  let goldSeq = 0;
  for (let queryIndex = 0; queryIndex < DEMO_EVAL_QUERIES.length; queryIndex += 1) {
    const query = DEMO_EVAL_QUERIES[queryIndex]!;
    for (let itemIndex = 0; itemIndex < query.items.length; itemIndex += 1) {
      goldSeq += 1;
      const item = query.items[itemIndex]!;
      const fingerprint = productFingerprint(DEMO_FINGERPRINT_FIELDS, {
        title: item.title,
        category: item.category,
        image_url: null,
        price: item.price,
        attrs: null,
        item_id: item.itemId,
      });
      await tx.run(
        `INSERT INTO eval_gold_labels
          (id, tenant_id, project_id, query_id, item_id, grade, fingerprint, symptom_tags, source, is_standard, title, category, price, version, active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          `evg_demo_${String(goldSeq).padStart(3, "0")}`,
          tenantId,
          DEMO_PROJECT_ID,
          query.id,
          item.itemId,
          CANDIDATE_GRADES[queryIndex]![itemIndex]!,
          fingerprint,
          "[]",
          "reconciled",
          false,
          item.title,
          item.category,
          item.price,
          1,
          true,
          at,
          at,
        ],
      );
    }
  }

  // Curated standard bank entries for LLM calibration, qualification exams, and in-task QC.
  for (const std of DEMO_STANDARD_BANK) {
    const fingerprint = productFingerprint(DEMO_FINGERPRINT_FIELDS, {
      title: std.title,
      category: std.category,
      image_url: null,
      price: std.price,
      attrs: null,
      item_id: std.itemId,
    });
    await tx.run(
      `INSERT INTO eval_gold_labels
        (id, tenant_id, project_id, query_id, item_id, grade, fingerprint, symptom_tags, source, is_standard, title, category, price, rationale, use_count, version, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        std.id,
        tenantId,
        DEMO_PROJECT_ID,
        std.queryId,
        std.itemId,
        std.grade,
        fingerprint,
        JSON.stringify(std.symptomTags),
        "standard_bank",
        true,
        std.title,
        std.category,
        std.price,
        std.rationale,
        0,
        1,
        true,
        at,
        at,
      ],
    );
  }

  // Pre-qualify demo admin so the rating workbench is ready; leave reviewer unqualified to showcase exam gate.
  await tx.run(
    `INSERT INTO eval_rater_qualifications
      (id, tenant_id, project_id, user_id, status, exam_score, exam_total, exam_correct, qualified_at, suspended_at, suspend_reason, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      "evrq_demo_admin",
      tenantId,
      DEMO_PROJECT_ID,
      adminId,
      "qualified",
      1,
      5,
      5,
      at,
      null,
      null,
      at,
    ],
  );

  // Active rating round with 3 unjudged items and 1 disagreement item for live workbench & arbitration demos.
  await tx.run(
    `INSERT INTO eval_rounds
      (id, tenant_id, project_id, name, status, mode, config, created_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      DEMO_ACTIVE_ROUND_ID,
      tenantId,
      DEMO_PROJECT_ID,
      "v3-日常巡检待标",
      "rating",
      "human",
      JSON.stringify({
        query_ids: ["evq_demo_001", "evq_demo_003"],
        query_set_id: DEMO_QUERY_SET_ID,
        demo_seed: true,
      }),
      at,
      null,
    ],
  );

  const activeItems = [
    {
      id: "evi_demo_act_001",
      queryId: "evq_demo_001",
      itemId: "sku_anc_001",
      title: "主动降噪蓝牙耳机 Pro",
      category: "数码/耳机",
      price: "299",
      rank: 1,
    },
    {
      id: "evi_demo_act_002",
      queryId: "evq_demo_001",
      itemId: "sku_anc_002",
      title: "头戴式无线降噪耳机",
      category: "数码/耳机",
      price: "499",
      rank: 2,
    },
    {
      id: "evi_demo_act_003",
      queryId: "evq_demo_003",
      itemId: "sku_camp_001",
      title: "充电式露营氛围灯",
      category: "户外/照明",
      price: "59",
      rank: 1,
    },
    {
      id: "evi_demo_act_004",
      queryId: "evq_demo_003",
      itemId: "sku_camp_002",
      title: "便携折叠露营灯",
      category: "户外/照明",
      price: "79",
      rank: 2,
    },
  ];
  for (const item of activeItems) {
    const fingerprint = productFingerprint(DEMO_FINGERPRINT_FIELDS, {
      title: item.title,
      category: item.category,
      image_url: null,
      price: item.price,
      attrs: null,
      item_id: item.itemId,
    });
    await tx.run(
      `INSERT INTO eval_items
        (id, tenant_id, round_id, query_id, item_id, title, category, image_url, price, attrs, rank, fingerprint, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        item.id,
        tenantId,
        DEMO_ACTIVE_ROUND_ID,
        item.queryId,
        item.itemId,
        item.title,
        item.category,
        null,
        item.price,
        null,
        item.rank,
        fingerprint,
        at,
      ],
    );
  }
  // Create a live 2-point disagreement on evi_demo_act_004 for the arbitration workbench.
  await tx.run(
    `INSERT INTO eval_judgments
      (id, tenant_id, round_id, query_id, item_row_id, source, grade, reason, confidence, symptom_tags, annotator_id, llm_config_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      "evj_demo_act_dis_a",
      tenantId,
      DEMO_ACTIVE_ROUND_ID,
      "evq_demo_003",
      "evi_demo_act_004",
      "human",
      3,
      "核心功能与便携场景高度一致",
      null,
      "[]",
      adminId,
      null,
      at,
    ],
  );
  await tx.run(
    `INSERT INTO eval_judgments
      (id, tenant_id, round_id, query_id, item_row_id, source, grade, reason, confidence, symptom_tags, annotator_id, llm_config_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      "evj_demo_act_dis_b",
      tenantId,
      DEMO_ACTIVE_ROUND_ID,
      "evq_demo_003",
      "evi_demo_act_004",
      "human",
      1,
      "标题未标注亮度与续航参数，疑似弱相关配件",
      null,
      JSON.stringify(["intent_mismatch"]),
      "rater_demo_b",
      null,
      at,
    ],
  );

  const gateMetrics = {
    k: 10,
    baseline_ndcg: 0.742,
    candidate_ndcg: 0.836,
    ndcg_delta: 0.094,
    zero_result_rate_delta: -0.02,
    target_improved_ratio: 0.8,
    regressed_query_count: 0,
  };
  await tx.run(
    `INSERT INTO eval_gate_runs
      (id, tenant_id, project_id, idempotency_key, request_fingerprint, mode, status, verdict, source_ref, baseline_round_id, candidate_round_id, thresholds, metrics, failed_checks, regressed_queries, callback_url, error_code, created_at, updated_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      DEMO_GATE_ID,
      tenantId,
      DEMO_PROJECT_ID,
      "demo-seed-gate-v1",
      sha256Hex("demo-seed-gate-v1"),
      "hybrid_async",
      "completed",
      "pass",
      JSON.stringify({
        system: "rulepilot",
        ruleset_id: DEMO_RULESET_ID,
        ruleset_version: DEMO_RELEASE_V1,
      }),
      DEMO_BASELINE_ROUND_ID,
      DEMO_CANDIDATE_ROUND_ID,
      JSON.stringify({
        max_ndcg_drop: 0.02,
        max_single_query_drop: 0.1,
        max_zero_result_rate_increase: 0.05,
        min_improved_target_queries_ratio: 0.6,
      }),
      JSON.stringify(gateMetrics),
      "[]",
      "[]",
      null,
      null,
      at,
      at,
      at,
    ],
  );
}

async function insertCasesDemoData(
  tx: PlatformDatabase,
  tenantId: string,
  adminId: string,
  at: string,
): Promise<void> {
  const existing = await tx.get<{ id: string }>(
    "SELECT id FROM case_clusters WHERE tenant_id = ? LIMIT 1",
    [tenantId],
  );
  if (existing) return;

  const clusters = [
    {
      id: DEMO_CLUSTER_SYNONYM,
      key: "ck_demo_synonym",
      title: "零结果/同义词缺失",
      status: "attributed",
      bucket: "zero_result",
      category: "synonym",
      summary:
        "用户搜索「降噪耳机」等口语化表达时，索引缺少同义词扩展，导致零结果或召回为空。",
      confidence: 86,
      recommendation:
        "补充双向同义词与查询改写规则，覆盖「降噪耳机」「主动降噪耳机」等常见表达。",
      affectedPv: 4800,
      caseCount: 2,
      linkedRulesetVersion: DEMO_RELEASE_V1,
      linkedExperimentId: null as string | null,
    },
    {
      id: DEMO_CLUSTER_RANKING,
      key: "ck_demo_ranking",
      title: "相关性排序偏差",
      status: "attributed",
      bucket: "low_relevance",
      category: "ranking",
      summary:
        "防晒衣、露营灯、机械键盘等查询下低相关配件排在头部，目标商品曝光不足。",
      confidence: 78,
      recommendation:
        "对目标类目与商品配置 boost、pin 规则，抬升头部结果相关性。",
      affectedPv: 5150,
      caseCount: 3,
      linkedRulesetVersion: DEMO_RELEASE_V1,
      linkedExperimentId: null as string | null,
    },
    {
      id: DEMO_CLUSTER_RECALL,
      key: "ck_demo_recall",
      title: "品牌词召回不全",
      status: "fixing",
      bucket: "zero_result",
      category: "recall",
      summary:
        "品牌与品类组合词（如德龙咖啡机、飞利浦咖啡机）召回商品不足，品牌别名未覆盖。",
      confidence: 81,
      recommendation:
        "补充品牌别名同义词与保底召回策略，并纳入下一版规则集验证。",
      affectedPv: 2400,
      caseCount: 2,
      linkedRulesetVersion: DEMO_RELEASE_V2,
      linkedExperimentId: DEMO_EXPERIMENT_ID as string | null,
    },
  ];
  for (const cluster of clusters) {
    await tx.run(
      `INSERT INTO case_clusters (
         id, tenant_id, project_id, cluster_key, title, status, signal_bucket,
         root_cause_category, root_cause_summary, confidence, recommendation,
         affected_pv, case_count, centroid_embedding_json, assignee_id,
         linked_ruleset_version, linked_experiment_id, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
      [
        cluster.id,
        tenantId,
        DEMO_PROJECT_ID,
        cluster.key,
        cluster.title,
        cluster.status,
        cluster.bucket,
        cluster.category,
        cluster.summary,
        cluster.confidence,
        cluster.recommendation,
        cluster.affectedPv,
        cluster.caseCount,
        adminId,
        cluster.linkedRulesetVersion,
        cluster.linkedExperimentId,
        at,
        at,
      ],
    );
  }
  await tx.run(
    `INSERT INTO case_clusters (
       id, tenant_id, project_id, cluster_key, title, status, signal_bucket,
       root_cause_category, root_cause_summary, confidence, recommendation,
       affected_pv, case_count, centroid_embedding_json, assignee_id,
       linked_ruleset_version, linked_experiment_id, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, 'open', 'low_relevance', NULL, NULL, NULL, NULL, 680, 1, NULL, ?, NULL, NULL, ?, ?)`,
    [
      "clu_demo_shop_001",
      tenantId,
      DEMO_SHOP_PROJECT_ID,
      "ck_demo_shop_001",
      "旗舰店权重排序偏差",
      adminId,
      at,
      at,
    ],
  );

  for (const item of DEMO_CASES) {
    await tx.run(
      `INSERT INTO case_items (
         id, tenant_id, project_id, query, query_hash, title, description, source, status,
         severity, signal_type, affected_pv, occurrence_count, recurrence_count,
         symptom_tags_json, reasons_json, snapshot_items_json, metadata_json, batch_id,
         cluster_id, source_round_id, experiment_id, variant_key,
         linked_ruleset_version, linked_experiment_id, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?)`,
      [
        item.id,
        tenantId,
        DEMO_PROJECT_ID,
        item.query,
        queryHash(item.query),
        item.title,
        item.description,
        item.source,
        item.status,
        item.severity,
        item.signalType,
        item.affectedPv,
        2 + (item.id.charCodeAt(item.id.length - 1) % 3),
        JSON.stringify(item.symptomTags),
        JSON.stringify(item.reasons),
        JSON.stringify([
          {
            item_id: `sku_demo_${item.id.slice(-3)}`,
            title: item.title,
            rank: 1,
          },
        ]),
        JSON.stringify({ channel: "search", demo_seed: true }),
        "batch_demo_001",
        item.clusterId,
        item.linkedRulesetVersion,
        item.linkedExperimentId,
        at,
        at,
      ],
    );
  }

  await tx.run(
    `INSERT INTO case_items (
       id, tenant_id, project_id, query, query_hash, title, description, source, status,
       severity, signal_type, affected_pv, occurrence_count, recurrence_count,
       symptom_tags_json, reasons_json, snapshot_items_json, metadata_json, batch_id,
       cluster_id, source_round_id, experiment_id, variant_key,
       linked_ruleset_version, linked_experiment_id, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, 'feedback', 'new', 'medium', 'low_relevance', 680, 1, 0, NULL, NULL, NULL, NULL, ?, ?, NULL, NULL, NULL, NULL, NULL, ?, ?)`,
    [
      "cas_demo_shop_001",
      tenantId,
      DEMO_SHOP_PROJECT_ID,
      "旗舰店",
      queryHash("旗舰店"),
      "商家搜官方旗舰店未置顶",
      "商家搜索场景下官方旗舰店排名靠后。",
      "batch_demo_shop_001",
      "clu_demo_shop_001",
      at,
      at,
    ],
  );

  const telemetryBucket = `${at.slice(0, 10)}T00:00:00.000Z`;
  const previousTelemetryBucket = new Date(
    Date.parse(telemetryBucket) - 8 * 24 * 60 * 60 * 1000,
  ).toISOString();
  const latencyOccurredAt = `${telemetryBucket.slice(0, 10)}T10:00:00.000Z`;
  for (const item of DEMO_CASES) {
    const pv = Math.max(60, Math.round(item.affectedPv / 4));
    const zeroResults =
      item.signalType === "zero_result" ? Math.round(pv * 0.12) : Math.round(pv * 0.01);
    const clicks =
      item.signalType === "zero_result" ? Math.round(pv * 0.008) : Math.round(pv * 0.035);
    const conversions = Math.round(clicks * 0.08);
    await tx.run(
      `INSERT INTO tel_query_metrics_daily (
         id, tenant_id, project_id, env, query_hash, query, bucket_start, source,
         pv, zero_result_count, clicks, conversions, updated_at
       ) VALUES (?, ?, ?, 'production', ?, ?, ?, 'embedded', ?, ?, ?, ?, ?)`,
      [
        `tqm_demo_${item.id}`,
        tenantId,
        DEMO_PROJECT_ID,
        queryHash(item.query),
        item.query,
        telemetryBucket,
        pv,
        zeroResults,
        clicks,
        conversions,
        at,
      ],
    );
    await tx.run(
      `INSERT INTO tel_query_metrics_daily (
         id, tenant_id, project_id, env, query_hash, query, bucket_start, source,
         pv, zero_result_count, clicks, conversions, updated_at
       ) VALUES (?, ?, ?, 'production', ?, ?, ?, 'embedded', ?, ?, ?, ?, ?)`,
      [
        `tqm_demo_prev_${item.id}`,
        tenantId,
        DEMO_PROJECT_ID,
        queryHash(item.query),
        item.query,
        previousTelemetryBucket,
        Math.max(1, Math.round(pv * 0.88)),
        Math.max(0, Math.round(zeroResults * 1.1)),
        Math.max(0, Math.round(clicks * 0.8)),
        Math.max(0, Math.round(conversions * 0.8)),
        previousTelemetryBucket,
      ],
    );
    const latencies = [120, 135, 150, 180, 240];
    for (let index = 0; index < latencies.length; index += 1) {
      await tx.run(
        `INSERT INTO tel_events (
           id, tenant_id, project_id, event_id, event_name, occurred_at, received_at,
           unit_id, query, query_hash, result_count, latency_ms, props_json, context_json,
           sample_weight, source
         ) VALUES (?, ?, ?, ?, 'search', ?, ?, ?, ?, ?, 5, ?, NULL, NULL, 1, 'sdk')`,
        [
          `tev_demo_${item.id}_${index}`,
          tenantId,
          DEMO_PROJECT_ID,
          `evt_demo_${item.id}_${index}`,
          latencyOccurredAt,
          at,
          `demo_unit_${index}`,
          item.query,
          queryHash(item.query),
          latencies[index],
        ],
      );
    }
  }

  const attributions = [
    {
      id: "att_demo_synonym",
      clusterId: DEMO_CLUSTER_SYNONYM,
      category: "synonym",
      hypothesis:
        "用户搜索「降噪耳机」等口语化表达时，索引缺少同义词扩展，导致零结果或召回为空。",
      confidence: 86,
      caseIds: ["cas_demo_001", "cas_demo_002"],
      queries: ["降噪耳机", "主动降噪耳机"],
    },
    {
      id: "att_demo_ranking",
      clusterId: DEMO_CLUSTER_RANKING,
      category: "ranking",
      hypothesis:
        "防晒衣、露营灯、机械键盘等查询下低相关配件排在头部，目标商品曝光不足。",
      confidence: 78,
      caseIds: ["cas_demo_003", "cas_demo_004", "cas_demo_005"],
      queries: ["儿童防晒衣", "户外露营灯", "机械键盘"],
    },
    {
      id: "att_demo_recall",
      clusterId: DEMO_CLUSTER_RECALL,
      category: "recall",
      hypothesis:
        "品牌与品类组合词召回商品不足，品牌别名与保底召回策略缺失。",
      confidence: 81,
      caseIds: ["cas_demo_006", "cas_demo_007"],
      queries: ["德龙咖啡机", "飞利浦咖啡机"],
    },
  ];
  for (const attribution of attributions) {
    await tx.run(
      `INSERT INTO case_attributions (
         id, tenant_id, project_id, case_id, cluster_id, category, hypothesis, confidence,
         evidence_json, status, proposed_by, created_at
       ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, 'proposed', 'agent', ?)`,
      [
        attribution.id,
        tenantId,
        DEMO_PROJECT_ID,
        attribution.clusterId,
        attribution.category,
        attribution.hypothesis,
        attribution.confidence,
        JSON.stringify({
          case_ids: attribution.caseIds,
          queries: attribution.queries,
          fallback: false,
          model: "demo-agent",
        }),
        at,
      ],
    );
  }

  await tx.run(
    `INSERT INTO case_history_events (
       id, tenant_id, project_id, case_id, cluster_id, actor_type, actor_id, kind,
       from_status, to_status, payload_json, created_at
     ) VALUES (?, ?, ?, NULL, ?, 'system', NULL, 'note', NULL, NULL, ?, ?)`,
    [
      "che_demo_merge_suggestion",
      tenantId,
      DEMO_PROJECT_ID,
      DEMO_CLUSTER_RANKING,
      JSON.stringify({
        type: "ai_merge_suggestion",
        title: "建议合并「相关性排序偏差」与「品牌词召回不全」",
        source_cluster_ids: [DEMO_CLUSTER_RANKING, DEMO_CLUSTER_RECALL],
        target_cluster_id: DEMO_CLUSTER_RANKING,
        reason:
          "两个问题簇均表现为目标商品排序靠后且召回不足，根因重叠度较高。",
        confidence: 0.72,
        status: "pending",
      }),
      at,
    ],
  );
}

async function insertRulesDemoData(
  tx: PlatformDatabase,
  tenantId: string,
  adminId: string,
  reviewerId: string,
  at: string,
): Promise<void> {
  const existing = await tx.get<{ id: string }>(
    "SELECT id FROM rule_sets WHERE tenant_id = ? LIMIT 1",
    [tenantId],
  );
  if (existing) return;

  await tx.run(
    `INSERT INTO rule_sets
      (id, tenant_id, project_id, slug, name, active_ruleset_version, next_seq, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      DEMO_RULESET_ID,
      tenantId,
      DEMO_PROJECT_ID,
      "main",
      "主搜核心规则集",
      DEMO_RELEASE_V1,
      3,
      at,
      at,
    ],
  );
  await tx.run(
    `INSERT INTO rule_sets
      (id, tenant_id, project_id, slug, name, active_ruleset_version, next_seq, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, NULL, 1, ?, ?)`,
    [
      DEMO_SHOP_RULESET_ID,
      tenantId,
      DEMO_SHOP_PROJECT_ID,
      "default",
      "商家搜索规则集",
      at,
      at,
    ],
  );

  for (const rule of DEMO_RULES) {
    await tx.run(
      `INSERT INTO rule_items (
         id, tenant_id, ruleset_id, type, match_mode, match_pattern, priority,
         payload_json, starts_at, expires_at, enabled, source_cluster_id, source_case_id,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?)`,
      [
        rule.id,
        tenantId,
        DEMO_RULESET_ID,
        rule.type,
        rule.matchMode,
        rule.matchPattern,
        rule.priority,
        JSON.stringify(rule.payload),
        true,
        rule.sourceClusterId,
        rule.sourceCaseId,
        at,
        at,
      ],
    );
  }

  await tx.run(
    `INSERT INTO rule_blocklist_entries
      (id, tenant_id, project_id, blocklist_version, seq, dimension, value, match_mode, reason, created_by, created_at)
     VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      "blk_demo_org_001",
      tenantId,
      "gb-org-v1",
      1,
      "blocked_query",
      "违禁词测试",
      "exact",
      "组织级合规黑名单示例",
      "demo-seed",
      at,
    ],
  );
  await tx.run(
    `INSERT INTO rule_blocklist_entries
      (id, tenant_id, project_id, blocklist_version, seq, dimension, value, match_mode, reason, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      "blk_demo_001",
      tenantId,
      DEMO_PROJECT_ID,
      "gb-v1",
      1,
      "blocked_query",
      "测试刷单",
      "exact",
      "屏蔽违规测试查询",
      "demo-seed",
      at,
    ],
  );
  await tx.run(
    `INSERT INTO rule_blocklist_entries
      (id, tenant_id, project_id, blocklist_version, seq, dimension, value, match_mode, reason, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      "blk_demo_shop_001",
      tenantId,
      DEMO_SHOP_PROJECT_ID,
      "gb-v1",
      1,
      "blocked_query",
      "违规店铺",
      "exact",
      "商家搜索项目级屏蔽词",
      "demo-seed",
      at,
    ],
  );

  const ruleSources: RuleSource[] = DEMO_RULES.map((rule) => ({
    id: rule.id,
    type: rule.type,
    match_mode: rule.matchMode,
    match_pattern: rule.matchPattern,
    priority: rule.priority,
    payload: rule.payload,
    starts_at: null,
    expires_at: null,
    enabled: true,
  }));
  const conflicts = detectConflicts(
    ruleSources.map((rule) => ({ ...rule })),
    { now: new Date(at) },
  );
  const compiledV1 = compileRuleset({
    ruleset_id: DEMO_RULESET_ID,
    ruleset_slug: "main",
    ruleset_version: DEMO_RELEASE_V1,
    status: "active",
    compiled_at: at,
    rules: ruleSources,
  });
  const compiledV2 = compileRuleset({
    ruleset_id: DEMO_RULESET_ID,
    ruleset_slug: "main",
    ruleset_version: DEMO_RELEASE_V2,
    status: "draft",
    compiled_at: at,
    rules: ruleSources,
  });

  await tx.run(
    `INSERT INTO rule_releases (
       id, tenant_id, project_id, ruleset_id, ruleset_slug, ruleset_version, seq, target, status,
       compiled_payload_json, conflict_summary_json, preview_snapshot_json,
       gate_run_id, gate_mode, gate_verdict, gate_result_json, linked_experiment_id,
       approval_requested_by, approved_by, published_by, created_at, published_at, rolled_back_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
    [
      "rel_demo_v1",
      tenantId,
      DEMO_PROJECT_ID,
      DEMO_RULESET_ID,
      "main",
      DEMO_RELEASE_V1,
      1,
      "trafficlab",
      "active",
      JSON.stringify(compiledV1),
      JSON.stringify(conflicts),
      DEMO_GATE_ID,
      "hybrid_async",
      "pass",
      JSON.stringify({
        verdict: "pass",
        metrics: {
          k: 10,
          baseline_ndcg: 0.742,
          candidate_ndcg: 0.836,
        },
      }),
      DEMO_EXPERIMENT_ID,
      adminId,
      reviewerId,
      reviewerId,
      at,
      at,
    ],
  );
  await tx.run(
    `INSERT INTO rule_releases (
       id, tenant_id, project_id, ruleset_id, ruleset_slug, ruleset_version, seq, target, status,
       compiled_payload_json, conflict_summary_json, preview_snapshot_json,
       gate_run_id, gate_mode, gate_verdict, gate_result_json, linked_experiment_id,
       approval_requested_by, approved_by, published_by, created_at, published_at, rolled_back_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, NULL, NULL)`,
    [
      "rel_demo_v2",
      tenantId,
      DEMO_PROJECT_ID,
      DEMO_RULESET_ID,
      "main",
      DEMO_RELEASE_V2,
      2,
      "trafficlab",
      "draft",
      JSON.stringify(compiledV2),
      JSON.stringify(conflicts),
      at,
    ],
  );

  await tx.run(
    `INSERT INTO rule_approvals
      (id, tenant_id, project_id, ruleset_id, ruleset_version, status, requested_by, requested_at, approver_id, decided_at, comment)
     VALUES (?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, ?)`,
    [
      "apr_demo_v1",
      tenantId,
      DEMO_PROJECT_ID,
      DEMO_RULESET_ID,
      DEMO_RELEASE_V1,
      adminId,
      at,
      reviewerId,
      at,
      "演示审批通过",
    ],
  );

  const suggestionRules = [
    {
      index: 0,
      type: "synonym",
      match: { mode: "contains", pattern: "降噪耳机" },
      priority: 100,
      payload: {
        direction: "two_way",
        terms: ["降噪耳机", "主动降噪耳机"],
      },
      confidence: 0.82,
      needs_review: false,
      reason: "同义词归因建议：建立双向同义词扩展",
      source_case_id: "cas_demo_001",
    },
  ];
  await tx.run(
    `INSERT INTO rule_autopilot_runs (
       id, tenant_id, project_id, kind, ruleset_id, suggestion_id, source_cluster_id, source_case_id,
       source_query, provider, model, confidence_max, status, rules_json, warnings_json,
       accepted_rules_json, accepted_at, current_step, steps_json, source_ref_json,
       preview_snapshot_json, ruleset_version, gate_run_id, experiment_id, error_json,
       idempotency_key, created_by, created_at, updated_at
     ) VALUES (?, ?, ?, 'suggestion', ?, NULL, ?, ?, ?, ?, ?, ?, 'ready', ?, ?, NULL, NULL,
       'queued', '[]', ?, NULL, NULL, NULL, NULL, NULL, ?, ?, ?, ?)`,
    [
      "sug_demo_001",
      tenantId,
      DEMO_PROJECT_ID,
      DEMO_RULESET_ID,
      DEMO_CLUSTER_SYNONYM,
      "cas_demo_001",
      "降噪耳机",
      "rule-fallback",
      "deterministic-v1",
      0.82,
      JSON.stringify(suggestionRules),
      JSON.stringify(["llm_not_configured:rule_fallback"]),
      JSON.stringify({
        cluster_id: DEMO_CLUSTER_SYNONYM,
        title: "零结果/同义词缺失",
      }),
      "demo-seed-suggestion-1",
      adminId,
      at,
      at,
    ],
  );

  const autopilotSteps = [
    "generating",
    "validating",
    "previewing",
    "adoption",
    "version",
    "gate",
  ].map((name) => ({
    name,
    status: name === "gate" ? "running" : "succeeded",
    started_at: at,
    finished_at: name === "gate" ? null : at,
    attempts: 1,
    error_code: null,
    error_message: null,
    output_ref:
      name === "version" ? DEMO_RELEASE_V2 : name === "gate" ? null : `${name}_ok`,
  }));
  await tx.run(
    `INSERT INTO rule_autopilot_runs (
       id, tenant_id, project_id, kind, ruleset_id, suggestion_id, source_cluster_id, source_case_id,
       source_query, provider, model, confidence_max, status, rules_json, warnings_json,
       accepted_rules_json, accepted_at, current_step, steps_json, source_ref_json,
       preview_snapshot_json, ruleset_version, gate_run_id, experiment_id, error_json,
       idempotency_key, created_by, created_at, updated_at
     ) VALUES (?, ?, ?, 'run', ?, ?, ?, ?, ?, ?, ?, ?, 'waiting_gate', '[]', '[]',
       NULL, NULL, 'gate', ?, ?, ?, ?, NULL, ?, NULL, ?, ?, ?, ?)`,
    [
      "run_demo_001",
      tenantId,
      DEMO_PROJECT_ID,
      DEMO_RULESET_ID,
      "sug_demo_001",
      DEMO_CLUSTER_SYNONYM,
      "cas_demo_001",
      "降噪耳机",
      "rule-fallback",
      "deterministic-v1",
      0.82,
      JSON.stringify(autopilotSteps),
      JSON.stringify({
        request_gate: true,
        cluster_id: DEMO_CLUSTER_SYNONYM,
        case_id: "cas_demo_001",
        query: "降噪耳机",
      }),
      JSON.stringify({ query: "降噪耳机", note: "demo preview snapshot" }),
      DEMO_RELEASE_V2,
      DEMO_EXPERIMENT_ID,
      "demo-seed-autopilot-1",
      adminId,
      at,
      at,
    ],
  );

  await insertPipelineDemoData(tx, tenantId, adminId, reviewerId, at);
}

async function insertPipelineDemoData(
  tx: PlatformDatabase,
  tenantId: string,
  adminId: string,
  reviewerId: string,
  at: string,
): Promise<void> {
  const existing = await tx.get<{ id: string }>(
    "SELECT id FROM rule_pipeline_profiles WHERE tenant_id = ? LIMIT 1",
    [tenantId],
  );
  if (existing) return;

  const profileId = "rpp_demo_semantic";
  const stagesV1 = [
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
  ];
  const stagesV2 = [
    ...stagesV1.slice(0, 5),
    {
      stage_id: "semantic_rerank",
      kind: "rerank",
      provider: "rest_json",
      failure_policy: "fail_open",
      timeout_ms: 120,
      tunables: { rerank_top_n: { type: "number", default: 30, min: 5, max: 100 } },
    },
    stagesV1[5]!,
  ];
  const defV1 = {
    schema_version: "1.0",
    pipeline_id: "semantic-rerank",
    pipeline_version: "pl-semantic-rerank-v1",
    stages: stagesV1,
    ruleset_bindings: [DEMO_RULESET_ID],
  };
  const defV2 = {
    schema_version: "1.0",
    pipeline_id: "semantic-rerank",
    pipeline_version: "pl-semantic-rerank-v2",
    stages: stagesV2,
    ruleset_bindings: [DEMO_RULESET_ID],
  };
  const defDraft = {
    schema_version: "1.0",
    pipeline_id: "semantic-rerank",
    pipeline_version: "pl-semantic-rerank-v3",
    stages: stagesV2,
    ruleset_bindings: [DEMO_RULESET_ID],
  };

  await tx.run(
    `INSERT INTO rule_pipeline_profiles
      (id, tenant_id, project_id, slug, name, description, draft_definition_json, active_version, next_seq, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      profileId,
      tenantId,
      DEMO_PROJECT_ID,
      "semantic-rerank",
      "语义重排管线",
      "绑定主搜核心规则集，支持语义重排阶段与灰度实验验证。",
      JSON.stringify(defDraft),
      "pl-semantic-rerank-v1",
      3,
      adminId,
      at,
      at,
    ],
  );
  await tx.run(
    `INSERT INTO rule_pipeline_ruleset_bindings
      (id, tenant_id, project_id, profile_id, ruleset_id, priority_order, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?)`,
    ["rpb_demo_001", tenantId, DEMO_PROJECT_ID, profileId, DEMO_RULESET_ID, at],
  );
  await tx.run(
    `INSERT INTO rule_pipeline_versions
      (id, tenant_id, project_id, profile_id, slug, pipeline_version, seq, definition_json, status,
       approval_requested_by, approved_by, approval_comment, requested_at, decided_at, published_at, rolled_back_at, linked_experiment_id,
       created_by, created_at, activated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, 'active', ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
    [
      "rpv_demo_semantic_v1",
      tenantId,
      DEMO_PROJECT_ID,
      profileId,
      "semantic-rerank",
      "pl-semantic-rerank-v1",
      JSON.stringify(defV1),
      reviewerId,
      adminId,
      "演示审批通过并生效",
      at,
      at,
      at,
      reviewerId,
      at,
      at,
    ],
  );
  await tx.run(
    `INSERT INTO rule_pipeline_versions
      (id, tenant_id, project_id, profile_id, slug, pipeline_version, seq, definition_json, status,
       approval_requested_by, approved_by, approval_comment, requested_at, decided_at, published_at, rolled_back_at, linked_experiment_id,
       created_by, created_at, activated_at)
     VALUES (?, ?, ?, ?, ?, ?, 2, ?, 'pending_approval', ?, NULL, NULL, ?, NULL, NULL, NULL, NULL, ?, ?, NULL)`,
    [
      "rpv_demo_semantic_v2",
      tenantId,
      DEMO_PROJECT_ID,
      profileId,
      "semantic-rerank",
      "pl-semantic-rerank-v2",
      JSON.stringify(defV2),
      reviewerId,
      at,
      reviewerId,
      at,
    ],
  );
}

async function insertExperimentsDemoData(
  tx: PlatformDatabase,
  tenantId: string,
  adminId: string,
  at: string,
): Promise<void> {
  const existing = await tx.get<{ id: string }>(
    "SELECT id FROM exp_layers WHERE tenant_id = ? LIMIT 1",
    [tenantId],
  );
  if (existing) return;

  await tx.run(
    `INSERT INTO exp_layers
      (id, tenant_id, project_id, name, description, salt, allocation_version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      "exp_layer_demo_main",
      tenantId,
      DEMO_PROJECT_ID,
      "main_search_layer",
      "主搜流量分层实验",
      "0123456789abcdef",
      1,
      at,
      at,
    ],
  );
  await tx.run(
    `INSERT INTO exp_layers
      (id, tenant_id, project_id, name, description, salt, allocation_version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      "exp_layer_demo_shop",
      tenantId,
      DEMO_SHOP_PROJECT_ID,
      "shop_search_layer",
      "商家搜索流量分层实验",
      "fedcba9876543210",
      1,
      at,
      at,
    ],
  );
  await tx.run(
    `INSERT INTO exp_experiments
      (id, tenant_id, project_id, layer_id, name, description, status, range_start, range_end, unallocated, assignment_unit, targeting, trigger, query_set, config_version, guardrail_zero_result_max, decision, created_by, started_at, concluded_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, ?, ?, NULL, ?, ?)`,
    [
      DEMO_EXPERIMENT_ID,
      tenantId,
      DEMO_PROJECT_ID,
      "exp_layer_demo_main",
      "主搜规则优化 A/B 实验",
      "验证 v2 规则集对搜索点击率与零结果率的影响",
      "running",
      0,
      10000,
      "control",
      "user",
      "{}",
      JSON.stringify({ type: "always" }),
      1,
      0.25,
      adminId,
      at,
      at,
      at,
    ],
  );
  await tx.run(
    `INSERT INTO exp_variants
      (id, experiment_id, variant_key, name, sub_start, sub_end, is_control, ruleset_version, payload, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      "exp_var_demo_control",
      DEMO_EXPERIMENT_ID,
      "control",
      "对照组（当前线上）",
      0,
      5000,
      true,
      DEMO_RELEASE_V1,
      "{}",
      at,
    ],
  );
  await tx.run(
    `INSERT INTO exp_variants
      (id, experiment_id, variant_key, name, sub_start, sub_end, is_control, ruleset_version, payload, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      "exp_var_demo_v2",
      DEMO_EXPERIMENT_ID,
      "v2",
      "实验组（v2 规则集）",
      5000,
      10000,
      false,
      DEMO_RELEASE_V2,
      "{}",
      at,
    ],
  );

  const demoQueryHash = queryHash("无线降噪耳机");
  for (let index = 0; index < DEMO_TELEMETRY_EVENTS.length; index += 1) {
    const event = DEMO_TELEMETRY_EVENTS[index]!;
    const seq = String(index + 1).padStart(3, "0");
    const traceId = `trace-demo-${seq}`;
    const isClick = event.eventName === "click" || event.eventName === "conversion";
    const props = isClick
      ? { rank: 1, item_id: event.itemId, trace_id: traceId }
      : { result_count: event.resultCount ?? 10 };
    await tx.run(
      `INSERT INTO exp_events
        (id, tenant_id, project_id, experiment_id, variant_key, event_name, unit_id, event_id, config_version, ruleset_version, query_hash, trace_id, rank, item_id, result_count, took_ms, props, context, occurred_at, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `expev_demo_${seq}`,
        tenantId,
        DEMO_PROJECT_ID,
        DEMO_EXPERIMENT_ID,
        event.variantKey,
        event.eventName,
        event.unitId,
        `demo-evt-${seq}`,
        1,
        event.rulesetVersion,
        demoQueryHash,
        traceId,
        isClick ? 1 : null,
        isClick ? event.itemId ?? null : null,
        isClick ? null : event.resultCount ?? 10,
        42,
        JSON.stringify(props),
        "{}",
        at,
        at,
      ],
    );
  }

  await tx.run(
    `INSERT INTO exp_alerts
      (id, tenant_id, project_id, experiment_id, alert_type, severity, variant_key, message, details, suggested_conclusion, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      "expa_demo_001",
      tenantId,
      DEMO_PROJECT_ID,
      DEMO_EXPERIMENT_ID,
      "zero_result_guardrail",
      "critical",
      "v2",
      "实验组 v2 零结果率 50.00% 超过护栏阈值 25.00%",
      JSON.stringify({
        threshold: 0.25,
        rate: 0.5,
        exposure_count: 4,
        zero_result_count: 2,
        variant_key: "v2",
      }),
      "rollback",
      "open",
      at,
      at,
    ],
  );
}

/**
 * Idempotently creates the local demo tenant, its admin/reviewer accounts,
 * the default demo search connector and rich demo business data across the
 * eval / cases / rules / experiments modules. Existing demo data is never
 * overwritten; each module checks for its own marker rows before inserting.
 */
export async function seedDemoData(
  db: PlatformDatabase,
  options: SeedDemoOptions = {},
): Promise<SeedDemoResult> {
  const demoSearchUrl =
    options.demoSearchUrl ?? process.env.DEMO_SEARCH_URL ?? DEMO_CONNECTOR_URL;
  const existing = await db.get<{ id: string }>(
    "SELECT id FROM tenants WHERE slug = ?",
    [DEMO_TENANT_SLUG],
  );
  const now = options.now ?? (() => new Date());
  const at = now().toISOString();
  let tenantCreated = false;
  let tenantId = existing?.id ?? "";

  await db.transaction(async (tx) => {
    if (!existing) {
      tenantId = randomId("ten");
      const adminId = randomId("usr");
      const reviewerId = randomId("usr");
      const adminPasswordHash = await hashPassword(DEMO_ADMIN_PASSWORD);
      const reviewerPasswordHash = await hashPassword(DEMO_PASSWORD);
      await tx.run(
        `INSERT INTO tenants (id, slug, name, enabled_modules, settings, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          tenantId,
          DEMO_TENANT_SLUG,
          DEMO_TENANT_NAME,
          JSON.stringify(DEMO_ENABLED_MODULES),
          "{}",
          at,
          at,
        ],
      );
      await tx.run(
        "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
        [adminId, DEMO_ADMIN_EMAIL, "Demo Admin", adminPasswordHash, at],
      );
      await tx.run(
        "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
        [reviewerId, DEMO_REVIEWER_EMAIL, "Demo Reviewer", reviewerPasswordHash, at],
      );
      await tx.run(
        "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
        [randomId("mem"), tenantId, adminId, "owner", at],
      );
      await tx.run(
        "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
        [randomId("mem"), tenantId, reviewerId, "editor", at],
      );
      const connectorConfig: DemoConnectorConfig = {
        baseUrl: demoSearchUrl,
        mode: "http",
      };
      await tx.run(
        `INSERT INTO connectors
          (id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          DEMO_MAIN_CONNECTOR_ID,
          tenantId,
          "demo-main-search",
          "demo",
          JSON.stringify(connectorConfig),
          null,
          true,
          at,
          at,
        ],
      );
      await tx.run(
        `INSERT INTO connectors
          (id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          DEMO_STAGING_CONNECTOR_ID,
          tenantId,
          "demo-staging-search",
          "demo",
          JSON.stringify(connectorConfig),
          null,
          false,
          at,
          at,
        ],
      );
      await tx.run(
        `INSERT INTO projects
          (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
           field_mapping_json, status, is_default, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
        [
          DEMO_PROJECT_ID,
          tenantId,
          "main-search",
          "主搜",
          "电商主搜核心场景",
          DEMO_MAIN_CONNECTOR_ID,
          DEMO_STAGING_CONNECTOR_ID,
          JSON.stringify({ title: "title", category: "category", price: "price" }),
          true,
          at,
          at,
        ],
      );
      await tx.run(
        `INSERT INTO projects
          (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
           field_mapping_json, status, is_default, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 'active', ?, ?, ?)`,
        [
          DEMO_SHOP_PROJECT_ID,
          tenantId,
          "shop-search",
          "商家搜索",
          "店铺与品牌直达搜索场景",
          DEMO_MAIN_CONNECTOR_ID,
          JSON.stringify({ title: "title", shop_id: "shop_id" }),
          false,
          at,
          at,
        ],
      );
      tenantCreated = true;
    }

    const adminRow = await tx.get<{ id: string }>(
      "SELECT id FROM users WHERE email = ?",
      [DEMO_ADMIN_EMAIL],
    );
    const reviewerRow = await tx.get<{ id: string }>(
      "SELECT id FROM users WHERE email = ?",
      [DEMO_REVIEWER_EMAIL],
    );
    const adminId = adminRow?.id ?? "system";
    const reviewerId = reviewerRow?.id ?? "system";

    await insertEvalDemoData(tx, tenantId, adminId, at);
    await insertCasesDemoData(tx, tenantId, adminId, at);
    await insertRulesDemoData(tx, tenantId, adminId, reviewerId, at);
    await insertExperimentsDemoData(tx, tenantId, adminId, at);
  });

  return { seeded: tenantCreated, tenantId, demoSearchUrl };
}

export const seedDemo = seedDemoData;
export const seedDemoTenant = seedDemoData;
