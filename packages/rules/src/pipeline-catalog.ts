import {
  DEFAULT_PIPELINE,
  RULE_HOOK_FOR_TYPE,
  RULE_HOOK_NAMES,
  STAGE_KINDS,
  clonePipelineDefinition,
  type PipelineDefinition,
  type PipelineTunableSpec,
  type RuleHookName,
  type RuleType,
} from "@verqua/runtime";

export interface PipelineCatalogHook {
  hook: RuleHookName;
  rule_types: RuleType[];
}

export interface PipelineCatalogProviderSlot {
  kind: "recall" | "fusion" | "rank" | "rerank" | "ad_mix";
  builtin: string[];
  external: string[];
}

export interface PipelineTemplate {
  id:
    | "ecommerce-standard"
    | "content-retrieval"
    | "multi-recall-fusion"
    | "ad-mix-search";
  name: string;
  description: string;
  readonly: true;
  definition: PipelineDefinition;
}

export const PIPELINE_TEMPLATES: readonly PipelineTemplate[] = [
  {
    id: "ecommerce-standard",
    name: "电商标准模板",
    description: "标准电商检索管线：查询改写 → 召回 → 后置过滤 → 调权 → 基础排序 → 置顶收口",
    readonly: true,
    definition: {
      schema_version: "1.0",
      pipeline_id: "ecommerce-standard",
      pipeline_version: "pl-ecommerce-standard-v1",
      stages: [
        { stage_id: "query_rules", kind: "rule_hook", hook: "pre_recall" },
        {
          stage_id: "primary_recall",
          kind: "recall",
          provider: "adapter",
          failure_policy: "required",
          timeout_ms: 800,
        },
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
  },
  {
    id: "content-retrieval",
    name: "内容检索模板",
    description: "偏向相关度与语义重排的内容/文档检索管线：调权与基线排序后接入可降级语义重排",
    readonly: true,
    definition: {
      schema_version: "1.0",
      pipeline_id: "content-retrieval",
      pipeline_version: "pl-content-retrieval-v1",
      stages: [
        { stage_id: "query_rules", kind: "rule_hook", hook: "pre_recall" },
        {
          stage_id: "content_recall",
          kind: "recall",
          provider: "adapter",
          failure_policy: "required",
          timeout_ms: 800,
        },
        { stage_id: "recall_rules", kind: "rule_hook", hook: "post_recall" },
        { stage_id: "score_rules", kind: "rule_hook", hook: "score_adjust" },
        {
          stage_id: "baseline_rank",
          kind: "rank",
          provider: "baseline",
          timeout_ms: 80,
        },
        {
          stage_id: "semantic_rerank",
          kind: "rerank",
          provider: "rest_json",
          failure_policy: "fail_open",
          timeout_ms: 350,
          config: { top_n: 30 },
          tunables: {
            top_n: { type: "number", default: 30, min: 5, max: 100 },
            blend_weight: { type: "number", default: 0.6, min: 0, max: 1 },
          },
        },
        { stage_id: "finalize_rules", kind: "rule_hook", hook: "finalize" },
      ],
    },
  },
  {
    id: "multi-recall-fusion",
    name: "多路召回融合模板",
    description: "主路与宽召回副路并发执行，通过 RRF 倒数排名融合汇总候选，兼容现有单路检索适配器",
    readonly: true,
    definition: {
      schema_version: "1.0",
      pipeline_id: "multi-recall-fusion",
      pipeline_version: "pl-multi-recall-fusion-v1",
      stages: [
        { stage_id: "query_rules", kind: "rule_hook", hook: "pre_recall" },
        {
          stage_id: "primary_recall",
          kind: "recall",
          provider: "adapter",
          parallel_group: "main_recall",
          failure_policy: "required",
          timeout_ms: 800,
        },
        {
          stage_id: "broad_recall",
          kind: "recall",
          provider: "adapter_broad",
          parallel_group: "main_recall",
          failure_policy: "fail_open",
          timeout_ms: 350,
          config: { score_scale: 0.85 },
        },
        {
          stage_id: "recall_fusion",
          kind: "fusion",
          provider: "rrf",
          max_candidates: 80,
          config: { rrf_k: 60, weights: { primary_recall: 1, broad_recall: 0.7 } },
          tunables: { rrf_k: { type: "number", default: 60, min: 10, max: 200 } },
        },
        { stage_id: "recall_rules", kind: "rule_hook", hook: "post_recall" },
        { stage_id: "score_rules", kind: "rule_hook", hook: "score_adjust" },
        { stage_id: "baseline_rank", kind: "rank", provider: "baseline", timeout_ms: 80 },
        { stage_id: "finalize_rules", kind: "rule_hook", hook: "finalize" },
      ],
    },
  },
  {
    id: "ad-mix-search",
    name: "含广告混排模板",
    description: "在排序与 finalize Hook 之间插入可 fail-open 降级的广告混排阶段（默认坑位 2、5）",
    readonly: true,
    definition: {
      schema_version: "1.0",
      pipeline_id: "ad-mix-search",
      pipeline_version: "pl-ad-mix-search-v1",
      stages: [
        { stage_id: "query_rules", kind: "rule_hook", hook: "pre_recall" },
        {
          stage_id: "primary_recall",
          kind: "recall",
          provider: "adapter",
          failure_policy: "required",
          timeout_ms: 800,
        },
        { stage_id: "recall_rules", kind: "rule_hook", hook: "post_recall" },
        { stage_id: "score_rules", kind: "rule_hook", hook: "score_adjust" },
        { stage_id: "baseline_rank", kind: "rank", provider: "baseline", timeout_ms: 80 },
        {
          stage_id: "ad_mix_stage",
          kind: "ad_mix",
          provider: "rest_json",
          failure_policy: "fail_open",
          timeout_ms: 200,
          config: { slots: [2, 5], max_ads: 2 },
          tunables: {
            max_ads: { type: "number", default: 2, min: 0, max: 6 },
          },
        },
        { stage_id: "finalize_rules", kind: "rule_hook", hook: "finalize" },
      ],
    },
  },
];

export function findPipelineTemplate(templateId: string): PipelineTemplate | null {
  const found = PIPELINE_TEMPLATES.find((entry) => entry.id === templateId);
  if (!found) return null;
  return {
    ...found,
    definition: clonePipelineDefinition(found.definition),
  };
}

export interface PipelineCatalogResponse {
  source: "builtin";
  default_profile: string;
  profiles: PipelineDefinition[];
  templates: PipelineTemplate[];
  stage_kinds: string[];
  hooks: PipelineCatalogHook[];
  rule_hook_for_type: Record<RuleType, RuleHookName>;
  provider_slots: PipelineCatalogProviderSlot[];
  config_source: "gateway_yaml";
}

export function buildPipelineCatalog(): PipelineCatalogResponse {
  const hooks: PipelineCatalogHook[] = RULE_HOOK_NAMES.map((hook) => ({
    hook,
    rule_types: (Object.entries(RULE_HOOK_FOR_TYPE) as Array<[RuleType, RuleHookName]>)
      .filter(([, mapped]) => mapped === hook)
      .map(([ruleType]) => ruleType)
      .sort(),
  }));
  return {
    source: "builtin",
    default_profile: DEFAULT_PIPELINE.pipeline_id,
    profiles: [clonePipelineDefinition(DEFAULT_PIPELINE)],
    templates: PIPELINE_TEMPLATES.map((tpl) => ({
      ...tpl,
      definition: clonePipelineDefinition(tpl.definition),
    })),
    stage_kinds: [...STAGE_KINDS],
    hooks,
    rule_hook_for_type: { ...RULE_HOOK_FOR_TYPE },
    provider_slots: [
      { kind: "recall", builtin: ["adapter", "adapter_broad"], external: [] },
      { kind: "fusion", builtin: ["rrf", "weighted", "max_score"], external: [] },
      { kind: "rank", builtin: ["baseline"], external: ["rest_json"] },
      { kind: "rerank", builtin: ["builtin_lightweight"], external: ["rest_json"] },
      { kind: "ad_mix", builtin: [], external: ["rest_json"] },
    ],
    config_source: "gateway_yaml",
  };
}

export type { PipelineTunableSpec };
