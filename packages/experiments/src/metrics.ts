import {
  getProjectAiCapabilities,
  randomId,
  resolveTenantProject,
  type PlatformDatabase,
} from "@verqua/platform";
import { TELEMETRY_EVENT_NAMES } from "@verqua/shared";
import { ExperimentError } from "./errors.js";

/* ------------------------------------------------------------------ */
/* Enums & contracts                                                   */
/* ------------------------------------------------------------------ */

export const METRIC_SOURCE_KINDS = ["builtin", "custom"] as const;
export type MetricSourceKind = (typeof METRIC_SOURCE_KINDS)[number];

export const METRIC_CAPABILITY_SCOPES = ["core_search", "ai_answer", "custom"] as const;
export type MetricCapabilityScope = (typeof METRIC_CAPABILITY_SCOPES)[number];

export const METRIC_CATEGORIES = [
  "north_star",
  "quality",
  "performance",
  "cost",
  "business",
] as const;
export type MetricCategory = (typeof METRIC_CATEGORIES)[number];

export const METRIC_STAT_TYPES = ["proportion", "mean", "percentile", "composite"] as const;
export type MetricStatType = (typeof METRIC_STAT_TYPES)[number];

export const METRIC_UNIT_SCOPES = ["exposure", "session", "unit"] as const;
export type MetricUnitScope = (typeof METRIC_UNIT_SCOPES)[number];

export const METRIC_DIRECTIONS = [
  "higher_is_better",
  "lower_is_better",
  "neutral",
] as const;
export type MetricDirection = (typeof METRIC_DIRECTIONS)[number];

export const METRIC_VALUE_FORMATS = [
  "percent",
  "number",
  "currency_usd",
  "currency_cny",
  "ms",
  "score",
] as const;
export type MetricValueFormat = (typeof METRIC_VALUE_FORMATS)[number];

export const GUARDRAIL_OPERATORS = [
  "max",
  "min",
  "relative_drop_max",
  "relative_rise_max",
  "anti_siphoning",
] as const;
export type GuardrailOperator = (typeof GUARDRAIL_OPERATORS)[number];

export const GUARDRAIL_SEVERITIES = ["critical", "warning"] as const;
export type GuardrailSeverity = (typeof GUARDRAIL_SEVERITIES)[number];

export const EXPERIMENT_PROFILES = ["pure_search", "ai_answer", "hybrid"] as const;
export type ExperimentProfile = (typeof EXPERIMENT_PROFILES)[number];

export interface ExperimentGuardrailRule {
  metric_key: string;
  operator: GuardrailOperator;
  threshold: number | null;
  severity: GuardrailSeverity;
  min_sample_per_arm: number;
}

export const CUSTOM_METRIC_FILTER_FIELDS = [
  "rank",
  "result_count",
  "dwell_ms",
  "latency_ms",
  "value",
] as const;
export const CUSTOM_METRIC_AGGREGATIONS = [
  "count",
  "distinct_unit",
  "distinct_session",
  "sum",
  "avg",
  "p95",
  "p99",
] as const;
export type CustomMetricAggregation = (typeof CUSTOM_METRIC_AGGREGATIONS)[number];
export const CUSTOM_METRIC_DENOMINATOR_MODES = [
  "exposures",
  "sessions",
  "units",
  "event_count",
] as const;
export type CustomMetricDenominatorMode =
  (typeof CUSTOM_METRIC_DENOMINATOR_MODES)[number];
export const CUSTOM_METRIC_FILTER_OPS = [
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
  "exists",
] as const;
export type CustomMetricFilterOp = (typeof CUSTOM_METRIC_FILTER_OPS)[number];
export const CUSTOM_METRIC_VALUE_FIELDS = [
  "value",
  "dwell_ms",
  "latency_ms",
  "rank",
] as const;

export interface CustomMetricFilter {
  field: "rank" | "result_count" | "dwell_ms" | "latency_ms" | "value" | `props.${string}`;
  op: CustomMetricFilterOp;
  value?: string | number | boolean | Array<string | number>;
}

export interface CustomMetricDefinition {
  numerator_event: string;
  numerator_custom_event_name?: string;
  numerator_filters?: CustomMetricFilter[];
  aggregation: CustomMetricAggregation;
  value_field?: "value" | "dwell_ms" | "latency_ms" | "rank" | `props.${string}`;
  denominator_mode: CustomMetricDenominatorMode;
  denominator_event?: string;
  denominator_filters?: CustomMetricFilter[];
  winsorize_percentile?: number | null;
}

export interface ExperimentMetric {
  id: string;
  tenant_id: string;
  project_id: string;
  metric_key: string;
  name: string;
  description: string | null;
  source_kind: MetricSourceKind;
  capability_scope: MetricCapabilityScope;
  category: MetricCategory;
  stat_type: MetricStatType;
  unit_scope: MetricUnitScope;
  direction: MetricDirection;
  value_format: MetricValueFormat;
  definition: Record<string, unknown>;
  definition_json?: string;
  is_default_guardrail: boolean;
  default_guardrail_config: ExperimentGuardrailRule | null;
  default_guardrail_config_json?: string | null;
  is_archived: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ExperimentMetricTemplate {
  profile: "pure_search" | "ai_answer";
  name: string;
  description: string;
  primary_metric_id: string;
  secondary_metric_ids: string[];
  guardrail_configs: ExperimentGuardrailRule[];
}

interface MetricRow {
  id: string;
  tenant_id: string;
  project_id: string;
  metric_key: string;
  name: string;
  description: string | null;
  source_kind: string;
  capability_scope: string;
  category: string;
  stat_type: string;
  unit_scope: string;
  direction: string;
  value_format: string;
  definition_json: string;
  is_default_guardrail: number | boolean;
  default_guardrail_config_json: string | null;
  is_archived: number | boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

const METRIC_COLUMNS = `id, tenant_id, project_id, metric_key, name, description,
  source_kind, capability_scope, category, stat_type, unit_scope, direction,
  value_format, definition_json, is_default_guardrail, default_guardrail_config_json,
  is_archived, created_by, created_at, updated_at`;

/* ------------------------------------------------------------------ */
/* Seed catalog                                                        */
/* ------------------------------------------------------------------ */

interface BuiltinMetricSeed {
  metric_key: string;
  name: string;
  description: string;
  capability_scope: "core_search" | "ai_answer";
  category: MetricCategory;
  stat_type: MetricStatType;
  unit_scope: MetricUnitScope;
  direction: MetricDirection;
  value_format: MetricValueFormat;
  definition: CustomMetricDefinition | Record<string, unknown>;
  default_guardrail_config: ExperimentGuardrailRule | null;
}

function rule(
  metric_key: string,
  operator: GuardrailOperator,
  threshold: number | null,
  severity: GuardrailSeverity,
  min_sample_per_arm: number,
): ExperimentGuardrailRule {
  return { metric_key, operator, threshold, severity, min_sample_per_arm };
}

export const BUILTIN_METRICS: readonly BuiltinMetricSeed[] = [
  /* L1 pure-search baseline */
  {
    metric_key: "ctr",
    name: "搜索点击率 (CTR)",
    description: "点击次数 / 曝光次数；纯搜索核心指标。",
    capability_scope: "core_search",
    category: "north_star",
    stat_type: "proportion",
    unit_scope: "exposure",
    direction: "higher_is_better",
    value_format: "percent",
    definition: {
      numerator_event: "click",
      aggregation: "count",
      denominator_mode: "exposures",
    },
    default_guardrail_config: rule("ctr", "relative_drop_max", 0.05, "critical", 100),
  },
  {
    metric_key: "conversion_rate",
    name: "全局转化率 (CVR)",
    description: "转化次数 / 曝光次数。",
    capability_scope: "core_search",
    category: "north_star",
    stat_type: "proportion",
    unit_scope: "exposure",
    direction: "higher_is_better",
    value_format: "percent",
    definition: {
      numerator_event: "conversion",
      aggregation: "count",
      denominator_mode: "exposures",
    },
    default_guardrail_config: null,
  },
  {
    metric_key: "first_click_mrr",
    name: "首击 MRR",
    description: "首次点击位次倒数均值。",
    capability_scope: "core_search",
    category: "north_star",
    stat_type: "mean",
    unit_scope: "exposure",
    direction: "higher_is_better",
    value_format: "score",
    definition: { numerator_event: "click", aggregation: "avg", value_field: "rank" },
    default_guardrail_config: null,
  },
  {
    metric_key: "gmv_per_search",
    name: "搜索次均 GMV",
    description: "转化金额总和 / 搜索曝光次数。",
    capability_scope: "core_search",
    category: "business",
    stat_type: "mean",
    unit_scope: "exposure",
    direction: "higher_is_better",
    value_format: "currency_usd",
    definition: {
      numerator_event: "conversion",
      aggregation: "sum",
      value_field: "value",
      denominator_mode: "exposures",
      winsorize_percentile: 0.99,
    },
    default_guardrail_config: null,
  },
  {
    metric_key: "zero_result_rate",
    name: "零结果率",
    description: "零结果搜索次数 / 曝光次数。",
    capability_scope: "core_search",
    category: "quality",
    stat_type: "proportion",
    unit_scope: "exposure",
    direction: "lower_is_better",
    value_format: "percent",
    definition: {
      numerator_event: "zero_result",
      aggregation: "count",
      denominator_mode: "exposures",
    },
    default_guardrail_config: rule("zero_result_rate", "max", 0.05, "critical", 50),
  },
  {
    metric_key: "no_click_rate",
    name: "无点击率（弃搜率）",
    description: "未产生任何点击的曝光占比。",
    capability_scope: "core_search",
    category: "quality",
    stat_type: "proportion",
    unit_scope: "exposure",
    direction: "lower_is_better",
    value_format: "percent",
    definition: {
      numerator_event: "search",
      aggregation: "count",
      denominator_mode: "exposures",
    },
    default_guardrail_config: null,
  },
  {
    metric_key: "rewrite_rate",
    name: "Query 改写率",
    description: "触发改写的搜索曝光占比。",
    capability_scope: "core_search",
    category: "quality",
    stat_type: "proportion",
    unit_scope: "exposure",
    direction: "neutral",
    value_format: "percent",
    definition: {
      numerator_event: "search",
      numerator_filters: [{ field: "props.rewritten", op: "eq", value: true }],
      aggregation: "count",
      denominator_mode: "exposures",
    },
    default_guardrail_config: null,
  },
  {
    metric_key: "p95_latency_ms",
    name: "P95 检索延迟",
    description: "检索延迟 P95（毫秒）。",
    capability_scope: "core_search",
    category: "performance",
    stat_type: "percentile",
    unit_scope: "exposure",
    direction: "lower_is_better",
    value_format: "ms",
    definition: {
      numerator_event: "search",
      aggregation: "p95",
      value_field: "latency_ms",
    },
    default_guardrail_config: rule("p95_latency_ms", "max", 300, "critical", 50),
  },
  {
    metric_key: "error_rate",
    name: "接口错误率",
    description: "错误事件数 / 曝光次数。",
    capability_scope: "core_search",
    category: "performance",
    stat_type: "proportion",
    unit_scope: "exposure",
    direction: "lower_is_better",
    value_format: "percent",
    definition: {
      numerator_event: "error",
      aggregation: "count",
      denominator_mode: "exposures",
    },
    default_guardrail_config: rule("error_rate", "max", 0.01, "critical", 50),
  },

  /* L2 AI Answer package */
  {
    metric_key: "session_resolution_rate",
    name: "会话解决率",
    description: "AI 回答会话中被判定解决的比例。",
    capability_scope: "ai_answer",
    category: "north_star",
    stat_type: "proportion",
    unit_scope: "session",
    direction: "higher_is_better",
    value_format: "percent",
    definition: {
      numerator_event: "ai_answer_impression",
      aggregation: "count",
      denominator_mode: "sessions",
    },
    default_guardrail_config: null,
  },
  {
    metric_key: "anti_siphoning_health",
    name: "防虹吸综合护栏",
    description: "AI 回答是否在零点击正收益下仍保持整体转化与解决率健康。",
    capability_scope: "ai_answer",
    category: "quality",
    stat_type: "composite",
    unit_scope: "session",
    direction: "higher_is_better",
    value_format: "score",
    definition: { composite: "anti_siphoning" },
    default_guardrail_config: rule("anti_siphoning_health", "anti_siphoning", null, "critical", 100),
  },
  {
    metric_key: "query_reformulation_rate",
    name: "30s 重搜/改写率",
    description: "30 秒内同会话重搜或改写查询的比例。",
    capability_scope: "ai_answer",
    category: "quality",
    stat_type: "proportion",
    unit_scope: "session",
    direction: "lower_is_better",
    value_format: "percent",
    definition: {
      numerator_event: "search",
      aggregation: "count",
      denominator_mode: "sessions",
    },
    default_guardrail_config: rule(
      "query_reformulation_rate",
      "relative_rise_max",
      0.1,
      "warning",
      100,
    ),
  },
  {
    metric_key: "ai_explicit_positive_rate",
    name: "AI 回答点赞率",
    description: "点赞反馈数 / 全部显式反馈数。",
    capability_scope: "ai_answer",
    category: "quality",
    stat_type: "proportion",
    unit_scope: "exposure",
    direction: "higher_is_better",
    value_format: "percent",
    definition: {
      numerator_event: "ai_answer_feedback",
      aggregation: "count",
      denominator_mode: "event_count",
    },
    default_guardrail_config: null,
  },
  {
    metric_key: "ai_citation_ctr",
    name: "引用链接点击率",
    description: "引用点击次数 / AI 回答曝光次数。",
    capability_scope: "ai_answer",
    category: "quality",
    stat_type: "proportion",
    unit_scope: "exposure",
    direction: "higher_is_better",
    value_format: "percent",
    definition: {
      numerator_event: "ai_answer_citation_click",
      aggregation: "count",
      denominator_mode: "event_count",
    },
    default_guardrail_config: null,
  },
  {
    metric_key: "ai_trigger_rate",
    name: "AI 回答触发率",
    description: "AI 回答展示次数 / 搜索次数。",
    capability_scope: "ai_answer",
    category: "quality",
    stat_type: "proportion",
    unit_scope: "exposure",
    direction: "neutral",
    value_format: "percent",
    definition: {
      numerator_event: "ai_answer_impression",
      aggregation: "count",
      denominator_mode: "event_count",
    },
    default_guardrail_config: null,
  },
  {
    metric_key: "ai_abstain_rate",
    name: "AI 拒答率",
    description: "AI 回答拒答次数 / AI 回答展示次数。",
    capability_scope: "ai_answer",
    category: "quality",
    stat_type: "proportion",
    unit_scope: "exposure",
    direction: "lower_is_better",
    value_format: "percent",
    definition: {
      numerator_event: "ai_answer_impression",
      numerator_filters: [{ field: "props.abstained", op: "eq", value: true }],
      aggregation: "count",
      denominator_mode: "event_count",
    },
    default_guardrail_config: null,
  },
  {
    metric_key: "ai_p95_ttft_ms",
    name: "P95 首字延迟 (TTFT)",
    description: "AI 回答首字延迟 P95（毫秒）。",
    capability_scope: "ai_answer",
    category: "performance",
    stat_type: "percentile",
    unit_scope: "exposure",
    direction: "lower_is_better",
    value_format: "ms",
    definition: {
      numerator_event: "ai_answer_impression",
      aggregation: "p95",
      value_field: "props.ttft_ms",
    },
    default_guardrail_config: rule("ai_p95_ttft_ms", "max", 1500, "critical", 50),
  },
  {
    metric_key: "ai_avg_cost_usd",
    name: "单次生成平均成本",
    description: "每次 AI 回答生成平均成本（美元）。",
    capability_scope: "ai_answer",
    category: "cost",
    stat_type: "mean",
    unit_scope: "exposure",
    direction: "lower_is_better",
    value_format: "currency_usd",
    definition: {
      numerator_event: "ai_answer_impression",
      aggregation: "avg",
      value_field: "props.cost_usd",
    },
    default_guardrail_config: rule("ai_avg_cost_usd", "max", 0.02, "warning", 50),
  },
  {
    metric_key: "profile_fallback_rate",
    name: "画像拉取降级率",
    description: "上报画像状态的曝光中触发 timeout_fallback 的比例（个性化专属护栏）。",
    capability_scope: "core_search",
    category: "quality",
    stat_type: "proportion",
    unit_scope: "exposure",
    direction: "lower_is_better",
    value_format: "percent",
    definition: { source: "personalization_guardrail", kind: "profile_fallback_rate" },
    default_guardrail_config: rule("profile_fallback_rate", "max", 0.02, "critical", 50),
  },
  {
    metric_key: "cold_start_ctr_drop",
    name: "冷启用户点击率",
    description: "cold_start 分群下的 CTR；搭配 relative_drop_max 护栏时仅在统计显著下跌时触发。",
    capability_scope: "core_search",
    category: "quality",
    stat_type: "proportion",
    unit_scope: "exposure",
    direction: "higher_is_better",
    value_format: "percent",
    definition: { source: "personalization_guardrail", kind: "cold_start_ctr" },
    default_guardrail_config: rule("cold_start_ctr_drop", "relative_drop_max", 0.03, "warning", 50),
  },
  {
    metric_key: "cold_start_cvr_drop",
    name: "冷启用户转化率",
    description: "cold_start 分群下的 CVR；搭配 relative_drop_max 护栏时仅在统计显著下跌时触发。",
    capability_scope: "core_search",
    category: "quality",
    stat_type: "proportion",
    unit_scope: "exposure",
    direction: "higher_is_better",
    value_format: "percent",
    definition: { source: "personalization_guardrail", kind: "cold_start_cvr" },
    default_guardrail_config: rule("cold_start_cvr_drop", "relative_drop_max", 0.03, "warning", 50),
  },
  {
    metric_key: "top20_exposure_concentration",
    name: "Top 20 曝光集中度",
    description: "曝光量前 20 商品的曝光占总曝光比例，用于监控长尾塌陷。",
    capability_scope: "core_search",
    category: "quality",
    stat_type: "proportion",
    unit_scope: "exposure",
    direction: "lower_is_better",
    value_format: "percent",
    definition: { source: "personalization_guardrail", kind: "top20_concentration" },
    default_guardrail_config: rule("top20_exposure_concentration", "relative_rise_max", 0.2, "warning", 50),
  },
];

export const PERSONALIZATION_GUARDRAIL_TEMPLATE: ExperimentGuardrailRule[] = [
  rule("profile_fallback_rate", "max", 0.02, "critical", 50),
  rule("cold_start_ctr_drop", "relative_drop_max", 0.03, "warning", 50),
  rule("top20_exposure_concentration", "relative_rise_max", 0.2, "warning", 50),
];

const BUILTIN_METRIC_KEYS = new Set(BUILTIN_METRICS.map((metric) => metric.metric_key));
export function isBuiltinMetricKey(metricKey: string): boolean {
  return BUILTIN_METRIC_KEYS.has(metricKey);
}

/** Synthesize a builtin metric DTO from the static catalog (for isolated/legacy DB fallbacks). */
export function getBuiltinMetricDefinition(metricKey: string): ExperimentMetric | null {
  const seed = BUILTIN_METRICS.find((entry) => entry.metric_key === metricKey);
  if (!seed) return null;
  return {
    id: `builtin:${seed.metric_key}`,
    tenant_id: "",
    project_id: "",
    metric_key: seed.metric_key,
    name: seed.name,
    description: seed.description,
    source_kind: "builtin",
    capability_scope: seed.capability_scope,
    category: seed.category,
    stat_type: seed.stat_type,
    unit_scope: seed.unit_scope,
    direction: seed.direction,
    value_format: seed.value_format,
    definition: seed.definition as unknown as Record<string, unknown>,
    is_default_guardrail: seed.default_guardrail_config !== null,
    default_guardrail_config: seed.default_guardrail_config,
    is_archived: false,
    created_by: null,
    created_at: "",
    updated_at: "",
  };
}

export function builtinMetricOrder(metricKey: string): number {
  const index = BUILTIN_METRICS.findIndex((metric) => metric.metric_key === metricKey);
  return index < 0 ? Number.MAX_SAFE_INTEGER : index;
}

/* ------------------------------------------------------------------ */
/* Parsing & validation                                                */
/* ------------------------------------------------------------------ */

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function includes<T extends string>(list: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (list as readonly string[]).includes(value);
}

const METRIC_KEY_PATTERN = /^[a-z][a-z0-9_]{0,63}$/u;
const TELEMETRY_EVENT_NAME_SET = new Set<string>(TELEMETRY_EVENT_NAMES);

function validateFilterList(
  value: unknown,
  field: string,
): CustomMetricFilter[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    throw new ExperimentError(400, "invalid_definition", `${field} must be an array`);
  }
  if (value.length > 20) {
    throw new ExperimentError(400, "invalid_definition", `${field} supports at most 20 filters`);
  }
  const filters: CustomMetricFilter[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      throw new ExperimentError(400, "invalid_definition", `${field} entries must be objects`);
    }
    assertAllowedFilterKeys(entry, field);
    const rawField = entry.field;
    if (
      typeof rawField !== "string" ||
      !(
        (CUSTOM_METRIC_FILTER_FIELDS as readonly string[]).includes(rawField) ||
        /^props\.[A-Za-z0-9_.-]{1,64}$/u.test(rawField)
      )
    ) {
      throw new ExperimentError(400, "invalid_definition", `${field}.field is not allowed`);
    }
    if (!includes(CUSTOM_METRIC_FILTER_OPS, entry.op)) {
      throw new ExperimentError(400, "invalid_definition", `${field}.op is not allowed`);
    }
    const op = entry.op as CustomMetricFilterOp;
    const rawValue = entry.value;
    if (op === "exists") {
      if (rawValue !== undefined && typeof rawValue !== "boolean") {
        throw new ExperimentError(400, "invalid_definition", `${field}.value must be boolean for exists`);
      }
      filters.push({
        field: rawField as CustomMetricFilter["field"],
        op,
        ...(rawValue === undefined ? {} : { value: rawValue as boolean }),
      });
      continue;
    }
    if (rawValue === undefined) {
      throw new ExperimentError(400, "invalid_definition", `${field}.value is required`);
    }
    if (op === "in") {
      if (
        !Array.isArray(rawValue) ||
        rawValue.length === 0 ||
        rawValue.length > 50 ||
        rawValue.some(
          (item) => typeof item !== "string" && (typeof item !== "number" || !Number.isFinite(item)),
        )
      ) {
        throw new ExperimentError(
          400,
          "invalid_definition",
          `${field}.value for in must be a non-empty scalar array`,
        );
      }
      filters.push({
        field: rawField as CustomMetricFilter["field"],
        op,
        value: rawValue as Array<string | number>,
      });
      continue;
    }
    if (
      typeof rawValue !== "string" &&
      typeof rawValue !== "boolean" &&
      (typeof rawValue !== "number" || !Number.isFinite(rawValue))
    ) {
      throw new ExperimentError(400, "invalid_definition", `${field}.value must be a scalar`);
    }
    filters.push({
      field: rawField as CustomMetricFilter["field"],
      op,
      value: rawValue as string | number | boolean,
    });
  }
  return filters;
}

function assertAllowedFilterKeys(entry: Record<string, unknown>, field: string): void {
  const allowed = new Set(["field", "op", "value"]);
  for (const key of Object.keys(entry)) {
    if (!allowed.has(key)) {
      throw new ExperimentError(400, "invalid_definition", `${field}.${key} is not allowed`);
    }
  }
}

const ALLOWED_DEFINITION_KEYS = new Set([
  "numerator_event",
  "numerator_custom_event_name",
  "numerator_filters",
  "aggregation",
  "value_field",
  "denominator_mode",
  "denominator_event",
  "denominator_filters",
  "winsorize_percentile",
]);

export function validateCustomMetricDefinition(raw: unknown): CustomMetricDefinition {
  if (!isRecord(raw)) {
    throw new ExperimentError(400, "invalid_definition", "definition must be an object");
  }
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_DEFINITION_KEYS.has(key)) {
      throw new ExperimentError(400, "invalid_definition", `definition.${key} is not allowed`);
    }
  }
  const numeratorEvent = raw.numerator_event;
  if (typeof numeratorEvent !== "string" || numeratorEvent.trim() === "") {
    throw new ExperimentError(400, "invalid_definition", "numerator_event is required");
  }
  if (!TELEMETRY_EVENT_NAME_SET.has(numeratorEvent)) {
    throw new ExperimentError(400, "invalid_definition", "numerator_event is not a telemetry event");
  }
  let numeratorCustomEventName: string | undefined;
  if (raw.numerator_custom_event_name !== undefined && raw.numerator_custom_event_name !== null) {
    if (
      typeof raw.numerator_custom_event_name !== "string" ||
      raw.numerator_custom_event_name.trim() === "" ||
      raw.numerator_custom_event_name.length > 64
    ) {
      throw new ExperimentError(
        400,
        "invalid_definition",
        "numerator_custom_event_name must be a non-empty string (<=64 chars)",
      );
    }
    numeratorCustomEventName = raw.numerator_custom_event_name.trim();
  }
  if (numeratorEvent === "custom" && !numeratorCustomEventName) {
    throw new ExperimentError(
      400,
      "invalid_definition",
      "numerator_custom_event_name is required when numerator_event is custom",
    );
  }
  if (!includes(CUSTOM_METRIC_AGGREGATIONS, raw.aggregation)) {
    throw new ExperimentError(400, "invalid_definition", "aggregation is not allowed");
  }
  if (!includes(CUSTOM_METRIC_DENOMINATOR_MODES, raw.denominator_mode)) {
    throw new ExperimentError(400, "invalid_definition", "denominator_mode is not allowed");
  }
  const aggregation = raw.aggregation;
  let valueField: CustomMetricDefinition["value_field"];
  if (raw.value_field !== undefined && raw.value_field !== null) {
    if (
      typeof raw.value_field !== "string" ||
      !(
        (CUSTOM_METRIC_VALUE_FIELDS as readonly string[]).includes(raw.value_field) ||
        /^props\.[A-Za-z0-9_.-]{1,64}$/u.test(raw.value_field)
      )
    ) {
      throw new ExperimentError(400, "invalid_definition", "value_field is not allowed");
    }
    valueField = raw.value_field as CustomMetricDefinition["value_field"];
  }
  if (["sum", "avg", "p95", "p99"].includes(aggregation) && !valueField) {
    throw new ExperimentError(
      400,
      "invalid_definition",
      "value_field is required for sum/avg/p95/p99 aggregations",
    );
  }
  const denominatorEvent =
    raw.denominator_event === undefined || raw.denominator_event === null
      ? undefined
      : raw.denominator_event;
  if (
    denominatorEvent !== undefined &&
    (typeof denominatorEvent !== "string" || !TELEMETRY_EVENT_NAME_SET.has(denominatorEvent))
  ) {
    throw new ExperimentError(400, "invalid_definition", "denominator_event is not a telemetry event");
  }
  let winsorize: number | null | undefined;
  if (raw.winsorize_percentile !== undefined && raw.winsorize_percentile !== null) {
    if (
      typeof raw.winsorize_percentile !== "number" ||
      !(raw.winsorize_percentile > 0 && raw.winsorize_percentile < 1)
    ) {
      throw new ExperimentError(
        400,
        "invalid_definition",
        "winsorize_percentile must be between 0 and 1",
      );
    }
    winsorize = raw.winsorize_percentile;
  }
  return {
    numerator_event: numeratorEvent,
    ...(numeratorCustomEventName
      ? { numerator_custom_event_name: numeratorCustomEventName }
      : {}),
    ...(raw.numerator_filters !== undefined
      ? {
          numerator_filters: validateFilterList(
            raw.numerator_filters,
            "numerator_filters",
          ),
        }
      : {}),
    aggregation,
    ...(valueField ? { value_field: valueField } : {}),
    denominator_mode: raw.denominator_mode,
    ...(denominatorEvent ? { denominator_event: denominatorEvent } : {}),
    ...(raw.denominator_filters !== undefined
      ? {
          denominator_filters: validateFilterList(
            raw.denominator_filters,
            "denominator_filters",
          ),
        }
      : {}),
    ...(winsorize !== undefined ? { winsorize_percentile: winsorize } : {}),
  };
}

export function normalizeGuardrailRule(
  raw: unknown,
  fallbackMetricKey?: string,
): ExperimentGuardrailRule {
  if (!isRecord(raw)) {
    throw new ExperimentError(400, "invalid_guardrail", "guardrail config must be an object");
  }
  const metricKeyRaw = raw.metric_key ?? fallbackMetricKey;
  if (typeof metricKeyRaw !== "string" || metricKeyRaw.trim() === "") {
    throw new ExperimentError(400, "invalid_guardrail", "guardrail metric_key is required");
  }
  if (!includes(GUARDRAIL_OPERATORS, raw.operator)) {
    throw new ExperimentError(400, "invalid_guardrail", "guardrail operator is invalid");
  }
  const operator = raw.operator;
  if (!includes(GUARDRAIL_SEVERITIES, raw.severity)) {
    throw new ExperimentError(400, "invalid_guardrail", "guardrail severity is invalid");
  }
  const severity = raw.severity;
  let threshold: number | null;
  if (operator === "anti_siphoning") {
    threshold = null;
  } else {
    if (typeof raw.threshold !== "number" || !Number.isFinite(raw.threshold)) {
      throw new ExperimentError(
        400,
        "invalid_guardrail",
        "guardrail threshold must be a finite number",
      );
    }
    if (
      (operator === "relative_drop_max" || operator === "relative_rise_max") &&
      !(raw.threshold > 0 && raw.threshold < 1)
    ) {
      throw new ExperimentError(
        400,
        "invalid_guardrail",
        `${operator} threshold must be between 0 and 1`,
      );
    }
    threshold = raw.threshold;
  }
  let minSample = 50;
  if (raw.min_sample_per_arm !== undefined && raw.min_sample_per_arm !== null) {
    if (
      typeof raw.min_sample_per_arm !== "number" ||
      !Number.isInteger(raw.min_sample_per_arm) ||
      raw.min_sample_per_arm < 0
    ) {
      throw new ExperimentError(
        400,
        "invalid_guardrail",
        "min_sample_per_arm must be a non-negative integer",
      );
    }
    minSample = raw.min_sample_per_arm;
  }
  return {
    metric_key: metricKeyRaw.trim(),
    operator,
    threshold,
    severity,
    min_sample_per_arm: minSample,
  };
}

export function normalizeGuardrailConfigs(raw: unknown): ExperimentGuardrailRule[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new ExperimentError(400, "invalid_guardrail", "guardrail_configs must be an array");
  }
  if (raw.length > 30) {
    throw new ExperimentError(400, "invalid_guardrail", "at most 30 guardrail rules are allowed");
  }
  const rules: ExperimentGuardrailRule[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const rule = normalizeGuardrailRule(entry);
    if (seen.has(rule.metric_key)) {
      throw new ExperimentError(
        400,
        "invalid_guardrail",
        `duplicate guardrail metric_key ${rule.metric_key}`,
      );
    }
    seen.add(rule.metric_key);
    rules.push(rule);
  }
  return rules;
}

/* ------------------------------------------------------------------ */
/* Project resolution & serializers                                    */
/* ------------------------------------------------------------------ */

export async function resolveMetricsProject(
  db: PlatformDatabase,
  tenantId: string,
  projectKey?: string | null,
): Promise<{ id: string; slug: string }> {
  const trimmed = typeof projectKey === "string" ? projectKey.trim() : "";
  const project = await resolveTenantProject(db, tenantId, trimmed);
  if (!project) {
    if (trimmed) {
      throw new ExperimentError(404, "project_not_found", "project not found");
    }
    throw new ExperimentError(404, "not_found", "no project available");
  }
  return project;
}

export async function isProjectAiAnswerEnabled(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
): Promise<boolean> {
  const caps = await getProjectAiCapabilities(db, tenantId, projectId);
  return Boolean(caps.enabled && caps.search_ai_answer);
}

function parseGuardrailConfig(raw: string | null): ExperimentGuardrailRule | null {
  if (!raw) return null;
  const parsed = parseJson<unknown>(raw, null);
  if (!isRecord(parsed)) return null;
  try {
    return normalizeGuardrailRule(parsed, typeof parsed.metric_key === "string" ? parsed.metric_key : undefined);
  } catch {
    return null;
  }
}

export function serializeMetric(row: MetricRow): ExperimentMetric {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    metric_key: row.metric_key,
    name: row.name,
    description: row.description ?? null,
    source_kind: row.source_kind as MetricSourceKind,
    capability_scope: row.capability_scope as MetricCapabilityScope,
    category: row.category as MetricCategory,
    stat_type: row.stat_type as MetricStatType,
    unit_scope: row.unit_scope as MetricUnitScope,
    direction: row.direction as MetricDirection,
    value_format: row.value_format as MetricValueFormat,
    definition: parseJson<Record<string, unknown>>(row.definition_json, {}),
    definition_json: row.definition_json,
    is_default_guardrail: Boolean(row.is_default_guardrail),
    default_guardrail_config: parseGuardrailConfig(row.default_guardrail_config_json ?? null),
    default_guardrail_config_json: row.default_guardrail_config_json ?? null,
    is_archived: Boolean(row.is_archived),
    created_by: row.created_by ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/* ------------------------------------------------------------------ */
/* Built-in initialization                                             */
/* ------------------------------------------------------------------ */

export async function ensureProjectMetrics(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  now: Date = new Date(),
): Promise<void> {
  const existing = await db.get<{ total: number | string }>(
    `SELECT COUNT(*) AS total FROM exp_metrics
     WHERE tenant_id = ? AND project_id = ? AND source_kind = 'builtin'`,
    [tenantId, projectId],
  );
  if (Number(existing?.total ?? 0) >= BUILTIN_METRICS.length) return;
  const nowIso = now.toISOString();
  for (const seed of BUILTIN_METRICS) {
    const id = randomId("expm");
    await db.run(
      `INSERT INTO exp_metrics
        (id, tenant_id, project_id, metric_key, name, description, source_kind,
         capability_scope, category, stat_type, unit_scope, direction, value_format,
         definition_json, is_default_guardrail, default_guardrail_config_json,
         is_archived, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'builtin', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
       ON CONFLICT (tenant_id, project_id, metric_key) DO NOTHING`,
      [
        id,
        tenantId,
        projectId,
        seed.metric_key,
        seed.name,
        seed.description,
        seed.capability_scope,
        seed.category,
        seed.stat_type,
        seed.unit_scope,
        seed.direction,
        seed.value_format,
        JSON.stringify(seed.definition),
        seed.default_guardrail_config ? 1 : 0,
        seed.default_guardrail_config
          ? JSON.stringify(seed.default_guardrail_config)
          : null,
        0,
        nowIso,
        nowIso,
      ],
    );
  }
}

/* ------------------------------------------------------------------ */
/* Queries                                                             */
/* ------------------------------------------------------------------ */

function sortMetrics(metrics: ExperimentMetric[]): ExperimentMetric[] {
  return [...metrics].sort((left, right) => {
    if (left.source_kind !== right.source_kind) {
      return left.source_kind === "builtin" ? -1 : 1;
    }
    if (left.source_kind === "builtin") {
      const order = builtinMetricOrder(left.metric_key) - builtinMetricOrder(right.metric_key);
      if (order !== 0) return order;
    }
    return (
      left.created_at.localeCompare(right.created_at) ||
      left.metric_key.localeCompare(right.metric_key)
    );
  });
}

export interface ListProjectMetricsOptions {
  includeArchived?: boolean;
  aiEnabled?: boolean;
  now?: Date;
}

export async function listProjectMetrics(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  options: ListProjectMetricsOptions = {},
): Promise<ExperimentMetric[]> {
  await ensureProjectMetrics(db, tenantId, projectId, options.now ?? new Date());
  const aiEnabled =
    options.aiEnabled ?? (await isProjectAiAnswerEnabled(db, tenantId, projectId));
  const clauses = ["tenant_id = ?", "project_id = ?"];
  const params: unknown[] = [tenantId, projectId];
  if (!options.includeArchived) {
    clauses.push("is_archived = 0");
  }
  if (!aiEnabled) {
    clauses.push("capability_scope <> 'ai_answer'");
  }
  const rows = await db.all<MetricRow>(
    `SELECT ${METRIC_COLUMNS} FROM exp_metrics
     WHERE ${clauses.join(" AND ")}
     ORDER BY created_at ASC, metric_key ASC`,
    params,
  );
  return sortMetrics(rows.map(serializeMetric));
}

export async function getProjectMetricByKey(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  metricKey: string,
  options: { includeArchived?: boolean; aiEnabled?: boolean; now?: Date } = {},
): Promise<ExperimentMetric | null> {
  const metrics = await listProjectMetrics(db, tenantId, projectId, options);
  return metrics.find((metric) => metric.metric_key === metricKey) ?? null;
}

export async function getProjectMetricById(
  db: PlatformDatabase,
  tenantId: string,
  metricId: string,
): Promise<ExperimentMetric | null> {
  const row = await db.get<MetricRow>(
    `SELECT ${METRIC_COLUMNS} FROM exp_metrics WHERE id = ? AND tenant_id = ?`,
    [metricId, tenantId],
  );
  return row ? serializeMetric(row) : null;
}

/* ------------------------------------------------------------------ */
/* Templates                                                           */
/* ------------------------------------------------------------------ */

export async function listMetricTemplates(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  options: { now?: Date } = {},
): Promise<ExperimentMetricTemplate[]> {
  const aiEnabled = await isProjectAiAnswerEnabled(db, tenantId, projectId);
  const metrics = await listProjectMetrics(db, tenantId, projectId, {
    aiEnabled,
    ...(options.now ? { now: options.now } : {}),
  });
  const byKey = new Map(metrics.map((metric) => [metric.metric_key, metric]));
  const visibleKeys = new Set(byKey.keys());

  const pickKeys = (keys: string[], excluded: string[] = []): string[] =>
    keys.filter(
      (key) => visibleKeys.has(key) && key !== excluded[0] && !excluded.includes(key),
    );

  const defaultRules = (forAi: boolean): ExperimentGuardrailRule[] => {
    const rules: ExperimentGuardrailRule[] = [];
    for (const metric of metrics) {
      if (!metric.is_default_guardrail || !metric.default_guardrail_config) continue;
      if (metric.capability_scope === "ai_answer" && !forAi) continue;
      if (forAi && metric.metric_key === "ctr") continue;
      rules.push({
        ...metric.default_guardrail_config,
        metric_key: metric.metric_key,
      });
    }
    return rules;
  };

  const primary = byKey.get("ctr") ?? metrics[0] ?? null;
  const pureSearch: ExperimentMetricTemplate = {
    profile: "pure_search",
    name: "纯搜索标准指标组",
    description: "适用于纯搜索/排序策略实验，默认以 CTR 为核心指标并挂载质量、延迟与错误率护栏。",
    primary_metric_id: primary?.metric_key ?? "ctr",
    secondary_metric_ids: pickKeys(
      ["conversion_rate", "first_click_mrr", "zero_result_rate", "p95_latency_ms"],
      [primary?.metric_key ?? "ctr"],
    ),
    guardrail_configs: defaultRules(false),
  };
  const templates: ExperimentMetricTemplate[] = [pureSearch];
  if (aiEnabled) {
    const aiPrimary = byKey.get("session_resolution_rate");
    templates.push({
      profile: "ai_answer",
      name: "AI 回答专项指标组",
      description:
        "适用于 AI 回答/零点击实验，默认以会话解决率为主指标，挂载防虹吸、TTFT 与成本护栏并移除 CTR 跌幅硬护栏。",
      primary_metric_id: aiPrimary ? "session_resolution_rate" : (primary?.metric_key ?? "session_resolution_rate"),
      secondary_metric_ids: pickKeys(
        [
          "ai_trigger_rate",
          "ai_explicit_positive_rate",
          "ai_p95_ttft_ms",
          "ai_avg_cost_usd",
        ],
        [aiPrimary ? "session_resolution_rate" : ""],
      ),
      guardrail_configs: defaultRules(true),
    });
  }
  return templates;
}

/* ------------------------------------------------------------------ */
/* CRUD                                                                */
/* ------------------------------------------------------------------ */

export interface CreateMetricInput {
  tenantId: string;
  projectId: string;
  createdBy?: string | null;
  metric_key?: unknown;
  name?: unknown;
  description?: unknown;
  category?: unknown;
  stat_type?: unknown;
  unit_scope?: unknown;
  direction?: unknown;
  value_format?: unknown;
  definition?: unknown;
  definition_json?: unknown;
  is_default_guardrail?: unknown;
  default_guardrail_config?: unknown;
  default_guardrail_config_json?: unknown;
  now?: Date;
}

function parseGuardrailInput(input: CreateMetricInput): ExperimentGuardrailRule | null {
  const raw =
    input.default_guardrail_config !== undefined
      ? input.default_guardrail_config
      : input.default_guardrail_config_json;
  if (raw === undefined || raw === null) return null;
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      throw new ExperimentError(400, "invalid_guardrail", "default_guardrail_config is not valid JSON");
    }
  }
  return normalizeGuardrailRule(value, typeof input.metric_key === "string" ? input.metric_key : undefined);
}

function assertMetricKey(raw: unknown): string {
  if (typeof raw !== "string" || !METRIC_KEY_PATTERN.test(raw.trim())) {
    throw new ExperimentError(
      400,
      "invalid_request",
      "metric_key must match ^[a-z][a-z0-9_]{0,63}$",
    );
  }
  const key = raw.trim();
  if (isBuiltinMetricKey(key)) {
    throw new ExperimentError(409, "metric_key_exists", `metric_key ${key} is reserved`);
  }
  return key;
}

function defaultValueFormat(statType: MetricStatType): MetricValueFormat {
  if (statType === "proportion" || statType === "composite") return "percent";
  return "number";
}

export async function createProjectMetric(
  db: PlatformDatabase,
  input: CreateMetricInput,
): Promise<ExperimentMetric> {
  await ensureProjectMetrics(db, input.tenantId, input.projectId, input.now ?? new Date());
  const metricKey = assertMetricKey(input.metric_key);
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) {
    throw new ExperimentError(400, "invalid_request", "name is required");
  }
  if (!includes(METRIC_CATEGORIES, input.category)) {
    throw new ExperimentError(400, "invalid_request", "category is invalid");
  }
  if (!includes(METRIC_STAT_TYPES, input.stat_type) || input.stat_type === "composite") {
    throw new ExperimentError(400, "invalid_request", "stat_type must be proportion, mean or percentile");
  }
  const statType = input.stat_type;
  const unitScope: MetricUnitScope = includes(METRIC_UNIT_SCOPES, input.unit_scope)
    ? input.unit_scope
    : "exposure";
  if (input.unit_scope !== undefined && !includes(METRIC_UNIT_SCOPES, input.unit_scope)) {
    throw new ExperimentError(400, "invalid_request", "unit_scope is invalid");
  }
  const direction: MetricDirection = includes(METRIC_DIRECTIONS, input.direction)
    ? input.direction
    : "higher_is_better";
  if (input.direction !== undefined && !includes(METRIC_DIRECTIONS, input.direction)) {
    throw new ExperimentError(400, "invalid_request", "direction is invalid");
  }
  const valueFormat: MetricValueFormat = includes(METRIC_VALUE_FORMATS, input.value_format)
    ? input.value_format
    : defaultValueFormat(statType);
  if (input.value_format !== undefined && !includes(METRIC_VALUE_FORMATS, input.value_format)) {
    throw new ExperimentError(400, "invalid_request", "value_format is invalid");
  }
  const rawDefinition =
    input.definition !== undefined
      ? input.definition
      : typeof input.definition_json === "string"
        ? (() => {
            try {
              return JSON.parse(input.definition_json) as unknown;
            } catch {
              throw new ExperimentError(400, "invalid_definition", "definition_json is not valid JSON");
            }
          })()
        : input.definition_json;
  const definition = validateCustomMetricDefinition(rawDefinition);
  const existing = await db.get<{ id: string }>(
    `SELECT id FROM exp_metrics WHERE tenant_id = ? AND project_id = ? AND metric_key = ?`,
    [input.tenantId, input.projectId, metricKey],
  );
  if (existing) {
    throw new ExperimentError(409, "metric_key_exists", `metric_key ${metricKey} already exists`);
  }
  const guardrail = parseGuardrailInput({ ...input, metric_key: metricKey });
  const isDefaultGuardrail = input.is_default_guardrail === true && guardrail !== null;
  if (input.is_default_guardrail === true && guardrail === null) {
    throw new ExperimentError(
      400,
      "invalid_guardrail",
      "default_guardrail_config is required when is_default_guardrail is true",
    );
  }
  const nowIso = (input.now ?? new Date()).toISOString();
  const id = randomId("expm");
  await db.run(
    `INSERT INTO exp_metrics
      (id, tenant_id, project_id, metric_key, name, description, source_kind,
       capability_scope, category, stat_type, unit_scope, direction, value_format,
       definition_json, is_default_guardrail, default_guardrail_config_json,
       is_archived, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'custom', 'custom', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    [
      id,
      input.tenantId,
      input.projectId,
      metricKey,
      name,
      typeof input.description === "string" ? input.description.trim() || null : null,
      input.category,
      statType,
      unitScope,
      direction,
      valueFormat,
      JSON.stringify(definition),
      isDefaultGuardrail ? 1 : 0,
      guardrail ? JSON.stringify({ ...guardrail, metric_key: metricKey }) : null,
      input.createdBy ?? null,
      nowIso,
      nowIso,
    ],
  );
  const created = await getProjectMetricById(db, input.tenantId, id);
  if (!created) throw new ExperimentError(500, "internal_error", "failed to create metric");
  return created;
}

export interface UpdateMetricInput {
  tenantId: string;
  metricId: string;
  actorId?: string | null;
  body: Record<string, unknown>;
  now?: Date;
}

export async function updateProjectMetric(
  db: PlatformDatabase,
  input: UpdateMetricInput,
): Promise<ExperimentMetric> {
  const current = await getProjectMetricById(db, input.tenantId, input.metricId);
  if (!current) throw new ExperimentError(404, "not_found", "metric not found");
  const body = input.body;
  const updates: string[] = [];
  const params: unknown[] = [];
  const nowIso = (input.now ?? new Date()).toISOString();

  const has = (key: string) => Object.prototype.hasOwnProperty.call(body, key);

  if (current.source_kind === "builtin") {
    const disallowed = [
      "metric_key",
      "name",
      "category",
      "stat_type",
      "unit_scope",
      "direction",
      "value_format",
      "definition",
      "definition_json",
      "capability_scope",
      "source_kind",
    ].filter(has);
    if (disallowed.length > 0) {
      throw new ExperimentError(
        400,
        "builtin_metric_protected",
        `builtin metric fields cannot be modified: ${disallowed.join(", ")}`,
      );
    }
    if (has("description")) {
      if (body.description !== null && typeof body.description !== "string") {
        throw new ExperimentError(400, "invalid_request", "description must be a string");
      }
      updates.push("description = ?");
      params.push(
        typeof body.description === "string" ? body.description.trim() || null : null,
      );
    }
    let nextDefault = current.is_default_guardrail;
    let nextConfig = current.default_guardrail_config;
    if (has("default_guardrail_config") || has("default_guardrail_config_json")) {
      const raw = has("default_guardrail_config")
        ? body.default_guardrail_config
        : body.default_guardrail_config_json;
      if (raw === null) {
        nextConfig = null;
      } else {
        let value: unknown = raw;
        if (typeof raw === "string") {
          try {
            value = JSON.parse(raw) as unknown;
          } catch {
            throw new ExperimentError(400, "invalid_guardrail", "default_guardrail_config is not valid JSON");
          }
        }
        nextConfig = normalizeGuardrailRule(value, current.metric_key);
      }
      updates.push("default_guardrail_config_json = ?");
      params.push(nextConfig ? JSON.stringify(nextConfig) : null);
    }
    if (has("is_default_guardrail")) {
      if (typeof body.is_default_guardrail !== "boolean") {
        throw new ExperimentError(400, "invalid_request", "is_default_guardrail must be a boolean");
      }
      nextDefault = body.is_default_guardrail;
    }
    if (nextDefault && !nextConfig) {
      throw new ExperimentError(
        400,
        "invalid_guardrail",
        "default_guardrail_config is required when enabling a default guardrail",
      );
    }
    if (updates.length === 0 && !has("is_default_guardrail")) {
      throw new ExperimentError(400, "invalid_request", "no updatable fields were provided");
    }
    if (has("is_default_guardrail")) {
      updates.push("is_default_guardrail = ?");
      params.push(nextDefault ? 1 : 0);
    }
  } else {
    let nextMetricKey = current.metric_key;
    if (has("metric_key")) {
      nextMetricKey = assertMetricKey(body.metric_key);
      if (nextMetricKey !== current.metric_key) {
        const existing = await db.get<{ id: string }>(
          `SELECT id FROM exp_metrics WHERE tenant_id = ? AND project_id = ? AND metric_key = ? AND id <> ?`,
          [input.tenantId, current.project_id, nextMetricKey, current.id],
        );
        if (existing) {
          throw new ExperimentError(409, "metric_key_exists", `metric_key ${nextMetricKey} already exists`);
        }
        const inUse = await db.get<{ id: string }>(
          `SELECT id FROM exp_experiments
           WHERE tenant_id = ? AND project_id = ? AND primary_metric_id = ?
             AND status IN ('running', 'paused') LIMIT 1`,
          [input.tenantId, current.project_id, current.metric_key],
        );
        if (inUse) {
          throw new ExperimentError(409, "metric_in_use", "metric is referenced by an active experiment");
        }
        updates.push("metric_key = ?");
        params.push(nextMetricKey);
      }
    }
    if (has("name")) {
      if (typeof body.name !== "string" || body.name.trim() === "") {
        throw new ExperimentError(400, "invalid_request", "name must be a non-empty string");
      }
      updates.push("name = ?");
      params.push(body.name.trim());
    }
    if (has("description")) {
      if (body.description !== null && typeof body.description !== "string") {
        throw new ExperimentError(400, "invalid_request", "description must be a string");
      }
      updates.push("description = ?");
      params.push(
        typeof body.description === "string" ? body.description.trim() || null : null,
      );
    }
    for (const [field, list, column] of [
      ["category", METRIC_CATEGORIES, "category"],
      ["stat_type", METRIC_STAT_TYPES, "stat_type"],
      ["unit_scope", METRIC_UNIT_SCOPES, "unit_scope"],
      ["direction", METRIC_DIRECTIONS, "direction"],
      ["value_format", METRIC_VALUE_FORMATS, "value_format"],
    ] as const) {
      if (!has(field)) continue;
      if (!includes(list, body[field])) {
        throw new ExperimentError(400, "invalid_request", `${field} is invalid`);
      }
      if (field === "stat_type" && body[field] === "composite") {
        throw new ExperimentError(400, "invalid_request", "custom metric stat_type cannot be composite");
      }
      updates.push(`${column} = ?`);
      params.push(body[field]);
    }
    if (has("definition") || has("definition_json")) {
      const raw = has("definition") ? body.definition : body.definition_json;
      let parsed = raw;
      if (typeof raw === "string") {
        try {
          parsed = JSON.parse(raw) as unknown;
        } catch {
          throw new ExperimentError(400, "invalid_definition", "definition_json is not valid JSON");
        }
      }
      const definition = validateCustomMetricDefinition(parsed);
      updates.push("definition_json = ?");
      params.push(JSON.stringify(definition));
    }
    let nextDefault = current.is_default_guardrail;
    let nextConfig = current.default_guardrail_config;
    if (has("default_guardrail_config") || has("default_guardrail_config_json")) {
      const raw = has("default_guardrail_config")
        ? body.default_guardrail_config
        : body.default_guardrail_config_json;
      if (raw === null) {
        nextConfig = null;
      } else {
        let value: unknown = raw;
        if (typeof raw === "string") {
          try {
            value = JSON.parse(raw) as unknown;
          } catch {
            throw new ExperimentError(400, "invalid_guardrail", "default_guardrail_config is not valid JSON");
          }
        }
        nextConfig = normalizeGuardrailRule(value, nextMetricKey);
      }
      updates.push("default_guardrail_config_json = ?");
      params.push(nextConfig ? JSON.stringify(nextConfig) : null);
    }
    if (has("is_default_guardrail")) {
      if (typeof body.is_default_guardrail !== "boolean") {
        throw new ExperimentError(400, "invalid_request", "is_default_guardrail must be a boolean");
      }
      nextDefault = body.is_default_guardrail;
      updates.push("is_default_guardrail = ?");
      params.push(nextDefault ? 1 : 0);
    }
    if (nextDefault && !nextConfig) {
      throw new ExperimentError(
        400,
        "invalid_guardrail",
        "default_guardrail_config is required when enabling a default guardrail",
      );
    }
    if (updates.length === 0) {
      throw new ExperimentError(400, "invalid_request", "no updatable fields were provided");
    }
  }
  updates.push("updated_at = ?");
  params.push(nowIso);
  params.push(input.metricId, input.tenantId);
  await db.run(
    `UPDATE exp_metrics SET ${updates.join(", ")} WHERE id = ? AND tenant_id = ?`,
    params,
  );
  const updated = await getProjectMetricById(db, input.tenantId, input.metricId);
  if (!updated) throw new ExperimentError(404, "not_found", "metric not found");
  return updated;
}

export async function archiveProjectMetric(
  db: PlatformDatabase,
  input: { tenantId: string; metricId: string; now?: Date },
): Promise<ExperimentMetric> {
  const current = await getProjectMetricById(db, input.tenantId, input.metricId);
  if (!current) throw new ExperimentError(404, "not_found", "metric not found");
  if (current.source_kind === "builtin") {
    throw new ExperimentError(
      400,
      "builtin_metric_protected",
      "builtin metrics cannot be archived or deleted",
    );
  }
  const inUse = await db.all<{ id: string }>(
    `SELECT id FROM exp_experiments
     WHERE tenant_id = ? AND project_id = ? AND primary_metric_id = ? AND status = 'running'`,
    [input.tenantId, current.project_id, current.metric_key],
  );
  if (inUse.length > 0) {
    throw new ExperimentError(
      409,
      "metric_in_use",
      "metric is used as the primary metric of a running experiment",
      { experiment_ids: inUse.map((row) => row.id) },
    );
  }
  const nowIso = (input.now ?? new Date()).toISOString();
  await db.run(
    `UPDATE exp_metrics SET is_archived = 1, updated_at = ? WHERE id = ? AND tenant_id = ?`,
    [nowIso, input.metricId, input.tenantId],
  );
  const updated = await getProjectMetricById(db, input.tenantId, input.metricId);
  if (!updated) throw new ExperimentError(404, "not_found", "metric not found");
  return updated;
}

/* ------------------------------------------------------------------ */
/* Experiment metric binding validation                                */
/* ------------------------------------------------------------------ */

export interface ValidateExperimentMetricBindingsInput {
  tenantId: string;
  projectId: string;
  profile: ExperimentProfile;
  primaryMetricId: string | null;
  secondaryMetricIds: string[];
  guardrailConfigs: ExperimentGuardrailRule[];
  now?: Date;
}

export async function validateExperimentMetricBindings(
  db: PlatformDatabase,
  input: ValidateExperimentMetricBindingsInput,
): Promise<void> {
  const aiEnabled = await isProjectAiAnswerEnabled(db, input.tenantId, input.projectId);
  if (input.profile === "ai_answer" && !aiEnabled) {
    throw new ExperimentError(
      400,
      "metric_not_available",
      "ai_answer experiment profile requires project search_ai_answer capability",
      { metric_key: input.primaryMetricId, capability: "search_ai_answer" },
    );
  }
  const metrics = await listProjectMetrics(db, input.tenantId, input.projectId, {
    aiEnabled,
    ...(input.now ? { now: input.now } : {}),
  });
  const available = new Map(metrics.map((metric) => [metric.metric_key, metric]));
  const keys: string[] = [];
  if (input.primaryMetricId) keys.push(input.primaryMetricId);
  keys.push(...input.secondaryMetricIds);
  for (const rule of input.guardrailConfigs) keys.push(rule.metric_key);
  for (const key of keys) {
    if (!available.has(key)) {
      throw new ExperimentError(
        400,
        "metric_not_available",
        `metric ${key} is not available for project ${input.projectId}`,
        { metric_key: key },
      );
    }
  }
}

export function defaultPrimaryMetricForProfile(profile: ExperimentProfile): string {
  if (profile === "ai_answer") return "session_resolution_rate";
  return "ctr";
}

export function defaultSecondaryMetricsForProfile(profile: ExperimentProfile): string[] {
  if (profile === "ai_answer") {
    return [
      "ai_trigger_rate",
      "ai_explicit_positive_rate",
      "ai_p95_ttft_ms",
      "ai_avg_cost_usd",
    ];
  }
  return ["conversion_rate", "first_click_mrr", "zero_result_rate"];
}
