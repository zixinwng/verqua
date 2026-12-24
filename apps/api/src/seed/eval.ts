import {
  DEMO_SKUS,
  getDemoCatalog,
  getDemoProduct,
  type DemoProduct,
} from "@verqua/demo-search";
import { ECOMMERCE_SYMPTOM_TAGS, productFingerprint } from "@verqua/eval";
import type { PlatformDatabase } from "@verqua/platform";
import { queryHash, sha256Hex } from "@verqua/shared";
import {
  DEMO_ACTIVE_ROUND_ID,
  DEMO_ALL_EVAL_QUERIES,
  DEMO_BASELINE_ROUND_ID,
  DEMO_CANDIDATE_ROUND_ID,
  DEMO_FINGERPRINT_FIELDS,
  DEMO_GATE_V1_PASS_ID,
  DEMO_GATE_V2_FAIL_ID,
  DEMO_GATE_V2_RETRY_PASS_ID,
  DEMO_MAIN_EVAL_QUERIES,
  DEMO_PROJECT_ID,
  DEMO_QUERY_SET_ID,
  DEMO_RELEASE_V1,
  DEMO_RELEASE_V2,
  DEMO_RULESET_ID,
  DEMO_SHOP_EVAL_QUERIES,
  DEMO_SHOP_PROJECT_ID,
  DEMO_SHOP_QUERY_SET_ID,
  DEMO_SHOP_ROUND_ID,
  DEMO_ZERO_SYNONYM_QUERY_SET_ID,
  type DemoEvalQuerySeed,
  type DemoSeedContext,
} from "./constants.js";
import { insertBatch } from "./insert.js";
import { dayStartAgo, HOUR_MS, utcDayBucket } from "./prng.js";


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

function isoAtDay(anchor: Date, days: number, hour = 10, minute = 0): string {
  return new Date(dayStartAgo(anchor, days).getTime() + hour * HOUR_MS + minute * 60_000).toISOString();
}

function fingerprintFor(product: DemoProduct): string {
  return productFingerprint([...DEMO_FINGERPRINT_FIELDS], {
    title: product.title,
    category: product.category,
    image_url: product.image_url,
    price: String(product.price),
    attrs: JSON.stringify(product.attributes),
    item_id: product.item_id,
  });
}

function requireProductBy(predicate: (product: DemoProduct) => boolean, label: string): DemoProduct {
  const found = getDemoCatalog().find(predicate);
  if (!found) throw new Error(`demo-v2 catalog missing product for ${label}`);
  return found;
}

const catalog = getDemoCatalog();

const headphoneProducts = catalog.filter(
  (product) => product.category === "数码" && product.keywords.includes("无线降噪耳机"),
);
const kidsSunClothing = catalog.filter(
  (product) => product.category === "服饰" && product.title.includes("儿童防晒衣"),
);
const kidsSunBaby = catalog.filter(
  (product) => product.category === "母婴" && product.keywords.includes("儿童防晒衣"),
);
const campingLightProducts = catalog.filter(
  (product) =>
    product.category === "户外" &&
    product.title.startsWith("户外露营灯") &&
    !product.title.includes("配件"),
);
const tentAccessoryProducts = catalog.filter(
  (product) => product.category === "户外" && product.title.includes("配件"),
);
const keyboardProducts = catalog.filter(
  (product) => product.category === "数码" && product.title.includes("机械键盘"),
);
const keyboardAccessories = catalog.filter(
  (product) => product.category === "配件" && product.title.startsWith("机械键盘 "),
);
const coffeeMachines = catalog.filter(
  (product) => product.category === "家电" && product.keywords.includes("咖啡机"),
);
const stuffedCases = catalog.filter(
  (product) => product.category === "配件" && product.keywords.includes("iphone16pro"),
);
const sunscreenProducts = catalog.filter(
  (product) => product.category === "美妆" && product.keywords.includes("防晒霜"),
);
const sleeveProducts = catalog.filter(
  (product) => product.category === "服饰" && product.keywords.includes("冰袖"),
);

interface RoundItemSpec {
  product: DemoProduct;
  grade: number;
  tags: string[];
  reason: string;
}

interface RoundQuerySpec {
  query: DemoEvalQuerySeed;
  items: RoundItemSpec[];
  /** Rank order in the baseline round expressed as item indices (0..3). */
  baselineOrder: number[];
}

function findQuery(text: string): DemoEvalQuerySeed {
  const query = DEMO_MAIN_EVAL_QUERIES.find((entry) => entry.text === text);
  if (!query) throw new Error(`missing main eval query: ${text}`);
  return query;
}

function item(product: DemoProduct, grade: number): RoundItemSpec {
  if (grade === 0) {
    return {
      product,
      grade,
      tags: ["intent_mismatch", "category_mismatch"],
      reason: "商品与查询购买意图不符，属于低相关干扰结果。",
    };
  }
  if (grade === 1) {
    return {
      product,
      grade,
      tags: ["intent_mismatch"],
      reason: "仅部分关键词或类目相关，无法满足核心查询意图。",
    };
  }
  if (grade === 2) {
    return {
      product,
      grade,
      tags: ["attribute_mismatch"],
      reason: "核心类目相关，但型号/属性描述不够完整。",
    };
  }
  return {
    product,
    grade,
    tags: [],
    reason: "标题、类目与查询意图高度一致，属性信息完整。",
  };
}

const ROUND_QUERY_SPECS: RoundQuerySpec[] = [
  {
    query: findQuery("无线降噪耳机"),
    items: [
      item(headphoneProducts[0]!, 3),
      item(headphoneProducts[1]!, 3),
      item(headphoneProducts[2]!, 2),
      item(headphoneProducts[3]!, 2),
    ],
    baselineOrder: [3, 1, 2, 0],
  },
  {
    query: findQuery("儿童防晒衣"),
    items: [
      item(kidsSunClothing[0]!, 3),
      item(kidsSunClothing[1]!, 3),
      item(kidsSunBaby[0]!, 1),
      item(kidsSunBaby[1]!, 0),
    ],
    baselineOrder: [2, 3, 0, 1],
  },
  {
    query: findQuery("户外露营灯"),
    items: [
      item(campingLightProducts[0]!, 3),
      item(campingLightProducts[1]!, 3),
      item(tentAccessoryProducts[0]!, 1),
      item(tentAccessoryProducts[1]!, 0),
    ],
    baselineOrder: [2, 3, 0, 1],
  },
  {
    query: findQuery("机械键盘"),
    items: [
      item(keyboardProducts[0]!, 3),
      item(keyboardProducts[1]!, 2),
      item(keyboardAccessories[0]!, 1),
      item(keyboardAccessories[1]!, 0),
    ],
    baselineOrder: [3, 2, 0, 1],
  },
  {
    query: findQuery("咖啡机"),
    items: [
      item(requireProductBy((product) => product.item_id === DEMO_SKUS.delonghiCoffeeHero, "delonghi"), 3),
      item(requireProductBy((product) => product.item_id === DEMO_SKUS.philipsCoffeeHero, "philips"), 3),
      item(coffeeMachines.find((product) => product.brand === "柏翠")!, 2),
      item(coffeeMachines.find((product) => product.brand === "小米")!, 2),
    ],
    baselineOrder: [3, 2, 1, 0],
  },
  {
    query: findQuery("iphone16pro"),
    items: [
      item(getDemoProduct(DEMO_SKUS.phone16Pro)!, 3),
      item(stuffedCases[0]!, 1),
      item(stuffedCases[1]!, 0),
      item(stuffedCases[2]!, 0),
    ],
    baselineOrder: [1, 2, 3, 0],
  },
  {
    query: findQuery("防晒霜"),
    items: [
      item(sunscreenProducts[0]!, 3),
      item(sunscreenProducts[1]!, 2),
      item(sunscreenProducts[2]!, 2),
      item(sunscreenProducts[3]!, 1),
    ],
    baselineOrder: [3, 2, 1, 0],
  },
  {
    query: findQuery("Delonghi咖啡机"),
    items: [
      item(requireProductBy((product) => product.item_id === DEMO_SKUS.delonghiCoffeeHero, "delonghi"), 3),
      item(coffeeMachines.find((product) => product.brand === "De'Longhi" && product.title.includes("胶囊")) ?? coffeeMachines[1]!, 2),
      item(coffeeMachines.find((product) => product.brand === "De'Longhi" && product.title.includes("半自动")) ?? coffeeMachines[2]!, 2),
      item(requireProductBy((product) => product.item_id === DEMO_SKUS.philipsCoffeeHero, "philips"), 1),
    ],
    baselineOrder: [3, 2, 1, 0],
  },
  {
    query: findQuery("高仿耳机"),
    items: [
      item(headphoneProducts[0]!, 3),
      item(headphoneProducts[1]!, 3),
      item(getDemoProduct(DEMO_SKUS.fakeEarphoneA)!, 0),
      item(getDemoProduct(DEMO_SKUS.fakeEarphoneB)!, 0),
    ],
    baselineOrder: [2, 3, 0, 1],
  },
  {
    query: findQuery("防晒冰袖男"),
    items: [
      item(sleeveProducts[0]!, 3),
      item(sleeveProducts[1]!, 3),
      item(sleeveProducts[2]!, 2),
      item(sleeveProducts[3]!, 2),
    ],
    baselineOrder: [2, 3, 1, 0],
  },
];

function buildRoundItemRows(
  roundId: string,
  idPrefix: string,
  rankOf: (queryIndex: number, itemIndex: number) => number,
  createdAt: string,
): Array<Array<unknown>> {
  const rows: Array<Array<unknown>> = [];
  let seq = 0;
  for (let queryIndex = 0; queryIndex < ROUND_QUERY_SPECS.length; queryIndex += 1) {
    const spec = ROUND_QUERY_SPECS[queryIndex]!;
    for (let itemIndex = 0; itemIndex < spec.items.length; itemIndex += 1) {
      seq += 1;
      const entry = spec.items[itemIndex]!;
      const rank = rankOf(queryIndex, itemIndex);
      rows.push([
        `${idPrefix}_${String(seq).padStart(3, "0")}`,
        roundId,
        spec.query.id,
        entry.product.item_id,
        entry.product.title,
        entry.product.category,
        entry.product.image_url,
        String(entry.product.price),
        JSON.stringify(entry.product.attributes),
        rank,
        fingerprintFor(entry.product),
        createdAt,
      ]);
    }
  }
  return rows;
}

function buildEvalItemRows(tenantId: string, roundId: string, idPrefix: string, specs: Array<{ query: DemoEvalQuerySeed; products: DemoProduct[] }>, createdAt: string): Array<Array<unknown>> {
  const rows: Array<Array<unknown>> = [];
  let seq = 0;
  for (const spec of specs) {
    for (let index = 0; index < spec.products.length; index += 1) {
      seq += 1;
      const product = spec.products[index]!;
      rows.push([
        `${idPrefix}_${String(seq).padStart(3, "0")}`,
        tenantId,
        roundId,
        spec.query.id,
        product.item_id,
        product.title,
        product.category,
        product.image_url,
        String(product.price),
        JSON.stringify(product.attributes),
        index + 1,
        fingerprintFor(product),
        createdAt,
      ]);
    }
  }
  return rows;
}

function buildRoundJudgmentRows(
  tenantId: string,
  roundId: string,
  idPrefix: string,
  itemIdPrefix: string,
  source: "llm" | "human" = "llm",
  createdAt: string,
): Array<Array<unknown>> {
  const rows: Array<Array<unknown>> = [];
  let seq = 0;
  for (const spec of ROUND_QUERY_SPECS) {
    for (const entry of spec.items) {
      seq += 1;
      rows.push([
        `${idPrefix}_${String(seq).padStart(3, "0")}`,
        tenantId,
        roundId,
        spec.query.id,
        `${itemIdPrefix}_${String(seq).padStart(3, "0")}`,
        source,
        entry.grade,
        entry.reason,
        Number((0.82 + ((seq * 7) % 15) / 100).toFixed(2)),
        JSON.stringify(entry.tags),
        null,
        source === "llm" ? "demo-llm-judge" : null,
        createdAt,
      ]);
    }
  }
  return rows;
}

const STANDARD_BANK_SPECS: Array<{
  id: string;
  queryId: string;
  product: DemoProduct;
  grade: number;
  symptomTags: string[];
  rationale: string;
}> = [
  {
    id: "evg_std_001",
    queryId: findQuery("机械键盘").id,
    product: getDemoProduct(DEMO_SKUS.mechanicalKeyboardBrush)!,
    grade: 0,
    symptomTags: ["intent_mismatch", "category_mismatch"],
    rationale: "清洁软胶刷属于键盘清洁工具，不是机械键盘本体，与购买意图完全不符。",
  },
  {
    id: "evg_std_002",
    queryId: findQuery("户外露营灯").id,
    product: getDemoProduct(DEMO_SKUS.tentAccessory)!,
    grade: 1,
    symptomTags: ["intent_mismatch"],
    rationale: "帐篷支架配件仅与露营场景弱相关，并非照明类露营灯主体。",
  },
  {
    id: "evg_std_003",
    queryId: findQuery("户外露营灯").id,
    product: tentAccessoryProducts[1] ?? tentAccessoryProducts[0]!,
    grade: 1,
    symptomTags: ["intent_mismatch"],
    rationale: "天幕帐篷支架配件属于露营配件，非用户想要的户外露营灯。",
  },
  {
    id: "evg_std_004",
    queryId: findQuery("儿童防晒衣").id,
    product: getDemoProduct(DEMO_SKUS.childrenSunSkin)!,
    grade: 2,
    symptomTags: [],
    rationale: "儿童轻薄透气防晒皮肤衣主体相关，但尺码与颜色说明略简略。",
  },
  {
    id: "evg_std_005",
    queryId: findQuery("儿童防晒衣").id,
    product: kidsSunClothing.find((product) => product.title.includes("防晒皮肤衣"))!,
    grade: 2,
    symptomTags: [],
    rationale: "儿童防晒皮肤衣满足核心品类与防晒意图，信息完整度一般。",
  },
  {
    id: "evg_std_006",
    queryId: findQuery("咖啡机").id,
    product: getDemoProduct(DEMO_SKUS.delonghiCoffeeHero)!,
    grade: 3,
    symptomTags: [],
    rationale: "全自动意式浓缩咖啡机品类、品牌与使用场景均高度匹配。",
  },
  {
    id: "evg_std_007",
    queryId: findQuery("咖啡机").id,
    product: getDemoProduct(DEMO_SKUS.philipsCoffeeHero)!,
    grade: 3,
    symptomTags: [],
    rationale: "飞利浦全自动意式咖啡机为咖啡机核心品类，相关度满分。",
  },
  {
    id: "evg_std_008",
    queryId: findQuery("无线降噪耳机").id,
    product: getDemoProduct(DEMO_SKUS.noiseHeadphoneHero)!,
    grade: 3,
    symptomTags: [],
    rationale: "索尼无线降噪耳机型号明确，与无线降噪耳机需求完全一致。",
  },
  {
    id: "evg_std_009",
    queryId: findQuery("iphone16pro").id,
    product: getDemoProduct(DEMO_SKUS.phone16Pro)!,
    grade: 3,
    symptomTags: [],
    rationale: "Apple iPhone 16 Pro 为查询唯一对应的手机本体机型。",
  },
  {
    id: "evg_std_010",
    queryId: findQuery("人体工学椅").id,
    product: getDemoProduct(DEMO_SKUS.ergonomicChairHero)!,
    grade: 3,
    symptomTags: [],
    rationale: "人体工学椅核心类目与护腰办公场景高度匹配。",
  },
];

function buildGoldLabelRows(
  tenantId: string,
  createdAt: string,
): Array<Array<unknown>> {
  const rows: Array<Array<unknown>> = [];
  let seq = 0;
  for (const spec of ROUND_QUERY_SPECS) {
    for (const entry of spec.items) {
      seq += 1;
      const product = entry.product;
      rows.push([
        `evg_demo_${String(seq).padStart(3, "0")}`,
        tenantId,
        DEMO_PROJECT_ID,
        spec.query.id,
        product.item_id,
        entry.grade,
        fingerprintFor(product),
        JSON.stringify(entry.tags),
        "reconciled",
        false,
        product.title,
        product.category,
        String(product.price),
        null,
        seq % 4,
        1,
        true,
        createdAt,
        createdAt,
      ]);
    }
  }
  return rows;
}

function buildStandardLabelRows(tenantId: string, createdAt: string): Array<Array<unknown>> {
  return STANDARD_BANK_SPECS.map((spec) => [
    spec.id,
    tenantId,
    DEMO_PROJECT_ID,
    spec.queryId,
    spec.product.item_id,
    spec.grade,
    fingerprintFor(spec.product),
    JSON.stringify(spec.symptomTags),
    "standard_bank",
    true,
    spec.product.title,
    spec.product.category,
    String(spec.product.price),
    spec.rationale,
    1,
    2,
    true,
    createdAt,
    createdAt,
  ]);
}

function buildActiveItemsAndJudgments(ctx: DemoSeedContext) {
  const queryKeyTexts: Array<Array<DemoProduct>> = [
    headphoneProducts.slice(0, 4),
    [kidsSunClothing[0]!, kidsSunClothing[1]!, kidsSunBaby[0]!, kidsSunBaby[1]!],
    [campingLightProducts[0]!, tentAccessoryProducts[0]!, campingLightProducts[1]!, tentAccessoryProducts[1]!],
    [keyboardProducts[0]!, keyboardProducts[1]!, keyboardAccessories[0]!, keyboardAccessories[1]!],
  ];
  const activeQueries = [
    findQuery("无线降噪耳机"),
    findQuery("儿童防晒衣"),
    findQuery("户外露营灯"),
    findQuery("机械键盘"),
  ];
  const createdAt = isoAtDay(ctx.anchor, 2, 9, 30);
  const itemRows: Array<Array<unknown>> = [];
  let itemSeq = 0;
  for (let queryIndex = 0; queryIndex < activeQueries.length; queryIndex += 1) {
    const query = activeQueries[queryIndex]!;
    const products = queryKeyTexts[queryIndex]!;
    for (let index = 0; index < products.length; index += 1) {
      itemSeq += 1;
      const product = products[index]!;
      itemRows.push([
        `evi_demo_act_${String(itemSeq).padStart(3, "0")}`,
        ctx.ids.tenantId,
        DEMO_ACTIVE_ROUND_ID,
        query.id,
        product.item_id,
        product.title,
        product.category,
        product.image_url,
        String(product.price),
        JSON.stringify(product.attributes),
        index + 1,
        fingerprintFor(product),
        createdAt,
      ]);
    }
  }

  const judgmentRows: Array<Array<unknown>> = [];
  let judgmentSeq = 0;
  const pushJudgment = (
    queryId: string,
    itemRowId: string,
    grade: number,
    reason: string,
    tags: string[],
    annotatorId: string,
    at: string,
  ) => {
    judgmentSeq += 1;
    judgmentRows.push([
      `evj_demo_act_${String(judgmentSeq).padStart(3, "0")}`,
      ctx.ids.tenantId,
      DEMO_ACTIVE_ROUND_ID,
      queryId,
      itemRowId,
      "human",
      grade,
      reason,
      null,
      JSON.stringify(tags),
      annotatorId,
      null,
      at,
    ]);
  };
  const judges = { admin: ctx.ids.adminId, annotator: ctx.ids.annotatorId };
  const atT2 = isoAtDay(ctx.anchor, 2, 11, 0);
  const atT1 = isoAtDay(ctx.anchor, 1, 15, 0);

  for (let queryIndex = 0; queryIndex < activeQueries.length; queryIndex += 1) {
    const query = activeQueries[queryIndex]!;
    const baseRowNumber = queryIndex * 4;
    const itemRow = (offset: number) =>
      `evi_demo_act_${String(baseRowNumber + offset).padStart(3, "0")}`;
    // Agreed item at index 2 (two matching human judgments).
    pushJudgment(query.id, itemRow(3), 3, "主品/核心结果与查询意图一致", [], judges.admin, atT2);
    pushJudgment(query.id, itemRow(3), 3, "核心属性完整，判定高度相关", [], judges.annotator, atT2);
    if (queryIndex < 3) {
      // Disagreement item at index 3 with a 2+ grade gap.
      const adminGrade = queryIndex === 1 ? 2 : 3;
      const annotatorGrade = queryIndex === 1 ? 0 : 1;
      pushJudgment(
        query.id,
        itemRow(4),
        adminGrade,
        "从顶部结果看满足查询核心意图",
        [],
        judges.admin,
        atT1,
      );
      pushJudgment(
        query.id,
        itemRow(4),
        annotatorGrade,
        "属性/类目存在明显偏差，疑似干扰项",
        ["intent_mismatch"],
        judges.annotator,
        atT1,
      );
    } else {
      // Second agreed item on the last query.
      pushJudgment(query.id, itemRow(4), 2, "类目相关但型号信息不足", ["attribute_mismatch"], judges.admin, atT2);
      pushJudgment(query.id, itemRow(4), 2, "符合基本相关但未达满分", ["attribute_mismatch"], judges.annotator, atT2);
    }
  }
  return { itemRows, judgmentRows };
}

function buildCalibrationMetadata(input: {
  kappa: number;
  ece: number;
  accuracy: number;
  threshold: number;
  passed: boolean;
  promptVersion: string;
  promptText: string;
  matrix: number[][];
}): string {
  return JSON.stringify({
    accuracy: input.accuracy,
    confusion_matrix: input.matrix,
    passed: input.passed,
    kappa_threshold: input.threshold,
    prompt_version: input.promptVersion,
    prompt_sha256: sha256Hex(input.promptText),
    system_prompt: input.promptText,
    system_prompt_sha256: sha256Hex(input.promptText),
    kappa: input.kappa,
    ece: input.ece,
  });
}

export async function seedEvalData(
  tx: PlatformDatabase,
  ctx: DemoSeedContext,
): Promise<void> {
  const marker = await tx.get<{ id: string }>(
    "SELECT id FROM eval_project_configs WHERE tenant_id = ? LIMIT 1",
    [ctx.ids.tenantId],
  );
  if (marker) return;

  const { anchor, ids } = ctx;
  const tenantId = ids.tenantId;
  const createdAt = isoAtDay(anchor, 13, 9, 0);

  await insertBatch(
    tx,
    "eval_project_configs",
    [
      "id",
      "tenant_id",
      "project_id",
      "grading_levels",
      "fingerprint_fields",
      "qc_ratio",
      "symptom_tags_config",
      "qc_config",
      "created_at",
      "updated_at",
    ],
    [
      [
        "evc_demo_main",
        tenantId,
        DEMO_PROJECT_ID,
        4,
        JSON.stringify(DEMO_FINGERPRINT_FIELDS),
        0.2,
        JSON.stringify({ enabled: true, require_below_grade: 2, tags: ECOMMERCE_SYMPTOM_TAGS }),
        JSON.stringify(DEMO_QC_CONFIG),
        createdAt,
        createdAt,
      ],
      [
        "evc_demo_shop",
        tenantId,
        DEMO_SHOP_PROJECT_ID,
        4,
        JSON.stringify(DEMO_FINGERPRINT_FIELDS),
        0.1,
        JSON.stringify({ enabled: true, require_below_grade: 2, tags: ECOMMERCE_SYMPTOM_TAGS }),
        JSON.stringify(DEMO_QC_CONFIG),
        createdAt,
        createdAt,
      ],
    ],
  );

  const queryRows = DEMO_ALL_EVAL_QUERIES.map((query) => [
    query.id,
    tenantId,
    query.projectId,
    query.text,
    queryHash(query.text),
    query.category,
    query.queryType,
    query.dailyPv,
    isoAtDay(anchor, 13, 9, 30),
  ]);
  await insertBatch(
    tx,
    "eval_queries",
    ["id", "tenant_id", "project_id", "text", "query_hash", "category", "query_type", "daily_pv", "created_at"],
    queryRows,
  );

  const mainQueryById = new Map(DEMO_MAIN_EVAL_QUERIES.map((query) => [query.id, query] as const));
  const shopQueryById = new Map(DEMO_SHOP_EVAL_QUERIES.map((query) => [query.id, query] as const));

  /* Query sets ------------------------------------------------------- */
  const querySets = [
    {
      id: DEMO_QUERY_SET_ID,
      projectId: DEMO_PROJECT_ID,
      name: "主搜核心回归词集",
      slug: "main-core-regression",
      kind: "regression",
      description: "覆盖主搜核心高频查询与典型 Badcase，用于回归评测与门禁验证。",
      createdDaysAgo: 12,
      queryIds: [
        "evq_demo_001",
        "evq_demo_002",
        "evq_demo_003",
        "evq_demo_004",
        "evq_demo_005",
        "evq_demo_006",
        "evq_demo_009",
        "evq_demo_013",
        "evq_demo_019",
        "evq_demo_020",
        "evq_demo_021",
        "evq_demo_023",
      ],
    },
    {
      id: DEMO_ZERO_SYNONYM_QUERY_SET_ID,
      projectId: DEMO_PROJECT_ID,
      name: "零结果与同义词专项词集",
      slug: "zero-result-synonym-special",
      kind: "zero_result",
      description: "聚焦零结果、同义词缺失与品牌别名问题，用于专项回归。",
      createdDaysAgo: 10,
      queryIds: [
        "evq_demo_019",
        "evq_demo_023",
        "evq_demo_024",
        "evq_demo_021",
        "evq_demo_022",
        "evq_demo_002",
      ],
    },
    {
      id: DEMO_SHOP_QUERY_SET_ID,
      projectId: DEMO_SHOP_PROJECT_ID,
      name: "商家搜索品牌直达词集",
      slug: "shop-brand-direct",
      kind: "custom",
      description: "覆盖商家搜索官方旗舰店、品牌店与专营店直达查询。",
      createdDaysAgo: 4,
      queryIds: DEMO_SHOP_EVAL_QUERIES.map((query) => query.id),
    },
  ];
  const querySetRows: Array<Array<unknown>> = [];
  const querySetItemRows: Array<Array<unknown>> = [];
  for (let setIndex = 0; setIndex < querySets.length; setIndex += 1) {
    const set = querySets[setIndex]!;
    const setAt = isoAtDay(anchor, set.createdDaysAgo, 10, 0);
    querySetRows.push([
      set.id,
      tenantId,
      set.projectId,
      set.name,
      set.slug,
      set.kind,
      1,
      "manual",
      null,
      set.description,
      ids.adminId,
      setAt,
      setAt,
    ]);
    for (let index = 0; index < set.queryIds.length; index += 1) {
      const queryId = set.queryIds[index]!;
      const query =
        set.projectId === DEMO_PROJECT_ID
          ? mainQueryById.get(queryId)
          : shopQueryById.get(queryId);
      if (!query) throw new Error(`missing query ${queryId} for query set ${set.id}`);
      querySetItemRows.push([
        `qsi_${set.id.replace(/^qs_/, "")}_${String(index + 1).padStart(3, "0")}`,
        tenantId,
        set.id,
        query.text,
        queryHash(query.text),
        query.category,
        query.dailyPv,
        query.queryType,
        null,
        JSON.stringify(set.id === DEMO_SHOP_QUERY_SET_ID ? ["shop"] : ["core"]),
        setAt,
      ]);
    }
  }
  await insertBatch(
    tx,
    "query_sets",
    ["id", "tenant_id", "project_id", "name", "slug", "kind", "version", "method", "spec_json", "description", "created_by", "created_at", "updated_at"],
    querySetRows,
  );
  await insertBatch(
    tx,
    "query_set_items",
    ["id", "tenant_id", "query_set_id", "query", "query_hash", "category", "daily_pv", "stratum", "inclusion_prob", "tags_json", "created_at"],
    querySetItemRows,
  );

  /* Rounds & items --------------------------------------------------- */
  const roundMeta = [
    { id: DEMO_BASELINE_ROUND_ID, projectId: DEMO_PROJECT_ID, name: "v1-基线评测", status: "done", mode: "llm", daysAgo: 12, completed: true },
    { id: DEMO_CANDIDATE_ROUND_ID, projectId: DEMO_PROJECT_ID, name: "v2-规则优化评测", status: "done", mode: "llm", daysAgo: 6, completed: true },
    { id: DEMO_ACTIVE_ROUND_ID, projectId: DEMO_PROJECT_ID, name: "v3-日常巡检待标", status: "rating", mode: "human", daysAgo: 2, completed: false },
    { id: DEMO_SHOP_ROUND_ID, projectId: DEMO_SHOP_PROJECT_ID, name: "v1-商家搜索基线", status: "done", mode: "llm", daysAgo: 4, completed: true },
  ];
  const roundRows = roundMeta.map((round) => {
    const roundAt = isoAtDay(anchor, round.daysAgo, 9, 0);
    const config =
      round.id === DEMO_ACTIVE_ROUND_ID
        ? {
            query_ids: ["evq_demo_001", "evq_demo_002", "evq_demo_003", "evq_demo_004"],
            query_set_id: DEMO_QUERY_SET_ID,
            demo_seed: true,
          }
        : round.id === DEMO_SHOP_ROUND_ID
          ? {
              query_ids: DEMO_SHOP_EVAL_QUERIES.slice(0, 4).map((query) => query.id),
              query_set_id: DEMO_SHOP_QUERY_SET_ID,
              demo_seed: true,
            }
          : {
              query_ids: ROUND_QUERY_SPECS.map((spec) => spec.query.id),
              query_set_id: DEMO_QUERY_SET_ID,
              demo_seed: true,
            };
    return [
      round.id,
      tenantId,
      round.projectId,
      round.name,
      round.status,
      round.mode,
      "manual",
      null,
      JSON.stringify(config),
      roundAt,
      round.completed ? isoAtDay(anchor, round.daysAgo, 17, 0) : null,
    ];
  });
  await insertBatch(
    tx,
    "eval_rounds",
    ["id", "tenant_id", "project_id", "name", "status", "mode", "source_mode", "connector_id", "config", "created_at", "completed_at"],
    roundRows,
  );

  const baselineItemRows = buildRoundItemRows(
    DEMO_BASELINE_ROUND_ID,
    "evi_demo_base",
    (queryIndex, itemIndex) => ROUND_QUERY_SPECS[queryIndex]!.baselineOrder.indexOf(itemIndex) + 1,
    isoAtDay(anchor, 12, 9, 5),
  );
  const candidateItemRows = buildRoundItemRows(
    DEMO_CANDIDATE_ROUND_ID,
    "evi_demo_cand",
    (_queryIndex, itemIndex) => itemIndex + 1,
    isoAtDay(anchor, 6, 9, 5),
  );
  const itemColumns = [
    "id",
    "tenant_id",
    "round_id",
    "query_id",
    "item_id",
    "title",
    "category",
    "image_url",
    "price",
    "attrs",
    "rank",
    "fingerprint",
    "created_at",
  ];
  const withTenant = (
    rows: Array<Array<unknown>>,
    roundTenant: string,
  ): Array<Array<unknown>> => rows.map((row) => [row[0], roundTenant, ...row.slice(1)]);
  const itemRows: Array<Array<unknown>> = [
    ...withTenant(baselineItemRows, tenantId),
    ...withTenant(candidateItemRows, tenantId),
  ];
  const active = buildActiveItemsAndJudgments(ctx);
  itemRows.push(...active.itemRows);
  const shopRoundAt = isoAtDay(anchor, 4, 9, 5);
  const shopRoundItems = buildEvalItemRows(
    tenantId,
    DEMO_SHOP_ROUND_ID,
    "evi_demo_shop",
    [
      {
        query: shopQueryById.get("evq_demo_shop_001")!,
        products: catalog.filter((product) => product.category === "手机" && product.brand === "Apple").slice(0, 3),
      },
      {
        query: shopQueryById.get("evq_demo_shop_002")!,
        products: catalog.filter((product) => product.brand === "索尼").slice(0, 3),
      },
      {
        query: shopQueryById.get("evq_demo_shop_003")!,
        products: catalog.filter((product) => product.brand === "De'Longhi").slice(0, 3),
      },
      {
        query: shopQueryById.get("evq_demo_shop_004")!,
        products: catalog.filter((product) => product.brand === "蕉下").slice(0, 3),
      },
    ],
    shopRoundAt,
  );
  itemRows.push(...shopRoundItems);
  await insertBatch(tx, "eval_items", itemColumns, itemRows);

  /* Judgments -------------------------------------------------------- */
  const judgmentColumns = [
    "id",
    "tenant_id",
    "round_id",
    "query_id",
    "item_row_id",
    "source",
    "grade",
    "reason",
    "confidence",
    "symptom_tags",
    "annotator_id",
    "llm_config_id",
    "created_at",
  ];
  const baselineJudgments = buildRoundJudgmentRows(
    tenantId,
    DEMO_BASELINE_ROUND_ID,
    "evj_demo_base",
    "evi_demo_base",
    "llm",
    isoAtDay(anchor, 12, 10, 0),
  );
  const candidateJudgments = buildRoundJudgmentRows(
    tenantId,
    DEMO_CANDIDATE_ROUND_ID,
    "evj_demo_cand",
    "evi_demo_cand",
    "llm",
    isoAtDay(anchor, 6, 10, 0),
  );
  const shopJudgments: Array<Array<unknown>> = shopRoundItems.map((row, index) => {
    const grade = index % 3 === 0 ? 3 : index % 3 === 1 ? 2 : 2;
    return [
      `evj_demo_shop_${String(index + 1).padStart(3, "0")}`,
      tenantId,
      DEMO_SHOP_ROUND_ID,
      row[3],
      row[0],
      "llm",
      grade,
      "商品主体与旗舰店/品牌直达意图相关",
      0.88,
      "[]",
      null,
      "demo-llm-judge",
      isoAtDay(anchor, 4, 10, 0),
    ];
  });
  await insertBatch(
    tx,
    "eval_judgments",
    judgmentColumns,
    [...baselineJudgments, ...candidateJudgments, ...active.judgmentRows, ...shopJudgments],
  );

  /* Gold labels ------------------------------------------------------ */
  const goldColumns = [
    "id",
    "tenant_id",
    "project_id",
    "query_id",
    "item_id",
    "grade",
    "fingerprint",
    "symptom_tags",
    "source",
    "is_standard",
    "title",
    "category",
    "price",
    "rationale",
    "use_count",
    "version",
    "active",
    "created_at",
    "updated_at",
  ];
  const goldCreatedAt = isoAtDay(anchor, 6, 18, 0);
  const goldRows = [
    ...buildGoldLabelRows(tenantId, goldCreatedAt),
    ...buildStandardLabelRows(tenantId, isoAtDay(anchor, 11, 12, 0)),
  ];
  await insertBatch(tx, "eval_gold_labels", goldColumns, goldRows);

  /* Calibrations ----------------------------------------------------- */
  const calV1At = isoAtDay(anchor, 11, 14, 0);
  const calV2At = isoAtDay(anchor, 5, 14, 0);
  await insertBatch(
    tx,
    "eval_calibration_runs",
    ["id", "tenant_id", "project_id", "model", "llm_config_id", "status", "kappa", "ece", "sample_count", "metadata", "created_at", "completed_at"],
    [
      [
        "evcal_demo_v1",
        tenantId,
        DEMO_PROJECT_ID,
        "demo-judge-fallback-v1",
        null,
        "completed",
        0.63,
        0.11,
        10,
        buildCalibrationMetadata({
          kappa: 0.63,
          ece: 0.11,
          accuracy: 0.7,
          threshold: 0.6,
          passed: true,
          promptVersion: "demo-judge-prompt-v1",
          promptText: "You are an offline search relevance judge. Grade 0-3 strictly.",
          matrix: [
            [2, 1, 0, 0],
            [0, 2, 0, 0],
            [0, 1, 1, 1],
            [0, 0, 0, 2],
          ],
        }),
        calV1At,
        new Date(Date.parse(calV1At) + 2 * 60_000).toISOString(),
      ],
      [
        "evcal_demo_v2",
        tenantId,
        DEMO_PROJECT_ID,
        "demo-judge-fallback-v2",
        null,
        "completed",
        0.82,
        0.045,
        10,
        buildCalibrationMetadata({
          kappa: 0.82,
          ece: 0.045,
          accuracy: 0.9,
          threshold: 0.6,
          passed: true,
          promptVersion: "demo-judge-prompt-v2",
          promptText: "You are an offline search relevance judge. Grade 0-3 with explicit rubric evidence.",
          matrix: [
            [3, 0, 0, 0],
            [0, 2, 1, 0],
            [0, 0, 2, 0],
            [0, 0, 0, 2],
          ],
        }),
        calV2At,
        new Date(Date.parse(calV2At) + 2 * 60_000).toISOString(),
      ],
    ],
  );

  /* Qualifications, exams, golden QC --------------------------------- */
  const stdLabels = STANDARD_BANK_SPECS;
  await insertBatch(
    tx,
    "eval_rater_qualifications",
    ["id", "tenant_id", "project_id", "user_id", "status", "exam_score", "exam_total", "exam_correct", "qualified_at", "suspended_at", "suspend_reason", "updated_at"],
    [
      [
        "evrq_demo_admin",
        tenantId,
        DEMO_PROJECT_ID,
        ids.adminId,
        "qualified",
        1,
        5,
        5,
        isoAtDay(anchor, 11, 10, 0),
        null,
        null,
        isoAtDay(anchor, 11, 10, 0),
      ],
      [
        "evrq_demo_annotator",
        tenantId,
        DEMO_PROJECT_ID,
        ids.annotatorId,
        "qualified",
        0.8,
        5,
        4,
        isoAtDay(anchor, 10, 10, 0),
        null,
        null,
        isoAtDay(anchor, 10, 10, 0),
      ],
    ],
  );

  const examAttemptRows: Array<Array<unknown>> = [];
  const examResultRows: Array<Array<unknown>> = [];
  const examUsers = [
    { key: "admin", userId: ids.adminId, wrongIndex: -1, daysAgo: 11 },
    { key: "annotator", userId: ids.annotatorId, wrongIndex: 2, daysAgo: 10 },
  ];
  for (const user of examUsers) {
    for (let index = 0; index < 5; index += 1) {
      const spec = stdLabels[index]!;
      const isWrong = index === user.wrongIndex;
      const submittedGrade = isWrong
        ? spec.grade === 1
          ? 2
          : spec.grade === 0
            ? 1
            : Math.max(0, spec.grade - 1)
        : spec.grade;
      const submittedAt = isoAtDay(anchor, user.daysAgo, 10, 5 + index);
      examAttemptRows.push([
        `exa_demo_${user.key}_${String(index + 1).padStart(3, "0")}`,
        tenantId,
        DEMO_PROJECT_ID,
        user.userId,
        `exb_demo_${user.key}_hist`,
        spec.id,
        index + 1,
        submittedGrade,
        isWrong ? "属性判断偏差，误判相关度等级" : "依据判分规范判定",
        !isWrong,
        isoAtDay(anchor, user.daysAgo, 10, 0),
        submittedAt,
      ]);
      examResultRows.push([
        `egr_demo_exam_${user.key}_${String(index + 1).padStart(3, "0")}`,
        tenantId,
        DEMO_PROJECT_ID,
        null,
        user.userId,
        spec.id,
        "exam",
        spec.grade,
        submittedGrade,
        !isWrong,
        isWrong ? "属性判断偏差，误判相关度等级" : "历史通过记录",
        submittedAt,
      ]);
    }
  }
  await insertBatch(
    tx,
    "eval_exam_attempts",
    ["id", "tenant_id", "project_id", "user_id", "batch_id", "gold_label_id", "seq", "submitted_grade", "submitted_reason", "is_correct", "created_at", "submitted_at"],
    examAttemptRows,
  );

  const qcResultRows: Array<Array<unknown>> = [...examResultRows];
  const qcUsers = [
    { key: "admin", userId: ids.adminId },
    { key: "annotator", userId: ids.annotatorId },
  ];
  for (const user of qcUsers) {
    for (let index = 0; index < 10; index += 1) {
      const spec = stdLabels[index % stdLabels.length]!;
      const isWrong = index === 6;
      const submittedGrade = isWrong
        ? spec.grade === 0
          ? 1
          : Math.max(0, spec.grade - 1)
        : spec.grade;
      const at = isoAtDay(anchor, (index % 7) + 1, 11, index);
      qcResultRows.push([
        `egr_demo_qc_${user.key}_${String(index + 1).padStart(3, "0")}`,
        tenantId,
        DEMO_PROJECT_ID,
        null,
        user.userId,
        spec.id,
        "in_task",
        spec.grade,
        submittedGrade,
        !isWrong,
        isWrong ? "暗桩抽检错误：混淆相邻相关度" : "暗桩质检通过",
        at,
      ]);
    }
  }
  await insertBatch(
    tx,
    "eval_golden_results",
    ["id", "tenant_id", "project_id", "round_id", "user_id", "gold_label_id", "context", "expected_grade", "submitted_grade", "is_correct", "reason", "created_at"],
    qcResultRows,
  );

  /* Resample tasks --------------------------------------------------- */
  const resampleRows: Array<Array<unknown>> = [
    [
      "ers_demo_pending_001",
      tenantId,
      DEMO_PROJECT_ID,
      DEMO_CANDIDATE_ROUND_ID,
      "evi_demo_cand_001",
      ROUND_QUERY_SPECS[0]!.query.id,
      ROUND_QUERY_SPECS[0]!.items[0]!.grade,
      "pending",
      null,
      null,
      null,
      isoAtDay(anchor, 2, 15, 0),
      null,
    ],
    [
      "ers_demo_pending_002",
      tenantId,
      DEMO_PROJECT_ID,
      DEMO_CANDIDATE_ROUND_ID,
      "evi_demo_cand_005",
      ROUND_QUERY_SPECS[1]!.query.id,
      ROUND_QUERY_SPECS[1]!.items[0]!.grade,
      "pending",
      null,
      null,
      null,
      isoAtDay(anchor, 1, 15, 0),
      null,
    ],
    [
      "ers_demo_submitted_001",
      tenantId,
      DEMO_PROJECT_ID,
      DEMO_BASELINE_ROUND_ID,
      "evi_demo_base_001",
      ROUND_QUERY_SPECS[0]!.query.id,
      ROUND_QUERY_SPECS[0]!.items[3]!.grade,
      "submitted",
      ids.annotatorId,
      ROUND_QUERY_SPECS[0]!.items[3]!.grade,
      false,
      isoAtDay(anchor, 4, 13, 0),
      isoAtDay(anchor, 3, 10, 0),
    ],
    [
      "ers_demo_submitted_002",
      tenantId,
      DEMO_PROJECT_ID,
      DEMO_BASELINE_ROUND_ID,
      "evi_demo_base_018",
      ROUND_QUERY_SPECS[4]!.query.id,
      ROUND_QUERY_SPECS[4]!.items[3]!.grade,
      "submitted",
      ids.adminId,
      ROUND_QUERY_SPECS[4]!.items[3]!.grade + 1,
      true,
      isoAtDay(anchor, 4, 13, 30),
      isoAtDay(anchor, 3, 11, 0),
    ],
  ];
  await insertBatch(
    tx,
    "eval_resample_tasks",
    ["id", "tenant_id", "project_id", "round_id", "item_row_id", "query_id", "original_grade", "status", "assigned_user_id", "regrade", "overturned", "created_at", "submitted_at"],
    resampleRows,
  );

  /* Regression gates ------------------------------------------------- */
  const thresholds = JSON.stringify({
    max_ndcg_drop: 0.02,
    max_single_query_drop: 0.1,
    max_zero_result_rate_increase: 0.05,
    min_improved_target_queries_ratio: 0.6,
  });
  const gateRows = [
    {
      id: DEMO_GATE_V1_PASS_ID,
      idempotencyKey: "demo-seed-gate-v1",
      verdict: "pass",
      sourceRef: { system: "rulepilot", ruleset_id: DEMO_RULESET_ID, ruleset_version: DEMO_RELEASE_V1 },
      metrics: {
        k: 10,
        baseline_ndcg: 0.718,
        candidate_ndcg: 0.842,
        ndcg_delta: 0.124,
        zero_result_rate_delta: -0.026,
        target_improved_ratio: 0.8,
        regressed_query_count: 0,
      },
      failedChecks: [],
      regressedQueries: [],
      daysAgo: 7,
    },
    {
      id: DEMO_GATE_V2_FAIL_ID,
      idempotencyKey: "demo-seed-gate-v2-fail",
      verdict: "fail",
      sourceRef: { system: "rulepilot", ruleset_id: DEMO_RULESET_ID, ruleset_version: DEMO_RELEASE_V2 },
      metrics: {
        k: 10,
        baseline_ndcg: 0.842,
        candidate_ndcg: 0.801,
        ndcg_delta: -0.041,
        zero_result_rate_delta: 0.018,
        target_improved_ratio: 0.5,
        regressed_query_count: 2,
      },
      failedChecks: ["max_ndcg_drop", "max_single_query_drop", "min_improved_target_queries_ratio"],
      regressedQueries: [
        {
          query: "防晒冰袖男",
          query_id: findQuery("防晒冰袖男").id,
          baseline_ndcg: 0.92,
          candidate_ndcg: 0.41,
          delta: -0.51,
          reason: "激进改写召回不相关服饰，导致相关性退化",
        },
        {
          query: "机械键盘",
          query_id: findQuery("机械键盘").id,
          baseline_ndcg: 0.88,
          candidate_ndcg: 0.57,
          delta: -0.31,
          reason: "分类 boost 未覆盖干扰配件，主品排序未达预期",
        },
      ],
      daysAgo: 3,
    },
    {
      id: DEMO_GATE_V2_RETRY_PASS_ID,
      idempotencyKey: "demo-seed-gate-v2-retry-pass",
      verdict: "pass",
      sourceRef: { system: "rulepilot", ruleset_id: DEMO_RULESET_ID, ruleset_version: DEMO_RELEASE_V2 },
      metrics: {
        k: 10,
        baseline_ndcg: 0.718,
        candidate_ndcg: 0.842,
        ndcg_delta: 0.124,
        zero_result_rate_delta: -0.026,
        target_improved_ratio: 0.9,
        regressed_query_count: 0,
      },
      failedChecks: [],
      regressedQueries: [],
      daysAgo: 1,
    },
  ];
  const gateRunRows = gateRows.map((gate) => {
    const gateAt = isoAtDay(anchor, gate.daysAgo, 10, 30);
    return [
      gate.id,
      tenantId,
      DEMO_PROJECT_ID,
      gate.idempotencyKey,
      sha256Hex(gate.idempotencyKey),
      "hybrid_async",
      "completed",
      gate.verdict,
      JSON.stringify(gate.sourceRef),
      DEMO_BASELINE_ROUND_ID,
      DEMO_CANDIDATE_ROUND_ID,
      thresholds,
      JSON.stringify(gate.metrics),
      JSON.stringify(gate.failedChecks),
      JSON.stringify(gate.regressedQueries),
      null,
      null,
      gateAt,
      gateAt,
      gateAt,
    ];
  });
  await insertBatch(
    tx,
    "eval_gate_runs",
    ["id", "tenant_id", "project_id", "idempotency_key", "request_fingerprint", "mode", "status", "verdict", "source_ref", "baseline_round_id", "candidate_round_id", "thresholds", "metrics", "failed_checks", "regressed_queries", "callback_url", "error_code", "created_at", "updated_at", "completed_at"],
    gateRunRows,
  );
  void utcDayBucket;
  void shopRoundAt;
}
