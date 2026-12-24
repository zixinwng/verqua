import type { PlatformDatabase } from "@verqua/platform";
import { zTestTwoProps } from "./stats.js";
import { serializeAlert, type ExperimentAlert } from "./telemetry.js";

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
  variants: ExperimentReportVariant[];
  ctr: MetricReport;
  conversion_rate: MetricReport;
  guardrail_zero_result: ZeroResultGuardrailReport | null;
  segment_breakdown: SegmentBreakdownRow[];
  segments: SegmentBreakdownRow[];
  daily_series: DailySeriesPoint[];
  srm: SrmReport;
  alerts: ExperimentAlert[];
  suggested_conclusion: SuggestedConclusion;
  computed_at: string;
}

/* ------------------------- statistics helpers ------------------------- */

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

/** Upper regularized incomplete gamma Q(a, x). */
function regularizedGammaQ(a: number, x: number): number {
  if (x <= 0) return 1;
  if (x < a + 1) return Math.max(0, Math.min(1, 1 - gammaSeries(a, x)));
  return Math.max(0, Math.min(1, gammaContinuedFraction(a, x)));
}

/** Upper-tail p-value for a chi-square statistic with `df` degrees of freedom. */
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
  const shareBase =
    totalWeight > 0 ? totalWeight : variants.length;
  let chi2 = 0;
  for (const variant of variants) {
    const weight =
      totalWeight > 0
        ? variant.weight > 0
          ? variant.weight
          : 0
        : 1;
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

function p95(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
  return sorted[index]!;
}

interface MetricAccumulator {
  exposures: number;
  clicks: number;
  conversions: number;
  firstClickRanks: number[];
  rewriteHits: number;
  latencies: number[];
}

function emptyAccumulator(): MetricAccumulator {
  return {
    exposures: 0,
    clicks: 0,
    conversions: 0,
    firstClickRanks: [],
    rewriteHits: 0,
    latencies: [],
  };
}

function finalizeAccumulator(acc: MetricAccumulator): SegmentMetrics {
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
    p95_latency_ms: p95(acc.latencies),
  };
}

function buildMetricReport(
  metric: "ctr" | "conversion_rate",
  variants: Array<{ variant_key: string; is_control: boolean }>,
  exposureCounts: Map<string, number>,
  eventCounts: Map<string, number>,
): MetricReport {
  const control = variants.find((variant) => variant.is_control) ?? variants[0] ?? null;
  const controlExposures = control ? (exposureCounts.get(control.variant_key) ?? 0) : 0;
  const controlCount = control ? (eventCounts.get(control.variant_key) ?? 0) : 0;
  const controlRate = controlExposures > 0 ? controlCount / controlExposures : 0;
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
        z: null,
        p_value: null,
        significant: false,
        direction: "control",
        significance: "control",
      };
    }
    if (controlExposures < MIN_SAMPLE_PER_ARM || exposures < MIN_SAMPLE_PER_ARM) {
      return {
        variant_key: variant.variant_key,
        is_control: false,
        exposures,
        count,
        ...(metric === "ctr" ? { clicks: count } : { conversions: count }),
        rate,
        control_rate: controlRate,
        absolute_lift: rate - controlRate,
        relative_lift: controlRate > 0 ? (rate - controlRate) / controlRate : null,
        z: null,
        p_value: null,
        significant: false,
        direction: rate > controlRate ? "up" : rate < controlRate ? "down" : "flat",
        significance: "insufficient_sample",
      };
    }
    const test = zTestTwoProps(controlRate, controlExposures, rate, exposures);
    const significant = Number.isFinite(test.p) && test.p < 0.05;
    const direction = rate > controlRate ? "up" : rate < controlRate ? "down" : "flat";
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
      control_rate: controlRate,
      absolute_lift: rate - controlRate,
      relative_lift: controlRate > 0 ? (rate - controlRate) / controlRate : null,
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

interface DailyCounts {
  exposures: number;
  clicks: number;
  conversions: number;
  zeroResults: number;
}

function emptyDailyCounts(): DailyCounts {
  return { exposures: 0, clicks: 0, conversions: 0, zeroResults: 0 };
}

function utcDateKey(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  if (/^\d{4}-\d{2}-\d{2}/u.test(value)) return value.slice(0, 10);
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString().slice(0, 10) : null;
}

export async function computeExperimentReport(
  db: PlatformDatabase,
  tenantId: string,
  experimentId: string,
  now: Date = new Date(),
): Promise<ExperimentReport | null> {
  const experiment = await db.get<{
    id: string;
    name: string;
    status: string;
    config_version: number;
    guardrail_zero_result_max: number | null;
  }>(
    `SELECT id, name, status, config_version, guardrail_zero_result_max
     FROM exp_experiments WHERE id = ? AND tenant_id = ?`,
    [experimentId, tenantId],
  );
  if (!experiment) return null;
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
    sub_end: Number(row.sub_end ?? 10000),
    algorithm_params: (() => {
      try {
        return JSON.parse(row.algorithm_params_json ?? "{}") as unknown;
      } catch {
        return {};
      }
    })(),
  }));

  const eventRows = await db.all<{
    variant_key: string | null;
    event_name: string;
    query_bucket: string | null;
    first_click_rank: number | null;
    latency_ms: number | null;
    rewritten: number | null;
    props: string;
    occurred_at: string;
  }>(
    `SELECT variant_key, event_name, query_bucket, first_click_rank, latency_ms, rewritten, props, occurred_at
     FROM exp_events WHERE experiment_id = ?`,
    [experimentId],
  );

  const exposureCounts = new Map<string, number>();
  const clickCounts = new Map<string, number>();
  const conversionCounts = new Map<string, number>();
  const zeroCounts = new Map<string, number>();
  const variantAccumulators = new Map<string, MetricAccumulator>();
  const segmentAccumulators = new Map<string, MetricAccumulator>();
  const dailyAccumulators = new Map<string, Map<string, DailyCounts>>();
  const dailyCountsFor = (date: string, variantKey: string): DailyCounts => {
    let byVariant = dailyAccumulators.get(date);
    if (!byVariant) {
      byVariant = new Map<string, DailyCounts>();
      dailyAccumulators.set(date, byVariant);
    }
    let counts = byVariant.get(variantKey);
    if (!counts) {
      counts = emptyDailyCounts();
      byVariant.set(variantKey, counts);
    }
    return counts;
  };
  for (const row of eventRows) {
    if (row.variant_key === null) continue;
    const key = row.variant_key;
    if (!variantAccumulators.has(key)) variantAccumulators.set(key, emptyAccumulator());
    const acc = variantAccumulators.get(key)!;
    const dayKey = utcDateKey(row.occurred_at);
    const dayCounts = dayKey ? dailyCountsFor(dayKey, key) : null;
    if (row.event_name === "exposure") {
      exposureCounts.set(key, (exposureCounts.get(key) ?? 0) + 1);
      acc.exposures += 1;
      if (Number(row.rewritten) === 1) acc.rewriteHits += 1;
      if (dayCounts) dayCounts.exposures += 1;
    } else if (row.event_name === "click") {
      clickCounts.set(key, (clickCounts.get(key) ?? 0) + 1);
      acc.clicks += 1;
      if (dayCounts) dayCounts.clicks += 1;
      if (typeof row.first_click_rank === "number" && row.first_click_rank >= 1) {
        acc.firstClickRanks.push(row.first_click_rank);
      }
    } else if (row.event_name === "conversion") {
      conversionCounts.set(key, (conversionCounts.get(key) ?? 0) + 1);
      acc.conversions += 1;
      if (dayCounts) dayCounts.conversions += 1;
    } else if (row.event_name === "zero_result") {
      let policyBlocked = false;
      try {
        const parsed = JSON.parse(row.props) as { policy_blocked?: unknown };
        policyBlocked = parsed?.policy_blocked === true;
      } catch {
        policyBlocked = false;
      }
      if (!policyBlocked) {
        zeroCounts.set(key, (zeroCounts.get(key) ?? 0) + 1);
        if (dayCounts) dayCounts.zeroResults += 1;
      }
    }
    if (typeof row.latency_ms === "number" && Number.isFinite(row.latency_ms)) {
      acc.latencies.push(Number(row.latency_ms));
    }
    if (
      row.query_bucket === "head" ||
      row.query_bucket === "torso" ||
      row.query_bucket === "tail"
    ) {
      const segmentKey = `${key}\u0000${row.query_bucket}`;
      if (!segmentAccumulators.has(segmentKey)) {
        segmentAccumulators.set(segmentKey, emptyAccumulator());
      }
      const seg = segmentAccumulators.get(segmentKey)!;
      if (row.event_name === "exposure") {
        seg.exposures += 1;
        if (Number(row.rewritten) === 1) seg.rewriteHits += 1;
      } else if (row.event_name === "click") {
        seg.clicks += 1;
        if (typeof row.first_click_rank === "number" && row.first_click_rank >= 1) {
          seg.firstClickRanks.push(row.first_click_rank);
        }
      } else if (row.event_name === "conversion") {
        seg.conversions += 1;
      }
      if (typeof row.latency_ms === "number" && Number.isFinite(row.latency_ms)) {
        seg.latencies.push(Number(row.latency_ms));
      }
    }
  }

  const ctr = buildMetricReport("ctr", variants, exposureCounts, clickCounts);
  const conversionRate = buildMetricReport(
    "conversion_rate",
    variants,
    exposureCounts,
    conversionCounts,
  );

  const buckets: Array<"head" | "torso" | "tail"> = ["head", "torso", "tail"];
  const segmentBreakdown: SegmentBreakdownRow[] = [];
  const reportVariants: ExperimentReportVariant[] = variants.map((variant) => {
    const metrics = finalizeAccumulator(
      variantAccumulators.get(variant.variant_key) ?? emptyAccumulator(),
    );
    const segments = {} as Record<"head" | "torso" | "tail", SegmentMetrics>;
    for (const bucket of buckets) {
      const segMetrics = finalizeAccumulator(
        segmentAccumulators.get(`${variant.variant_key}\u0000${bucket}`) ??
          emptyAccumulator(),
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
      weight: Math.max(0, variant.sub_end - variant.sub_start),
    })),
    exposureCounts,
  );

  const dailySeries: DailySeriesPoint[] = Array.from(dailyAccumulators.keys())
    .sort()
    .map((date) => {
      const byVariant = dailyAccumulators.get(date)!;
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

  let guardrail: ZeroResultGuardrailReport | null = null;
  if (experiment.guardrail_zero_result_max !== null) {
    const threshold = experiment.guardrail_zero_result_max;
    const stats = variants.map((variant) => {
      const exposures = exposureCounts.get(variant.variant_key) ?? 0;
      const zeroResults = zeroCounts.get(variant.variant_key) ?? 0;
      const rate =
        exposures > 0 ? zeroResults / exposures : zeroResults > 0 ? 1 : 0;
      return {
        variant_key: variant.variant_key,
        is_control: variant.is_control,
        exposures,
        zero_results: zeroResults,
        rate,
        breached: !variant.is_control && rate > threshold,
      };
    });
    const breaching = stats
      .filter((entry) => entry.breached)
      .map((entry) => entry.variant_key);
    guardrail = {
      threshold,
      variants: stats,
      breaching_variants: breaching,
      breached: breaching.length > 0,
    };
  }

  const alertRows = await db.all<{
    id: string;
    tenant_id: string;
    project_id: string;
    experiment_id: string;
    alert_type: string;
    severity: string;
    variant_key: string | null;
    message: string;
    details: string;
    suggested_conclusion: string | null;
    status: string;
    created_at: string;
    updated_at: string;
  }>(
    `SELECT id, tenant_id, project_id, experiment_id, alert_type, severity, variant_key, message, details, suggested_conclusion, status, created_at, updated_at
     FROM exp_alerts WHERE experiment_id = ? ORDER BY created_at DESC, id DESC`,
    [experimentId],
  );
  const alerts = alertRows.map(serializeAlert);

  let suggested: SuggestedConclusion;
  if (guardrail?.breached) {
    const variant = guardrail.breaching_variants[0]!;
    const entry = guardrail.variants.find((item) => item.variant_key === variant);
    suggested = {
      type: "rollback",
      variant_key: variant,
      reason: `零结果护栏触发：${variant} 零结果率 ${((entry?.rate ?? 0) * 100).toFixed(2)}% 高于阈值 ${(guardrail.threshold * 100).toFixed(2)}%`,
    };
  } else {
    const metrics = [conversionRate, ctr];
    let primary: { metric: MetricReport; stat: MetricVariantStat } | null = null;
    for (const metric of metrics) {
      const significant = metric.variants
        .filter((stat) => !stat.is_control && stat.significant && stat.direction === "up")
        .sort((a, b) => b.rate - a.rate);
      if (significant.length > 0) {
        primary = { metric, stat: significant[0]! };
        break;
      }
    }
    if (primary) {
      suggested = {
        type: "rollout",
        variant_key: primary.stat.variant_key,
        reason: `${primary.metric.metric} 显著提升 (p=${primary.stat.p_value?.toFixed(4) ?? "n/a"})`,
      };
    } else {
      const degraded = metrics
        .flatMap((metric) =>
          metric.variants
            .filter((stat) => !stat.is_control && stat.significant && stat.direction === "down")
            .map((stat) => ({ metric, stat })),
        )
        .sort((a, b) => (a.stat.p_value ?? 1) - (b.stat.p_value ?? 1));
      if (degraded.length > 0) {
        const first = degraded[0]!;
        suggested = {
          type: "rollback",
          variant_key: first.stat.variant_key,
          reason: `${first.metric.metric} 显著下降 (p=${first.stat.p_value?.toFixed(4) ?? "n/a"})`,
        };
      } else {
        suggested = {
          type: "extend",
          reason: "暂未观察到显著提升，建议继续观察",
        };
      }
    }
  }

  return {
    experiment_id: experiment.id,
    name: experiment.name,
    status: experiment.status,
    config_version: experiment.config_version,
    variants: reportVariants,
    ctr,
    conversion_rate: conversionRate,
    guardrail_zero_result: guardrail,
    segment_breakdown: segmentBreakdown,
    segments: segmentBreakdown,
    daily_series: dailySeries,
    srm,
    alerts,
    suggested_conclusion: suggested,
    computed_at: now.toISOString(),
  };
}
