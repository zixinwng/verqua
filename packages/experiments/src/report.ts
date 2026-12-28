import { buildPersonalizationSlices, loadExperimentUserCohorts, type PersonalizationSlicesResult } from "./personalization-segments.js";
import type { PlatformDatabase } from "@verqua/platform";
import {
  buildDiagnosticSlices,
  buildVariantBuckets,
  computeAiAnswerAnalysis,
  computeMetricResultForCatalog,
  evaluateGuardrailRules,
  parseGuardrailConfigsJson,
  resolveExperimentGuardrailRules,
  type AiAnswerAnalysis,
  type DiagnosticSlicesResult,
  type ExperimentGuardrailResult,
  type ExperimentMetricResult,
  type MetricVariantContext,
  type VariantBucket,
} from "./metric-engine.js";
import { loadExperimentEvents, type NormalizedExperimentEvent } from "./events.js";
import {
  BUILTIN_METRICS,
  isProjectAiAnswerEnabled,
  listProjectMetrics,
  type ExperimentGuardrailRule,
  type ExperimentMetric,
  type ExperimentProfile,
  type MetricSourceKind,
  type MetricStatType,
  type MetricDirection,
  type MetricValueFormat,
} from "./metrics.js";
import {
  Z_95_TWO_SIDED,
  percentileValue,
  proportionsDiffCi,
  requiredSamplePerArm,
  requiredSamplePerArmMean,
  welchTTest,
  zTestTwoProps,
} from "./stats.js";
import {
  ALERT_COLUMNS,
  serializeAlert,
  type ExperimentAlert,
  type RawAlertRow,
} from "./telemetry.js";

export type ConclusionDecision =
  | "rollout"
  | "rollback"
  | "extend"
  | "investigate"
  | "investigate_relevance";

export interface SuggestedConclusion {
  type: ConclusionDecision;
  variant_key?: string;
  reason: string;
}

export type MetricSignificance =
  | "control"
  | "significant_positive"
  | "significant_negative"
  | "not_significant"
  | "insufficient_sample";

export const MIN_SAMPLE_PER_ARM = 20;

export interface MetricVariantStat {
  variant_key: string;
  is_control: boolean;
  exposures: number;
  count: number;
  clicks?: number;
  conversions?: number;
  rate: number;
  control_rate: number | null;
  absolute_lift: number | null;
  relative_lift: number | null;
  absolute_lift_ci_low: number | null;
  absolute_lift_ci_high: number | null;
  relative_lift_ci_low: number | null;
  relative_lift_ci_high: number | null;
  z: number | null;
  p_value: number | null;
  significant: boolean;
  direction: "up" | "down" | "flat" | "control";
  significance: MetricSignificance;
}

export interface DailyVariantMetrics {
  variant_key: string;
  is_control: boolean;
  exposures: number;
  clicks: number;
  conversions: number;
  zero_results: number;
  ctr: number;
  cvr: number;
  zero_result_rate: number;
}

export interface DailySeriesPoint {
  date: string;
  variants: DailyVariantMetrics[];
}

export interface TrendSeriesPoint {
  bucket_start: string;
  variant_key: string;
  is_control: boolean;
  exposures: number;
  clicks: number;
  conversions: number;
  zero_results: number;
  errors: number;
  ctr: number;
  cvr: number;
  zero_result_rate: number;
  error_rate: number;
}

export interface ExperimentTrendSeries {
  granularity: "day" | "hour";
  points: TrendSeriesPoint[];
}

export interface ExperimentSummaryMetrics {
  exposures: number;
  clicks: number;
  conversions: number;
  ctr: number;
  conversion_rate: number;
  first_click_mrr: number;
  rewrite_rate: number;
  p95_latency_ms: number | null;
  error_rate: number;
}

export interface ExperimentSampleSize {
  primary_metric: string;
  alpha: number;
  power: number;
  mde_rel: number;
  source: "planner" | "default";
  baseline_rate: number | null;
  required_per_arm: number | null;
  required_total: number | null;
  current_per_arm: Record<string, number>;
  current_total: number;
  remaining_total: number | null;
  progress: number | null;
  min_sample_per_arm: number;
  stat_type?: MetricStatType;
  direction?: MetricDirection;
}

export interface MetricReport {
  metric: "ctr" | "conversion_rate";
  control_variant_key: string | null;
  variants: MetricVariantStat[];
}

export interface ZeroResultGuardrailReport {
  threshold: number;
  variants: Array<{
    variant_key: string;
    is_control: boolean;
    exposures: number;
    zero_results: number;
    rate: number;
    breached: boolean;
  }>;
  breaching_variants: string[];
  breached: boolean;
}

export interface P95LatencyGuardrailReport {
  threshold_ms: number;
  variants: Array<{
    variant_key: string;
    is_control: boolean;
    samples: number;
    p95_latency_ms: number | null;
    breached: boolean;
  }>;
  breaching_variants: string[];
  breached: boolean;
}

export interface CtrDropGuardrailReport {
  threshold_rel: number;
  control_variant_key: string | null;
  control_rate: number | null;
  variants: Array<{
    variant_key: string;
    is_control: boolean;
    exposures: number;
    rate: number;
    relative_drop: number | null;
    breached: boolean;
  }>;
  breaching_variants: string[];
  breached: boolean;
}

export interface ErrorRateGuardrailReport {
  threshold: number;
  variants: Array<{
    variant_key: string;
    is_control: boolean;
    exposures: number;
    errors: number;
    rate: number;
    breached: boolean;
  }>;
  breaching_variants: string[];
  breached: boolean;
}

export interface ExperimentGuardrailsReport {
  zero_result: ZeroResultGuardrailReport | null;
  p95_latency: P95LatencyGuardrailReport | null;
  ctr_drop: CtrDropGuardrailReport | null;
  error_rate: ErrorRateGuardrailReport | null;
  auto_pause_on_critical: boolean;
  breached: boolean;
  breaching_variants: string[];
  breached_types: string[];
}

export interface SegmentMetrics {
  exposures: number;
  clicks: number;
  conversions: number;
  ctr: number;
  first_click_mrr: number;
  rewrite_rate: number;
  p95_latency_ms: number | null;
}

export interface SegmentBreakdownRow extends SegmentMetrics {
  variant_key: string;
  query_bucket: "head" | "torso" | "tail";
}

export interface SrmReport {
  chi2: number;
  p_value: number;
  breached: boolean;
  df: number;
  total_exposures: number;
  expected: Record<string, number>;
}

export interface ExperimentReportVariant {
  variant_key: string;
  is_control: boolean;
  ruleset_version: string | null;
  algorithm_params?: unknown;
  exposures: number;
  first_click_mrr: number;
  rewrite_rate: number;
  p95_latency_ms: number | null;
  segments: Record<"head" | "torso" | "tail", SegmentMetrics>;
}

export interface ExperimentReport {
  experiment_id: string;
  name: string;
  status: string;
  config_version: number;
  experiment_profile: ExperimentProfile;
  primary_metric_id: string | null;
  secondary_metric_ids: string[];
  guardrail_configs: ExperimentGuardrailRule[];
  variants: ExperimentReportVariant[];
  ctr: MetricReport;
  conversion_rate: MetricReport;
  guardrail_zero_result: ZeroResultGuardrailReport | null;
  guardrails: ExperimentGuardrailsReport;
  metrics: ExperimentMetricResult[];
  guardrail_results: ExperimentGuardrailResult[];
  diagnostic_slices: DiagnosticSlicesResult;
  personalization_slices?: PersonalizationSlicesResult;
  summary: ExperimentSummaryMetrics;
  sample_size: ExperimentSampleSize;
  segment_breakdown: SegmentBreakdownRow[];
  segments: SegmentBreakdownRow[];
  daily_series: DailySeriesPoint[];
  trend_series: ExperimentTrendSeries;
  srm: SrmReport;
  alerts: ExperimentAlert[];
  suggested_conclusion: SuggestedConclusion;
  analysis_params: unknown;
  query_set_id: string | null;
  linked_cluster_ids: string[];
  ai_answer_report?: ExperimentAiAnswerReport;
  computed_at: string;
}

export interface ExperimentAiAnswerVariantReport {
  variant_key: string;
  is_control: boolean;
  searches: number;
  ai_impressions: number;
  trigger_rate: number | null;
  citation_clicks: number;
  thumbs_up: number;
  thumbs_down: number;
  explicit_positive_rate: number | null;
  session_resolution_rate: number | null;
  query_reformulation_rate: number | null;
  serp_ctr: number | null;
  overall_cvr: number | null;
  gmv: number;
  avg_ttft_ms: number | null;
  avg_cost_usd: number | null;
}

export interface ExperimentAiAnswerReport {
  variants: ExperimentAiAnswerVariantReport[];
  anti_siphoning: {
    control_variant_key: string | null;
    treatment_variant_key: string | null;
    serp_ctr_delta: number | null;
    overall_cvr_delta: number | null;
    gmv_delta: number | null;
    session_resolution_delta: number | null;
    verdict:
      | "net_positive_zero_click"
      | "neutral"
      | "siphoning_warning"
      | "insufficient_data";
    reasons?: string[];
  };
}

function gammaLn(x: number): number {
  const coefficients = [
    76.18009172947146, -86.50532032941677, 24.01409824083091,
    -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5,
  ];
  let y = x;
  let tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (const coefficient of coefficients) {
    y += 1;
    ser += coefficient / y;
  }
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}

function gammaSeries(a: number, x: number): number {
  let ap = a;
  let sum = 1 / a;
  let del = sum;
  for (let n = 0; n < 1000; n += 1) {
    ap += 1;
    del *= x / ap;
    sum += del;
    if (Math.abs(del) < Math.abs(sum) * 1e-12) break;
  }
  return sum * Math.exp(-x + a * Math.log(x) - gammaLn(a));
}

function gammaContinuedFraction(a: number, x: number): number {
  const tiny = 1e-300;
  let b = x + 1 - a;
  let c = 1 / tiny;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i <= 1000; i += 1) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-12) break;
  }
  return Math.exp(-x + a * Math.log(x) - gammaLn(a)) * h;
}

function regularizedGammaQ(a: number, x: number): number {
  if (x <= 0) return 1;
  if (x < a + 1) return Math.max(0, Math.min(1, 1 - gammaSeries(a, x)));
  return Math.max(0, Math.min(1, gammaContinuedFraction(a, x)));
}

export function chiSquarePValue(chi2: number, df: number): number {
  if (!(df > 0) || !Number.isFinite(chi2) || chi2 <= 0) return 1;
  return regularizedGammaQ(df / 2, chi2 / 2);
}

export function computeSrm(
  variants: Array<{ variant_key: string; weight: number }>,
  exposuresByVariant: Map<string, number>,
): SrmReport {
  const totalExposures = variants.reduce(
    (sum, variant) => sum + (exposuresByVariant.get(variant.variant_key) ?? 0),
    0,
  );
  const expected: Record<string, number> = {};
  if (variants.length < 2 || totalExposures < 20) {
    return {
      chi2: 0,
      p_value: 1,
      breached: false,
      df: Math.max(0, variants.length - 1),
      total_exposures: totalExposures,
      expected,
    };
  }
  const totalWeight = variants.reduce(
    (sum, variant) => sum + (variant.weight > 0 ? variant.weight : 0),
    0,
  );
  const shareBase = totalWeight > 0 ? totalWeight : variants.length;
  let chi2 = 0;
  for (const variant of variants) {
    const weight =
      totalWeight > 0 ? (variant.weight > 0 ? variant.weight : 0) : 1;
    const expectedCount = (totalExposures * weight) / shareBase;
    expected[variant.variant_key] = expectedCount;
    if (expectedCount > 0) {
      const observed = exposuresByVariant.get(variant.variant_key) ?? 0;
      chi2 += Math.pow(observed - expectedCount, 2) / expectedCount;
    }
  }
  const df = variants.length - 1;
  const pValue = chiSquarePValue(chi2, df);
  return {
    chi2,
    p_value: pValue,
    breached: pValue < 0.01,
    df,
    total_exposures: totalExposures,
    expected,
  };
}

function buildMetricReport(
  metric: "ctr" | "conversion_rate",
  variants: MetricVariantContext[],
  exposureCounts: Map<string, number>,
  eventCounts: Map<string, number>,
): MetricReport {
  const control = variants.find((variant) => variant.is_control) ?? variants[0] ?? null;
  const controlExposures = control ? (exposureCounts.get(control.variant_key) ?? 0) : 0;
  const controlCount = control ? (eventCounts.get(control.variant_key) ?? 0) : 0;
  const controlRate = controlExposures > 0 ? controlCount / controlExposures : null;
  const stats: MetricVariantStat[] = variants.map((variant) => {
    const exposures = exposureCounts.get(variant.variant_key) ?? 0;
    const count = eventCounts.get(variant.variant_key) ?? 0;
    const rate = exposures > 0 ? count / exposures : 0;
    const isControl = Boolean(variant.is_control) || variant.variant_key === control?.variant_key;
    if (isControl) {
      return {
        variant_key: variant.variant_key,
        is_control: true,
        exposures,
        count,
        ...(metric === "ctr" ? { clicks: count } : { conversions: count }),
        rate,
        control_rate: controlRate,
        absolute_lift: 0,
        relative_lift: 0,
        absolute_lift_ci_low: null,
        absolute_lift_ci_high: null,
        relative_lift_ci_low: null,
        relative_lift_ci_high: null,
        z: null,
        p_value: null,
        significant: false,
        direction: "control",
        significance: "control",
      };
    }
    if (controlExposures <= 0 || exposures <= 0) {
      return {
        variant_key: variant.variant_key,
        is_control: false,
        exposures,
        count,
        ...(metric === "ctr" ? { clicks: count } : { conversions: count }),
        rate,
        control_rate: controlRate,
        absolute_lift: null,
        relative_lift: null,
        absolute_lift_ci_low: null,
        absolute_lift_ci_high: null,
        relative_lift_ci_low: null,
        relative_lift_ci_high: null,
        z: null,
        p_value: null,
        significant: false,
        direction: "flat",
        significance: "insufficient_sample",
      };
    }
    const resolvedControlRate = controlRate as number;
    const absoluteLift = rate - resolvedControlRate;
    const relativeLift = resolvedControlRate > 0 ? absoluteLift / resolvedControlRate : null;
    if (controlExposures < MIN_SAMPLE_PER_ARM || exposures < MIN_SAMPLE_PER_ARM) {
      const test = zTestTwoProps(resolvedControlRate, controlExposures, rate, exposures);
      return {
        variant_key: variant.variant_key,
        is_control: false,
        exposures,
        count,
        ...(metric === "ctr" ? { clicks: count } : { conversions: count }),
        rate,
        control_rate: resolvedControlRate,
        absolute_lift: absoluteLift,
        relative_lift: relativeLift,
        absolute_lift_ci_low: null,
        absolute_lift_ci_high: null,
        relative_lift_ci_low: null,
        relative_lift_ci_high: null,
        z: null,
        p_value: null,
        significant: false,
        direction:
          rate > resolvedControlRate ? "up" : rate < resolvedControlRate ? "down" : "flat",
        significance: "insufficient_sample",
      };
    }
    const test = zTestTwoProps(resolvedControlRate, controlExposures, rate, exposures);
    const ci = proportionsDiffCi(
      resolvedControlRate,
      controlExposures,
      rate,
      exposures,
      Z_95_TWO_SIDED,
    );
    const significant = Number.isFinite(test.p) && test.p < 0.05;
    const direction =
      rate > resolvedControlRate ? "up" : rate < resolvedControlRate ? "down" : "flat";
    const significance: MetricSignificance = significant
      ? direction === "up"
        ? "significant_positive"
        : direction === "down"
          ? "significant_negative"
          : "not_significant"
      : "not_significant";
    return {
      variant_key: variant.variant_key,
      is_control: false,
      exposures,
      count,
      ...(metric === "ctr" ? { clicks: count } : { conversions: count }),
      rate,
      control_rate: resolvedControlRate,
      absolute_lift: absoluteLift,
      relative_lift: relativeLift,
      absolute_lift_ci_low: ci ? ci.low : null,
      absolute_lift_ci_high: ci ? ci.high : null,
      relative_lift_ci_low:
        ci && resolvedControlRate > 0 ? ci.low / resolvedControlRate : null,
      relative_lift_ci_high:
        ci && resolvedControlRate > 0 ? ci.high / resolvedControlRate : null,
      z: test.z,
      p_value: test.p,
      significant,
      direction,
      significance,
    };
  });
  return {
    metric,
    control_variant_key: control?.variant_key ?? null,
    variants: stats,
  };
}

function legacyAccumulator(): {
  exposures: number;
  clicks: number;
  conversions: number;
  firstClickRanks: number[];
  rewriteHits: number;
  latencies: number[];
} {
  return {
    exposures: 0,
    clicks: 0,
    conversions: 0,
    firstClickRanks: [],
    rewriteHits: 0,
    latencies: [],
  };
}

function finalizeAccumulator(acc: ReturnType<typeof legacyAccumulator>): SegmentMetrics {
  const mrr =
    acc.firstClickRanks.length > 0
      ? acc.firstClickRanks.reduce((sum, rank) => sum + 1 / rank, 0) /
        acc.firstClickRanks.length
      : 0;
  return {
    exposures: acc.exposures,
    clicks: acc.clicks,
    conversions: acc.conversions,
    ctr: acc.exposures > 0 ? acc.clicks / acc.exposures : 0,
    first_click_mrr: mrr,
    rewrite_rate: acc.exposures > 0 ? acc.rewriteHits / acc.exposures : 0,
    p95_latency_ms: percentileValue(acc.latencies, 95),
  };
}

function utcDateKey(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  if (/^\d{4}-\d{2}-\d{2}/u.test(value)) return value.slice(0, 10);
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString().slice(0, 10) : null;
}

function utcHourKey(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return null;
  return `${new Date(parsed).toISOString().slice(0, 13)}:00:00.000Z`;
}

function parseJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is string => typeof entry === "string" && entry.trim() !== "",
    );
  } catch {
    return [];
  }
}

function synthesizeBuiltinMetric(metricKey: string): ExperimentMetric | null {
  const seed = BUILTIN_METRICS.find((entry) => entry.metric_key === metricKey);
  if (!seed) return null;
  return {
    id: `builtin:${seed.metric_key}`,
    tenant_id: "",
    project_id: "",
    metric_key: seed.metric_key,
    name: seed.name,
    description: seed.description,
    source_kind: "builtin" as MetricSourceKind,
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

async function loadReportMetricCatalog(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  neededKeys: string[],
): Promise<Map<string, ExperimentMetric>> {
  const map = new Map<string, ExperimentMetric>();
  try {
    const metrics = await listProjectMetrics(db, tenantId, projectId, {
      includeArchived: true,
      aiEnabled: true,
    });
    for (const metric of metrics) map.set(metric.metric_key, metric);
  } catch {
    // Isolated databases or older deployments may not have exp_metrics yet.
  }
  for (const key of neededKeys) {
    if (map.has(key)) continue;
    const synthesized = synthesizeBuiltinMetric(key);
    if (synthesized) map.set(key, synthesized);
  }
  return map;
}

interface LegacyCounts {
  exposureCounts: Map<string, number>;
  clickCounts: Map<string, number>;
  conversionCounts: Map<string, number>;
  zeroCounts: Map<string, number>;
  errorCounts: Map<string, number>;
  latenciesByVariant: Map<string, number[]>;
  variantAccumulators: Map<string, ReturnType<typeof legacyAccumulator>>;
  segmentAccumulators: Map<string, ReturnType<typeof legacyAccumulator>>;
  pooled: ReturnType<typeof legacyAccumulator>;
  pooledErrors: number;
  dailyAccumulators: Map<string, Map<string, DailyCounts>>;
  hourAccumulators: Map<string, Map<string, DailyCounts>>;
}

interface DailyCounts {
  exposures: number;
  clicks: number;
  conversions: number;
  zeroResults: number;
  errors: number;
}

function emptyDailyCounts(): DailyCounts {
  return { exposures: 0, clicks: 0, conversions: 0, zeroResults: 0, errors: 0 };
}

function accumulateLegacyEvents(
  events: NormalizedExperimentEvent[],
  variants: MetricVariantContext[],
): LegacyCounts {
  const exposureCounts = new Map<string, number>();
  const clickCounts = new Map<string, number>();
  const conversionCounts = new Map<string, number>();
  const zeroCounts = new Map<string, number>();
  const errorCounts = new Map<string, number>();
  const latenciesByVariant = new Map<string, number[]>();
  const variantAccumulators = new Map<string, ReturnType<typeof legacyAccumulator>>();
  const segmentAccumulators = new Map<string, ReturnType<typeof legacyAccumulator>>();
  const pooled = legacyAccumulator();
  let pooledErrors = 0;
  const dailyAccumulators = new Map<string, Map<string, DailyCounts>>();
  const hourAccumulators = new Map<string, Map<string, DailyCounts>>();
  const countsFor = (
    target: Map<string, Map<string, DailyCounts>>,
    bucket: string,
    variantKey: string,
  ): DailyCounts => {
    let byVariant = target.get(bucket);
    if (!byVariant) {
      byVariant = new Map<string, DailyCounts>();
      target.set(bucket, byVariant);
    }
    let counts = byVariant.get(variantKey);
    if (!counts) {
      counts = emptyDailyCounts();
      byVariant.set(variantKey, counts);
    }
    return counts;
  };
  const variantKeys = new Set(variants.map((variant) => variant.variant_key));
  for (const row of events) {
    if (row.variant_key === null || !variantKeys.has(row.variant_key)) continue;
    const key = row.variant_key;
    if (!variantAccumulators.has(key)) variantAccumulators.set(key, legacyAccumulator());
    const acc = variantAccumulators.get(key)!;
    const dayKey = utcDateKey(row.occurred_at);
    const hourKey = utcHourKey(row.occurred_at);
    const dayCounts = dayKey ? countsFor(dailyAccumulators, dayKey, key) : null;
    const hourCounts = hourKey ? countsFor(hourAccumulators, hourKey, key) : null;
    if (row.event_name === "exposure") {
      exposureCounts.set(key, (exposureCounts.get(key) ?? 0) + 1);
      acc.exposures += 1;
      pooled.exposures += 1;
      if (row.rewritten === 1) {
        acc.rewriteHits += 1;
        pooled.rewriteHits += 1;
      }
      if (dayCounts) dayCounts.exposures += 1;
      if (hourCounts) hourCounts.exposures += 1;
    } else if (row.event_name === "click") {
      clickCounts.set(key, (clickCounts.get(key) ?? 0) + 1);
      acc.clicks += 1;
      pooled.clicks += 1;
      if (dayCounts) dayCounts.clicks += 1;
      if (hourCounts) hourCounts.clicks += 1;
      if (typeof row.first_click_rank === "number" && row.first_click_rank >= 1) {
        acc.firstClickRanks.push(row.first_click_rank);
        pooled.firstClickRanks.push(row.first_click_rank);
      }
    } else if (row.event_name === "conversion") {
      conversionCounts.set(key, (conversionCounts.get(key) ?? 0) + 1);
      acc.conversions += 1;
      pooled.conversions += 1;
      if (dayCounts) dayCounts.conversions += 1;
      if (hourCounts) hourCounts.conversions += 1;
    } else if (row.event_name === "error") {
      errorCounts.set(key, (errorCounts.get(key) ?? 0) + 1);
      pooledErrors += 1;
      if (dayCounts) dayCounts.errors += 1;
      if (hourCounts) hourCounts.errors += 1;
    } else if (row.event_name === "zero_result") {
      if (!row.policy_blocked) {
        zeroCounts.set(key, (zeroCounts.get(key) ?? 0) + 1);
        if (dayCounts) dayCounts.zeroResults += 1;
        if (hourCounts) hourCounts.zeroResults += 1;
      }
    }
    if (typeof row.latency_ms === "number" && Number.isFinite(row.latency_ms)) {
      acc.latencies.push(row.latency_ms);
      pooled.latencies.push(row.latency_ms);
      const list = latenciesByVariant.get(key) ?? [];
      list.push(row.latency_ms);
      latenciesByVariant.set(key, list);
    }
    if (
      row.query_bucket === "head" ||
      row.query_bucket === "torso" ||
      row.query_bucket === "tail"
    ) {
      const segmentKey = `${key}\u0000${row.query_bucket}`;
      if (!segmentAccumulators.has(segmentKey)) {
        segmentAccumulators.set(segmentKey, legacyAccumulator());
      }
      const seg = segmentAccumulators.get(segmentKey)!;
      if (row.event_name === "exposure") {
        seg.exposures += 1;
        if (row.rewritten === 1) seg.rewriteHits += 1;
      } else if (row.event_name === "click") {
        seg.clicks += 1;
        if (typeof row.first_click_rank === "number" && row.first_click_rank >= 1) {
          seg.firstClickRanks.push(row.first_click_rank);
        }
      } else if (row.event_name === "conversion") {
        seg.conversions += 1;
      }
      if (typeof row.latency_ms === "number" && Number.isFinite(row.latency_ms)) {
        seg.latencies.push(row.latency_ms);
      }
    }
  }
  return {
    exposureCounts,
    clickCounts,
    conversionCounts,
    zeroCounts,
    errorCounts,
    latenciesByVariant,
    variantAccumulators,
    segmentAccumulators,
    pooled,
    pooledErrors,
    dailyAccumulators,
    hourAccumulators,
  };
}

function rulePassesMinSample(
  rule: ExperimentGuardrailRule | undefined,
  controlExposures: number,
  treatmentExposures: number,
): boolean {
  if (!rule || rule.min_sample_per_arm <= 0) return true;
  return (
    controlExposures >= rule.min_sample_per_arm &&
    treatmentExposures >= rule.min_sample_per_arm
  );
}

function isHardRule(rule: ExperimentGuardrailRule | undefined): boolean {
  return !rule || rule.severity === "critical";
}

export async function computeExperimentReport(
  db: PlatformDatabase,
  tenantId: string,
  experimentId: string,
  now: Date = new Date(),
  options: { granularity?: "day" | "hour"; alpha?: number } = {},
): Promise<ExperimentReport | null> {
  const granularity = options.granularity ?? "day";
  const experiment = await db.get<{
    id: string;
    tenant_id: string;
    project_id: string;
    name: string;
    status: string;
    config_version: number;
    guardrail_zero_result_max: number | null;
    guardrail_p95_latency_max_ms: number | null;
    guardrail_ctr_drop_max_rel: number | null;
    guardrail_error_rate_max: number | null;
    guardrail_auto_pause: number | boolean;
    analysis_params_json: string | null;
    experiment_profile: string | null;
    primary_metric_id: string | null;
    secondary_metric_ids_json: string | null;
    guardrail_configs_json: string | null;
    query_set_id: string | null;
    linked_cluster_ids_json: string;
  }>(
    `SELECT id, tenant_id, project_id, name, status, config_version, guardrail_zero_result_max,
            guardrail_p95_latency_max_ms, guardrail_ctr_drop_max_rel,
            guardrail_error_rate_max, guardrail_auto_pause, analysis_params_json,
            experiment_profile, primary_metric_id, secondary_metric_ids_json,
            guardrail_configs_json, query_set_id, linked_cluster_ids_json
     FROM exp_experiments WHERE id = ? AND tenant_id = ?`,
    [experimentId, tenantId],
  );
  if (!experiment) return null;
  let analysisParams: Record<string, unknown> | null = null;
  if (experiment.analysis_params_json) {
    try {
      const parsed = JSON.parse(experiment.analysis_params_json) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        analysisParams = parsed as Record<string, unknown>;
      }
    } catch {
      analysisParams = null;
    }
  }
  const variantRows = await db.all<{
    variant_key: string;
    is_control: number | boolean;
    ruleset_version: string | null;
    sub_start: number;
    sub_end: number;
    algorithm_params_json: string | null;
  }>(
    `SELECT variant_key, is_control, ruleset_version, sub_start, sub_end, algorithm_params_json FROM exp_variants
     WHERE experiment_id = ? ORDER BY sub_start ASC, id ASC`,
    [experimentId],
  );
  const variants = variantRows.map((row) => ({
    variant_key: row.variant_key,
    is_control: Boolean(row.is_control),
    ruleset_version: row.ruleset_version,
    sub_start: Number(row.sub_start ?? 0),
    sub_end: Number(row.sub_end ?? 1000) || 10000,
    algorithm_params: (() => {
      try {
        return JSON.parse(row.algorithm_params_json ?? "{}") as unknown;
      } catch {
        return {};
      }
    })(),
  }));
  const variantContexts: MetricVariantContext[] = variants.map((variant) => ({
    variant_key: variant.variant_key,
    is_control: variant.is_control,
  }));

  const loaded = await loadExperimentEvents(db, tenantId, experiment.id);
  const events = loaded.events;
  const legacy = accumulateLegacyEvents(events, variantContexts);
  const buckets = buildVariantBuckets(events, variantContexts);

  const profile = (experiment.experiment_profile ?? "pure_search") as ExperimentProfile;
  const analysisPrimary =
    typeof analysisParams?.primary_metric_id === "string" &&
    analysisParams.primary_metric_id.trim() !== ""
      ? analysisParams.primary_metric_id.trim()
      : null;
  const primaryMetricId =
    experiment.primary_metric_id ??
    analysisPrimary ??
    (profile === "ai_answer" ? "session_resolution_rate" : "ctr");
  const secondaryMetricIds = parseJsonArray(experiment.secondary_metric_ids_json);
  const structuredGuardrails = parseGuardrailConfigsJson(experiment.guardrail_configs_json);
  const effectiveRules = resolveExperimentGuardrailRules({
    guardrail_configs: structuredGuardrails,
    guardrail_zero_result_max: experiment.guardrail_zero_result_max,
    guardrail_p95_latency_max_ms: experiment.guardrail_p95_latency_max_ms,
    guardrail_ctr_drop_max_rel: experiment.guardrail_ctr_drop_max_rel,
    guardrail_error_rate_max: experiment.guardrail_error_rate_max,
  });
  const ruleByMetric = new Map<string, ExperimentGuardrailRule>();
  for (const rule of effectiveRules) {
    if (!ruleByMetric.has(rule.metric_key)) ruleByMetric.set(rule.metric_key, rule);
  }
  const aiCapabilityEnabled = await isProjectAiAnswerEnabled(
    db,
    tenantId,
    experiment.project_id,
  ).catch(() => false);
  const antiSiphoningRule = ruleByMetric.get("anti_siphoning_health") ?? null;
  const userCohorts = await loadExperimentUserCohorts(
    db,
    tenantId,
    experiment.project_id,
    events,
  ).catch(() => new Map<string, string>());
  const aiAnalysis = computeAiAnswerAnalysis(
    events,
    variantContexts,
    variantContexts.find((variant) => variant.is_control)?.variant_key ?? null,
    { antiSiphoningRule },
  );

  const alphaValue =
    typeof options.alpha === "number" && options.alpha > 0 && options.alpha < 1
      ? options.alpha
      : typeof analysisParams?.alpha === "number" &&
          analysisParams.alpha > 0 &&
          analysisParams.alpha < 1
        ? analysisParams.alpha
        : 0.05;
  const powerValue =
    typeof analysisParams?.power === "number" &&
    analysisParams.power > 0 &&
    analysisParams.power < 1
      ? analysisParams.power
      : 0.8;
  const mdeValue =
    typeof analysisParams?.mde_rel === "number" &&
    analysisParams.mde_rel > 0 &&
    analysisParams.mde_rel < 1
      ? analysisParams.mde_rel
      : 0.05;
  const sampleSource: "planner" | "default" =
    analysisParams &&
    (typeof analysisParams.alpha === "number" ||
      typeof analysisParams.power === "number" ||
      typeof analysisParams.mde_rel === "number")
      ? "planner"
      : "default";

  const metricKeys: string[] = [];
  const pushKey = (key: string | null | undefined) => {
    if (key && key.trim() !== "" && !metricKeys.includes(key.trim())) {
      metricKeys.push(key.trim());
    }
  };
  pushKey(primaryMetricId);
  for (const key of secondaryMetricIds) pushKey(key);
  for (const rule of effectiveRules) pushKey(rule.metric_key);
  const catalog = await loadReportMetricCatalog(
    db,
    tenantId,
    experiment.project_id,
    metricKeys,
  );
  for (const key of metricKeys) {
    if (!catalog.has(key)) {
      const synthetic = synthesizeBuiltinMetric(key);
      if (synthetic) catalog.set(key, synthetic);
    }
  }

  const metricsByKey: ExperimentMetricResult[] = [];
  const metricResultsByKey = new Map<string, ExperimentMetricResult>();
  for (const key of metricKeys) {
    const metric = catalog.get(key);
    if (!metric) continue;
    const role =
      key === primaryMetricId
        ? "primary"
        : secondaryMetricIds.includes(key)
          ? "secondary"
          : "guardrail";
    const result = computeMetricResultForCatalog(
      metric,
      role,
      variantContexts,
      buckets,
      aiAnalysis,
      alphaValue,
      userCohorts,
    );
    metricsByKey.push(result);
    metricResultsByKey.set(key, result);
  }
  const guardrailResults = evaluateGuardrailRules({
    rules: effectiveRules,
    metricsByKey: catalog,
    metricResults: metricResultsByKey,
    buckets,
    aiAnalysis,
    variants: variantContexts,
    alpha: alphaValue,
    userCohorts,
  });

  const ctr = buildMetricReport(
    "ctr",
    variantContexts,
    legacy.exposureCounts,
    legacy.clickCounts,
  );
  const conversionRate = buildMetricReport(
    "conversion_rate",
    variantContexts,
    legacy.exposureCounts,
    legacy.conversionCounts,
  );

  const bucketsList: Array<"head" | "torso" | "tail"> = ["head", "torso", "tail"];
  const segmentBreakdown: SegmentBreakdownRow[] = [];
  const reportVariants: ExperimentReportVariant[] = variants.map((variant) => {
    const acc = legacy.variantAccumulators.get(variant.variant_key) ?? legacyAccumulator();
    const metrics = finalizeAccumulator(acc);
    const segments = {} as Record<"head" | "torso" | "tail", SegmentMetrics>;
    for (const bucket of bucketsList) {
      const segMetrics = finalizeAccumulator(
        legacy.segmentAccumulators.get(`${variant.variant_key}\u0000${bucket}`) ??
          legacyAccumulator(),
      );
      segments[bucket] = segMetrics;
      segmentBreakdown.push({
        variant_key: variant.variant_key,
        query_bucket: bucket,
        ...segMetrics,
      });
    }
    return {
      variant_key: variant.variant_key,
      is_control: variant.is_control,
      ruleset_version: variant.ruleset_version,
      algorithm_params: variant.algorithm_params,
      exposures: metrics.exposures,
      first_click_mrr: metrics.first_click_mrr,
      rewrite_rate: metrics.rewrite_rate,
      p95_latency_ms: metrics.p95_latency_ms,
      segments,
    };
  });

  const srm = computeSrm(
    variants.map((variant) => ({
      variant_key: variant.variant_key,
      weight: Math.max(0, (variant.sub_end ?? 10000) - (variant.sub_start ?? 0)),
    })),
    legacy.exposureCounts,
  );

  const dailySeries: DailySeriesPoint[] = Array.from(legacy.dailyAccumulators.keys())
    .sort()
    .map((date) => {
      const byVariant = legacy.dailyAccumulators.get(date)!;
      return {
        date,
        variants: variants.map((variant) => {
          const counts = byVariant.get(variant.variant_key) ?? emptyDailyCounts();
          return {
            variant_key: variant.variant_key,
            is_control: variant.is_control,
            exposures: counts.exposures,
            clicks: counts.clicks,
            conversions: counts.conversions,
            zero_results: counts.zeroResults,
            ctr: counts.exposures > 0 ? counts.clicks / counts.exposures : 0,
            cvr: counts.exposures > 0 ? counts.conversions / counts.exposures : 0,
            zero_result_rate:
              counts.exposures > 0 ? counts.zeroResults / counts.exposures : 0,
          };
        }),
      };
    });

  const trendSeries = ((): ExperimentTrendSeries => {
    const source = granularity === "hour" ? legacy.hourAccumulators : legacy.dailyAccumulators;
    const points: TrendSeriesPoint[] = [];
    for (const bucket of Array.from(source.keys()).sort()) {
      const byVariant = source.get(bucket)!;
      const bucketStart =
        granularity === "day" ? `${bucket}T00:00:00.000Z` : bucket;
      for (const variant of variants) {
        const counts = byVariant.get(variant.variant_key) ?? emptyDailyCounts();
        points.push({
          bucket_start: bucketStart,
          variant_key: variant.variant_key,
          is_control: variant.is_control,
          exposures: counts.exposures,
          clicks: counts.clicks,
          conversions: counts.conversions,
          zero_results: counts.zeroResults,
          errors: counts.errors,
          ctr: counts.exposures > 0 ? counts.clicks / counts.exposures : 0,
          cvr: counts.exposures > 0 ? counts.conversions / counts.exposures : 0,
          zero_result_rate:
            counts.exposures > 0 ? counts.zeroResults / counts.exposures : 0,
          error_rate: counts.exposures > 0 ? counts.errors / counts.exposures : 0,
        });
      }
    }
    return { granularity, points };
  })();

  const pooledMetrics = finalizeAccumulator(legacy.pooled);
  const summary: ExperimentSummaryMetrics = {
    exposures: legacy.pooled.exposures,
    clicks: legacy.pooled.clicks,
    conversions: legacy.pooled.conversions,
    ctr: legacy.pooled.exposures > 0 ? legacy.pooled.clicks / legacy.pooled.exposures : 0,
    conversion_rate:
      legacy.pooled.exposures > 0
        ? legacy.pooled.conversions / legacy.pooled.exposures
        : 0,
    first_click_mrr: pooledMetrics.first_click_mrr,
    rewrite_rate:
      legacy.pooled.exposures > 0
        ? legacy.pooled.rewriteHits / legacy.pooled.exposures
        : 0,
    p95_latency_ms: pooledMetrics.p95_latency_ms,
    error_rate:
      legacy.pooled.exposures > 0
        ? legacy.pooledErrors / legacy.pooled.exposures
        : 0,
  };

  const primaryMetricResult = metricResultsByKey.get(primaryMetricId) ?? null;
  const controlVariant =
    variantContexts.find((variant) => variant.is_control) ?? variantContexts[0] ?? null;
  const controlKey = controlVariant?.variant_key ?? null;
  const primaryControlStat = primaryMetricResult?.variants.find(
    (entry) => entry.variant_key === controlKey,
  );

  const fallbackPrimaryMetric: "ctr" | "conversion_rate" =
    ["conversion_rate", "cvr", "conversion"].includes(
      (analysisPrimary ?? "").toLowerCase(),
    )
      ? "conversion_rate"
      : "ctr";
  const fallbackReport =
    fallbackPrimaryMetric === "conversion_rate" ? conversionRate : ctr;
  const fallbackControlStat = fallbackReport.variants.find(
    (entry) => entry.variant_key === fallbackReport.control_variant_key,
  );
  const baselineRate = primaryControlStat
    ? primaryControlStat.value
    : fallbackControlStat && fallbackControlStat.exposures > 0
      ? fallbackControlStat.rate
      : null;
  const primaryStatType = primaryMetricResult?.stat_type ?? "proportion";
  const primaryDirection = primaryMetricResult?.direction ?? "higher_is_better";
  let requiredPerArm: number | null = null;
  if (primaryMetricResult) {
    if (primaryStatType === "mean") {
      const std = primaryControlStat?.std ?? null;
      const baselineMean = primaryControlStat?.value ?? null;
      if (
        std !== null &&
        baselineMean !== null &&
        std > 0
      ) {
        requiredPerArm = requiredSamplePerArmMean(
          baselineMean,
          std,
          mdeValue,
          alphaValue,
          powerValue,
        );
      }
    } else if (baselineRate !== null && baselineRate > 0) {
      requiredPerArm = requiredSamplePerArm(
        baselineRate,
        mdeValue,
        alphaValue,
        powerValue,
      );
    }
  } else if (baselineRate !== null && baselineRate > 0) {
    requiredPerArm = requiredSamplePerArm(
      baselineRate,
      mdeValue,
      alphaValue,
      powerValue,
    );
  }
  const requiredTotal = requiredPerArm !== null ? requiredPerArm * variants.length : null;
  const currentPerArm: Record<string, number> = {};
  for (const variant of variants) {
    currentPerArm[variant.variant_key] = legacy.exposureCounts.get(variant.variant_key) ?? 0;
  }
  const currentTotal = Object.values(currentPerArm).reduce((sum, value) => sum + value, 0);
  const sampleSize: ExperimentSampleSize = {
    primary_metric: primaryMetricId,
    alpha: alphaValue,
    power: powerValue,
    mde_rel: mdeValue,
    source: sampleSource,
    baseline_rate: baselineRate,
    required_per_arm: requiredPerArm,
    required_total: requiredTotal,
    current_per_arm: currentPerArm,
    current_total: currentTotal,
    remaining_total:
      requiredTotal !== null ? Math.max(0, requiredTotal - currentTotal) : null,
    progress:
      requiredTotal !== null && requiredTotal > 0
        ? Math.min(1, currentTotal / requiredTotal)
        : null,
    min_sample_per_arm: MIN_SAMPLE_PER_ARM,
    stat_type: primaryStatType,
    direction: primaryDirection,
  };

  /* Legacy multi-guardrail report objects (preserved for compatibility) */
  const controlExposures = controlKey
    ? (legacy.exposureCounts.get(controlKey) ?? 0)
    : 0;
  let guardrail: ZeroResultGuardrailReport | null = null;
  const zeroRule = ruleByMetric.get("zero_result_rate");
  const zeroThreshold =
    experiment.guardrail_zero_result_max ?? zeroRule?.threshold ?? null;
  if (zeroThreshold !== null) {
    const stats = variants.map((variant) => {
      const exposures = legacy.exposureCounts.get(variant.variant_key) ?? 0;
      const zeroResults = legacy.zeroCounts.get(variant.variant_key) ?? 0;
      const rate =
        exposures > 0 ? zeroResults / exposures : zeroResults > 0 ? 1 : 0;
      const passes =
        isHardRule(zeroRule) &&
        rulePassesMinSample(zeroRule, controlExposures, exposures);
      return {
        variant_key: variant.variant_key,
        is_control: variant.is_control,
        exposures,
        zero_results: zeroResults,
        rate,
        breached: !variant.is_control && passes && rate > zeroThreshold,
      };
    });
    const breaching = stats
      .filter((entry) => entry.breached)
      .map((entry) => entry.variant_key);
    guardrail = {
      threshold: zeroThreshold,
      variants: stats,
      breaching_variants: breaching,
      breached: breaching.length > 0,
    };
  }

  let p95Guardrail: P95LatencyGuardrailReport | null = null;
  const p95Rule = ruleByMetric.get("p95_latency_ms");
  const p95Threshold =
    experiment.guardrail_p95_latency_max_ms ?? p95Rule?.threshold ?? null;
  if (p95Threshold !== null) {
    const stats = variants.map((variant) => {
      const latencies = legacy.latenciesByVariant.get(variant.variant_key) ?? [];
      const value = percentileValue(latencies, 95);
      const exposures = legacy.exposureCounts.get(variant.variant_key) ?? 0;
      const passes =
        isHardRule(p95Rule) && rulePassesMinSample(p95Rule, controlExposures, exposures);
      return {
        variant_key: variant.variant_key,
        is_control: variant.is_control,
        samples: latencies.length,
        p95_latency_ms: value,
        breached:
          !variant.is_control &&
          passes &&
          latencies.length > 0 &&
          value !== null &&
          value > p95Threshold,
      };
    });
    const breaching = stats.filter((entry) => entry.breached).map((entry) => entry.variant_key);
    p95Guardrail = {
      threshold_ms: p95Threshold,
      variants: stats,
      breaching_variants: breaching,
      breached: breaching.length > 0,
    };
  }

  let ctrDropGuardrail: CtrDropGuardrailReport | null = null;
  const ctrRule = ruleByMetric.get("ctr");
  const ctrDropThreshold =
    experiment.guardrail_ctr_drop_max_rel ?? ctrRule?.threshold ?? null;
  if (ctrDropThreshold !== null) {
    const controlStat = ctr.variants.find((entry) => entry.variant_key === ctr.control_variant_key);
    const controlRate =
      controlStat && controlStat.exposures > 0 ? controlStat.rate : null;
    const stats = variants.map((variant) => {
      const exposures = legacy.exposureCounts.get(variant.variant_key) ?? 0;
      const clicks = legacy.clickCounts.get(variant.variant_key) ?? 0;
      const rate = exposures > 0 ? clicks / exposures : 0;
      const relativeDrop =
        !variant.is_control && controlRate !== null && controlRate > 0 && exposures > 0
          ? 1 - rate / controlRate
          : null;
      const passes =
        isHardRule(ctrRule) && rulePassesMinSample(ctrRule, controlExposures, exposures);
      return {
        variant_key: variant.variant_key,
        is_control: variant.is_control,
        exposures,
        rate,
        relative_drop: relativeDrop,
        breached:
          !variant.is_control &&
          passes &&
          controlRate !== null &&
          controlRate > 0 &&
          exposures > 0 &&
          relativeDrop !== null &&
          relativeDrop > ctrDropThreshold,
      };
    });
    const breaching = stats.filter((entry) => entry.breached).map((entry) => entry.variant_key);
    ctrDropGuardrail = {
      threshold_rel: ctrDropThreshold,
      control_variant_key: ctr.control_variant_key,
      control_rate: controlRate,
      variants: stats,
      breaching_variants: breaching,
      breached: breaching.length > 0,
    };
  }

  let errorRateGuardrail: ErrorRateGuardrailReport | null = null;
  const errorRule = ruleByMetric.get("error_rate");
  const errorThreshold =
    experiment.guardrail_error_rate_max ?? errorRule?.threshold ?? null;
  if (errorThreshold !== null) {
    const stats = variants.map((variant) => {
      const exposures = legacy.exposureCounts.get(variant.variant_key) ?? 0;
      const errors = legacy.errorCounts.get(variant.variant_key) ?? 0;
      const rate = exposures > 0 ? errors / exposures : 0;
      const passes =
        isHardRule(errorRule) && rulePassesMinSample(errorRule, controlExposures, exposures);
      return {
        variant_key: variant.variant_key,
        is_control: variant.is_control,
        exposures,
        errors,
        rate,
        breached: !variant.is_control && passes && exposures > 0 && rate > errorThreshold,
      };
    });
    const breaching = stats.filter((entry) => entry.breached).map((entry) => entry.variant_key);
    errorRateGuardrail = {
      threshold: errorThreshold,
      variants: stats,
      breaching_variants: breaching,
      breached: breaching.length > 0,
    };
  }

  const breachedTypes: string[] = [];
  const breachingVariants: string[] = [];
  const addBreach = (type: string, variantsList: string[]) => {
    if (variantsList.length === 0) return;
    if (!breachedTypes.includes(type)) breachedTypes.push(type);
    for (const variant of variantsList) {
      if (!breachingVariants.includes(variant)) breachingVariants.push(variant);
    }
  };
  addBreach("zero_result", guardrail?.breaching_variants ?? []);
  addBreach("p95_latency", p95Guardrail?.breaching_variants ?? []);
  addBreach("ctr_drop", ctrDropGuardrail?.breaching_variants ?? []);
  addBreach("error_rate", errorRateGuardrail?.breaching_variants ?? []);
  const legacyMappedKeys = new Set(["zero_result_rate", "p95_latency_ms", "ctr", "error_rate"]);
  for (const result of guardrailResults) {
    if (!result.breached || result.severity !== "critical") continue;
    if (legacyMappedKeys.has(result.metric_key)) continue;
    addBreach(result.metric_key, result.breaching_variants);
  }
  const guardrails: ExperimentGuardrailsReport = {
    zero_result: guardrail,
    p95_latency: p95Guardrail,
    ctr_drop: ctrDropGuardrail,
    error_rate: errorRateGuardrail,
    auto_pause_on_critical: Boolean(experiment.guardrail_auto_pause),
    breached: breachedTypes.length > 0,
    breaching_variants: breachingVariants,
    breached_types: breachedTypes,
  };

  const alertRows = await db.all<RawAlertRow>(
    `SELECT ${ALERT_COLUMNS}
     FROM exp_alerts WHERE experiment_id = ? ORDER BY created_at DESC, id DESC`,
    [experimentId],
  );
  const alerts = alertRows.map(serializeAlert);

  /* Single suggested conclusion engine */
  let suggested: SuggestedConclusion;
  const criticalBreach = guardrailResults.find(
    (result) => result.breached && result.severity === "critical",
  );
  if (srm.breached) {
    suggested = {
      type: "investigate",
      reason: `分流比例异常 (SRM p=${srm.p_value.toFixed(4)})，建议先排查分桶与埋点。`,
    };
  } else if (criticalBreach) {
    const variantKey = criticalBreach.breaching_variants[0];
    const variantEntry = criticalBreach.variants.find(
      (entry) => entry.variant_key === variantKey,
    );
    suggested = {
      type: "rollback",
      ...(variantKey ? { variant_key: variantKey } : {}),
      reason: `硬护栏触发：${criticalBreach.metric_key}${variantKey ? ` (${variantKey})` : ""}${
        variantEntry?.reason ? ` — ${variantEntry.reason}` : ""
      }`,
    };
  } else {
    const primary = primaryMetricResult;
    const primaryName = primary?.name ?? primaryMetricId;
    if (primary) {
      const treatments = primary.variants.filter((entry) => !entry.is_control);
      const positive = treatments
        .filter((entry) => entry.significance === "significant_positive")
        .sort((a, b) => {
          const dir = primary.direction;
          if (a.value === null || b.value === null) return 0;
          return dir === "lower_is_better" ? a.value - b.value : b.value - a.value;
        });
      const negative = treatments
        .filter((entry) => entry.significance === "significant_negative")
        .sort((a, b) => (a.p_value ?? 1) - (b.p_value ?? 1));
      if (positive.length > 0) {
        const winner = positive[0]!;
        const warningBreaches = guardrailResults.filter(
          (result) => result.breached && result.severity === "warning",
        );
        const warningNote =
          warningBreaches.length > 0
            ? `；软护栏告警：${warningBreaches.map((rule) => rule.metric_key).join(", ")}`
            : "";
        suggested = {
          type: "rollout",
          ...(winner.variant_key ? { variant_key: winner.variant_key } : {}),
          reason: `核心指标 ${primaryName} 显著提升 (p=${winner.p_value?.toFixed(4) ?? "n/a"})${warningNote}`,
        };
      } else if (negative.length > 0) {
        const loser = negative[0]!;
        suggested = {
          type: "rollback",
          ...(loser.variant_key ? { variant_key: loser.variant_key } : {}),
          reason: `核心指标 ${primaryName} 显著下降 (p=${loser.p_value?.toFixed(4) ?? "n/a"})`,
        };
      } else if (
        treatments.length > 0 &&
        treatments.every((entry) => entry.significance === "insufficient_sample")
      ) {
        suggested = {
          type: "extend",
          reason: `核心指标 ${primaryName} 样本不足（当前 ${sampleSize.current_total} / 所需 ${
            sampleSize.required_total ?? "—"
          }），建议继续观察。`,
        };
      } else {
        suggested = {
          type: "extend",
          reason: `核心指标 ${primaryName} 暂未观察到显著变化，建议继续观察。`,
        };
      }
    } else {
      // Fallback for legacy reports without a resolved metric definition.
      const metrics = [conversionRate, ctr];
      let primaryFallback: { metric: MetricReport; stat: MetricVariantStat } | null = null;
      for (const metric of metrics) {
        const significant = metric.variants
          .filter((stat) => !stat.is_control && stat.significant && stat.direction === "up")
          .sort((a, b) => b.rate - a.rate);
        if (significant.length > 0) {
          primaryFallback = { metric, stat: significant[0]! };
          break;
        }
      }
      if (primaryFallback) {
        suggested = {
          type: "rollout",
          variant_key: primaryFallback.stat.variant_key,
          reason: `${primaryFallback.metric.metric} 显著提升 (p=${primaryFallback.stat.p_value?.toFixed(4) ?? "n/a"})`,
        };
      } else {
        const degraded = metrics
          .flatMap((metric) =>
            metric.variants
              .filter((stat) => !stat.is_control && stat.significant && stat.direction === "down")
              .map((stat) => ({ metric, stat })),
          )
          .sort((a, b) => (a.stat.p_value ?? 1) - (b.stat.p_value ?? 1));
        suggested =
          degraded.length > 0
            ? {
                type: "rollback",
                variant_key: degraded[0]!.stat.variant_key,
                reason: `${degraded[0]!.metric.metric} 显著下降 (p=${degraded[0]!.stat.p_value?.toFixed(4) ?? "n/a"})`,
              }
            : {
                type: "extend",
                reason: "暂未观察到显著提升，建议继续观察",
              };
      }
    }
  }

  const diagnosticSlices = buildDiagnosticSlices({
    events,
    variants: variantContexts,
    primaryMetric: catalog.get(primaryMetricId) ?? null,
    aiAnalysis,
    aiCapabilityEnabled,
  });

  const aiAnswerReport: ExperimentAiAnswerReport | undefined = aiAnalysis.has_ai_events
    ? {
        variants: aiAnalysis.variants.map((variant) => ({
          variant_key: variant.variant_key,
          is_control: variant.is_control,
          searches: variant.searches,
          ai_impressions: variant.ai_impressions,
          trigger_rate: variant.trigger_rate,
          citation_clicks: variant.citation_clicks,
          thumbs_up: variant.thumbs_up,
          thumbs_down: variant.thumbs_down,
          explicit_positive_rate: variant.explicit_positive_rate,
          session_resolution_rate: variant.session_resolution_rate,
          query_reformulation_rate: variant.query_reformulation_rate,
          serp_ctr: variant.serp_ctr,
          overall_cvr: variant.overall_cvr,
          gmv: variant.gmv,
          avg_ttft_ms: variant.avg_ttft_ms,
          avg_cost_usd: variant.avg_cost_usd,
        })),
        anti_siphoning: aiAnalysis.anti_siphoning,
      }
    : undefined;

  return {
    experiment_id: experiment.id,
    name: experiment.name,
    status: experiment.status,
    config_version: experiment.config_version,
    experiment_profile: profile,
    primary_metric_id: primaryMetricId,
    secondary_metric_ids: secondaryMetricIds,
    guardrail_configs: structuredGuardrails,
    variants: reportVariants,
    ctr,
    conversion_rate: conversionRate,
    guardrail_zero_result: guardrail,
    guardrails,
    metrics: metricsByKey,
    guardrail_results: guardrailResults,
    diagnostic_slices: diagnosticSlices,
    personalization_slices: buildPersonalizationSlices(
      events,
      variantContexts,
      userCohorts,
      alphaValue,
    ),
    summary,
    sample_size: sampleSize,
    segment_breakdown: segmentBreakdown,
    segments: segmentBreakdown,
    daily_series: dailySeries,
    trend_series: trendSeries,
    srm,
    alerts,
    suggested_conclusion: suggested,
    analysis_params: analysisParams,
    query_set_id: experiment.query_set_id,
    linked_cluster_ids: parseJsonArray(experiment.linked_cluster_ids_json),
    ...(aiAnswerReport ? { ai_answer_report: aiAnswerReport } : {}),
    computed_at: now.toISOString(),
  };
}

// Re-export helper for tests and downstream consumers that used the old AI report util shape.
export { computeAiAnswerAnalysis, loadExperimentEvents };
