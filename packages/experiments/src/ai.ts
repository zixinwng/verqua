import { tryGenerateStructured, type LlmClient } from "@verqua/platform";
import {
  normalizeGuardrailConfigs,
  type ExperimentGuardrailRule,
} from "./metrics.js";
import type { ConclusionDecision } from "./report.js";

export type PlanAssignmentUnit = "user" | "session" | "query" | "request";
export type PlanVarianceReduction = "none" | "cuped";
export type PlanMultipleTesting = "holm" | "bonferroni" | "bh" | "none";
export type PlanDegradedReason =
  | "not_configured"
  | "timeout"
  | "invalid_output"
  | "upstream_error";

export interface PlanInputMetric {
  id: string;
  name?: string;
  isGuardrail?: boolean;
  statType?: string;
  direction?: string;
  defaultGuardrailConfig?: ExperimentGuardrailRule | null;
}

export interface ExperimentPlanVariant {
  key: string;
  name: string;
  share: number;
  is_control: boolean;
  ruleset_version: string | null;
}

export interface ExperimentPlanAnalysis {
  alpha: number;
  power: number;
  mde_rel: number;
  variance_reduction: PlanVarianceReduction;
  multiple_testing: PlanMultipleTesting;
}

export interface ExperimentPlan {
  name: string;
  hypothesis: string;
  assignment_unit: PlanAssignmentUnit;
  traffic_share: number;
  variants: ExperimentPlanVariant[];
  primary_metric_id: string | null;
  secondary_metric_ids: string[];
  guardrail_metric_ids: string[];
  guardrail_configs: ExperimentGuardrailRule[];
  guardrail_zero_result_max: number | null;
  analysis: ExperimentPlanAnalysis;
  rationale: string[];
  risks: string[];
}

export interface PlanResult {
  source: "llm" | "heuristic";
  degraded: boolean;
  degraded_reason?: PlanDegradedReason;
  plan: ExperimentPlan;
}

export interface PlanInput {
  goal: string;
  rulesetVersion?: string;
  primaryMetricId?: string;
  metrics?: PlanInputMetric[];
}

export interface PlanOptions {
  llmClient?: LlmClient | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function truncate(text: string, limit: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= limit) return trimmed;
  return `${trimmed.slice(0, limit - 1)}…`;
}

function isSearchLike(goal: string, metrics: PlanInput["metrics"]): boolean {
  const haystack = `${goal} ${(metrics ?? []).map((metric) => `${metric.id} ${metric.name ?? ""}`).join(" ")}`.toLowerCase();
  return (
    haystack.includes("搜索") ||
    haystack.includes("search") ||
    haystack.includes("zero") ||
    haystack.includes("零结果")
  );
}

export function heuristicPlan(input: PlanInput): ExperimentPlan {
  const searchLike = isSearchLike(input.goal, input.metrics);
  const metrics = input.metrics;
  const hasCatalog = metrics !== undefined;
  const catalog = metrics ?? [];
  const allowed = new Set(catalog.map((metric) => metric.id));
  const shortGoal = truncate(input.goal, 60);
  const goalLower = input.goal.toLowerCase();
  const aiLike =
    hasCatalog &&
    allowed.has("session_resolution_rate") &&
    (goalLower.includes("ai") ||
      goalLower.includes("回答") ||
      input.goal.includes("解决率") ||
      input.goal.includes("防虹吸"));
  const guardrailMetrics = catalog
    .filter((metric) => metric.isGuardrail)
    .slice(0, 10);
  const guardrailIds = guardrailMetrics.map((metric) => metric.id);
  const requestedPrimary = input.primaryMetricId?.trim();
  const primary =
    (requestedPrimary && (!hasCatalog || allowed.has(requestedPrimary))
      ? requestedPrimary
      : undefined) ??
    (aiLike
      ? "session_resolution_rate"
      : allowed.has("ctr")
        ? "ctr"
        : undefined) ??
    catalog.find((metric) => !metric.isGuardrail)?.id ??
    catalog[0]?.id ??
    null;
  const secondaryMetricIds = catalog
    .filter(
      (metric) =>
        metric.id !== primary &&
        !guardrailIds.includes(metric.id) &&
        metric.id !== "session_resolution_rate" &&
        metric.id !== "anti_siphoning_health",
    )
    .slice(0, 4)
    .map((metric) => metric.id);
  const guardrailConfigs: ExperimentGuardrailRule[] = [];
  for (const metric of guardrailMetrics) {
    if (metric.id === "ctr" && aiLike) continue;
    if (metric.defaultGuardrailConfig) {
      guardrailConfigs.push({
        ...metric.defaultGuardrailConfig,
        metric_key: metric.id,
      });
    }
  }
  const zeroRule = guardrailConfigs.find(
    (rule) => rule.metric_key === "zero_result_rate" && rule.operator === "max",
  );
  const rationale = [
    "当前结果由规则引擎生成，未调用外部模型，请人工复核后再确认。",
    "按用户级分桶，先将 20% 的分层流量投入实验，对照组与实验组各占一半。",
  ];
  if (searchLike) {
    rationale.push("检测到搜索类目标，零结果率护栏阈值按 8% 预填，可按需调整。");
  }
  if (aiLike) {
    rationale.push("检测到 AI 回答目标，已推荐会话解决率为核心指标并移除 CTR 跌幅硬护栏。");
  }
  if (input.rulesetVersion) {
    rationale.push(`实验组将绑定规则版本 ${input.rulesetVersion}。`);
  }
  return {
    name: shortGoal === "" ? "新实验" : shortGoal,
    hypothesis: shortGoal === "" ? "验证新策略对核心指标的影响。" : `验证：${shortGoal}`,
    assignment_unit: "user",
    traffic_share: 20,
    variants: [
      {
        key: "control",
        name: "对照组",
        share: 50,
        is_control: true,
        ruleset_version: null,
      },
      {
        key: "treatment",
        name: "实验组",
        share: 50,
        is_control: false,
        ruleset_version: input.rulesetVersion ?? null,
      },
    ],
    primary_metric_id: primary,
    secondary_metric_ids: secondaryMetricIds,
    guardrail_metric_ids: aiLike
      ? guardrailIds.filter((id) => id !== "ctr")
      : guardrailIds,
    guardrail_configs: guardrailConfigs,
    guardrail_zero_result_max:
      (aiLike || hasCatalog
        ? zeroRule?.threshold ?? null
        : searchLike
          ? 0.08
          : null),
    analysis: {
      alpha: 0.05,
      power: 0.8,
      mde_rel: 0.05,
      variance_reduction: "none",
      multiple_testing: "holm",
    },
    rationale: rationale.slice(0, 5),
    risks: ["规则建议未结合历史实验数据，请人工确认流量与指标。"],
  };
}

function normalizeNonEmptyStrings(raw: unknown): string[] | null {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed === "" ? [] : [trimmed];
  }
  if (!Array.isArray(raw)) return null;
  if (raw.some((value) => typeof value !== "string")) return null;
  return raw.map((value) => value.trim()).filter(Boolean);
}

function normalizeModelPlan(
  raw: unknown,
  metrics?: PlanInputMetric[],
): ExperimentPlan | null {
  if (!isRecord(raw)) return null;
  const assignmentUnits: PlanAssignmentUnit[] = ["user", "session", "query", "request"];
  const variance: PlanVarianceReduction[] = ["none", "cuped"];
  const multiple: PlanMultipleTesting[] = ["holm", "bonferroni", "bh", "none"];
  if (
    typeof raw.name !== "string" ||
    raw.name.trim() === "" ||
    typeof raw.hypothesis !== "string" ||
    raw.hypothesis.trim() === ""
  ) {
    return null;
  }
  if (
    typeof raw.assignment_unit !== "string" ||
    !assignmentUnits.includes(raw.assignment_unit as PlanAssignmentUnit)
  ) {
    return null;
  }
  if (typeof raw.traffic_share !== "number" || !Number.isFinite(raw.traffic_share)) {
    return null;
  }
  const trafficShare =
    raw.traffic_share > 0 && raw.traffic_share < 1
      ? Math.round(raw.traffic_share * 100 * 100) / 100
      : raw.traffic_share;
  if (trafficShare < 1 || trafficShare > 100) {
    return null;
  }
  if (
    !Array.isArray(raw.variants) ||
    raw.variants.length < 2 ||
    raw.variants.length > 10
  ) {
    return null;
  }
  const variants: ExperimentPlanVariant[] = [];
  const keys = new Set<string>();
  for (const candidate of raw.variants) {
    if (!isRecord(candidate)) return null;
    if (
      typeof candidate.key !== "string" ||
      candidate.key.trim() === "" ||
      typeof candidate.name !== "string" ||
      candidate.name.trim() === "" ||
      typeof candidate.share !== "number" ||
      candidate.share < 0 ||
      candidate.share > 100 ||
      typeof candidate.is_control !== "boolean"
    ) {
      return null;
    }
    const ruleset =
      candidate.ruleset_version === undefined ||
      candidate.ruleset_version === null
        ? null
        : typeof candidate.ruleset_version === "string"
          ? candidate.ruleset_version
          : null;
    if (keys.has(candidate.key)) return null;
    keys.add(candidate.key);
    variants.push({
      key: candidate.key.trim(),
      name: candidate.name.trim(),
      share: candidate.share,
      is_control: candidate.is_control,
      ruleset_version: ruleset,
    });
  }
  if (variants.filter((variant) => variant.is_control).length !== 1) return null;
  const totalShare = variants.reduce((sum, variant) => sum + variant.share, 0);
  if (!(totalShare > 0)) return null;
  if (Math.abs(totalShare - 100) > 0.01) {
    const scale = 100 / totalShare;
    for (const variant of variants) {
      variant.share = Math.round(variant.share * scale * 100) / 100;
    }
  }
  const primaryMetric =
    raw.primary_metric_id === undefined || raw.primary_metric_id === null
      ? null
      : typeof raw.primary_metric_id === "string"
        ? raw.primary_metric_id
        : null;
  if (raw.primary_metric_id !== null && raw.primary_metric_id !== undefined && primaryMetric === null) {
    return null;
  }
  const guardrailIds = Array.isArray(raw.guardrail_metric_ids)
    ? raw.guardrail_metric_ids.filter((value): value is string => typeof value === "string")
    : [];
  if (!Array.isArray(raw.guardrail_metric_ids)) return null;
  if (raw.guardrail_metric_ids.some((value) => typeof value !== "string")) return null;

  const catalog = metrics ?? [];
  const allowedMetrics = new Set(catalog.map((metric) => metric.id));
  if (metrics) {
    if (primaryMetric !== null && !allowedMetrics.has(primaryMetric)) return null;
    if (guardrailIds.some((id) => !allowedMetrics.has(id))) return null;
  }

  let secondaryMetricIds: string[] = [];
  if (raw.secondary_metric_ids !== undefined && raw.secondary_metric_ids !== null) {
    if (
      !Array.isArray(raw.secondary_metric_ids) ||
      raw.secondary_metric_ids.some((value) => typeof value !== "string")
    ) {
      return null;
    }
    secondaryMetricIds = (raw.secondary_metric_ids as string[])
      .map((value) => value.trim())
      .filter(Boolean);
    if (metrics && secondaryMetricIds.some((id) => !allowedMetrics.has(id))) {
      return null;
    }
  } else if (metrics) {
    secondaryMetricIds = catalog
      .filter(
        (metric) =>
          metric.id !== primaryMetric &&
          !guardrailIds.includes(metric.id) &&
          metric.id !== "anti_siphoning_health" &&
          metric.id !== "session_resolution_rate",
      )
      .slice(0, 4)
      .map((metric) => metric.id);
  }
  secondaryMetricIds = Array.from(new Set(secondaryMetricIds)).filter(
    (id) => id !== primaryMetric,
  );

  const zeroResult =
    raw.guardrail_zero_result_max === null ||
    raw.guardrail_zero_result_max === undefined
      ? null
      : typeof raw.guardrail_zero_result_max === "number" &&
          raw.guardrail_zero_result_max >= 0 &&
          raw.guardrail_zero_result_max <= 1
        ? raw.guardrail_zero_result_max
        : undefined;
  if (zeroResult === undefined) return null;

  let guardrailConfigs: ExperimentGuardrailRule[] = [];
  const rawGuardrailConfigs = isRecord(raw.guardrail_configs)
    ? Object.entries(raw.guardrail_configs).map(([key, value]) =>
        isRecord(value) ? { metric_key: key, ...value } : value,
      )
    : raw.guardrail_configs;
  if (rawGuardrailConfigs !== undefined && rawGuardrailConfigs !== null) {
    try {
      guardrailConfigs = normalizeGuardrailConfigs(rawGuardrailConfigs);
    } catch {
      return null;
    }
    if (metrics && guardrailConfigs.some((rule) => !allowedMetrics.has(rule.metric_key))) {
      return null;
    }
  } else {
    if (
      zeroResult !== null &&
      !guardrailConfigs.some((rule) => rule.metric_key === "zero_result_rate")
    ) {
      guardrailConfigs.push({
        metric_key: "zero_result_rate",
        operator: "max",
        threshold: zeroResult,
        severity: "critical",
        min_sample_per_arm: 50,
      });
    }
    for (const metric of catalog) {
      if (!guardrailIds.includes(metric.id)) continue;
      if (!metric.defaultGuardrailConfig) continue;
      if (guardrailConfigs.some((rule) => rule.metric_key === metric.id)) continue;
      guardrailConfigs.push({
        ...metric.defaultGuardrailConfig,
        metric_key: metric.id,
      });
    }
  }
  const rawAnalysis = isRecord(raw.analysis) ? raw.analysis : {};
  const analysisAlpha =
    typeof rawAnalysis.alpha === "number" &&
    Number.isFinite(rawAnalysis.alpha) &&
    rawAnalysis.alpha > 0 &&
    rawAnalysis.alpha < 1
      ? rawAnalysis.alpha
      : 0.05;
  const analysisPower =
    typeof rawAnalysis.power === "number" &&
    Number.isFinite(rawAnalysis.power) &&
    rawAnalysis.power > 0 &&
    rawAnalysis.power < 1
      ? rawAnalysis.power
      : 0.8;
  const analysisMdeRel =
    typeof rawAnalysis.mde_rel === "number" &&
    Number.isFinite(rawAnalysis.mde_rel) &&
    rawAnalysis.mde_rel > 0 &&
    rawAnalysis.mde_rel < 1
      ? rawAnalysis.mde_rel
      : 0.05;
  const analysisVariance =
    typeof rawAnalysis.variance_reduction === "string" &&
    variance.includes(rawAnalysis.variance_reduction as PlanVarianceReduction)
      ? (rawAnalysis.variance_reduction as PlanVarianceReduction)
      : "none";
  const analysisMultiple =
    typeof rawAnalysis.multiple_testing === "string" &&
    multiple.includes(rawAnalysis.multiple_testing as PlanMultipleTesting)
      ? (rawAnalysis.multiple_testing as PlanMultipleTesting)
      : "holm";
  const rationale = normalizeNonEmptyStrings(raw.rationale);
  if (!rationale || rationale.length === 0) return null;
  const risks = normalizeNonEmptyStrings(raw.risks);
  if (!risks) return null;
  return {
    name: raw.name.trim(),
    hypothesis: raw.hypothesis.trim(),
    assignment_unit: raw.assignment_unit as PlanAssignmentUnit,
    traffic_share: trafficShare,
    variants,
    primary_metric_id: primaryMetric,
    secondary_metric_ids: secondaryMetricIds,
    guardrail_metric_ids: [...new Set(guardrailIds)],
    guardrail_configs: guardrailConfigs,
    guardrail_zero_result_max: zeroResult,
    analysis: {
      alpha: analysisAlpha,
      power: analysisPower,
      mde_rel: analysisMdeRel,
      variance_reduction: analysisVariance,
      multiple_testing: analysisMultiple,
    },
    rationale: rationale.slice(0, 5),
    risks: risks.slice(0, 5),
  };
}

function mapDegradedReason(code: string): PlanDegradedReason {
  if (code === "not_configured") return "not_configured";
  if (code === "timeout") return "timeout";
  if (code === "upstream_error") return "upstream_error";
  return "invalid_output";
}

export async function planExperiment(
  input: PlanInput,
  options: PlanOptions = {},
): Promise<PlanResult> {
  const heuristic = (reason: PlanDegradedReason): PlanResult => ({
    source: "heuristic",
    degraded: true,
    degraded_reason: reason,
    plan: heuristicPlan(input),
  });
  const catalogHint =
    input.metrics && input.metrics.length > 0
      ? ` primary_metric_id and every guardrail_metric_ids entry MUST be selected from the allowed metrics catalog: ${JSON.stringify(
          input.metrics.map((metric) => ({
            id: metric.id,
            name: metric.name ?? metric.id,
            stat_type: metric.statType,
            direction: metric.direction,
            guardrail: Boolean(metric.isGuardrail),
          })),
        )}. Also return secondary_metric_ids, guardrail_configs.`
      : "";
  const attempt = await tryGenerateStructured(options.llmClient ?? null, {
    system: [
      "You plan online search experiments. Reason as needed, then return ONE strict JSON object and nothing else.",
      catalogHint,
      "Required JSON schema: {\"name\":string,\"hypothesis\":string,\"assignment_unit\":\"user\"|\"session\"|\"query\"|\"request\",\"traffic_share\":number (percentage 1-100, NOT a 0-1 fraction),\"variants\":[{\"key\":string,\"name\":string,\"share\":number (percentage 0-100, all shares sum to 100),\"is_control\":boolean,\"ruleset_version\":string|null}],\"primary_metric_id\":string|null,\"secondary_metric_ids\":string[],\"guardrail_metric_ids\":string[],\"guardrail_configs\":[{\"metric_key\":string,\"operator\":\"max\"|\"min\"|\"relative_drop_max\"|\"relative_rise_max\"|\"anti_siphoning\",\"threshold\":number|null,\"severity\":\"critical\"|\"warning\",\"min_sample_per_arm\":integer}],\"guardrail_zero_result_max\":number|null (0-1),\"analysis\":{\"alpha\":number (0-1),\"power\":number (0-1),\"mde_rel\":number (0-1),\"variance_reduction\":\"none\"|\"cuped\",\"multiple_testing\":\"holm\"|\"bonferroni\"|\"bh\"|\"none\"},\"rationale\":string[] (1-3 concise items),\"risks\":string[] (1-3 concise items)}.",
      "Variants must contain exactly one control (is_control=true) and at least one treatment. Every metric id must exist in the catalog. Keep rationale/risks items short (<= 120 characters each).",
    ].join("\n"),
    user: JSON.stringify({
      goal: input.goal,
      ruleset_version: input.rulesetVersion ?? null,
      primary_metric_id: input.primaryMetricId ?? null,
      metrics: input.metrics ?? [],
    }),
    parse: (value) => value,
  });
  if (!attempt.ok) {
    console.warn(
      `[experiments] plan LLM call failed: ${attempt.error.code}: ${attempt.error.message}`,
    );
    return heuristic(mapDegradedReason(attempt.error.code));
  }
  const normalized = normalizeModelPlan(attempt.result.data, input.metrics);
  if (!normalized) {
    console.warn(
      `[experiments] plan LLM output failed validation: ${attempt.result.raw.slice(0, 300)}`,
    );
    return heuristic("invalid_output");
  }
  return { source: "llm", degraded: false, plan: normalized };
}

/* ------------------------------------------------------------------ */
/* Conclusion interpretation                                           */
/* ------------------------------------------------------------------ */

export type AiConfidence = "high" | "medium" | "low";

export interface InterpretationInput {
  deterministic: {
    type: ConclusionDecision;
    variant_key?: string;
    reason?: string;
    text?: string;
  };
  guardrailBreached?: boolean;
  srmBreached?: boolean;
  underpowered?: boolean;
}

export interface InterpretationResult {
  recommendation: ConclusionDecision;
  variant_key?: string;
  confidence: AiConfidence;
  reasons: string[];
  slice_highlights: string[];
  source: "llm" | "deterministic";
  degraded: boolean;
  degraded_reason?: PlanDegradedReason;
  overridden: boolean;
}

interface ModelInterpretation {
  recommendation: ConclusionDecision;
  variant_key?: string;
  confidence: AiConfidence;
  reasons: string[];
  slice_highlights: string[];
}

const DECISIONS: readonly ConclusionDecision[] = [
  "rollout",
  "rollback",
  "extend",
  "investigate",
  "investigate_relevance",
];

const STRICTNESS: Record<Exclude<ConclusionDecision, "investigate_relevance">, number> = {
  rollout: 0,
  extend: 1,
  investigate: 2,
  rollback: 3,
};

function isStricterOrEqual(
  candidate: ConclusionDecision,
  base: ConclusionDecision,
): boolean {
  if (base === "investigate_relevance") return candidate === "investigate_relevance";
  if (candidate === "investigate_relevance") return false;
  return STRICTNESS[candidate] >= STRICTNESS[base];
}

function normalizeModelInterpretation(raw: unknown): ModelInterpretation | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.recommendation !== "string" ||
    !DECISIONS.includes(raw.recommendation as ConclusionDecision)
  ) {
    return null;
  }
  if (raw.confidence !== "high" && raw.confidence !== "medium" && raw.confidence !== "low") {
    return null;
  }
  const rawReasons =
    typeof raw.reasons === "string"
      ? [raw.reasons]
      : Array.isArray(raw.reasons)
        ? raw.reasons
        : null;
  if (
    !rawReasons ||
    rawReasons.length === 0 ||
    rawReasons.some((value) => typeof value !== "string" || value.trim() === "")
  ) {
    return null;
  }
  const reasons = rawReasons.slice(0, 4).map((value) => (value as string).trim());
  const variant =
    raw.variant_key === undefined
      ? undefined
      : typeof raw.variant_key === "string" && raw.variant_key.trim() !== ""
        ? raw.variant_key.trim()
        : null;
  if (variant === null) return null;
  const rawSlices =
    typeof raw.slice_highlights === "string"
      ? [raw.slice_highlights]
      : Array.isArray(raw.slice_highlights)
        ? raw.slice_highlights
        : [];
  const slices = rawSlices
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim())
    .filter(Boolean)
    .slice(0, 10);
  return {
    recommendation: raw.recommendation as ConclusionDecision,
    ...(variant === undefined ? {} : { variant_key: variant }),
    confidence: raw.confidence,
    reasons,
    slice_highlights: slices,
  };
}

function deterministicFallback(
  input: InterpretationInput,
  overridden: boolean,
  degradedReason?: PlanDegradedReason,
  recommendation?: ConclusionDecision,
  variantKey?: string,
): InterpretationResult {
  const reasonText =
    input.deterministic.reason ?? input.deterministic.text ?? "";
  const resolvedRecommendation =
    recommendation ??
    (input.guardrailBreached || input.srmBreached
      ? "rollback"
      : input.deterministic.type);
  const resolvedVariant = variantKey ?? input.deterministic.variant_key;
  return {
    recommendation: resolvedRecommendation,
    ...(resolvedVariant === undefined ? {} : { variant_key: resolvedVariant }),
    confidence:
      input.guardrailBreached || input.srmBreached ? "high" : "medium",
    reasons:
      reasonText.trim() !== "" ? [reasonText.trim()] : ["基于当前统计结果，暂无放量证据。"],
    slice_highlights: [],
    source: "deterministic",
    degraded: true,
    ...(degradedReason ? { degraded_reason: degradedReason } : {}),
    overridden,
  };
}

function mapInterpretDegraded(code: string): PlanDegradedReason {
  return mapDegradedReason(code);
}

export async function interpretConclusion(
  input: InterpretationInput,
  options: PlanOptions = {},
): Promise<InterpretationResult> {
  const attempt = await tryGenerateStructured(options.llmClient ?? null, {
    system:
      "You interpret online experiment conclusions. Reason as needed, then return ONE strict JSON object with fields: recommendation (rollout|rollback|extend|investigate|investigate_relevance), variant_key (string|null), confidence (high|medium|low), reasons (1-4 concise strings), slice_highlights (0-3 concise strings).",
    user: JSON.stringify({
      deterministic: input.deterministic,
      guardrail_breached: Boolean(input.guardrailBreached),
      srm_breached: Boolean(input.srmBreached),
      underpowered: Boolean(input.underpowered),
    }),
    parse: (value) => value,
  });

  if (!attempt.ok) {
    console.warn(
      `[experiments] interpret LLM call failed: ${attempt.error.code}: ${attempt.error.message}`,
    );
    return deterministicFallback(input, false, mapInterpretDegraded(attempt.error.code));
  }
  const model = normalizeModelInterpretation(attempt.result.data);
  if (!model) {
    console.warn(
      `[experiments] interpret LLM output failed validation: ${attempt.result.raw.slice(0, 300)}`,
    );
    return deterministicFallback(input, true, "invalid_output");
  }

  if (input.guardrailBreached || input.srmBreached) {
    return deterministicFallback(
      input,
      model.recommendation !== "rollback",
      undefined,
      "rollback",
      input.deterministic.variant_key ?? model.variant_key,
    );
  }

  const deterministic = input.deterministic;
  let acceptable = false;
  if (deterministic.type === "rollout") {
    if (model.recommendation === "rollout") {
      acceptable =
        deterministic.variant_key === undefined ||
        model.variant_key === undefined ||
        model.variant_key === deterministic.variant_key;
    } else {
      acceptable =
        model.recommendation !== "investigate_relevance" &&
        isStricterOrEqual(model.recommendation, "extend");
    }
  } else if (deterministic.type === "rollback") {
    acceptable = model.recommendation === "rollback";
  } else if (deterministic.type === "investigate") {
    acceptable =
      model.recommendation !== "rollout" &&
      isStricterOrEqual(model.recommendation, "investigate");
  } else if (deterministic.type === "extend") {
    acceptable =
      model.recommendation !== "rollout" &&
      model.recommendation !== "investigate_relevance" &&
      isStricterOrEqual(model.recommendation, "extend");
  } else {
    acceptable = model.recommendation === "investigate_relevance";
  }

  if (!acceptable) {
    return deterministicFallback(input, true, undefined, deterministic.type);
  }
  return {
    recommendation: model.recommendation,
    ...(model.variant_key !== undefined
      ? { variant_key: model.variant_key }
      : deterministic.variant_key !== undefined
        ? { variant_key: deterministic.variant_key }
        : {}),
    confidence: model.confidence,
    reasons: model.reasons,
    slice_highlights: model.slice_highlights,
    source: "llm",
    degraded: false,
    overridden: false,
  };
}
