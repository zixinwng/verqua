import type { PlatformDatabase } from "@verqua/platform";
import {
  Z_95_TWO_SIDED,
  proportionsDiffCi,
  requiredSamplePerArm,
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
  primary_metric: "ctr" | "conversion_rate";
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
  variants: ExperimentReportVariant[];
  ctr: MetricReport;
  conversion_rate: MetricReport;
  guardrail_zero_result: ZeroResultGuardrailReport | null;
  guardrails: ExperimentGuardrailsReport;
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
  };
}

async function computeExperimentAiAnswerReport(
  db: PlatformDatabase,
  experimentId: string,
  controlKey: string | null,
): Promise<ExperimentAiAnswerReport | undefined> {
  let rows: Array<{
    event_name: string;
    occurred_at: string;
    unit_id: string;
    session_id: string | null;
    query: string | null;
    query_hash: string | null;
    dwell_ms: number | null;
    latency_ms: number | null;
    value: number | null;
    variant_key: string | null;
    props_json: string | null;
  }> = [];
  try {
    rows = await db.all(
      `SELECT event_name, occurred_at, unit_id, session_id, query, query_hash,
              dwell_ms, latency_ms, value, variant_key, props_json
       FROM tel_events
       WHERE experiment_id = ?
         AND event_name IN (
           'search', 'click', 'conversion',
           'ai_answer_impression', 'ai_answer_citation_click', 'ai_answer_feedback', 'ai_answer_copy'
         )
       ORDER BY occurred_at ASC`,
      [experimentId],
    );
  } catch {
    return undefined;
  }

  const hasAiEvent = rows.some((r) => r.event_name.startsWith("ai_answer_"));
  if (!hasAiEvent) return undefined;

  const parseP = (raw: string | null): Record<string, unknown> => {
    if (!raw) return {};
    try {
      const p = JSON.parse(raw) as unknown;
      return p && typeof p === "object" && !Array.isArray(p)
        ? (p as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  };
  const rate = (n: number, d: number) =>
    d > 0 ? Math.round((n / d) * 10000) / 10000 : null;

  const byVar = new Map<string, typeof rows>();
  for (const r of rows) {
    const k = r.variant_key ?? "unknown";
    const list = byVar.get(k);
    if (list) list.push(r);
    else byVar.set(k, [r]);
  }

  const variantReports: ExperimentAiAnswerVariantReport[] = [];
  for (const [variantKey, list] of byVar.entries()) {
    let searches = 0;
    let clicks = 0;
    let convs = 0;
    let gmv = 0;
    let imps = 0;
    let citClicks = 0;
    let up = 0;
    let down = 0;
    const ttfts: number[] = [];
    const costs: number[] = [];

    const sessions = new Map<string, { pos: boolean; neg: boolean; ref: boolean; impMs: number | null; impQ: string }>();
    for (const ev of list) {
      const p = parseP(ev.props_json);
      const sKey = ev.session_id ? `s:${ev.session_id}` : `u:${ev.unit_id}:${ev.occurred_at.slice(0, 10)}`;
      const st = sessions.get(sKey) ?? { pos: false, neg: false, ref: false, impMs: null, impQ: "" };
      if (ev.event_name === "search") {
        searches += 1;
        if (st.impMs !== null) {
          const delta = Date.parse(ev.occurred_at) - st.impMs;
          const q = ev.query_hash ?? ev.query ?? "";
          if (delta > 0 && delta <= 30_000 && q && q !== st.impQ) {
            st.ref = true;
            st.neg = true;
          }
        }
      } else if (ev.event_name === "click") {
        clicks += 1;
      } else if (ev.event_name === "conversion") {
        convs += 1;
        if (typeof ev.value === "number" && Number.isFinite(ev.value)) gmv += ev.value;
        st.pos = true;
      } else if (ev.event_name === "ai_answer_impression" && p.abstained !== true) {
        imps += 1;
        if (st.impMs === null) {
          st.impMs = Date.parse(ev.occurred_at);
          st.impQ = ev.query_hash ?? ev.query ?? "";
        }
        if ((ev.dwell_ms ?? 0) >= 5000) st.pos = true;
        if (typeof p.ttft_ms === "number") ttfts.push(p.ttft_ms);
        else if (typeof ev.latency_ms === "number") ttfts.push(ev.latency_ms);
        if (typeof p.cost_usd === "number") costs.push(p.cost_usd);
      } else if (ev.event_name === "ai_answer_citation_click" || ev.event_name === "ai_answer_copy") {
        if (ev.event_name === "ai_answer_citation_click") citClicks += 1;
        st.pos = true;
      } else if (ev.event_name === "ai_answer_feedback") {
        const rating = p.rating ?? ev.value;
        if (rating === "up" || rating === "positive" || rating === 1) {
          up += 1;
          st.pos = true;
        } else if (rating === "down" || rating === "negative" || rating === -1 || rating === 0) {
          down += 1;
          st.neg = true;
        }
      }
      sessions.set(sKey, st);
    }

    const aiSessions = Array.from(sessions.values()).filter((s) => s.impMs !== null);
    const solved = aiSessions.filter((s) => s.pos && !s.neg).length;
    const refCount = aiSessions.filter((s) => s.ref).length;

    variantReports.push({
      variant_key: variantKey,
      is_control: variantKey === controlKey,
      searches,
      ai_impressions: imps,
      trigger_rate: rate(imps, searches),
      citation_clicks: citClicks,
      thumbs_up: up,
      thumbs_down: down,
      explicit_positive_rate: rate(up, up + down),
      session_resolution_rate: rate(solved, aiSessions.length),
      query_reformulation_rate: rate(refCount, aiSessions.length),
      serp_ctr: rate(clicks, searches),
      overall_cvr: rate(convs, searches),
      gmv: Math.round(gmv * 100) / 100,
      avg_ttft_ms: ttfts.length ? Math.round((ttfts.reduce((a, b) => a + b, 0) / ttfts.length) * 10) / 10 : null,
      avg_cost_usd: costs.length ? Math.round((costs.reduce((a, b) => a + b, 0) / costs.length) * 1_000_000) / 1_000_000 : null,
    });
  }

  const control = variantReports.find((v) => v.is_control) ?? null;
  const treatment = variantReports.find((v) => !v.is_control && v.ai_impressions > 0) ?? variantReports.find((v) => !v.is_control) ?? null;

  const diff = (a: number | null | undefined, b: number | null | undefined) =>
    typeof a === "number" && typeof b === "number"
      ? Math.round((a - b) * 10000) / 10000
      : null;

  const serpCtrDelta = diff(treatment?.serp_ctr, control?.serp_ctr);
  const cvrDelta = diff(treatment?.overall_cvr, control?.overall_cvr);
  const gmvDelta = diff(treatment?.gmv, control?.gmv);
  const resDelta = diff(treatment?.session_resolution_rate, control?.session_resolution_rate);

  let verdict: ExperimentAiAnswerReport["anti_siphoning"]["verdict"] = "insufficient_data";
  if (control && treatment && treatment.searches >= 1) {
    const hasResolutionOrBizLift =
      (cvrDelta ?? 0) > 0 ||
      (gmvDelta ?? 0) > 0 ||
      (resDelta !== null ? resDelta > 0 : (treatment.session_resolution_rate ?? 0) >= 0.5);
    if (
      (cvrDelta ?? 0) < -0.005 ||
      ((serpCtrDelta ?? 0) < -0.05 && !hasResolutionOrBizLift)
    ) {
      verdict = "siphoning_warning";
    } else if ((cvrDelta ?? 0) >= 0 && hasResolutionOrBizLift) {
      verdict = "net_positive_zero_click";
    } else {
      verdict = "neutral";
    }
  }

  return {
    variants: variantReports,
    anti_siphoning: {
      control_variant_key: control?.variant_key ?? null,
      treatment_variant_key: treatment?.variant_key ?? null,
      serp_ctr_delta: serpCtrDelta,
      overall_cvr_delta: cvrDelta,
      gmv_delta: gmvDelta,
      session_resolution_delta: resDelta,
      verdict,
    },
  };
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

export async function computeExperimentReport(
  db: PlatformDatabase,
  tenantId: string,
  experimentId: string,
  now: Date = new Date(),
  options: { granularity?: "day" | "hour" } = {},
): Promise<ExperimentReport | null> {
  const granularity = options.granularity ?? "day";
  const experiment = await db.get<{
    id: string;
    name: string;
    status: string;
    config_version: number;
    guardrail_zero_result_max: number | null;
    guardrail_p95_latency_max_ms: number | null;
    guardrail_ctr_drop_max_rel: number | null;
    guardrail_error_rate_max: number | null;
    guardrail_auto_pause: number | boolean;
    analysis_params_json: string | null;
    query_set_id: string | null;
    linked_cluster_ids_json: string;
  }>(
    `SELECT id, name, status, config_version, guardrail_zero_result_max,
            guardrail_p95_latency_max_ms, guardrail_ctr_drop_max_rel,
            guardrail_error_rate_max, guardrail_auto_pause, analysis_params_json,
            query_set_id, linked_cluster_ids_json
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
  const errorCounts = new Map<string, number>();
  const variantAccumulators = new Map<string, MetricAccumulator>();
  const segmentAccumulators = new Map<string, MetricAccumulator>();
  const pooled = emptyAccumulator();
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
  for (const row of eventRows) {
    if (row.variant_key === null) continue;
    const key = row.variant_key;
    if (!variantAccumulators.has(key)) variantAccumulators.set(key, emptyAccumulator());
    const acc = variantAccumulators.get(key)!;
    const dayKey = utcDateKey(row.occurred_at);
    const hourKey = utcHourKey(row.occurred_at);
    const dayCounts = dayKey ? countsFor(dailyAccumulators, dayKey, key) : null;
    const hourCounts = hourKey ? countsFor(hourAccumulators, hourKey, key) : null;
    if (row.event_name === "exposure") {
      exposureCounts.set(key, (exposureCounts.get(key) ?? 0) + 1);
      acc.exposures += 1;
      pooled.exposures += 1;
      if (Number(row.rewritten) === 1) {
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
        if (hourCounts) hourCounts.zeroResults += 1;
      }
    }
    if (typeof row.latency_ms === "number" && Number.isFinite(row.latency_ms)) {
      acc.latencies.push(Number(row.latency_ms));
      pooled.latencies.push(Number(row.latency_ms));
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

  const trendSeries = ((): ExperimentTrendSeries => {
    const source = granularity === "hour" ? hourAccumulators : dailyAccumulators;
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

  const pooledMetrics = finalizeAccumulator(pooled);
  const summary: ExperimentSummaryMetrics = {
    exposures: pooled.exposures,
    clicks: pooled.clicks,
    conversions: pooled.conversions,
    ctr: pooled.exposures > 0 ? pooled.clicks / pooled.exposures : 0,
    conversion_rate: pooled.exposures > 0 ? pooled.conversions / pooled.exposures : 0,
    first_click_mrr: pooledMetrics.first_click_mrr,
    rewrite_rate: pooled.exposures > 0 ? pooled.rewriteHits / pooled.exposures : 0,
    p95_latency_ms: pooledMetrics.p95_latency_ms,
    error_rate: pooled.exposures > 0 ? pooledErrors / pooled.exposures : 0,
  };

  const alphaValue =
    typeof analysisParams?.alpha === "number" &&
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
  const primaryMetricParam =
    typeof analysisParams?.primary_metric_id === "string"
      ? analysisParams.primary_metric_id.trim().toLowerCase()
      : "";
  const primaryMetric: "ctr" | "conversion_rate" =
    ["conversion_rate", "cvr", "conversion"].includes(primaryMetricParam)
      ? "conversion_rate"
      : "ctr";
  const primaryMetricReport = primaryMetric === "conversion_rate" ? conversionRate : ctr;
  const primaryControlStat = primaryMetricReport.variants.find(
    (entry) => entry.variant_key === primaryMetricReport.control_variant_key,
  );
  const baselineRate =
    primaryControlStat && primaryControlStat.exposures > 0
      ? primaryControlStat.rate
      : null;
  const requiredPerArm =
    baselineRate !== null && baselineRate > 0
      ? requiredSamplePerArm(baselineRate, mdeValue, alphaValue, powerValue)
      : null;
  const requiredTotal =
    requiredPerArm !== null ? requiredPerArm * variants.length : null;
  const currentPerArm: Record<string, number> = {};
  for (const variant of variants) {
    currentPerArm[variant.variant_key] = exposureCounts.get(variant.variant_key) ?? 0;
  }
  const currentTotal = Object.values(currentPerArm).reduce((sum, value) => sum + value, 0);
  const sampleSize: ExperimentSampleSize = {
    primary_metric: primaryMetric,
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
  };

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

  let p95Guardrail: P95LatencyGuardrailReport | null = null;
  if (experiment.guardrail_p95_latency_max_ms !== null) {
    const threshold = experiment.guardrail_p95_latency_max_ms;
    const stats = variants.map((variant) => {
      const latencies = variantAccumulators.get(variant.variant_key)?.latencies ?? [];
      const value = p95(latencies);
      return {
        variant_key: variant.variant_key,
        is_control: variant.is_control,
        samples: latencies.length,
        p95_latency_ms: value,
        breached:
          !variant.is_control &&
          latencies.length > 0 &&
          value !== null &&
          value > threshold,
      };
    });
    const breaching = stats.filter((entry) => entry.breached).map((entry) => entry.variant_key);
    p95Guardrail = {
      threshold_ms: threshold,
      variants: stats,
      breaching_variants: breaching,
      breached: breaching.length > 0,
    };
  }

  let ctrDropGuardrail: CtrDropGuardrailReport | null = null;
  if (experiment.guardrail_ctr_drop_max_rel !== null) {
    const threshold = experiment.guardrail_ctr_drop_max_rel;
    const controlKey = ctr.control_variant_key;
    const controlStat = ctr.variants.find((entry) => entry.variant_key === controlKey);
    const controlRate =
      controlStat && controlStat.exposures > 0 ? controlStat.rate : null;
    const stats = variants.map((variant) => {
      const exposures = exposureCounts.get(variant.variant_key) ?? 0;
      const clicks = clickCounts.get(variant.variant_key) ?? 0;
      const rate = exposures > 0 ? clicks / exposures : 0;
      const relativeDrop =
        !variant.is_control && controlRate !== null && controlRate > 0 && exposures > 0
          ? 1 - rate / controlRate
          : null;
      return {
        variant_key: variant.variant_key,
        is_control: variant.is_control,
        exposures,
        rate,
        relative_drop: relativeDrop,
        breached:
          !variant.is_control &&
          controlRate !== null &&
          controlRate > 0 &&
          exposures > 0 &&
          relativeDrop !== null &&
          relativeDrop > threshold,
      };
    });
    const breaching = stats.filter((entry) => entry.breached).map((entry) => entry.variant_key);
    ctrDropGuardrail = {
      threshold_rel: threshold,
      control_variant_key: controlKey,
      control_rate: controlRate,
      variants: stats,
      breaching_variants: breaching,
      breached: breaching.length > 0,
    };
  }

  let errorRateGuardrail: ErrorRateGuardrailReport | null = null;
  if (experiment.guardrail_error_rate_max !== null) {
    const threshold = experiment.guardrail_error_rate_max;
    const stats = variants.map((variant) => {
      const exposures = exposureCounts.get(variant.variant_key) ?? 0;
      const errors = errorCounts.get(variant.variant_key) ?? 0;
      const rate = exposures > 0 ? errors / exposures : 0;
      return {
        variant_key: variant.variant_key,
        is_control: variant.is_control,
        exposures,
        errors,
        rate,
        breached: !variant.is_control && exposures > 0 && rate > threshold,
      };
    });
    const breaching = stats.filter((entry) => entry.breached).map((entry) => entry.variant_key);
    errorRateGuardrail = {
      threshold,
      variants: stats,
      breaching_variants: breaching,
      breached: breaching.length > 0,
    };
  }

  const breachedTypes: string[] = [];
  const breachingVariants: string[] = [];
  const addBreach = (type: string, variantsList: string[]) => {
    if (variantsList.length === 0) return;
    breachedTypes.push(type);
    for (const variant of variantsList) {
      if (!breachingVariants.includes(variant)) breachingVariants.push(variant);
    }
  };
  addBreach("zero_result", guardrail?.breaching_variants ?? []);
  addBreach("p95_latency", p95Guardrail?.breaching_variants ?? []);
  addBreach("ctr_drop", ctrDropGuardrail?.breaching_variants ?? []);
  addBreach("error_rate", errorRateGuardrail?.breaching_variants ?? []);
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

  let suggested: SuggestedConclusion;
  if (guardrail?.breached) {
    const variant = guardrail.breaching_variants[0]!;
    const entry = guardrail.variants.find((item) => item.variant_key === variant);
    suggested = {
      type: "rollback",
      variant_key: variant,
      reason: `零结果护栏触发：${variant} 零结果率 ${((entry?.rate ?? 0) * 100).toFixed(2)}% 高于阈值 ${(guardrail.threshold * 100).toFixed(2)}%`,
    };
  } else if (guardrails.breached) {
    let reason = "多维护栏触发";
    let variantKey: string | undefined = breachingVariants[0];
    if (p95Guardrail?.breached) {
      variantKey = p95Guardrail.breaching_variants[0];
      const entry = p95Guardrail.variants.find((item) => item.variant_key === variantKey);
      reason = `P95 延迟护栏触发：${variantKey} P95 ${entry?.p95_latency_ms ?? "—"}ms 高于阈值 ${p95Guardrail.threshold_ms}ms`;
    } else if (ctrDropGuardrail?.breached) {
      variantKey = ctrDropGuardrail.breaching_variants[0];
      const entry = ctrDropGuardrail.variants.find((item) => item.variant_key === variantKey);
      reason = `CTR 跌幅护栏触发：${variantKey} 相对对照下跌 ${((entry?.relative_drop ?? 0) * 100).toFixed(2)}% 超过阈值 ${(ctrDropGuardrail.threshold_rel * 100).toFixed(2)}%`;
    } else if (errorRateGuardrail?.breached) {
      variantKey = errorRateGuardrail.breaching_variants[0];
      const entry = errorRateGuardrail.variants.find((item) => item.variant_key === variantKey);
      reason = `错误率护栏触发：${variantKey} 错误率 ${((entry?.rate ?? 0) * 100).toFixed(2)}% 高于阈值 ${(errorRateGuardrail.threshold * 100).toFixed(2)}%`;
    }
    suggested = {
      type: "rollback",
      ...(variantKey ? { variant_key: variantKey } : {}),
      reason,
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

  const aiAnswerReport = await computeExperimentAiAnswerReport(
    db,
    experiment.id,
    ctr.control_variant_key ?? conversionRate.control_variant_key ?? null,
  );

  return {
    experiment_id: experiment.id,
    name: experiment.name,
    status: experiment.status,
    config_version: experiment.config_version,
    variants: reportVariants,
    ctr,
    conversion_rate: conversionRate,
    guardrail_zero_result: guardrail,
    guardrails,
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
