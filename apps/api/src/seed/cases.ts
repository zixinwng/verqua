import { createDemoSearchEngine, getDemoProduct } from "@verqua/demo-search";
import type { PlatformDatabase } from "@verqua/platform";
import { queryHash } from "@verqua/shared";
import {
  DEMO_CLUSTER_FAKE_BLOCK,
  DEMO_CLUSTER_PHONE_CASE,
  DEMO_CLUSTER_RANKING,
  DEMO_CLUSTER_RECALL,
  DEMO_CLUSTER_SHOP_001,
  DEMO_CLUSTER_SHOP_002,
  DEMO_CLUSTER_SYNONYM,
  DEMO_CLUSTER_TAIL_CTR,
  DEMO_CLUSTER_ZERO_SLEEVE,
  DEMO_EXPERIMENT_ID,
  DEMO_PROJECT_ID,
  DEMO_RELEASE_V1,
  DEMO_RELEASE_V2,
  DEMO_SHOP_PROJECT_ID,
  DEMO_SHOP_RELEASE_V1,
  DEMO_SYNONYM_EXPERIMENT_ID,
  type DemoSeedContext,
} from "./constants.js";
import { insertBatch } from "./insert.js";
import { dayStartAgo, HOUR_MS } from "./prng.js";

interface ClusterSeed {
  id: string;
  projectId: string;
  key: string;
  title: string;
  status: "open" | "attributed" | "fixing" | "verified" | "closed";
  bucket: "zero_result" | "low_relevance" | "low_ctr" | "feedback" | "mixed" | "policy_risk";
  severity: "low" | "medium" | "high" | "critical";
  category: string | null;
  summary: string | null;
  confidence: number | null;
  recommendation: string | null;
  linkedRulesetVersion: string | null;
  linkedExperimentId: string | null;
  assigneeKey: "admin" | "reviewer" | "ops" | null;
  createdDaysAgo: number;
  updatedDaysAgo: number;
  updatedHour?: number;
  queries: string[];
}

interface CaseSeed {
  id: string;
  clusterId: string;
  projectId: string;
  query: string;
  title: string;
  description: string;
  source: "queryjudge" | "online_signal" | "feedback" | "gateway_zero_result";
  status: "new" | "attributed" | "fixing" | "verified" | "closed";
  severity: "low" | "medium" | "high" | "critical";
  signalType: "zero_result" | "low_relevance" | "low_ctr" | "feedback" | "other";
  affectedPv: number;
  symptomTags: string[];
  reasons: string[];
  snapshotQuery: string;
  createdDaysAgo: number;
  linkedRulesetVersion: string | null;
  linkedExperimentId: string | null;
}

const CLUSTER_SEEDS: ClusterSeed[] = [
  {
    id: DEMO_CLUSTER_PHONE_CASE,
    projectId: DEMO_PROJECT_ID,
    key: "ck_demo_phone_case",
    title: "iPhone 搜机被手机壳霸屏",
    status: "verified",
    bucket: "low_relevance",
    severity: "critical",
    category: "tokenization",
    summary:
      "用户输入无空格型号 iphone16pro 时，关键词堆砌的手机壳商品抢占 Top 3，手机本体无法在同一分词粒度命中；同时缺少同义词扩展与配件降权。",
    confidence: 92,
    recommendation:
      "补充 iphone16pro ↔ iphone 16 pro 双向同义词并降低配件类目权重，经 v1 规则集灰度验证后进入验证关闭。",
    linkedRulesetVersion: DEMO_RELEASE_V1,
    linkedExperimentId: DEMO_SYNONYM_EXPERIMENT_ID,
    assigneeKey: "admin",
    createdDaysAgo: 10,
    updatedDaysAgo: 6,
    updatedHour: 18,
    queries: ["iphone16pro", "苹果16pro"],
  },
  {
    id: DEMO_CLUSTER_ZERO_SLEEVE,
    projectId: DEMO_PROJECT_ID,
    key: "ck_demo_zero_sleeve",
    title: "冰袖组合词零结果",
    status: "closed",
    bucket: "zero_result",
    severity: "high",
    category: "tokenization",
    summary:
      "连续长尾短语「防晒冰袖男」在索引中不存在连续命中，导致零结果；需要改写为可分词的「冰袖 男士 防晒」组合。",
    confidence: 95,
    recommendation:
      "新增 rewrite 规则将「防晒冰袖男」改写为「冰袖 男士 防晒」，回归验证后确认关闭问题簇。",
    linkedRulesetVersion: DEMO_RELEASE_V1,
    linkedExperimentId: DEMO_SYNONYM_EXPERIMENT_ID,
    assigneeKey: "admin",
    createdDaysAgo: 10,
    updatedDaysAgo: 5,
    updatedHour: 17,
    queries: ["防晒冰袖男", "男士冰袖防晒"],
  },
  {
    id: DEMO_CLUSTER_SYNONYM,
    projectId: DEMO_PROJECT_ID,
    key: "ck_demo_synonym",
    title: "降噪耳机同义词缺失",
    status: "fixing",
    bucket: "zero_result",
    severity: "high",
    category: "synonym",
    summary:
      "目录商品多标注为「无线降噪耳机 / 蓝牙降噪」，口语化查询「主动降噪耳机」「降噪豆」缺少双向同义词扩展，导致召回不足或零结果。",
    confidence: 88,
    recommendation:
      "配置双向同义词规则覆盖 降噪耳机 / 主动降噪耳机 / 无线降噪耳机 / 降噪豆，并纳入 v2 规则集与主搜规则实验验证。",
    linkedRulesetVersion: DEMO_RELEASE_V2,
    linkedExperimentId: DEMO_EXPERIMENT_ID,
    assigneeKey: "admin",
    createdDaysAgo: 9,
    updatedDaysAgo: 1,
    updatedHour: 16,
    queries: ["降噪耳机", "主动降噪耳机", "降噪豆", "无线降噪耳机"],
  },
  {
    id: DEMO_CLUSTER_RANKING,
    projectId: DEMO_PROJECT_ID,
    key: "ck_demo_ranking",
    title: "头部热词配件排序偏差",
    status: "fixing",
    bucket: "low_relevance",
    severity: "high",
    category: "ranking",
    summary:
      "机械键盘、户外露营灯与儿童防晒衣等头部词被关键词密度更高的配件/非目标类目商品占据首屏，热销主品排在 4 名开外。",
    confidence: 84,
    recommendation:
      "对目标类目配置 boost 并对热销主品设置 pin，结合 v2 候选规则集在沙箱与回归门禁中验证。",
    linkedRulesetVersion: DEMO_RELEASE_V2,
    linkedExperimentId: DEMO_EXPERIMENT_ID,
    assigneeKey: "reviewer",
    createdDaysAgo: 9,
    updatedDaysAgo: 1,
    updatedHour: 16,
    queries: ["机械键盘", "户外露营灯", "儿童防晒衣"],
  },
  {
    id: DEMO_CLUSTER_RECALL,
    projectId: DEMO_PROJECT_ID,
    key: "ck_demo_recall",
    title: "咖啡机品牌别名召回不全",
    status: "attributed",
    bucket: "zero_result",
    severity: "medium",
    category: "recall",
    summary:
      "Delonghi/飞利浦等品牌别名与「全自动咖啡机」组合词未被索引覆盖，原始召回结果为空或不足。",
    confidence: 81,
    recommendation:
      "补充品牌别名同义词与 fallback_query 保底召回，先由 Autopilot 生成规则草稿并进入沙箱回放。",
    linkedRulesetVersion: null,
    linkedExperimentId: null,
    assigneeKey: null,
    createdDaysAgo: 8,
    updatedDaysAgo: 2,
    updatedHour: 14,
    queries: ["Delonghi咖啡机", "飞利浦全自动咖啡机", "德龙咖啡机"],
  },
  {
    id: DEMO_CLUSTER_FAKE_BLOCK,
    projectId: DEMO_PROJECT_ID,
    key: "ck_demo_fake_block",
    title: "低质仿品与测试店污染",
    status: "open",
    bucket: "policy_risk",
    severity: "high",
    category: null,
    summary: null,
    confidence: null,
    recommendation: null,
    linkedRulesetVersion: null,
    linkedExperimentId: null,
    assigneeKey: null,
    createdDaysAgo: 5,
    updatedDaysAgo: 1,
    updatedHour: 11,
    queries: ["高仿耳机", "低价蓝牙耳机"],
  },
  {
    id: DEMO_CLUSTER_TAIL_CTR,
    projectId: DEMO_PROJECT_ID,
    key: "ck_demo_tail_ctr",
    title: "户外/家居长尾词低点击",
    status: "open",
    bucket: "low_ctr",
    severity: "medium",
    category: null,
    summary: null,
    confidence: null,
    recommendation: null,
    linkedRulesetVersion: null,
    linkedExperimentId: null,
    assigneeKey: null,
    createdDaysAgo: 4,
    updatedDaysAgo: 1,
    updatedHour: 9,
    queries: ["折叠瑜伽垫加厚", "旅行双肩包防盗"],
  },
  {
    id: DEMO_CLUSTER_SHOP_001,
    projectId: DEMO_SHOP_PROJECT_ID,
    key: "ck_demo_shop_001",
    title: "官方旗舰店权重偏低",
    status: "attributed",
    bucket: "low_relevance",
    severity: "high",
    category: "ranking",
    summary: "商家搜索场景下官方旗舰店商品权重偏低，第三方专营店结果在品牌直达词中排在前面。",
    confidence: 79,
    recommendation:
      "为 shop_type=official_flagship 配置 boost，并将苹果官方旗舰店热销主品置顶到首位。",
    linkedRulesetVersion: DEMO_SHOP_RELEASE_V1,
    linkedExperimentId: null,
    assigneeKey: "reviewer",
    createdDaysAgo: 6,
    updatedDaysAgo: 3,
    updatedHour: 15,
    queries: ["苹果官方旗舰店", "索尼旗舰店", "官方旗舰店"],
  },
  {
    id: DEMO_CLUSTER_SHOP_002,
    projectId: DEMO_SHOP_PROJECT_ID,
    key: "ck_demo_shop_002",
    title: "违规第三方店铺混入",
    status: "open",
    bucket: "policy_risk",
    severity: "medium",
    category: null,
    summary: null,
    confidence: null,
    recommendation: null,
    linkedRulesetVersion: null,
    linkedExperimentId: null,
    assigneeKey: null,
    createdDaysAgo: 2,
    updatedDaysAgo: 0,
    updatedHour: 9,
    queries: ["低价数码专营店"],
  },
];

const CASE_SEEDS: CaseSeed[] = [
  {
    id: "cas_demo_phone_001",
    clusterId: DEMO_CLUSTER_PHONE_CASE,
    projectId: DEMO_PROJECT_ID,
    query: "iphone16pro",
    title: "iphone16pro 前 3 名全是手机壳",
    description: "关键词堆砌的 6 个 iPhone 16 Pro 手机壳抢占 Top 3，Apple iPhone 16 Pro 本体排在 4 名之后。",
    source: "gateway_zero_result",
    status: "verified",
    severity: "critical",
    signalType: "low_relevance",
    affectedPv: 4200,
    symptomTags: ["low_relevance", "keyword_stuffing"],
    reasons: ["配件压过主品", "同义词缺失"],
    snapshotQuery: "iphone16pro",
    createdDaysAgo: 10,
    linkedRulesetVersion: DEMO_RELEASE_V1,
    linkedExperimentId: DEMO_SYNONYM_EXPERIMENT_ID,
  },
  {
    id: "cas_demo_phone_002",
    clusterId: DEMO_CLUSTER_PHONE_CASE,
    projectId: DEMO_PROJECT_ID,
    query: "苹果16pro",
    title: "苹果16pro 无法召回手机本体",
    description: "中文品牌+型号组合无空格时未命中手机本体，仅返回零散配件。",
    source: "feedback",
    status: "verified",
    severity: "high",
    signalType: "low_relevance",
    affectedPv: 1800,
    symptomTags: ["low_relevance", "synonym_missing"],
    reasons: ["品牌型号写法不一致", "缺少同义词"],
    snapshotQuery: "iphone16pro",
    createdDaysAgo: 10,
    linkedRulesetVersion: DEMO_RELEASE_V1,
    linkedExperimentId: DEMO_SYNONYM_EXPERIMENT_ID,
  },
  {
    id: "cas_demo_zero_001",
    clusterId: DEMO_CLUSTER_ZERO_SLEEVE,
    projectId: DEMO_PROJECT_ID,
    query: "防晒冰袖男",
    title: "防晒冰袖男 零结果",
    description: "连续短语「防晒冰袖男」在目录中无连续匹配，原始检索返回空结果。",
    source: "gateway_zero_result",
    status: "closed",
    severity: "high",
    signalType: "zero_result",
    affectedPv: 2600,
    symptomTags: ["zero_result", "rewrite_missing"],
    reasons: ["连续长尾短语零结果", "需要查询改写"],
    snapshotQuery: "冰袖 男士 防晒",
    createdDaysAgo: 10,
    linkedRulesetVersion: DEMO_RELEASE_V1,
    linkedExperimentId: DEMO_SYNONYM_EXPERIMENT_ID,
  },
  {
    id: "cas_demo_zero_002",
    clusterId: DEMO_CLUSTER_ZERO_SLEEVE,
    projectId: DEMO_PROJECT_ID,
    query: "男士冰袖防晒",
    title: "男士冰袖防晒 词序变体召回不足",
    description: "用户词序变化后虽可命中但排序与召回数量不稳定。",
    source: "queryjudge",
    status: "closed",
    severity: "medium",
    signalType: "zero_result",
    affectedPv: 600,
    symptomTags: ["zero_result", "ranking_bias"],
    reasons: ["词序敏感", "改写覆盖不足"],
    snapshotQuery: "冰袖 男士 防晒",
    createdDaysAgo: 9,
    linkedRulesetVersion: DEMO_RELEASE_V1,
    linkedExperimentId: DEMO_SYNONYM_EXPERIMENT_ID,
  },
  {
    id: "cas_demo_synonym_001",
    clusterId: DEMO_CLUSTER_SYNONYM,
    projectId: DEMO_PROJECT_ID,
    query: "降噪耳机",
    title: "降噪耳机 召回结果混入低质配件",
    description: "口语化降噪耳机缺少统一召回策略，低价耳机与配件混入头部。",
    source: "online_signal",
    status: "fixing",
    severity: "high",
    signalType: "low_relevance",
    affectedPv: 3200,
    symptomTags: ["low_relevance", "synonym_missing"],
    reasons: ["口语化同义词缺失", "召回质量不稳定"],
    snapshotQuery: "无线降噪耳机",
    createdDaysAgo: 9,
    linkedRulesetVersion: DEMO_RELEASE_V2,
    linkedExperimentId: DEMO_EXPERIMENT_ID,
  },
  {
    id: "cas_demo_synonym_002",
    clusterId: DEMO_CLUSTER_SYNONYM,
    projectId: DEMO_PROJECT_ID,
    query: "主动降噪耳机",
    title: "主动降噪耳机 零结果",
    description: "目录商品多标注为无线降噪耳机/蓝牙降噪，主动降噪耳机原始检索零结果。",
    source: "gateway_zero_result",
    status: "fixing",
    severity: "high",
    signalType: "zero_result",
    affectedPv: 2400,
    symptomTags: ["zero_result", "synonym_missing"],
    reasons: ["同义词缺失", "属性词不匹配"],
    snapshotQuery: "无线降噪耳机",
    createdDaysAgo: 9,
    linkedRulesetVersion: DEMO_RELEASE_V2,
    linkedExperimentId: DEMO_EXPERIMENT_ID,
  },
  {
    id: "cas_demo_synonym_003",
    clusterId: DEMO_CLUSTER_SYNONYM,
    projectId: DEMO_PROJECT_ID,
    query: "降噪豆",
    title: "降噪豆 仅召回 1 款耳机",
    description: "降噪豆口语表达未扩展到无线降噪耳机品类，召回数量不足。",
    source: "feedback",
    status: "fixing",
    severity: "medium",
    signalType: "low_relevance",
    affectedPv: 900,
    symptomTags: ["synonym_missing", "recall_gap"],
    reasons: ["口语别名未覆盖", "仅召回单一型号"],
    snapshotQuery: "降噪豆",
    createdDaysAgo: 8,
    linkedRulesetVersion: DEMO_RELEASE_V2,
    linkedExperimentId: DEMO_EXPERIMENT_ID,
  },
  {
    id: "cas_demo_synonym_004",
    clusterId: DEMO_CLUSTER_SYNONYM,
    projectId: DEMO_PROJECT_ID,
    query: "无线降噪耳机",
    title: "无线降噪耳机 主品排序波动",
    description: "同义词扩展前无线降噪耳机结果排序波动明显，旗舰款未稳定置顶。",
    source: "online_signal",
    status: "fixing",
    severity: "medium",
    signalType: "low_relevance",
    affectedPv: 1800,
    symptomTags: ["low_relevance", "ranking_bias"],
    reasons: ["旗舰主品曝光不稳定", "同义词扩展后需置顶"],
    snapshotQuery: "无线降噪耳机",
    createdDaysAgo: 8,
    linkedRulesetVersion: DEMO_RELEASE_V2,
    linkedExperimentId: DEMO_EXPERIMENT_ID,
  },
  {
    id: "cas_demo_ranking_001",
    clusterId: DEMO_CLUSTER_RANKING,
    projectId: DEMO_PROJECT_ID,
    query: "机械键盘",
    title: "机械键盘 前 4 名均为键帽清洁刷",
    description: "键帽、清洁软胶刷与拔键器因关键词密度排在机械键盘主品之前。",
    source: "feedback",
    status: "fixing",
    severity: "high",
    signalType: "low_relevance",
    affectedPv: 2600,
    symptomTags: ["low_relevance", "ranking_bias"],
    reasons: ["配件关键词堆砌", "目标类目未被加权"],
    snapshotQuery: "机械键盘",
    createdDaysAgo: 9,
    linkedRulesetVersion: DEMO_RELEASE_V2,
    linkedExperimentId: DEMO_EXPERIMENT_ID,
  },
  {
    id: "cas_demo_ranking_002",
    clusterId: DEMO_CLUSTER_RANKING,
    projectId: DEMO_PROJECT_ID,
    query: "户外露营灯",
    title: "户外露营灯 前 4 名为帐篷配件",
    description: "帐篷支架/地钉等配件因标题堆词压过户外露营灯主品。",
    source: "online_signal",
    status: "fixing",
    severity: "high",
    signalType: "low_relevance",
    affectedPv: 1500,
    symptomTags: ["low_relevance", "ranking_bias"],
    reasons: ["配件占首屏", "热销主品未置顶"],
    snapshotQuery: "户外露营灯",
    createdDaysAgo: 9,
    linkedRulesetVersion: DEMO_RELEASE_V2,
    linkedExperimentId: DEMO_EXPERIMENT_ID,
  },
  {
    id: "cas_demo_ranking_003",
    clusterId: DEMO_CLUSTER_RANKING,
    projectId: DEMO_PROJECT_ID,
    query: "儿童防晒衣",
    title: "儿童防晒衣 目标类目主品排在 4 名外",
    description: "母婴类目防晒衣与关键词堆砌商品占据首屏，服饰类目标主品曝光不足。",
    source: "online_signal",
    status: "fixing",
    severity: "medium",
    signalType: "low_relevance",
    affectedPv: 1900,
    symptomTags: ["low_relevance", "category_bias"],
    reasons: ["类目排序偏差", "服饰类目主品未被加权"],
    snapshotQuery: "儿童防晒衣",
    createdDaysAgo: 9,
    linkedRulesetVersion: DEMO_RELEASE_V2,
    linkedExperimentId: DEMO_EXPERIMENT_ID,
  },
  {
    id: "cas_demo_recall_001",
    clusterId: DEMO_CLUSTER_RECALL,
    projectId: DEMO_PROJECT_ID,
    query: "Delonghi咖啡机",
    title: "Delonghi咖啡机 零结果",
    description: "英文品牌别名 Delonghi 与中文品类词组合未命中商品标题，原始召回为零。",
    source: "online_signal",
    status: "attributed",
    severity: "high",
    signalType: "zero_result",
    affectedPv: 1300,
    symptomTags: ["zero_result", "recall_gap"],
    reasons: ["品牌英文别名缺失", "品牌+品类组合无兜底"],
    snapshotQuery: "咖啡机",
    createdDaysAgo: 8,
    linkedRulesetVersion: null,
    linkedExperimentId: null,
  },
  {
    id: "cas_demo_recall_002",
    clusterId: DEMO_CLUSTER_RECALL,
    projectId: DEMO_PROJECT_ID,
    query: "飞利浦全自动咖啡机",
    title: "飞利浦全自动咖啡机 零结果",
    description: "长品牌组合词与商品标题不完全连续，原始召回为空。",
    source: "feedback",
    status: "attributed",
    severity: "medium",
    signalType: "zero_result",
    affectedPv: 1100,
    symptomTags: ["zero_result", "recall_gap"],
    reasons: ["长组合词无法命中", "缺少保底召回"],
    snapshotQuery: "咖啡机",
    createdDaysAgo: 8,
    linkedRulesetVersion: null,
    linkedExperimentId: null,
  },
  {
    id: "cas_demo_recall_003",
    clusterId: DEMO_CLUSTER_RECALL,
    projectId: DEMO_PROJECT_ID,
    query: "德龙咖啡机",
    title: "德龙咖啡机 品牌词召回不足",
    description: "中文品牌词与跑品类的覆盖有限，需要别名同义词与保底召回策略。",
    source: "queryjudge",
    status: "attributed",
    severity: "medium",
    signalType: "zero_result",
    affectedPv: 800,
    symptomTags: ["zero_result", "recall_gap"],
    reasons: ["品牌词覆盖不足", "同义词策略缺失"],
    snapshotQuery: "德龙意式咖啡机",
    createdDaysAgo: 7,
    linkedRulesetVersion: null,
    linkedExperimentId: null,
  },
  {
    id: "cas_demo_fake_001",
    clusterId: DEMO_CLUSTER_FAKE_BLOCK,
    projectId: DEMO_PROJECT_ID,
    query: "高仿耳机",
    title: "高仿耳机 召回测试店低质仿品",
    description: "违规测试店的高仿蓝牙耳机与低价仿品混入结果，需要店铺/商品维度屏蔽。",
    source: "online_signal",
    status: "new",
    severity: "high",
    signalType: "low_relevance",
    affectedPv: 1600,
    symptomTags: ["policy_risk", "low_quality_item"],
    reasons: ["违规店铺商品混入", "缺少 block 规则"],
    snapshotQuery: "高仿耳机",
    createdDaysAgo: 5,
    linkedRulesetVersion: null,
    linkedExperimentId: null,
  },
  {
    id: "cas_demo_fake_002",
    clusterId: DEMO_CLUSTER_FAKE_BLOCK,
    projectId: DEMO_PROJECT_ID,
    query: "低价蓝牙耳机",
    title: "低价蓝牙耳机 混入违规刷单样品",
    description: "低价蓝牙耳机查询召回 shop_violation_test 的刷单测试样品。",
    source: "feedback",
    status: "new",
    severity: "high",
    signalType: "low_relevance",
    affectedPv: 1200,
    symptomTags: ["policy_risk", "low_quality_item"],
    reasons: ["测试店商品污染", "需要优先级屏蔽"],
    snapshotQuery: "低价蓝牙耳机",
    createdDaysAgo: 5,
    linkedRulesetVersion: null,
    linkedExperimentId: null,
  },
  {
    id: "cas_demo_tail_001",
    clusterId: DEMO_CLUSTER_TAIL_CTR,
    projectId: DEMO_PROJECT_ID,
    query: "折叠瑜伽垫加厚",
    title: "折叠瑜伽垫加厚 点击率偏低",
    description: "折叠瑜伽垫加厚有曝光但 CTR 明显低于运动类目均值，首屏吸引力不足。",
    source: "online_signal",
    status: "new",
    severity: "medium",
    signalType: "low_ctr",
    affectedPv: 240,
    symptomTags: ["low_ctr", "tail_query"],
    reasons: ["长尾词点击率偏低", "商品标题卖点不突出"],
    snapshotQuery: "折叠瑜伽垫加厚",
    createdDaysAgo: 4,
    linkedRulesetVersion: null,
    linkedExperimentId: null,
  },
  {
    id: "cas_demo_tail_002",
    clusterId: DEMO_CLUSTER_TAIL_CTR,
    projectId: DEMO_PROJECT_ID,
    query: "旅行双肩包防盗",
    title: "旅行双肩包防盗 低点击",
    description: "旅行双肩包防盗查询曝光稳定但 CTR 偏低，长尾词转化不足。",
    source: "feedback",
    status: "new",
    severity: "medium",
    signalType: "low_ctr",
    affectedPv: 340,
    symptomTags: ["low_ctr", "tail_query"],
    reasons: ["长尾查询点击率偏低", "缺少场景化卖点"],
    snapshotQuery: "旅行双肩包防盗",
    createdDaysAgo: 4,
    linkedRulesetVersion: null,
    linkedExperimentId: null,
  },
  {
    id: "cas_demo_shop_001",
    clusterId: DEMO_CLUSTER_SHOP_001,
    projectId: DEMO_SHOP_PROJECT_ID,
    query: "苹果官方旗舰店",
    title: "苹果官方旗舰店 旗舰店权重偏低",
    description: "商家搜索中第三方配件店铺排在苹果官方旗舰店之前，官方旗舰店权重不足。",
    source: "online_signal",
    status: "attributed",
    severity: "high",
    signalType: "low_relevance",
    affectedPv: 2200,
    symptomTags: ["low_relevance", "shop_weight"],
    reasons: ["官方旗舰店未加权", "店铺属性未参与排序"],
    snapshotQuery: "苹果官方旗舰店",
    createdDaysAgo: 6,
    linkedRulesetVersion: DEMO_SHOP_RELEASE_V1,
    linkedExperimentId: null,
  },
  {
    id: "cas_demo_shop_002",
    clusterId: DEMO_CLUSTER_SHOP_001,
    projectId: DEMO_SHOP_PROJECT_ID,
    query: "索尼旗舰店",
    title: "索尼旗舰店 权重排序偏差",
    description: "索尼旗舰店查询下第三方专营店商品排在旗舰店之前。",
    source: "feedback",
    status: "attributed",
    severity: "medium",
    signalType: "low_relevance",
    affectedPv: 1400,
    symptomTags: ["low_relevance", "shop_weight"],
    reasons: ["旗舰店属性未加权", "店铺直达排序偏差"],
    snapshotQuery: "索尼旗舰店",
    createdDaysAgo: 6,
    linkedRulesetVersion: DEMO_SHOP_RELEASE_V1,
    linkedExperimentId: null,
  },
  {
    id: "cas_demo_shop_003",
    clusterId: DEMO_CLUSTER_SHOP_001,
    projectId: DEMO_SHOP_PROJECT_ID,
    query: "官方旗舰店",
    title: "官方旗舰店 通用词被专营店稀释",
    description: "官方旗舰店泛词下专营店与旗舰店混排，旗舰店占比偏低。",
    source: "online_signal",
    status: "attributed",
    severity: "medium",
    signalType: "low_relevance",
    affectedPv: 3000,
    symptomTags: ["low_relevance", "shop_weight"],
    reasons: ["旗舰店泛词排序偏低", "第三方店铺占比过高"],
    snapshotQuery: "官方旗舰店",
    createdDaysAgo: 5,
    linkedRulesetVersion: DEMO_SHOP_RELEASE_V1,
    linkedExperimentId: null,
  },
  {
    id: "cas_demo_shop_004",
    clusterId: DEMO_CLUSTER_SHOP_002,
    projectId: DEMO_SHOP_PROJECT_ID,
    query: "低价数码专营店",
    title: "违规测试店混入商家搜索结果",
    description: "违规测试店商品在专营店相关查询中混入结果，需要商家搜索项目级黑名单屏蔽。",
    source: "feedback",
    status: "new",
    severity: "medium",
    signalType: "low_relevance",
    affectedPv: 680,
    symptomTags: ["policy_risk", "violation_shop"],
    reasons: ["违规店铺混入", "需要 blocked_shop"],
    snapshotQuery: "违禁测试词",
    createdDaysAgo: 2,
    linkedRulesetVersion: null,
    linkedExperimentId: null,
  },
];

function isoAtDay(anchor: Date, days: number, hour = 10, minute = 0): string {
  return new Date(dayStartAgo(anchor, days).getTime() + hour * HOUR_MS + minute * 60_000).toISOString();
}

function centroidForQueries(queries: string[]): string {
  const dim = 32;
  const vector = new Array<number>(dim).fill(0);
  for (const query of queries) {
    const compact = query.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
    for (let index = 0; index + 1 < compact.length; index += 1) {
      const gram = compact.slice(index, index + 2);
      let hash = 2166136261;
      for (let cursor = 0; cursor < gram.length; cursor += 1) {
        hash ^= gram.charCodeAt(cursor);
        hash = Math.imul(hash, 16777619);
      }
      const bucket = Math.abs(hash) % dim;
      vector[bucket] = (vector[bucket] ?? 0) + 1;
    }
  }
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  const normalized = norm > 0 ? vector.map((value) => value / norm) : vector;
  return JSON.stringify({ dim, vector: normalized });
}

async function buildSnapshots(): Promise<Map<string, Array<Record<string, unknown>>>> {
  const engine = createDemoSearchEngine();
  const map = new Map<string, Array<Record<string, unknown>>>();
  const queries = [...new Set(CASE_SEEDS.map((item) => item.snapshotQuery))];
  for (const query of queries) {
    const response = await engine.search({ query, top_k: 5 });
    const items = response.items.map((entry) => ({
      rank: entry.rank,
      item_id: entry.item_id,
      title: entry.title,
      category: entry.category ?? null,
      brand: entry.brand ?? null,
      shop_id: entry.shop_id ?? null,
      price: typeof entry.price === "number" ? entry.price : null,
      score: entry.score,
    }));
    if (items.length === 0) {
      // Extreme safety net: attach first catalog product so snapshots never null out.
      const fallback = getDemoProduct("sku_phone_001");
      if (fallback) {
        items.push({
          rank: 1,
          item_id: fallback.item_id,
          title: fallback.title,
          category: fallback.category,
          brand: fallback.brand,
          shop_id: fallback.shop_id,
          price: fallback.price,
          score: 1,
        });
      }
    }
    map.set(query, items);
  }
  return map;
}

export async function seedCasesData(
  tx: PlatformDatabase,
  ctx: DemoSeedContext,
): Promise<void> {
  const marker = await tx.get<{ id: string }>(
    "SELECT id FROM case_clusters WHERE tenant_id = ? LIMIT 1",
    [ctx.ids.tenantId],
  );
  if (marker) return;

  const { anchor, ids } = ctx;
  const tenantId = ids.tenantId;
  const actorIdByKey: Record<string, string> = {
    admin: ids.adminId,
    reviewer: ids.reviewerId,
    ops: ids.opsId,
  };

  const clusterRows: Array<Array<unknown>> = [];
  const clustersById = new Map<string, ClusterSeed>();
  for (const cluster of CLUSTER_SEEDS) {
    clustersById.set(cluster.id, cluster);
    const createdAt = isoAtDay(anchor, cluster.createdDaysAgo, 9, 0);
    const updatedAt = isoAtDay(
      anchor,
      cluster.updatedDaysAgo,
      cluster.updatedHour ?? 16,
      0,
    );
    const casePv = CASE_SEEDS.filter((item) => item.clusterId === cluster.id).reduce(
      (sum, item) => sum + item.affectedPv,
      0,
    );
    clusterRows.push([
      cluster.id,
      tenantId,
      cluster.projectId,
      cluster.key,
      cluster.title,
      cluster.status,
      cluster.bucket,
      cluster.category,
      cluster.summary,
      cluster.confidence,
      cluster.recommendation,
      casePv,
      cluster.queries.length,
      centroidForQueries(cluster.queries),
      cluster.assigneeKey ? actorIdByKey[cluster.assigneeKey] ?? null : null,
      cluster.linkedRulesetVersion,
      cluster.linkedExperimentId,
      cluster.severity,
      "human",
      createdAt,
      updatedAt,
    ]);
  }
  await insertBatch(
    tx,
    "case_clusters",
    [
      "id",
      "tenant_id",
      "project_id",
      "cluster_key",
      "title",
      "status",
      "signal_bucket",
      "root_cause_category",
      "root_cause_summary",
      "confidence",
      "recommendation",
      "affected_pv",
      "case_count",
      "centroid_embedding_json",
      "assignee_id",
      "linked_ruleset_version",
      "linked_experiment_id",
      "severity",
      "severity_source",
      "created_at",
      "updated_at",
    ],
    clusterRows,
  );

  const snapshots = await buildSnapshots();
  const caseRows: Array<Array<unknown>> = [];
  for (let index = 0; index < CASE_SEEDS.length; index += 1) {
    const item = CASE_SEEDS[index]!;
    const cluster = clustersById.get(item.clusterId)!;
    const createdAt = isoAtDay(anchor, item.createdDaysAgo, 10, (index * 3) % 50);
    const updatedAt = isoAtDay(
      anchor,
      Math.max(0, Math.min(item.createdDaysAgo, cluster.updatedDaysAgo)),
      cluster.updatedHour ?? 16,
      (index * 2) % 55,
    );
    const snapshot = snapshots.get(item.snapshotQuery) ?? [];
    const title = item.title;
    caseRows.push([
      item.id,
      tenantId,
      item.projectId,
      item.query,
      queryHash(item.query),
      title,
      item.description,
      item.source,
      item.status,
      item.severity,
      item.signalType,
      item.affectedPv,
      2 + (index % 4),
      index % 3,
      JSON.stringify(item.symptomTags),
      JSON.stringify(item.reasons),
      JSON.stringify(snapshot),
      JSON.stringify({
        channel: "search",
        demo_seed: true,
        ...(item.snapshotQuery !== item.query
          ? { snapshot_query: item.snapshotQuery }
          : {}),
      }),
      item.projectId === DEMO_PROJECT_ID ? "batch_demo_main_001" : "batch_demo_shop_001",
      item.clusterId,
      null,
      null,
      null,
      item.linkedRulesetVersion,
      item.linkedExperimentId,
      createdAt,
      updatedAt,
    ]);
  }
  await insertBatch(
    tx,
    "case_items",
    [
      "id",
      "tenant_id",
      "project_id",
      "query",
      "query_hash",
      "title",
      "description",
      "source",
      "status",
      "severity",
      "signal_type",
      "affected_pv",
      "occurrence_count",
      "recurrence_count",
      "symptom_tags_json",
      "reasons_json",
      "snapshot_items_json",
      "metadata_json",
      "batch_id",
      "cluster_id",
      "source_round_id",
      "experiment_id",
      "variant_key",
      "linked_ruleset_version",
      "linked_experiment_id",
      "created_at",
      "updated_at",
    ],
    caseRows,
  );

  /* Attributions ----------------------------------------------------- */
  const attributionRows: Array<Array<unknown>> = [];
  const attributionCreatedByCluster = new Map<string, string>();
  for (const cluster of CLUSTER_SEEDS) {
    if (cluster.status === "open" || !cluster.category) continue;
    const short = cluster.id.replace(/^clu_demo_/, "").slice(0, 16);
    const cases = CASE_SEEDS.filter((item) => item.clusterId === cluster.id);
    const attributionId = `att_demo_${short}`;
    attributionCreatedByCluster.set(cluster.id, attributionId);
    const createdAt = isoAtDay(anchor, Math.max(0, cluster.createdDaysAgo - 2), 14, 0);
    const evidence = {
      case_ids: cases.map((item) => item.id),
      queries: cluster.queries,
      fallback: false,
      model: "demo-agent",
    };
    attributionRows.push([
      attributionId,
      tenantId,
      cluster.projectId,
      null,
      cluster.id,
      cluster.category,
      cluster.summary ?? cluster.title,
      cluster.confidence ?? 75,
      JSON.stringify(evidence),
      "proposed",
      "agent",
      createdAt,
    ]);
    if (cluster.id !== DEMO_CLUSTER_RECALL) {
      const confirmedAt = isoAtDay(anchor, Math.max(0, cluster.createdDaysAgo - 3), 16, 0);
      attributionRows.push([
        `att_demo_${short}_human`,
        tenantId,
        cluster.projectId,
        null,
        cluster.id,
        cluster.category,
        cluster.summary ?? cluster.title,
        cluster.confidence ?? 75,
        JSON.stringify({
          type: "human_attribution_confirmed",
          override_of_attribution_id: attributionId,
          effective_values: {
            root_cause_category: cluster.category,
            severity: cluster.severity,
            root_cause_summary: cluster.summary,
            recommendation: cluster.recommendation,
            assignee_id: cluster.assigneeKey
              ? actorIdByKey[cluster.assigneeKey] ?? null
              : null,
          },
          changed_fields: [],
          actor: { type: "user", id: cluster.assigneeKey ? actorIdByKey[cluster.assigneeKey] : ids.adminId },
        }),
        "confirmed",
        "human",
        confirmedAt,
      ]);
    }
  }
  await insertBatch(
    tx,
    "case_attributions",
    [
      "id",
      "tenant_id",
      "project_id",
      "case_id",
      "cluster_id",
      "category",
      "hypothesis",
      "confidence",
      "evidence_json",
      "status",
      "proposed_by",
      "created_at",
    ],
    attributionRows,
  );

  /* History events --------------------------------------------------- */
  interface HistorySeed {
    clusterId: string;
    projectId: string;
    actorType: string;
    actorId: string | null;
    kind: string;
    fromStatus: string | null;
    toStatus: string | null;
    payload: Record<string, unknown>;
    createdAt: string;
  }
  const history: HistorySeed[] = [];
  for (const cluster of CLUSTER_SEEDS) {
    const projectId = cluster.projectId;
    const createdBase = cluster.createdDaysAgo;
    const createdAt = isoAtDay(anchor, createdBase, 9, 0);
    const cases = CASE_SEEDS.filter((item) => item.clusterId === cluster.id);
    const repQueries = cases.slice(0, 3).map((item) => ({
      case_id: item.id,
      query: item.query,
      query_hash: queryHash(item.query),
      affected_pv: item.affectedPv,
      symptom_tags: item.symptomTags,
    }));
    history.push({
      clusterId: cluster.id,
      projectId,
      actorType: "system",
      actorId: null,
      kind: "note",
      fromStatus: null,
      toStatus: "open",
      payload: {
        type: "cluster.created",
        queries: cluster.queries,
        case_count: cases.length,
        source: "demo-seed",
      },
      createdAt,
    });
    if (cluster.status === "open") continue;

    const attributionAt = isoAtDay(anchor, Math.max(0, createdBase - 2), 14, 0);
    history.push({
      clusterId: cluster.id,
      projectId,
      actorType: "system",
      actorId: null,
      kind: "attribution",
      fromStatus: "open",
      toStatus: "attributed",
      payload: {
        attribution_id: attributionCreatedByCluster.get(cluster.id) ?? null,
        category: cluster.category,
        confidence: cluster.confidence,
        fallback: false,
      },
      createdAt: attributionAt,
    });

    if (cluster.id !== DEMO_CLUSTER_RECALL) {
      const confirmAt = isoAtDay(anchor, Math.max(0, createdBase - 3), 16, 0);
      history.push({
        clusterId: cluster.id,
        projectId,
        actorType: "user",
        actorId: cluster.assigneeKey ? actorIdByKey[cluster.assigneeKey] : ids.adminId,
        kind: "attribution",
        fromStatus: "attributed",
        toStatus: "attributed",
        payload: {
          type: "human_attribution_confirmed",
          category: cluster.category,
          severity: cluster.severity,
          changed_fields: [],
        },
        createdAt: confirmAt,
      });
    }

    if (cluster.status === "fixing" || cluster.status === "verified" || cluster.status === "closed") {
      const handoffAt = isoAtDay(anchor, Math.max(0, createdBase - 4), 11, 0);
      history.push({
        clusterId: cluster.id,
        projectId,
        actorType: "user",
        actorId: cluster.assigneeKey ? actorIdByKey[cluster.assigneeKey] : ids.adminId,
        kind: "transition",
        fromStatus: "attributed",
        toStatus: "fixing",
        payload: {
          type: "cluster.handoff",
          event: "cluster.handoff",
          project_id: projectId,
          cluster_id: cluster.id,
          title: cluster.title,
          root_cause_category: cluster.category,
          root_cause_summary: cluster.summary,
          recommendation: cluster.recommendation,
          affected_pv: cluster.queries.length,
          case_count: cases.length,
          representative_queries: repQueries,
          linked_ruleset_version: cluster.linkedRulesetVersion,
          linked_experiment_id: cluster.linkedExperimentId,
          triggered_by: cluster.assigneeKey ? actorIdByKey[cluster.assigneeKey] : ids.adminId,
          triggered_at: handoffAt,
        },
        createdAt: handoffAt,
      });
    }

    if (cluster.status === "verified" || cluster.status === "closed") {
      const verifiedAt = isoAtDay(anchor, cluster.updatedDaysAgo, 17, 0);
      const sampleQuery = cluster.queries[0]!;
      const sampleItems = snapshots.get(sampleQuery) ?? snapshots.get(cases[0]?.snapshotQuery ?? "") ?? [];
      history.push({
        clusterId: cluster.id,
        projectId,
        actorType: "user",
        actorId: ids.adminId,
        kind: "snapshot",
        fromStatus: "fixing",
        toStatus: cluster.status === "closed" ? "closed" : "verified",
        payload: {
          type: "verification_serp_sample",
          query: sampleQuery,
          query_hash: queryHash(sampleQuery),
          env: "primary",
          sampled_at: verifiedAt,
          result_count: sampleItems.length,
          ruleset_version: cluster.linkedRulesetVersion,
          snapshot_items: sampleItems,
        },
        createdAt: verifiedAt,
      });
      if (cluster.status === "closed") {
        history.push({
          clusterId: cluster.id,
          projectId,
          actorType: "user",
          actorId: ids.adminId,
          kind: "transition",
          fromStatus: "fixing",
          toStatus: "closed",
          payload: {
            type: "cluster.closure_confirmed",
            note: "规则生效后零结果与主品召回均恢复正常，确认闭环关闭。",
            linked_ruleset_version: cluster.linkedRulesetVersion,
            linked_experiment_id: cluster.linkedExperimentId,
          },
          createdAt: isoAtDay(anchor, cluster.updatedDaysAgo, cluster.updatedHour ?? 17, 0),
        });
      }
    }
  }

  history.push({
    clusterId: DEMO_CLUSTER_RANKING,
    projectId: DEMO_PROJECT_ID,
    actorType: "system",
    actorId: null,
    kind: "note",
    fromStatus: null,
    toStatus: null,
    payload: {
      type: "ai_merge_suggestion",
      suggestion_id: "msg_demo_001",
      pair_key: [DEMO_CLUSTER_RANKING, DEMO_CLUSTER_RECALL].sort().join("|"),
      source_cluster_ids: [DEMO_CLUSTER_RANKING, DEMO_CLUSTER_RECALL],
      target_cluster_id: DEMO_CLUSTER_RANKING,
      similarity: 0.74,
      reason_code: "high_centroid_similarity",
      reason: "两个问题簇都表现为目标商品排序靠后且召回不足，根因重叠度较高。",
      confidence: 0.74,
      status: "pending",
      created_at: isoAtDay(anchor, 1, 12, 0),
    },
    createdAt: isoAtDay(anchor, 1, 12, 0),
  });

  history.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  const historyRows = history.map((entry, index) => [
    `che_demo_${String(index + 1).padStart(3, "0")}`,
    tenantId,
    entry.projectId,
    null,
    entry.clusterId,
    entry.actorType,
    entry.actorId,
    entry.kind,
    entry.fromStatus,
    entry.toStatus,
    JSON.stringify(entry.payload),
    entry.createdAt,
  ]);
  await insertBatch(
    tx,
    "case_history_events",
    [
      "id",
      "tenant_id",
      "project_id",
      "case_id",
      "cluster_id",
      "actor_type",
      "actor_id",
      "kind",
      "from_status",
      "to_status",
      "payload_json",
      "created_at",
    ],
    historyRows,
  );
}
