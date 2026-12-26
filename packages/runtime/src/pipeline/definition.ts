import { sha256Hex } from "@verqua/shared";
import type {
  FailurePolicy,
  FusionStrategy,
  PipelineBudget,
  PipelineDefinition,
  PipelineStageDefinition,
  PipelineStageKind,
  PipelineTunableSpec,
  RuleHookName,
} from "./types.js";

export const PIPELINE_VERSION_PATTERN =
  /^pl-[a-z0-9]+(?:-[a-z0-9]+)*-v[1-9]\d*(?:@[0-9a-f]{8})?$/;

export const PIPELINE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const PARALLEL_GROUP_PATTERN = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/i;

export const STAGE_KINDS: readonly PipelineStageKind[] = [
  "query_understanding",
  "recall",
  "fusion",
  "rank",
  "rerank",
  "ad_mix",
  "rule_hook",
];

export const FUSION_STRATEGIES: readonly FusionStrategy[] = [
  "rrf",
  "weighted",
  "max_score",
];

export const RULE_HOOK_NAMES: readonly RuleHookName[] = [
  "pre_recall",
  "post_recall",
  "score_adjust",
  "finalize",
];

export const FAILURE_POLICIES: readonly FailurePolicy[] = ["required", "fail_open"];

export const DEFAULT_PIPELINE_ID = "default";
export const DEFAULT_PIPELINE_VERSION = "pl-default-v1";

export const DEFAULT_PIPELINE: PipelineDefinition = {
  schema_version: "1.0",
  pipeline_id: DEFAULT_PIPELINE_ID,
  pipeline_version: DEFAULT_PIPELINE_VERSION,
  stages: [
    { stage_id: "query_rules", kind: "rule_hook", hook: "pre_recall" },
    { stage_id: "primary_recall", kind: "recall", provider: "adapter" },
    { stage_id: "recall_rules", kind: "rule_hook", hook: "post_recall" },
    { stage_id: "score_rules", kind: "rule_hook", hook: "score_adjust" },
    { stage_id: "baseline_rank", kind: "rank", provider: "baseline" },
    { stage_id: "finalize_rules", kind: "rule_hook", hook: "finalize" },
  ],
};

export class PipelineDefinitionError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`invalid pipeline definition: ${issues.join("; ")}`);
    this.name = "PipelineDefinitionError";
    this.issues = issues;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function validateTunable(
  spec: unknown,
  path: string,
  issues: string[],
): PipelineTunableSpec | null {
  if (!isRecord(spec)) {
    issues.push(`${path} must be an object`);
    return null;
  }
  const type = spec.type;
  if (type !== "number" && type !== "boolean" && type !== "string") {
    issues.push(`${path}.type must be "number", "boolean" or "string"`);
    return null;
  }
  const value = spec.default;
  if (type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      issues.push(`${path}.default must be a finite number`);
    }
    if (spec.min !== undefined && (typeof spec.min !== "number" || !Number.isFinite(spec.min))) {
      issues.push(`${path}.min must be a finite number`);
    }
    if (spec.max !== undefined && (typeof spec.max !== "number" || !Number.isFinite(spec.max))) {
      issues.push(`${path}.max must be a finite number`);
    }
    if (
      typeof spec.min === "number" &&
      typeof spec.max === "number" &&
      spec.min > spec.max
    ) {
      issues.push(`${path}.min must not exceed max`);
    }
  } else if (type === "boolean") {
    if (typeof value !== "boolean") issues.push(`${path}.default must be a boolean`);
    if (spec.min !== undefined || spec.max !== undefined) {
      issues.push(`${path} boolean tunable must not declare min/max`);
    }
  } else {
    if (typeof value !== "string") issues.push(`${path}.default must be a string`);
    if (
      spec.enum !== undefined &&
      (!Array.isArray(spec.enum) || spec.enum.some((entry) => typeof entry !== "string"))
    ) {
      issues.push(`${path}.enum must be an array of strings`);
    } else if (Array.isArray(spec.enum) && spec.enum.length > 0) {
      if (typeof value === "string" && !spec.enum.includes(value)) {
        issues.push(`${path}.default must be one of enum values`);
      }
    }
  }
  return {
    type,
    default: value as number | boolean | string,
    ...(typeof spec.min === "number" ? { min: spec.min } : {}),
    ...(typeof spec.max === "number" ? { max: spec.max } : {}),
    ...(Array.isArray(spec.enum)
      ? { enum: spec.enum.filter((entry): entry is string => typeof entry === "string") }
      : {}),
  };
}

function validateStage(
  raw: unknown,
  index: number,
  issues: string[],
): PipelineStageDefinition | null {
  const path = `stages[${index}]`;
  if (!isRecord(raw)) {
    issues.push(`${path} must be an object`);
    return null;
  }
  if (typeof raw.stage_id !== "string" || raw.stage_id.trim() === "") {
    issues.push(`${path}.stage_id must be a non-empty string`);
  }
  const kind = raw.kind;
  if (typeof kind !== "string" || !STAGE_KINDS.includes(kind as PipelineStageKind)) {
    issues.push(`${path}.kind must be one of ${STAGE_KINDS.join(", ")}`);
  }
  const hook = raw.hook;
  let resolvedProvider: string | undefined;
  if (kind === "rule_hook") {
    if (typeof hook !== "string" || !RULE_HOOK_NAMES.includes(hook as RuleHookName)) {
      issues.push(`${path}.hook must be one of ${RULE_HOOK_NAMES.join(", ")}`);
    }
  } else if (kind === "fusion") {
    if (hook !== undefined) issues.push(`${path}.hook is only valid for rule_hook stages`);
    if (raw.provider === undefined || raw.provider === "") {
      resolvedProvider = "rrf";
    } else if (
      typeof raw.provider !== "string" ||
      !FUSION_STRATEGIES.includes(raw.provider as FusionStrategy)
    ) {
      issues.push(`${path}.provider must be one of ${FUSION_STRATEGIES.join(", ")}`);
    } else {
      resolvedProvider = raw.provider;
    }
  } else {
    if (hook !== undefined) issues.push(`${path}.hook is only valid for rule_hook stages`);
    if (typeof raw.provider !== "string" || raw.provider.trim() === "") {
      issues.push(`${path}.provider must be a non-empty string`);
    } else {
      resolvedProvider = raw.provider;
    }
  }
  let parallel_group: string | undefined;
  if (raw.parallel_group !== undefined) {
    if (kind !== "recall") {
      issues.push(`${path}.parallel_group is only valid for recall stages`);
    } else if (
      typeof raw.parallel_group !== "string" ||
      raw.parallel_group.trim() === "" ||
      !PARALLEL_GROUP_PATTERN.test(raw.parallel_group.trim())
    ) {
      issues.push(`${path}.parallel_group must be a non-empty identifier`);
    } else {
      parallel_group = raw.parallel_group.trim();
    }
  }
  if (raw.max_candidates !== undefined && !isPositiveInteger(raw.max_candidates)) {
    issues.push(`${path}.max_candidates must be a positive integer`);
  }
  if (raw.timeout_ms !== undefined && !isPositiveFinite(raw.timeout_ms)) {
    issues.push(`${path}.timeout_ms must be a positive number`);
  }
  let failure_policy: FailurePolicy | undefined;
  if (raw.failure_policy !== undefined) {
    if (!FAILURE_POLICIES.includes(raw.failure_policy as FailurePolicy)) {
      issues.push(`${path}.failure_policy must be "required" or "fail_open"`);
    } else {
      failure_policy = raw.failure_policy as FailurePolicy;
    }
  }
  let tunables: Record<string, PipelineTunableSpec> | undefined;
  if (raw.tunables !== undefined) {
    if (!isRecord(raw.tunables)) {
      issues.push(`${path}.tunables must be an object`);
    } else {
      tunables = {};
      for (const [name, spec] of Object.entries(raw.tunables)) {
        const validated = validateTunable(spec, `${path}.tunables.${name}`, issues);
        if (validated) tunables[name] = validated;
      }
    }
  }
  if (raw.config !== undefined && !isRecord(raw.config)) {
    issues.push(`${path}.config must be an object`);
  }
  if (issues.length > 0) return null;
  return {
    stage_id: raw.stage_id as string,
    kind: kind as PipelineStageKind,
    ...(resolvedProvider !== undefined ? { provider: resolvedProvider } : {}),
    ...(typeof hook === "string" ? { hook: hook as RuleHookName } : {}),
    ...(parallel_group ? { parallel_group } : {}),
    ...(typeof raw.max_candidates === "number" ? { max_candidates: raw.max_candidates } : {}),
    ...(typeof raw.timeout_ms === "number" ? { timeout_ms: raw.timeout_ms } : {}),
    ...(failure_policy ? { failure_policy } : {}),
    ...(tunables && Object.keys(tunables).length > 0 ? { tunables } : {}),
    ...(isRecord(raw.config) ? { config: { ...raw.config } } : {}),
  };
}

function validateBudget(raw: unknown, issues: string[]): PipelineBudget | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) {
    issues.push("budget must be an object");
    return undefined;
  }
  if (raw.max_candidates !== undefined && !isPositiveInteger(raw.max_candidates)) {
    issues.push("budget.max_candidates must be a positive integer");
  }
  if (raw.timeout_ms !== undefined && !isPositiveFinite(raw.timeout_ms)) {
    issues.push("budget.timeout_ms must be a positive number");
  }
  if (raw.rank_window_size !== undefined) {
    if (
      !isPositiveInteger(raw.rank_window_size) ||
      raw.rank_window_size < 50 ||
      raw.rank_window_size > 1000
    ) {
      issues.push("budget.rank_window_size must be an integer between 50 and 1000");
    }
  }
  if (raw.session_cache_ttl_sec !== undefined && !isPositiveFinite(raw.session_cache_ttl_sec)) {
    issues.push("budget.session_cache_ttl_sec must be a positive number");
  }
  if (raw.max_deep_page_offset !== undefined && !isPositiveInteger(raw.max_deep_page_offset)) {
    issues.push("budget.max_deep_page_offset must be a positive integer");
  }
  return {
    ...(typeof raw.max_candidates === "number" ? { max_candidates: raw.max_candidates } : {}),
    ...(typeof raw.timeout_ms === "number" ? { timeout_ms: raw.timeout_ms } : {}),
    ...(typeof raw.rank_window_size === "number" ? { rank_window_size: raw.rank_window_size } : {}),
    ...(typeof raw.session_cache_ttl_sec === "number"
      ? { session_cache_ttl_sec: raw.session_cache_ttl_sec }
      : {}),
    ...(typeof raw.max_deep_page_offset === "number"
      ? { max_deep_page_offset: raw.max_deep_page_offset }
      : {}),
  };
}

export function validatePipelineDefinition(raw: unknown): PipelineDefinition {
  const issues: string[] = [];
  if (!isRecord(raw)) {
    throw new PipelineDefinitionError(["pipeline definition must be an object"]);
  }
  if (raw.schema_version !== "1.0") {
    issues.push('schema_version must be "1.0"');
  }
  if (typeof raw.pipeline_id !== "string" || !PIPELINE_ID_PATTERN.test(raw.pipeline_id)) {
    issues.push("pipeline_id must be kebab-case");
  }
  if (typeof raw.pipeline_version !== "string" || !PIPELINE_VERSION_PATTERN.test(raw.pipeline_version)) {
    issues.push("pipeline_version must match pl-<slug>-v<seq>");
  }
  const stages: PipelineStageDefinition[] = [];
  if (!Array.isArray(raw.stages) || raw.stages.length === 0) {
    issues.push("stages must be a non-empty array");
  } else {
    const seen = new Set<string>();
    const closedGroups = new Set<string>();
    let activeGroup: string | null = null;
    raw.stages.forEach((entry, index) => {
      const stage = validateStage(entry, index, issues);
      if (!stage) {
        if (activeGroup !== null) {
          closedGroups.add(activeGroup);
          activeGroup = null;
        }
        return;
      }
      if (seen.has(stage.stage_id)) {
        issues.push(`duplicate stage_id: ${stage.stage_id}`);
        return;
      }
      if (stage.kind === "recall" && stage.parallel_group) {
        if (activeGroup !== stage.parallel_group) {
          if (closedGroups.has(stage.parallel_group)) {
            issues.push(`non-contiguous parallel_group: ${stage.parallel_group}`);
            return;
          }
          if (activeGroup !== null) closedGroups.add(activeGroup);
          activeGroup = stage.parallel_group;
        }
      } else if (activeGroup !== null) {
        closedGroups.add(activeGroup);
        activeGroup = null;
      }
      seen.add(stage.stage_id);
      stages.push(stage);
    });
  }
  const budget = validateBudget(raw.budget, issues);
  if (issues.length > 0) throw new PipelineDefinitionError(issues);
  return {
    schema_version: "1.0",
    pipeline_id: raw.pipeline_id as string,
    pipeline_version: raw.pipeline_version as string,
    stages,
    ...(budget ? { budget } : {}),
  };
}

export function normalizePipelineDefinition(definition: PipelineDefinition): PipelineDefinition {
  return validatePipelineDefinition(definition);
}

function cloneConfigValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cloneConfigValue);
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, cloneConfigValue(entry)]),
    );
  }
  return value;
}

export function clonePipelineDefinition(definition: PipelineDefinition): PipelineDefinition {
  return {
    schema_version: definition.schema_version,
    pipeline_id: definition.pipeline_id,
    pipeline_version: definition.pipeline_version,
    stages: definition.stages.map((stage) => ({
      ...stage,
      ...(stage.tunables
        ? {
            tunables: Object.fromEntries(
              Object.entries(stage.tunables).map(([key, spec]) => [
                key,
                { ...spec, ...(spec.enum ? { enum: [...spec.enum] } : {}) },
              ]),
            ),
          }
        : {}),
      ...(stage.config ? { config: cloneConfigValue(stage.config) as Record<string, unknown> } : {}),
    })),
    ...(definition.budget ? { budget: { ...definition.budget } } : {}),
  };
}

export function stageParams(stage: PipelineStageDefinition): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  if (stage.tunables) {
    for (const [key, spec] of Object.entries(stage.tunables)) {
      params[key] = spec.default;
    }
  }
  if (stage.config) {
    for (const [key, value] of Object.entries(stage.config)) {
      params[key] = value;
    }
  }
  return params;
}

function isValidTunableValue(spec: PipelineTunableSpec, value: unknown): boolean {
  if (spec.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) return false;
    if (spec.min !== undefined && value < spec.min) return false;
    if (spec.max !== undefined && value > spec.max) return false;
    return true;
  }
  if (spec.type === "boolean") return typeof value === "boolean";
  if (typeof value !== "string") return false;
  if (spec.enum && spec.enum.length > 0 && !spec.enum.includes(value)) return false;
  return true;
}

export interface PipelineResolutionWarning {
  code: "PIPELINE_PROFILE_UNKNOWN" | "PIPELINE_TUNABLE_INVALID";
  message: string;
}

export interface PipelineResolution {
  definition: PipelineDefinition;
  profile_id: string;
  effective_version: string;
  warnings: PipelineResolutionWarning[];
}

export function resolvePipelineForAssignment(
  profiles: Record<string, PipelineDefinition>,
  defaultProfileId: string,
  algorithmParams: unknown,
  experimentVersions?: Record<string, PipelineDefinition> | null,
): PipelineResolution {
  const warnings: PipelineResolutionWarning[] = [];
  const defaultProfile =
    profiles[defaultProfileId] ??
    profiles[DEFAULT_PIPELINE_ID] ??
    (Object.keys(profiles).length === 0 ? DEFAULT_PIPELINE : undefined);

  let selected = defaultProfile ?? DEFAULT_PIPELINE;
  let selectedId = defaultProfile ? selected.pipeline_id : DEFAULT_PIPELINE_ID;

  const rawPipeline =
    isRecord(algorithmParams) && isRecord(algorithmParams.pipeline)
      ? algorithmParams.pipeline
      : null;
  const requestedProfile =
    typeof rawPipeline?.profile === "string" && rawPipeline.profile.trim() !== ""
      ? rawPipeline.profile.trim()
      : undefined;
  const requestedVersion =
    typeof rawPipeline?.version === "string" && rawPipeline.version.trim() !== ""
      ? rawPipeline.version.trim()
      : undefined;

  if (requestedVersion !== undefined) {
    const fromExp = experimentVersions?.[requestedVersion];
    const fromProfiles = Object.values(profiles).find(
      (entry) => entry.pipeline_version === requestedVersion,
    );
    const candidate = fromExp ?? fromProfiles;
    const profileMatches =
      candidate !== undefined &&
      (requestedProfile === undefined || candidate.pipeline_id === requestedProfile);
    if (candidate && profileMatches) {
      selected = candidate;
      selectedId = candidate.pipeline_id;
    } else {
      warnings.push({
        code: "PIPELINE_PROFILE_UNKNOWN",
        message: `unknown pipeline version: ${requestedVersion}; using ${selectedId}`,
      });
    }
  } else if (rawPipeline?.profile !== undefined) {
    const requested = rawPipeline.profile;
    if (typeof requested === "string" && profiles[requested]) {
      selected = profiles[requested];
      selectedId = requested;
    } else {
      warnings.push({
        code: "PIPELINE_PROFILE_UNKNOWN",
        message: `unknown pipeline profile: ${String(requested)}; using ${selectedId}`,
      });
    }
  }

  const baseVersion = selected.pipeline_version;
  const overrides = rawPipeline?.tunables;
  if (overrides === undefined) {
    return {
      definition: selected,
      profile_id: selectedId,
      effective_version: baseVersion,
      warnings,
    };
  }
  if (!isRecord(overrides)) {
    warnings.push({
      code: "PIPELINE_TUNABLE_INVALID",
      message: "algorithm_params.pipeline.tunables must be an object",
    });
    return {
      definition: selected,
      profile_id: selectedId,
      effective_version: baseVersion,
      warnings,
    };
  }

  const definition = clonePipelineDefinition(selected);
  let applied = 0;
  for (const [stageId, stageOverrides] of Object.entries(overrides)) {
    const stage = definition.stages.find((entry) => entry.stage_id === stageId);
    if (!stage) {
      warnings.push({
        code: "PIPELINE_TUNABLE_INVALID",
        message: `unknown pipeline stage for tunables: ${stageId}`,
      });
      continue;
    }
    if (!isRecord(stageOverrides)) {
      warnings.push({
        code: "PIPELINE_TUNABLE_INVALID",
        message: `tunables for stage ${stageId} must be an object`,
      });
      continue;
    }
    const specs = stage.tunables ?? {};
    for (const [key, value] of Object.entries(stageOverrides)) {
      const spec = specs[key];
      if (!spec) {
        warnings.push({
          code: "PIPELINE_TUNABLE_INVALID",
          message: `stage ${stageId} has no tunable ${key}`,
        });
        continue;
      }
      if (!isValidTunableValue(spec, value)) {
        warnings.push({
          code: "PIPELINE_TUNABLE_INVALID",
          message: `invalid value for tunable ${stageId}.${key}`,
        });
        continue;
      }
      stage.config = { ...(stage.config ?? {}), [key]: value };
      applied += 1;
    }
  }
  if (applied === 0) {
    return {
      definition: selected,
      profile_id: selectedId,
      effective_version: baseVersion,
      warnings,
    };
  }
  const hash = sha256Hex(
    JSON.stringify({
      pipeline_id: definition.pipeline_id,
      stages: definition.stages.map((stage) => ({
        stage_id: stage.stage_id,
        config: stage.config ?? {},
      })),
    }),
  ).slice(0, 8);
  definition.pipeline_version = baseVersion;
  return {
    definition,
    profile_id: selectedId,
    effective_version: `${baseVersion}@${hash}`,
    warnings,
  };
}
