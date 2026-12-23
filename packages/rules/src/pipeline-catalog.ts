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
  kind: "recall" | "rank" | "rerank" | "ad_mix";
  builtin: string[];
  external: string[];
}

export interface PipelineCatalogResponse {
  source: "builtin";
  default_profile: string;
  profiles: PipelineDefinition[];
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
    stage_kinds: [...STAGE_KINDS],
    hooks,
    rule_hook_for_type: { ...RULE_HOOK_FOR_TYPE },
    provider_slots: [
      { kind: "recall", builtin: ["adapter"], external: [] },
      { kind: "rank", builtin: ["baseline"], external: ["rest_json"] },
      { kind: "rerank", builtin: [], external: ["rest_json"] },
      { kind: "ad_mix", builtin: [], external: ["rest_json"] },
    ],
    config_source: "gateway_yaml",
  };
}

export type { PipelineTunableSpec };
