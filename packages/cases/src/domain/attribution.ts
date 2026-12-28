import type {
  ClusterRootCauseCategory,
  ClusterSignalBucket,
} from "../db/schema.shared.js";

export interface RuleAttributionInput {
  title: string;
  signalBucket: ClusterSignalBucket;
  queries: string[];
  symptomTags: string[];
  reasons: string[];
  existingCategories?: string[];
}

export interface RuleAttributionResult {
  title: string;
  root_cause_category: ClusterRootCauseCategory;
  root_cause_summary: string;
  confidence: number;
  recommendation: string;
}

const CATEGORY_RECOMMENDATIONS: Record<ClusterRootCauseCategory, string> = {
  tokenization: "补充分词词典或空格归一化规则，验证 Query 切分结果",
  synonym: "建立双向同义词扩展，覆盖品牌缩写与中文型号",
  recall: "检查召回链路与索引覆盖，必要时增加保底召回/兜底策略",
  ranking: "调整排序权重，对目标类目、品牌或商品进行合理 boost/pin",
  data: "修复商品数据缺失、下架或属性错误后再回归验证",
  frontend: "排查前端展示、拼装或透传字段问题",
  other: "补充复现快照与人工归因，制定针对性修复方案",
  retrieval_context_missing: "补充外部知识库/FAQ 文档或优化底层 SERP 召回，避免证据缺失导致幻觉",
  trigger_mismatch: "调整触发策略（屏蔽词、放行词、意图门控或证据阈值）",
  prompt_defect: "强化 System Prompt 逐句引文约束与拒答指令，带入沙箱验证",
  model_capability_gap: "在沙箱对比更高阶模型或外部专有 RAG 服务",
  personalization_overfit: "调高相关性底线 min_base_score_ratio 至 >=0.6，并将对应类目或精准词的 blend_weight 下调约 30%（如 0.35 降至 0.24），在沙箱与离线门禁验证相关性后走轻量规则护栏发布",
  cold_start_degradation: "路由至工程与模型排查画像拉取超时、画像缺失降级与冷启保护失效链路，附带冷启分群 CTR/CVR 与画像降级率证据",
};

function containsAny(text: string, keywords: readonly string[]): boolean {
  const lower = text.toLowerCase();
  return keywords.some((keyword) => lower.includes(keyword.toLowerCase()));
}

export function ruleAttribution(
  input: RuleAttributionInput,
): RuleAttributionResult {
  const corpus = [
    input.title,
    ...input.queries,
    ...input.symptomTags,
    ...input.reasons,
    ...(input.existingCategories ?? []),
  ].join(" ");

  let category: ClusterRootCauseCategory = "other";
  if (
    containsAny(corpus, [
      "同义",
      "synonym",
      "别名",
      "缩写",
      "alias",
    ])
  ) {
    category = "synonym";
  } else if (
    containsAny(corpus, ["分词", "tokeniz", "切词", "拼写", "空格", "大小写"])
  ) {
    category = "tokenization";
  } else if (
    containsAny(corpus, ["前端", "frontend", "展示", "页面", "ui"])
  ) {
    category = "frontend";
  } else if (
    containsAny(corpus, ["数据", "data", "下架", "缺货", "属性错误"])
  ) {
    category = "data";
  } else if (
    containsAny(corpus, [
      "排序",
      "ranking",
      "rank",
      "boost",
      "bury",
      "相关性",
      "low_relevance",
      "low_relevance",
    ])
  ) {
    category = "ranking";
  } else if (
    containsAny(corpus, [
      "召回",
      "recall",
      "zero_result",
      "零结果",
      "无结果",
      "未召回",
      "空结果",
    ])
  ) {
    category = "recall";
  } else if (input.signalBucket === "zero_result") {
    category = "recall";
  } else if (input.signalBucket === "low_relevance") {
    category = "ranking";
  } else if (input.signalBucket === "low_ctr") {
    category = "ranking";
  }

  const sample = input.queries[0] ?? input.title;
  const summary =
    category === "other"
      ? `共性问题簇「${input.title}」需要人工进一步归因（代表 Query: ${sample}）`
      : `共性问题簇「${input.title}」的共性技术根因归类为 ${category}（代表 Query: ${sample}）`;

  return {
    title: input.title,
    root_cause_category: category,
    root_cause_summary: summary,
    confidence: category === "other" ? 45 : 65,
    recommendation: CATEGORY_RECOMMENDATIONS[category],
  };
}

export { CATEGORY_RECOMMENDATIONS };
