import type { MetricSignificance } from "./report.js";
import type { NormalizedExperimentEvent } from "./events.js";
import type {
  CustomMetricDefinition,
  CustomMetricFilter,
  ExperimentGuardrailRule,
  ExperimentMetric,
  GuardrailOperator,
  GuardrailSeverity,
  MetricCapabilityScope,
  MetricCategory,
  MetricDirection,
  MetricSourceKind,
  MetricStatType,
  MetricUnitScope,
  MetricValueFormat,
} from "./metrics.js";
import {
  proportionsDiffCi,
  percentileValue,
  welchTTest,
  winsorizeValues,
  zTestTwoProps,
} from "./stats.js";

export const MIN_METRIC_SAMPLE_PER_ARM = 20;

export interface MetricVariantContext {
  variant_key: string;
  is_control: boolean;
}

import { isColdStartEvent } from "./personalization-segments.js";

export interface VariantBucket {
  variant_key: string;
  is_control: boolean;
  exposures: number;
  clicks: number;
  conversions: number;
  conversionValueSum: number;
  conversionValues: number[];
  zeroResults: number;
  errors: number;
  rewriteHits: number;
  latencies: number[];
  firstClickRanks: number[];
  exposureEvents: NormalizedExperimentEvent[];
  clickEvents: NormalizedExperimentEvent[];
  conversionEvents: NormalizedExperimentEvent[];
  allEvents: NormalizedExperimentEvent[];
}

export function buildVariantBuckets(
  events: NormalizedExperimentEvent[],
  variants: MetricVariantContext[],
): Map<string, VariantBucket> {
  const buckets = new Map<string, VariantBucket>();
  for (const variant of variants) {
    buckets.set(variant.variant_key, {
      variant_key: variant.variant_key,
      is_control: Boolean(variant.is_control),
      exposures: 0,
      clicks: 0,
      conversions: 0,
      conversionValueSum: 0,
      conversionValues: [],
      zeroResults: 0,
      errors: 0,
      rewriteHits: 0,
      latencies: [],
      firstClickRanks: [],
      exposureEvents: [],
      clickEvents: [],
      conversionEvents: [],
      allEvents: [],
    });
  }
  for (const event of events) {
    if (event.variant_key === null) continue;
    const bucket = buckets.get(event.variant_key);
    if (!bucket) continue;
    bucket.allEvents.push(event);
    if (event.event_name === "exposure") {
      bucket.exposures += 1;
      bucket.exposureEvents.push(event);
      if (event.rewritten === 1) bucket.rewriteHits += 1;
      if (event.result_count === 0) bucket.zeroResults += 1;
    } else if (event.event_name === "click") {
      bucket.clicks += 1;
      bucket.clickEvents.push(event);
      if (
        event.first_click_rank !== null &&
        Number.isFinite(event.first_click_rank) &&
        event.first_click_rank >= 1
      ) {
        bucket.firstClickRanks.push(event.first_click_rank);
      }
    } else if (event.event_name === "conversion") {
      bucket.conversions += 1;
      bucket.conversionEvents.push(event);
      if (typeof event.value === "number" && Number.isFinite(event.value)) {
        bucket.conversionValueSum += event.value;
        bucket.conversionValues.push(event.value);
      }
    } else if (event.event_name === "error") {
      bucket.errors += 1;
    } else if (event.event_name === "zero_result") {
      if (!event.policy_blocked) bucket.zeroResults += 1;
    }
    if (typeof event.latency_ms === "number" && Number.isFinite(event.latency_ms)) {
      bucket.latencies.push(event.latency_ms);
    }
  }
  return buckets;
}

/* ------------------------------------------------------------------ */
/* AI Answer session analysis & anti-siphoning verdict                 */
/* ------------------------------------------------------------------ */

export interface AiAnswerVariantAnalysis {
  variant_key: string;
  is_control: boolean;
  searches: number;
  ai_impressions: number;
  total_ai_impressions: number;
  ai_abstained_impressions: number;
  trigger_rate: number | null;
  serp_clicks: number;
  conversions: number;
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
  p95_ttft_ms: number | null;
  avg_cost_usd: number | null;
  solved_sessions: number;
  ai_sessions: number;
  ref_sessions: number;
  up_count: number;
  down_count: number;
  ttfts: number[];
  costs: number[];
  gmv_observations: number[];
}

export type AntiSiphoningVerdict =
  | "net_positive_zero_click"
  | "neutral"
  | "siphoning_warning"
  | "insufficient_data";

export interface AiAnswerAnalysis {
  has_ai_events: boolean;
  variants: AiAnswerVariantAnalysis[];
  anti_siphoning: {
    control_variant_key: string | null;
    treatment_variant_key: string | null;
    serp_ctr_delta: number | null;
    overall_cvr_delta: number | null;
    gmv_delta: number | null;
    session_resolution_delta: number | null;
    verdict: AntiSiphoningVerdict;
    reasons?: string[];
  };
}

function rate(numerator: number, denominator: number): number | null {
  return denominator > 0 ? Math.round((numerator / denominator) * 10000) / 10000 : null;
}

function rawRate(numerator: number, denominator: number): number | null {
  return denominator > 0 ? numerator / denominator : null;
}

function roundDiff(a: number | null, b: number | null): number | null {
  return typeof a === "number" && typeof b === "number"
    ? Math.round((a - b) * 10000) / 10000
    : null;
}

function getAiUnitObservations(
  variantEvents: NormalizedExperimentEvent[],
  searches: number,
  totalGmv: number,
): number[] {
  if (searches <= 0) return [];
  const exposureByUnit = new Map<string, number>();
  const conversionByUnit = new Map<string, number>();
  const conversionTotalByUnit = new Map<string, number>();
  for (const event of variantEvents) {
    if (event.event_name === "exposure") {
      exposureByUnit.set(event.unit_id, (exposureByUnit.get(event.unit_id) ?? 0) + 1);
    } else if (event.event_name === "conversion") {
      const value = typeof event.value === "number" && Number.isFinite(event.value) ? event.value : 0;
      conversionByUnit.set(event.unit_id, (conversionByUnit.get(event.unit_id) ?? 0) + value);
      conversionTotalByUnit.set(
        event.unit_id,
        (conversionTotalByUnit.get(event.unit_id) ?? 0) + 1,
      );
    }
  }
  const observations: number[] = [];
  let assigned = 0;
  for (const event of variantEvents) {
    if (event.event_name !== "exposure") continue;
    const expCount = exposureByUnit.get(event.unit_id) ?? 1;
    const unitGmv = conversionByUnit.get(event.unit_id) ?? 0;
    const perExposure = unitGmv / expCount;
    observations.push(perExposure);
    assigned += perExposure;
  }
  const diff = totalGmv - assigned;
  if (Math.abs(diff) > 1e-9 && observations.length > 0) {
    observations[0] = (observations[0] ?? 0) + diff;
  }
  return observations;
}

export function computeAiAnswerAnalysis(
  events: NormalizedExperimentEvent[],
  variants: MetricVariantContext[],
  controlKey: string | null,
  options: { antiSiphoningRule?: ExperimentGuardrailRule | null } = {},
): AiAnswerAnalysis {
  const hasAiEvents = events.some((event) => event.raw_event_name.startsWith("ai_answer_"));
  const results: AiAnswerVariantAnalysis[] = [];
  for (const variant of variants) {
    const variantEvents = events
      .filter((event) => event.variant_key === variant.variant_key)
      .sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
    let searches = 0;
    let clicks = 0;
    let convs = 0;
    let gmv = 0;
    let imps = 0;
    let totalImps = 0;
    let abstainedImps = 0;
    let citClicks = 0;
    let up = 0;
    let down = 0;
    const ttfts: number[] = [];
    const costs: number[] = [];
    const sessions = new Map<
      string,
      { pos: boolean; neg: boolean; ref: boolean; impMs: number | null; impQ: string }
    >();
    for (const event of variantEvents) {
      const props = event.props;
      const sKey = event.session_id
        ? `s:${event.session_id}`
        : `u:${event.unit_id}:${event.occurred_at.slice(0, 10)}`;
      const st =
        sessions.get(sKey) ?? { pos: false, neg: false, ref: false, impMs: null, impQ: "" };
      if (event.event_name === "exposure") {
        searches += 1;
        if (st.impMs !== null) {
          const delta = Date.parse(event.occurred_at) - st.impMs;
          const q = event.query_hash ?? event.query ?? "";
          if (delta > 0 && delta <= 30_000 && q && q !== st.impQ) {
            st.ref = true;
            st.neg = true;
          }
        }
      } else if (event.event_name === "click") {
        clicks += 1;
      } else if (event.event_name === "conversion") {
        convs += 1;
        if (typeof event.value === "number" && Number.isFinite(event.value)) gmv += event.value;
        st.pos = true;
      } else if (event.raw_event_name === "ai_answer_impression") {
        totalImps += 1;
        if (props.abstained === true) {
          abstainedImps += 1;
        } else {
          imps += 1;
          if (st.impMs === null) {
            st.impMs = Date.parse(event.occurred_at);
            st.impQ = event.query_hash ?? event.query ?? "";
          }
          if ((event.dwell_ms ?? 0) >= 5000) st.pos = true;
          if (typeof props.ttft_ms === "number" && Number.isFinite(props.ttft_ms)) {
            ttfts.push(props.ttft_ms);
          } else if (
            typeof event.latency_ms === "number" &&
            Number.isFinite(event.latency_ms)
          ) {
            ttfts.push(event.latency_ms);
          }
          if (typeof props.cost_usd === "number" && Number.isFinite(props.cost_usd)) {
            costs.push(props.cost_usd);
          }
        }
      } else if (
        event.raw_event_name === "ai_answer_citation_click" ||
        event.raw_event_name === "ai_answer_copy"
      ) {
        if (event.raw_event_name === "ai_answer_citation_click") citClicks += 1;
        st.pos = true;
      } else if (event.raw_event_name === "ai_answer_feedback") {
        const rating = props.rating ?? event.value;
        if (rating === "up" || rating === "positive" || rating === 1) {
          up += 1;
          st.pos = true;
        } else if (
          rating === "down" ||
          rating === "negative" ||
          rating === -1 ||
          rating === 0
        ) {
          down += 1;
          st.neg = true;
        }
      }
      sessions.set(sKey, st);
    }
    const aiSessions = Array.from(sessions.values()).filter((s) => s.impMs !== null);
    const solved = aiSessions.filter((s) => s.pos && !s.neg).length;
    const refCount = aiSessions.filter((s) => s.ref).length;
    const gmvRounded = Math.round(gmv * 100) / 100;
    const ttftAvg = ttfts.length
      ? Math.round((ttfts.reduce((a, b) => a + b, 0) / ttfts.length) * 10) / 10
      : null;
    const costAvg = costs.length
      ? Math.round((costs.reduce((a, b) => a + b, 0) / costs.length) * 1_000_000) / 1_000_000
      : null;
    results.push({
      variant_key: variant.variant_key,
      is_control: variant.is_control,
      searches,
      ai_impressions: imps,
      total_ai_impressions: totalImps,
      ai_abstained_impressions: abstainedImps,
      trigger_rate: rate(imps, searches),
      serp_clicks: clicks,
      conversions: convs,
      citation_clicks: citClicks,
      thumbs_up: up,
      thumbs_down: down,
      explicit_positive_rate: rate(up, up + down),
      session_resolution_rate: rate(solved, aiSessions.length),
      query_reformulation_rate: rate(refCount, aiSessions.length),
      serp_ctr: rate(clicks, searches),
      overall_cvr: rate(convs, searches),
      gmv: gmvRounded,
      avg_ttft_ms: ttftAvg,
      p95_ttft_ms: percentileValue(ttfts, 95),
      avg_cost_usd: costAvg,
      solved_sessions: solved,
      ai_sessions: aiSessions.length,
      ref_sessions: refCount,
      up_count: up,
      down_count: down,
      ttfts,
      costs,
      gmv_observations: getAiUnitObservations(variantEvents, searches, gmv),
    });
  }

  const control = results.find((v) => v.variant_key === controlKey) ?? results.find((v) => v.is_control) ?? null;
  const treatment =
    results.find((v) => !v.is_control && v.ai_impressions > 0) ??
    results.find((v) => !v.is_control) ??
    null;

  const serpCtrDelta = roundDiff(treatment?.serp_ctr ?? null, control?.serp_ctr ?? null);
  const cvrDelta = roundDiff(treatment?.overall_cvr ?? null, control?.overall_cvr ?? null);
  const gmvDelta = roundDiff(treatment?.gmv ?? null, control?.gmv ?? null);
  const resDelta = roundDiff(
    treatment?.session_resolution_rate ?? null,
    control?.session_resolution_rate ?? null,
  );

  const rule = options.antiSiphoningRule ?? null;
  let verdict: AntiSiphoningVerdict = "insufficient_data";
  const reasons: string[] = [];
  if (control && treatment && treatment.searches >= 1 && control.searches >= 1) {
    if (!rule) {
      // Legacy compatibility mode (experiments created before structured guardrails).
      const hasResolutionOrBizLift =
        (cvrDelta ?? 0) > 0 ||
        (gmvDelta ?? 0) > 0 ||
        (resDelta !== null
          ? resDelta > 0
          : (treatment.session_resolution_rate ?? 0) >= 0.5);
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
    } else {
      const minSample = rule.min_sample_per_arm;
      if (
        minSample > 0 &&
        (control.searches < minSample || treatment.searches < minSample)
      ) {
        verdict = "insufficient_data";
        reasons.push(
          `insufficient sample: control=${control.searches}, treatment=${treatment.searches}, min=${minSample}`,
        );
      } else {
        const cvrControlRate = rawRate(control.conversions, control.searches) ?? 0;
        const cvrTreatRate = rawRate(treatment.conversions, treatment.searches) ?? 0;
        const cvrTest = zTestTwoProps(
          cvrControlRate,
          control.searches,
          cvrTreatRate,
          treatment.searches,
        );
        const cvrDeltaRaw = cvrTreatRate - cvrControlRate;
        const cvrSignificantDown =
          cvrTest.p < 0.05 &&
          cvrDeltaRaw < 0 &&
          (-cvrDeltaRaw > 0.005 ||
            (cvrControlRate > 0 && -cvrDeltaRaw / cvrControlRate > 0.03));
        const cvrSignificantUp = cvrTest.p < 0.05 && cvrDeltaRaw > 0;

        const serpControl = rawRate(control.serp_clicks, control.searches) ?? 0;
        const serpTreat = rawRate(treatment.serp_clicks, treatment.searches) ?? 0;
        const serpTest = zTestTwoProps(
          serpControl,
          control.searches,
          serpTreat,
          treatment.searches,
        );
        const serpRelDrop =
          serpControl > 0 ? (serpControl - serpTreat) / serpControl : 0;
        const serpSignificantDrop = serpTest.p < 0.05 && serpRelDrop > 0.05;

        const resolutionPositive =
          control.ai_sessions > 0 &&
          treatment.ai_sessions > 0 &&
          zTestTwoProps(
            control.solved_sessions / control.ai_sessions,
            control.ai_sessions,
            treatment.solved_sessions / treatment.ai_sessions,
            treatment.ai_sessions,
          ).p < 0.05 &&
          (treatment.session_resolution_rate ?? 0) > (control.session_resolution_rate ?? 0);

        const gmvControlMean =
          control.searches > 0 ? control.gmv / control.searches : 0;
        const gmvTreatMean =
          treatment.searches > 0 ? treatment.gmv / treatment.searches : 0;
        const gmvWelch =
          control.gmv_observations.length > 1 && treatment.gmv_observations.length > 1
            ? welchTTest(
                mean(control.gmv_observations),
                sampleVariance(control.gmv_observations),
                control.gmv_observations.length,
                mean(treatment.gmv_observations),
                sampleVariance(treatment.gmv_observations),
                treatment.gmv_observations.length,
              )
            : null;
        const gmvPositive =
          gmvWelch !== null && gmvWelch.p < 0.05 && gmvTreatMean > gmvControlMean;

        const hasPositiveLift = resolutionPositive || gmvPositive;
        if (cvrSignificantDown || (serpSignificantDrop && !hasPositiveLift)) {
          verdict = "siphoning_warning";
          if (cvrSignificantDown) reasons.push("overall_cvr significantly declined");
          if (serpSignificantDrop && !hasPositiveLift)
            reasons.push("serp_ctr declined without resolution/GMV lift");
        } else if (
          !cvrSignificantDown &&
          (resolutionPositive || gmvPositive || cvrSignificantUp)
        ) {
          verdict = "net_positive_zero_click";
          if (resolutionPositive) reasons.push("session_resolution_rate significantly improved");
          if (gmvPositive) reasons.push("gmv_per_search significantly improved");
          if (cvrSignificantUp) reasons.push("overall_cvr significantly improved");
        } else {
          verdict = "neutral";
        }
      }
    }
  }

  return {
    has_ai_events: hasAiEvents,
    variants: results,
    anti_siphoning: {
      control_variant_key: control?.variant_key ?? null,
      treatment_variant_key: treatment?.variant_key ?? null,
      serp_ctr_delta: serpCtrDelta,
      overall_cvr_delta: cvrDelta,
      gmv_delta: gmvDelta,
      session_resolution_delta: resDelta,
      verdict,
      ...(reasons.length > 0 ? { reasons } : {}),
    },
  };
}

/* ------------------------------------------------------------------ */
/* Custom DSL metric evaluation                                        */
/* ------------------------------------------------------------------ */

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function sampleVariance(values: number[]): number {
  if (values.length < 2) return 0;
  const avg = mean(values);
  const sum = values.reduce((acc, value) => acc + (value - avg) ** 2, 0);
  return sum / (values.length - 1);
}

function getPropPath(props: Record<string, unknown>, path: string): unknown {
  const parts = path.split(".");
  let current: unknown = props;
  for (const part of parts) {
    if (current === null || typeof current !== "object" || Array.isArray(current)) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function resolveFilterField(event: NormalizedExperimentEvent, field: string): unknown {
  if (field.startsWith("props.")) {
    return getPropPath(event.props, field.slice("props.".length));
  }
  switch (field) {
    case "rank":
      return event.rank ?? event.props.rank;
    case "result_count":
      return event.result_count ?? event.props.result_count;
    case "dwell_ms":
      return event.dwell_ms ?? event.props.dwell_ms;
    case "latency_ms":
      return event.latency_ms ?? event.props.latency_ms;
    case "value":
      return event.value ?? event.props.value;
    default:
      return undefined;
  }
}

function resolveValueField(event: NormalizedExperimentEvent, field: string): unknown {
  if (field.startsWith("props.")) {
    return getPropPath(event.props, field.slice("props.".length));
  }
  switch (field) {
    case "value":
      return event.value;
    case "dwell_ms":
      return event.dwell_ms;
    case "latency_ms":
      return event.latency_ms;
    case "rank":
      return event.rank;
    default:
      return undefined;
  }
}

function looseEquals(actual: unknown, expected: unknown): boolean {
  if (actual === expected) return true;
  if (actual === null || actual === undefined || expected === null || expected === undefined) {
    return false;
  }
  if (typeof actual === "boolean" || typeof expected === "boolean") {
    return Boolean(actual) === Boolean(expected) || String(actual) === String(expected);
  }
  if (typeof actual === "number" && typeof expected === "string" && expected.trim() !== "") {
    return actual === Number(expected);
  }
  if (typeof actual === "string" && typeof expected === "number" && actual.trim() !== "") {
    return Number(actual) === expected;
  }
  return String(actual) === String(expected);
}

export function matchesCustomFilter(
  event: NormalizedExperimentEvent,
  filter: CustomMetricFilter | null | undefined,
): boolean {
  if (!filter || typeof filter !== "object") return true;
  const actual = resolveFilterField(event, filter.field);
  switch (filter.op) {
    case "exists": {
      const present = actual !== undefined && actual !== null;
      return typeof filter.value === "boolean" ? present === filter.value : present;
    }
    case "eq":
      return looseEquals(actual, filter.value);
    case "neq":
      return !looseEquals(actual, filter.value);
    case "in":
      return Array.isArray(filter.value)
        ? filter.value.some((candidate) => looseEquals(actual, candidate))
        : false;
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const left = Number(actual);
      const right = Number(filter.value);
      if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
      if (filter.op === "gt") return left > right;
      if (filter.op === "gte") return left >= right;
      if (filter.op === "lt") return left < right;
      return left <= right;
    }
    default:
      return false;
  }
}

export function eventMatchesTelemetryName(
  event: NormalizedExperimentEvent,
  eventName: string,
  customEventName?: string,
): boolean {
  if (eventName === "custom") {
    if (event.raw_event_name !== "custom" && event.raw_event_name !== customEventName) {
      return false;
    }
    if (event.raw_event_name === "custom" && customEventName) {
      return event.custom_event_name === customEventName;
    }
    return true;
  }
  if (eventName === "search" || eventName === "exposure") {
    return event.event_name === "exposure";
  }
  return event.raw_event_name === eventName || event.event_name === eventName;
}

interface RawMetricVariant {
  value: number | null;
  numeratorCount?: number | null;
  denominatorCount?: number | null;
  observations?: number[];
  test: "proportion" | "mean" | "percentile" | "none";
  count?: number | null;
}

function denominatorSample(
  event: NormalizedExperimentEvent,
): string {
  return event.session_id ?? event.unit_id;
}

function buildGroupedObservations(
  bucket: VariantBucket,
  matchedEvents: NormalizedExperimentEvent[],
  values: number[],
  denominatorMode: CustomMetricDefinition["denominator_mode"],
): number[] {
  if (denominatorMode === "event_count") return values;
  if (denominatorMode === "units" || denominatorMode === "sessions") {
    const keyOf = (event: NormalizedExperimentEvent) =>
      denominatorMode === "sessions" ? denominatorSample(event) : event.unit_id;
    const grouped = new Map<string, number>();
    matchedEvents.forEach((event, index) => {
      const key = keyOf(event);
      grouped.set(key, (grouped.get(key) ?? 0) + (values[index] ?? 0));
    });
    return Array.from(grouped.values());
  }
  if (denominatorMode === "exposures") {
    const exposureCount = new Map<string, number>();
    for (const event of bucket.exposureEvents) {
      exposureCount.set(event.unit_id, (exposureCount.get(event.unit_id) ?? 0) + 1);
    }
    if (exposureCount.size === 0) return values;
    const valueByUnit = new Map<string, number>();
    matchedEvents.forEach((event, index) => {
      valueByUnit.set(event.unit_id, (valueByUnit.get(event.unit_id) ?? 0) + (values[index] ?? 0));
    });
    const observations: number[] = [];
    for (const event of bucket.exposureEvents) {
      const count = exposureCount.get(event.unit_id) ?? 1;
      observations.push((valueByUnit.get(event.unit_id) ?? 0) / count);
    }
    return observations;
  }
  return values;
}

function evaluateCustomDefinitionForBucket(
  metric: ExperimentMetric,
  definition: CustomMetricDefinition,
  bucket: VariantBucket,
): RawMetricVariant {
  const numeratorEvents = bucket.allEvents.filter((event) => {
    if (
      !eventMatchesTelemetryName(
        event,
        definition.numerator_event,
        definition.numerator_custom_event_name,
      )
    ) {
      return false;
    }
    if (
      definition.numerator_filters &&
      !definition.numerator_filters.every((filter) => matchesCustomFilter(event, filter))
    ) {
      return false;
    }
    return true;
  });

  const valueField =
    definition.value_field ??
    (metric.stat_type === "mean" && ["sum", "avg", "p95", "p99"].includes(definition.aggregation)
      ? "value"
      : undefined);
  let observations: number[] = [];
  if (valueField) {
    observations = numeratorEvents
      .map((event) => resolveValueField(event, valueField))
      .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
    if (
      typeof definition.winsorize_percentile === "number" &&
      definition.winsorize_percentile > 0 &&
      definition.winsorize_percentile < 1
    ) {
      observations = winsorizeValues(observations, definition.winsorize_percentile);
    }
  }

  let numeratorValue: number | null = null;
  switch (definition.aggregation) {
    case "count":
      numeratorValue = numeratorEvents.length;
      break;
    case "distinct_unit":
      numeratorValue = new Set(numeratorEvents.map((event) => event.unit_id)).size;
      break;
    case "distinct_session":
      numeratorValue = new Set(numeratorEvents.map(denominatorSample)).size;
      break;
    case "sum":
      numeratorValue = observations.reduce((sum, value) => sum + value, 0);
      break;
    case "avg":
      numeratorValue = observations.length > 0 ? mean(observations) : null;
      break;
    case "p95":
      numeratorValue = percentileValue(observations, 95);
      break;
    case "p99":
      numeratorValue = percentileValue(observations, 99);
      break;
    default:
      numeratorValue = null;
  }

  const denominatorFiltered = (event: NormalizedExperimentEvent) =>
    !definition.denominator_filters ||
    definition.denominator_filters.every((filter) => matchesCustomFilter(event, filter));

  let denominatorEvents: NormalizedExperimentEvent[];
  if (definition.denominator_event) {
    denominatorEvents = bucket.allEvents.filter(
      (event) =>
        eventMatchesTelemetryName(event, definition.denominator_event!) &&
        denominatorFiltered(event),
    );
  } else if (definition.denominator_mode === "event_count") {
    denominatorEvents = numeratorEvents;
  } else {
    denominatorEvents = bucket.exposureEvents.filter(denominatorFiltered);
  }

  let denominatorCount: number;
  switch (definition.denominator_mode) {
    case "exposures":
    case "event_count":
      denominatorCount = denominatorEvents.length;
      break;
    case "units":
      denominatorCount = new Set(denominatorEvents.map((event) => event.unit_id)).size;
      break;
    case "sessions":
      denominatorCount = new Set(denominatorEvents.map(denominatorSample)).size;
      break;
    default:
      denominatorCount = denominatorEvents.length;
  }

  if (metric.stat_type === "proportion") {
    let successes = numeratorValue ?? 0;
    if (definition.aggregation === "sum") successes = numeratorValue ?? 0;
    else if (definition.aggregation === "avg" || definition.aggregation === "p95" || definition.aggregation === "p99") {
      successes = numeratorEvents.length;
    }
    const value =
      denominatorCount > 0 && Number.isFinite(successes)
        ? successes / denominatorCount
        : null;
    return {
      value,
      numeratorCount: successes,
      denominatorCount,
      test: "proportion",
      count: successes,
    };
  }

  if (metric.stat_type === "percentile") {
    const materialized = observations.length > 0
      ? observations
      : numeratorEvents
          .map((event) => resolveValueField(event, "latency_ms"))
          .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
    const value = percentileValue(materialized, definition.aggregation === "p99" ? 99 : 95);
    return {
      value,
      denominatorCount,
      observations: materialized,
      test: "percentile",
      count: materialized.length,
    };
  }

  if (metric.stat_type === "mean") {
    let value: number | null = null;
    let statsObservations = observations;
    if (definition.aggregation === "sum" || definition.aggregation === "avg") {
      const total =
        definition.aggregation === "avg"
          ? observations.length > 0
            ? mean(observations) * observations.length
            : null
          : numeratorValue;
      if (total === null) {
        value = null;
      } else if (definition.denominator_mode === "event_count" && !definition.denominator_event) {
        value = definition.aggregation === "avg" ? (observations.length ? total / observations.length : null) : total;
      } else {
        value = denominatorCount > 0 ? total / denominatorCount : null;
        statsObservations = buildGroupedObservations(
          bucket,
          numeratorEvents,
          observations,
          definition.denominator_mode,
        );
      }
      if (definition.aggregation === "sum" && definition.denominator_mode === "event_count" && !definition.denominator_event) {
        statsObservations = observations;
      }
    } else if (definition.aggregation === "p95" || definition.aggregation === "p99") {
      value = percentileValue(
        observations,
        definition.aggregation === "p99" ? 99 : 95,
      );
    } else {
      value = numeratorValue;
    }
    if (definition.aggregation === "avg" && definition.denominator_mode === "event_count" && !definition.denominator_event) {
      statsObservations = observations;
    }
    return {
      value,
      denominatorCount,
      observations: statsObservations,
      test: "mean",
      count: observations.length,
    };
  }

  return {
    value: numeratorValue,
    denominatorCount,
    observations,
    test: "none",
    count: numeratorEvents.length,
  };
}

/* ------------------------------------------------------------------ */
/* Built-in metric evaluation                                          */
/* ------------------------------------------------------------------ */

function evaluateBuiltinForBucket(
  metricKey: string,
  bucket: VariantBucket,
  aiVariant: AiAnswerVariantAnalysis | undefined,
  userCohorts?: Map<string, string>,
): RawMetricVariant {
  const exposures = bucket.exposures;
  const proportion = (
    successes: number,
    denominator: number,
    valueOverride?: number | null,
  ): RawMetricVariant => ({
    value:
      valueOverride !== undefined
        ? valueOverride
        : denominator > 0
          ? successes / denominator
          : null,
    numeratorCount: successes,
    denominatorCount: denominator,
    test: "proportion",
    count: successes,
  });
  switch (metricKey) {
    case "ctr":
      return proportion(bucket.clicks, exposures);
    case "conversion_rate":
      return proportion(bucket.conversions, exposures);
    case "first_click_mrr": {
      const values = bucket.firstClickRanks.map((rank) => 1 / rank);
      return {
        value: values.length > 0 ? mean(values) : 0,
        observations: values,
        test: "mean",
        count: values.length,
      };
    }
    case "gmv_per_search": {
      const finiteConversions: Array<{ event: NormalizedExperimentEvent; value: number }> = [];
      for (const event of bucket.conversionEvents) {
        if (typeof event.value === "number" && Number.isFinite(event.value)) {
          finiteConversions.push({ event, value: event.value });
        }
      }
      // Winsorize long-tail conversion values at the 99th percentile before Welch's t-test.
      const winsorizedValues = winsorizeValues(
        finiteConversions.map((entry) => entry.value),
        0.99,
      );
      const winsorizedTotal = winsorizedValues.reduce((sum, value) => sum + value, 0);
      const value = exposures > 0 ? winsorizedTotal / exposures : null;
      const observations: number[] = [];
      if (exposures > 0) {
        const exposureByUnit = new Map<string, number>();
        for (const event of bucket.exposureEvents) {
          exposureByUnit.set(event.unit_id, (exposureByUnit.get(event.unit_id) ?? 0) + 1);
        }
        const conversionByUnit = new Map<string, number>();
        finiteConversions.forEach((entry, index) => {
          conversionByUnit.set(
            entry.event.unit_id,
            (conversionByUnit.get(entry.event.unit_id) ?? 0) + (winsorizedValues[index] ?? 0),
          );
        });
        for (const event of bucket.exposureEvents) {
          const count = exposureByUnit.get(event.unit_id) ?? 1;
          observations.push((conversionByUnit.get(event.unit_id) ?? 0) / count);
        }
        const assigned = observations.reduce((sum, entry) => sum + entry, 0);
        const diff = winsorizedTotal - assigned;
        if (Math.abs(diff) > 1e-9 && observations.length > 0) {
          observations[0] = (observations[0] ?? 0) + diff;
        }
      }
      return {
        value,
        denominatorCount: exposures,
        observations,
        test: "mean",
        count: exposures,
      };
    }
    case "zero_result_rate":
      return proportion(bucket.zeroResults, exposures);
    case "no_click_rate": {
      const clickedKeys = new Set<string>();
      for (const event of bucket.clickEvents) {
        clickedKeys.add(event.trace_id ?? event.unit_id);
      }
      let noClick = 0;
      for (const event of bucket.exposureEvents) {
        const key = event.trace_id ?? event.unit_id;
        if (!clickedKeys.has(key)) noClick += 1;
      }
      if (bucket.exposureEvents.length === 0) {
        noClick = Math.max(0, exposures - bucket.clicks);
      }
      return proportion(noClick, exposures);
    }
    case "rewrite_rate":
      return proportion(bucket.rewriteHits, exposures);
    case "p95_latency_ms": {
      const value = percentileValue(bucket.latencies, 95);
      return {
        value,
        observations: bucket.latencies,
        test: "percentile",
        count: bucket.latencies.length,
      };
    }
    case "error_rate":
      return proportion(bucket.errors, exposures);
    case "session_resolution_rate": {
      if (!aiVariant || aiVariant.ai_sessions <= 0) {
        return { value: null, numeratorCount: 0, denominatorCount: 0, test: "proportion", count: 0 };
      }
      return proportion(
        aiVariant.solved_sessions,
        aiVariant.ai_sessions,
        aiVariant.session_resolution_rate,
      );
    }
    case "query_reformulation_rate": {
      if (!aiVariant || aiVariant.ai_sessions <= 0) {
        return { value: null, numeratorCount: 0, denominatorCount: 0, test: "proportion", count: 0 };
      }
      return proportion(
        aiVariant.ref_sessions,
        aiVariant.ai_sessions,
        aiVariant.query_reformulation_rate,
      );
    }
    case "ai_explicit_positive_rate": {
      const total = aiVariant ? aiVariant.up_count + aiVariant.down_count : 0;
      return proportion(aiVariant?.up_count ?? 0, total, aiVariant?.explicit_positive_rate ?? null);
    }
    case "ai_citation_ctr": {
      const total = aiVariant?.ai_impressions ?? 0;
      return proportion(
        aiVariant?.citation_clicks ?? 0,
        total,
        total > 0 ? (aiVariant?.citation_clicks ?? 0) / total : null,
      );
    }
    case "ai_trigger_rate": {
      const total = aiVariant?.searches ?? 0;
      return proportion(
        aiVariant?.ai_impressions ?? 0,
        total,
        aiVariant?.trigger_rate ?? null,
      );
    }
    case "ai_abstain_rate": {
      const total = aiVariant?.total_ai_impressions ?? 0;
      return proportion(
        aiVariant?.ai_abstained_impressions ?? 0,
        total,
        total > 0 ? (aiVariant?.ai_abstained_impressions ?? 0) / total : null,
      );
    }
    case "ai_p95_ttft_ms": {
      const values = aiVariant?.ttfts ?? [];
      return {
        value: percentileValue(values, 95),
        observations: values,
        test: "percentile",
        count: values.length,
      };
    }
    case "ai_avg_cost_usd": {
      const values = aiVariant?.costs ?? [];
      return {
        value: values.length > 0 ? mean(values) : null,
        observations: values,
        test: "mean",
        count: values.length,
      };
    }
    case "profile_fallback_rate": {
      let reported = 0;
      let fallback = 0;
      for (const ev of bucket.allEvents) {
        const ps = ev.props.profile_status ?? ev.context.profile_status;
        if (ps === "hit" || ps === "miss" || ps === "timeout_fallback") {
          reported += 1;
          if (ps === "timeout_fallback") fallback += 1;
        }
      }
      return proportion(fallback, reported);
    }
    case "cold_start_ctr_drop":
    case "cold_start_cvr_drop": {
      let coldExp = 0;
      let coldNum = 0;
      const isConv = metricKey === "cold_start_cvr_drop";
      for (const ev of bucket.allEvents) {
        if (!isColdStartEvent(ev, userCohorts)) continue;
        if (ev.event_name === "exposure") coldExp += 1;
        else if (ev.event_name === (isConv ? "conversion" : "click")) coldNum += 1;
      }
      return proportion(coldNum, coldExp);
    }
    case "top20_exposure_concentration": {
      const counts = new Map<string, number>();
      let total = 0;
      for (const ev of bucket.exposureEvents) {
        if (!ev.item_id) continue;
        counts.set(ev.item_id, (counts.get(ev.item_id) ?? 0) + 1);
        total += 1;
      }
      if (total === 0) return { value: null, test: "proportion", count: 0 };
      const top20 = [...counts.values()].sort((a, b) => b - a).slice(0, 20).reduce((sum, n) => sum + n, 0);
      return proportion(top20, total);
    }
    case "anti_siphoning_health":
      return { value: null, test: "none" };
    default:
      return { value: null, test: "none" };
  }
}

function computeRawMetricForBucket(
  metric: ExperimentMetric,
  bucket: VariantBucket,
  aiVariant?: AiAnswerVariantAnalysis,
  userCohorts?: Map<string, string>,
): RawMetricVariant {
  if (metric.source_kind === "builtin") {
    return evaluateBuiltinForBucket(metric.metric_key, bucket, aiVariant, userCohorts);
  }
  const definition = metric.definition as unknown as CustomMetricDefinition;
  if (
    !definition ||
    typeof definition !== "object" ||
    typeof definition.numerator_event !== "string" ||
    typeof definition.aggregation !== "string" ||
    typeof definition.denominator_mode !== "string"
  ) {
    return { value: null, test: "none" };
  }
  return evaluateCustomDefinitionForBucket(metric, definition, bucket);
}

/* ------------------------------------------------------------------ */
/* Metric result assembly                                              */
/* ------------------------------------------------------------------ */

export interface ExperimentMetricVariantResult {
  variant_key: string;
  is_control: boolean;
  exposures: number;
  count: number | null;
  value: number | null;
  control_value: number | null;
  lift: number | null;
  relative_lift: number | null;
  std: number | null;
  ci_low: number | null;
  ci_high: number | null;
  relative_lift_ci_low: number | null;
  relative_lift_ci_high: number | null;
  z: number | null;
  t: number | null;
  df: number | null;
  p_value: number | null;
  significant: boolean;
  direction: "up" | "down" | "flat" | "control";
  significance: MetricSignificance;
}

export type ExperimentMetricRole = "primary" | "secondary" | "guardrail";

export interface ExperimentMetricResult {
  metric_key: string;
  name: string;
  source_kind: MetricSourceKind;
  capability_scope: MetricCapabilityScope;
  category: MetricCategory;
  stat_type: MetricStatType;
  unit_scope: MetricUnitScope;
  direction: MetricDirection;
  value_format: MetricValueFormat;
  role: ExperimentMetricRole;
  variants: ExperimentMetricVariantResult[];
}

function directionOf(value: number | null, controlValue: number | null): "up" | "down" | "flat" {
  if (value === null || controlValue === null) return "flat";
  if (value > controlValue) return "up";
  if (value < controlValue) return "down";
  return "flat";
}

function isPositiveDirection(
  direction: "up" | "down" | "flat",
  metricDirection: MetricDirection,
): boolean {
  if (metricDirection === "lower_is_better") return direction === "down";
  return direction === "up";
}

function buildMetricResult(
  metric: ExperimentMetric,
  role: ExperimentMetricRole,
  variants: MetricVariantContext[],
  buckets: Map<string, VariantBucket>,
  rawByVariant: Map<string, RawMetricVariant>,
  alpha: number,
): ExperimentMetricResult {
  const controlVariant = variants.find((variant) => variant.is_control) ?? variants[0] ?? null;
  const controlKey = controlVariant?.variant_key ?? null;
  const controlRaw = controlKey ? rawByVariant.get(controlKey) : undefined;
  const controlValue = controlRaw?.value ?? null;
  const variantResults: ExperimentMetricVariantResult[] = [];
  for (const variant of variants) {
    const raw = rawByVariant.get(variant.variant_key);
    const value = raw?.value ?? null;
    const bucket = buckets.get(variant.variant_key);
    const exposures = bucket?.exposures ?? 0;
    const isControl = variant.variant_key === controlKey;
    if (isControl) {
      variantResults.push({
        variant_key: variant.variant_key,
        is_control: true,
        exposures,
        count: raw?.count ?? null,
        value,
        control_value: value,
        lift: 0,
        relative_lift: 0,
        std:
          controlRaw?.observations && controlRaw.observations.length > 1
            ? Math.sqrt(sampleVariance(controlRaw.observations))
            : null,
        ci_low: null,
        ci_high: null,
        relative_lift_ci_low: null,
        relative_lift_ci_high: null,
        z: null,
        t: null,
        df: null,
        p_value: null,
        significant: false,
        direction: "control",
        significance: "control",
      });
      continue;
    }
    const direction = directionOf(value, controlValue);
    const lift =
      value !== null && controlValue !== null ? value - controlValue : null;
    const relativeLift =
      lift !== null && controlValue !== null && controlValue > 0 ? lift / controlValue : null;
    const base = {
      variant_key: variant.variant_key,
      is_control: false,
      exposures,
      count: raw?.count ?? null,
      value,
      control_value: controlValue,
      lift,
      relative_lift: relativeLift,
      std:
        raw?.observations && raw.observations.length > 1
          ? Math.sqrt(sampleVariance(raw.observations))
          : null,
    };
    if (!raw || !controlRaw || value === null || controlValue === null || raw.test === "none") {
      variantResults.push({
        ...base,
        ci_low: null,
        ci_high: null,
        relative_lift_ci_low: null,
        relative_lift_ci_high: null,
        z: null,
        t: null,
        df: null,
        p_value: null,
        significant: false,
        direction,
        significance: value === null || controlValue === null ? "insufficient_sample" : "not_significant",
      });
      continue;
    }
    if (raw.test === "proportion") {
      const nC = controlRaw.denominatorCount ?? 0;
      const nT = raw.denominatorCount ?? 0;
      const successesC = controlRaw.numeratorCount ?? 0;
      const successesT = raw.numeratorCount ?? 0;
      if (nC <= 0 || nT <= 0 || successesC < 0 || successesT < 0) {
        variantResults.push({
          ...base,
          ci_low: null,
          ci_high: null,
          relative_lift_ci_low: null,
          relative_lift_ci_high: null,
          z: null,
          t: null,
          df: null,
          p_value: null,
          significant: false,
          direction,
          significance: "insufficient_sample",
        });
        continue;
      }
      if (
        Math.min(nC, nT) < MIN_METRIC_SAMPLE_PER_ARM ||
        value === null ||
        controlValue === null
      ) {
        if (value === null || controlValue === null) {
          variantResults.push({
            ...base,
            ci_low: null,
            ci_high: null,
            relative_lift_ci_low: null,
            relative_lift_ci_high: null,
            z: null,
            t: null,
            df: null,
            p_value: null,
            significant: false,
            direction,
            significance: "insufficient_sample",
          });
          continue;
        }
        const test = zTestTwoProps(
          successesC / nC,
          nC,
          successesT / nT,
          nT,
        );
        variantResults.push({
          ...base,
          ci_low: null,
          ci_high: null,
          relative_lift_ci_low: null,
          relative_lift_ci_high: null,
          z: test.z,
          t: null,
          df: null,
          p_value: test.p,
          significant: false,
          direction,
          significance: "insufficient_sample",
        });
        continue;
      }
      const controlRate = successesC / nC;
      const rateValue = successesT / nT;
      const test = zTestTwoProps(controlRate, nC, rateValue, nT);
      const ci = proportionsDiffCi(controlRate, nC, rateValue, nT);
      const significant = Number.isFinite(test.p) && test.p < alpha;
      const positive = isPositiveDirection(direction, metric.direction);
      const significance: MetricSignificance = significant
        ? positive
          ? "significant_positive"
          : "significant_negative"
        : "not_significant";
      const resolvedLift = rateValue - controlRate;
      const resolvedRelative =
        controlRate > 0 ? resolvedLift / controlRate : relativeLift;
      variantResults.push({
        ...base,
        lift: resolvedLift,
        relative_lift: resolvedRelative,
        ci_low: ci ? ci.low : null,
        ci_high: ci ? ci.high : null,
        relative_lift_ci_low:
          ci && controlRate > 0 ? ci.low / controlRate : null,
        relative_lift_ci_high:
          ci && controlRate > 0 ? ci.high / controlRate : null,
        z: test.z,
        t: null,
        df: null,
        p_value: test.p,
        significant,
        direction,
        significance,
      });
      continue;
    }
    // mean / percentile
    const observationsC = controlRaw.observations ?? [];
    const observationsT = raw.observations ?? [];
    if (observationsC.length < 2 || observationsT.length < 2) {
      variantResults.push({
        ...base,
        ci_low: null,
        ci_high: null,
        relative_lift_ci_low: null,
        relative_lift_ci_high: null,
        z: null,
        t: null,
        df: null,
        p_value: null,
        significant: false,
        direction,
        significance: "insufficient_sample",
      });
      continue;
    }
    const test = welchTTest(
      mean(observationsC),
      sampleVariance(observationsC),
      observationsC.length,
      mean(observationsT),
      sampleVariance(observationsT),
      observationsT.length,
      alpha,
    );
    const significant = Number.isFinite(test.p) && test.p < alpha;
    const positive = isPositiveDirection(direction, metric.direction);
    const significance: MetricSignificance = significant
      ? positive
        ? "significant_positive"
        : "significant_negative"
      : "not_significant";
    const resolvedLift =
      value !== null && controlValue !== null ? value - controlValue : lift;
    const resolvedRelative =
      resolvedLift !== null && controlValue !== null && controlValue > 0
        ? resolvedLift / controlValue
        : relativeLift;
    variantResults.push({
      ...base,
      lift: resolvedLift,
      relative_lift: resolvedRelative,
      ci_low: test.ci_low,
      ci_high: test.ci_high,
      relative_lift_ci_low:
        test.ci_low !== null && controlValue !== null && controlValue > 0
          ? test.ci_low / controlValue
          : null,
      relative_lift_ci_high:
        test.ci_high !== null && controlValue !== null && controlValue > 0
          ? test.ci_high / controlValue
          : null,
      z: null,
      t: test.t,
      df: test.df,
      p_value: test.p,
      significant,
      direction,
      significance,
    });
  }
  return {
    metric_key: metric.metric_key,
    name: metric.name,
    source_kind: metric.source_kind,
    capability_scope: metric.capability_scope,
    category: metric.category,
    stat_type: metric.stat_type,
    unit_scope: metric.unit_scope,
    direction: metric.direction,
    value_format: metric.value_format,
    role,
    variants: variantResults,
  };
}

export function computeMetricResultForCatalog(
  metric: ExperimentMetric,
  role: ExperimentMetricRole,
  variants: MetricVariantContext[],
  buckets: Map<string, VariantBucket>,
  aiAnalysis: AiAnswerAnalysis | undefined,
  alpha = 0.05,
  userCohorts?: Map<string, string>,
): ExperimentMetricResult {
  const rawByVariant = new Map<string, RawMetricVariant>();
  for (const variant of variants) {
    const bucket = buckets.get(variant.variant_key);
    if (!bucket) continue;
    const aiVariant = aiAnalysis?.variants.find(
      (entry) => entry.variant_key === variant.variant_key,
    );
    rawByVariant.set(
      variant.variant_key,
      computeRawMetricForBucket(metric, bucket, aiVariant, userCohorts),
    );
  }
  return buildMetricResult(metric, role, variants, buckets, rawByVariant, alpha);
}

/* ------------------------------------------------------------------ */
/* Guardrail evaluation                                                */
/* ------------------------------------------------------------------ */

export interface ExperimentGuardrailVariantResult {
  variant_key: string;
  is_control: boolean;
  exposures: number;
  samples: number;
  value: number | null;
  control_value: number | null;
  breached: boolean;
  insufficient_sample: boolean;
  reason: string | null;
  min_sample_met?: boolean;
}

export interface ExperimentGuardrailResult {
  metric_key: string;
  name: string;
  operator: GuardrailOperator;
  threshold: number | null;
  severity: GuardrailSeverity;
  min_sample_per_arm: number;
  breached: boolean;
  insufficient_sample: boolean;
  min_sample_met?: boolean;
  variants: ExperimentGuardrailVariantResult[];
  breaching_variants: string[];
}

export interface LegacyGuardrailFields {
  guardrail_configs?: ExperimentGuardrailRule[] | null;
  guardrail_zero_result_max?: number | null;
  guardrail_p95_latency_max_ms?: number | null;
  guardrail_ctr_drop_max_rel?: number | null;
  guardrail_error_rate_max?: number | null;
}

export function parseGuardrailConfigsJson(raw: string | null | undefined): ExperimentGuardrailRule[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((entry) => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
        const record = entry as Record<string, unknown>;
        if (typeof record.metric_key !== "string" || record.metric_key.trim() === "") return null;
        if (
          record.operator !== "max" &&
          record.operator !== "min" &&
          record.operator !== "relative_drop_max" &&
          record.operator !== "relative_rise_max" &&
          record.operator !== "anti_siphoning"
        ) {
          return null;
        }
        if (record.severity !== "critical" && record.severity !== "warning") return null;
        const threshold =
          typeof record.threshold === "number" && Number.isFinite(record.threshold)
            ? record.threshold
            : null;
        const minSample =
          typeof record.min_sample_per_arm === "number" &&
          Number.isInteger(record.min_sample_per_arm) &&
          record.min_sample_per_arm >= 0
            ? record.min_sample_per_arm
            : 50;
        return {
          metric_key: record.metric_key.trim(),
          operator: record.operator as GuardrailOperator,
          threshold,
          severity: record.severity as GuardrailSeverity,
          min_sample_per_arm: minSample,
        };
      })
      .filter((entry): entry is ExperimentGuardrailRule => entry !== null);
  } catch {
    return [];
  }
}

export function resolveExperimentGuardrailRules(
  fields: LegacyGuardrailFields,
): ExperimentGuardrailRule[] {
  const structured = fields.guardrail_configs ?? [];
  if (structured.length > 0) return structured;
  const converted: ExperimentGuardrailRule[] = [];
  if (fields.guardrail_zero_result_max !== null && fields.guardrail_zero_result_max !== undefined) {
    converted.push({
      metric_key: "zero_result_rate",
      operator: "max",
      threshold: fields.guardrail_zero_result_max,
      severity: "critical",
      min_sample_per_arm: 0,
    });
  }
  if (
    fields.guardrail_p95_latency_max_ms !== null &&
    fields.guardrail_p95_latency_max_ms !== undefined
  ) {
    converted.push({
      metric_key: "p95_latency_ms",
      operator: "max",
      threshold: fields.guardrail_p95_latency_max_ms,
      severity: "critical",
      min_sample_per_arm: 0,
    });
  }
  if (
    fields.guardrail_ctr_drop_max_rel !== null &&
    fields.guardrail_ctr_drop_max_rel !== undefined
  ) {
    converted.push({
      metric_key: "ctr",
      operator: "relative_drop_max",
      threshold: fields.guardrail_ctr_drop_max_rel,
      severity: "critical",
      min_sample_per_arm: 0,
    });
  }
  if (
    fields.guardrail_error_rate_max !== null &&
    fields.guardrail_error_rate_max !== undefined
  ) {
    converted.push({
      metric_key: "error_rate",
      operator: "max",
      threshold: fields.guardrail_error_rate_max,
      severity: "critical",
      min_sample_per_arm: 0,
    });
  }
  return converted;
}

export interface EvaluateGuardrailInput {
  rules: ExperimentGuardrailRule[];
  metricsByKey: Map<string, ExperimentMetric>;
  metricResults: Map<string, ExperimentMetricResult>;
  buckets: Map<string, VariantBucket>;
  aiAnalysis: AiAnswerAnalysis | undefined;
  variants: MetricVariantContext[];
  alpha?: number;
  userCohorts?: Map<string, string>;
}

export function evaluateGuardrailRules(
  input: EvaluateGuardrailInput,
): ExperimentGuardrailResult[] {
  const controlVariant = input.variants.find((variant) => variant.is_control) ?? input.variants[0];
  const controlKey = controlVariant?.variant_key ?? null;
  const controlBucket = controlKey ? input.buckets.get(controlKey) : undefined;
  const results: ExperimentGuardrailResult[] = [];
  for (const rule of input.rules) {
    const metric = input.metricsByKey.get(rule.metric_key);
    const metricResult = input.metricResults.get(rule.metric_key);
    const variantResults: ExperimentGuardrailVariantResult[] = [];
    const breaching: string[] = [];
    let anyInsufficient = false;
    const controlValue = metricResult?.variants.find(
      (entry) => entry.variant_key === controlKey,
    )?.value ?? null;
    for (const variant of input.variants) {
      const bucket = input.buckets.get(variant.variant_key);
      const exposures = bucket?.exposures ?? 0;
      const isControl = variant.variant_key === controlKey;
      const variantMetric = metricResult?.variants.find(
        (entry) => entry.variant_key === variant.variant_key,
      );
      let value = variantMetric?.value ?? null;
      let effectiveControlValue = controlValue;
      let breached = false;
      let insufficient = false;
      let reason: string | null = null;
      const minSample = rule.min_sample_per_arm;
      if (minSample > 0) {
        const controlSamples = controlBucket?.exposures ?? 0;
        if (isControl) {
          insufficient = exposures < minSample;
        } else if (exposures < minSample || controlSamples < minSample) {
          insufficient = true;
        }
      }
      if (rule.operator === "anti_siphoning") {
        const verdict = input.aiAnalysis?.anti_siphoning.verdict ?? "insufficient_data";
        if (isControl) {
          value = null;
        } else if (verdict === "insufficient_data") {
          insufficient = true;
          value = null;
        } else {
          value = verdict === "net_positive_zero_click" ? 1 : verdict === "neutral" ? 0 : -1;
          if (!insufficient && verdict === "siphoning_warning") {
            breached = true;
            reason = "anti-siphoning warning: CVR/CTR declined without compensating resolution or GMV lift";
          }
        }
      } else if (!insufficient) {
        if (rule.operator === "max") {
          if (value !== null && rule.threshold !== null && value > rule.threshold) {
            breached = true;
            reason = `${rule.metric_key} ${value.toFixed(4)} > ${rule.threshold}`;
          }
        } else if (rule.operator === "min") {
          if (value !== null && rule.threshold !== null && value < rule.threshold) {
            breached = true;
            reason = `${rule.metric_key} ${value.toFixed(4)} < ${rule.threshold}`;
          }
        } else if (rule.operator === "relative_drop_max") {
          if (
            rule.metric_key === "cold_start_ctr_drop" ||
            rule.metric_key === "cold_start_cvr_drop"
          ) {
            const kind = rule.metric_key === "cold_start_cvr_drop" ? "conversion" : "click";
            const coldStats = (b: VariantBucket | undefined) => {
              let exp = 0;
              let num = 0;
              for (const ev of b?.allEvents ?? []) {
                if (!isColdStartEvent(ev, input.userCohorts)) continue;
                if (ev.event_name === "exposure") exp += 1;
                else if (ev.event_name === kind) num += 1;
              }
              return { exp, rate: exp > 0 ? num / exp : null };
            };
            const csVar = coldStats(bucket);
            const csCtrl = coldStats(controlBucket);
            value = csVar.rate;
            effectiveControlValue = csCtrl.rate;
            const minColdExp = Math.max(1, rule.min_sample_per_arm);
            if (csVar.exp < minColdExp || csCtrl.exp < minColdExp || csCtrl.rate === null || csCtrl.rate <= 0 || value === null) {
              insufficient = true;
              reason = "insufficient cold-start sample";
            } else if (!isControl && rule.threshold !== null) {
              const drop = (csCtrl.rate - value) / csCtrl.rate;
              const zRes = zTestTwoProps(csCtrl.rate, csCtrl.exp, value, csVar.exp);
              const alpha = input.alpha ?? 0.05;
              if (drop > rule.threshold && zRes.p < alpha) {
                breached = true;
                reason = `${rule.metric_key} cold-start relative drop ${(drop * 100).toFixed(2)}% > ${(rule.threshold * 100).toFixed(2)}% (p=${zRes.p.toFixed(4)})`;
              } else if (drop > rule.threshold) {
                reason = `${rule.metric_key} drop ${(drop * 100).toFixed(2)}% is not statistically significant (p=${zRes.p.toFixed(4)})`;
              }
            }
          } else if (
            !isControl &&
            value !== null &&
            controlValue !== null &&
            controlValue > 0 &&
            rule.threshold !== null
          ) {
            const drop = (controlValue - value) / controlValue;
            if (drop > rule.threshold) {
              breached = true;
              reason = `${rule.metric_key} relative drop ${(drop * 100).toFixed(2)}% > ${(rule.threshold * 100).toFixed(2)}%`;
            }
          }
        } else if (rule.operator === "relative_rise_max") {
          if (
            !isControl &&
            value !== null &&
            controlValue !== null &&
            controlValue > 0 &&
            rule.threshold !== null
          ) {
            const rise = (value - controlValue) / controlValue;
            if (rise > rule.threshold) {
              breached = true;
              reason = `${rule.metric_key} relative rise ${(rise * 100).toFixed(2)}% > ${(rule.threshold * 100).toFixed(2)}%`;
            }
          }
        }
      }
      if (isControl) breached = false;
      if (breached) breaching.push(variant.variant_key);
      if (insufficient) anyInsufficient = true;
      variantResults.push({
        variant_key: variant.variant_key,
        is_control: isControl,
        exposures,
        samples: exposures,
        value,
        control_value: effectiveControlValue,
        breached,
        insufficient_sample: insufficient,
        min_sample_met: !insufficient,
        reason,
      });
    }
    results.push({
      metric_key: rule.metric_key,
      name: metric?.name ?? rule.metric_key,
      operator: rule.operator,
      threshold: rule.threshold,
      severity: rule.severity,
      min_sample_per_arm: rule.min_sample_per_arm,
      breached: breaching.length > 0,
      insufficient_sample: anyInsufficient,
      min_sample_met: !anyInsufficient,
      variants: variantResults,
      breaching_variants: breaching,
    });
  }
  return results;
}

/* ------------------------------------------------------------------ */
/* Diagnostic slices                                                   */
/* ------------------------------------------------------------------ */

export type DiagnosticSliceDimension = "query_bucket" | "ai_answer_state" | "qu_state";

export interface DiagnosticSliceRow {
  dimension: DiagnosticSliceDimension;
  slice: string;
  variant_key: string;
  is_control: boolean;
  exposures: number;
  clicks: number;
  conversions: number;
  zero_results: number;
  ctr: number;
  cvr: number;
  first_click_mrr: number;
  zero_result_rate: number;
  rewrite_rate: number;
  p95_latency_ms: number | null;
  core_metric_value: number | null;
}

export interface DiagnosticSlicesResult {
  query_bucket: DiagnosticSliceRow[];
  ai_answer_state?: DiagnosticSliceRow[];
  qu_state?: DiagnosticSliceRow[];
}

function sliceRowForBucket(
  dimension: DiagnosticSliceDimension,
  slice: string,
  metric: ExperimentMetric | null,
  bucket: VariantBucket,
  aiAnalysis: AiAnswerAnalysis | undefined,
): DiagnosticSliceRow {
  const firstClickMrr =
    bucket.firstClickRanks.length > 0
      ? bucket.firstClickRanks.reduce((sum, rank) => sum + 1 / rank, 0) /
        bucket.firstClickRanks.length
      : 0;
  const aiVariant = aiAnalysis?.variants.find(
    (entry) => entry.variant_key === bucket.variant_key,
  );
  const coreValue = metric
    ? computeRawMetricForBucket(metric, bucket, aiVariant).value
    : null;
  return {
    dimension,
    slice,
    variant_key: bucket.variant_key,
    is_control: bucket.is_control,
    exposures: bucket.exposures,
    clicks: bucket.clicks,
    conversions: bucket.conversions,
    zero_results: bucket.zeroResults,
    ctr: bucket.exposures > 0 ? bucket.clicks / bucket.exposures : 0,
    cvr: bucket.exposures > 0 ? bucket.conversions / bucket.exposures : 0,
    first_click_mrr: firstClickMrr,
    zero_result_rate:
      bucket.exposures > 0 ? bucket.zeroResults / bucket.exposures : 0,
    rewrite_rate:
      bucket.exposures > 0 ? bucket.rewriteHits / bucket.exposures : 0,
    p95_latency_ms: percentileValue(bucket.latencies, 95),
    core_metric_value: coreValue,
  };
}

export interface BuildDiagnosticSlicesInput {
  events: NormalizedExperimentEvent[];
  variants: MetricVariantContext[];
  primaryMetric: ExperimentMetric | null;
  aiAnalysis: AiAnswerAnalysis | undefined;
  aiCapabilityEnabled: boolean;
}

export function buildDiagnosticSlices(
  input: BuildDiagnosticSlicesInput,
): DiagnosticSlicesResult {
  const { events, variants, primaryMetric, aiAnalysis, aiCapabilityEnabled } = input;
  const result: DiagnosticSlicesResult = { query_bucket: [] };

  const buildDimension = (
    dimension: DiagnosticSliceDimension,
    sliceOrder: string[],
    classify: (event: NormalizedExperimentEvent) => string | null,
  ): DiagnosticSliceRow[] => {
    const rows: DiagnosticSliceRow[] = [];
    for (const slice of sliceOrder) {
      const sliceEvents = events.filter((event) => classify(event) === slice);
      if (sliceEvents.length === 0) continue;
      const buckets = buildVariantBuckets(sliceEvents, variants);
      const sliceAi = computeAiAnswerAnalysis(sliceEvents, variants, null);
      for (const variant of variants) {
        const bucket = buckets.get(variant.variant_key);
        if (!bucket || (bucket.exposures === 0 && bucket.allEvents.length === 0)) continue;
        rows.push(
          sliceRowForBucket(dimension, slice, primaryMetric, bucket, sliceAi),
        );
      }
    }
    return rows;
  };

  result.query_bucket = buildDimension(
    "query_bucket",
    ["head", "torso", "tail"],
    (event) => event.query_bucket,
  );

  const hasAiState = events.some((event) => event.raw_event_name.startsWith("ai_answer_"));
  if (aiCapabilityEnabled || hasAiState) {
    const aiStateBySession = new Map<string, "triggered" | "abstained">();
    for (const event of events) {
      if (event.raw_event_name !== "ai_answer_impression") continue;
      const key = `${event.variant_key ?? ""}:${event.session_id ?? event.unit_id}`;
      const next = event.props.abstained === true ? "abstained" : "triggered";
      const existing = aiStateBySession.get(key);
      if (existing !== "triggered") aiStateBySession.set(key, next);
    }
    result.ai_answer_state = buildDimension(
      "ai_answer_state",
      ["triggered", "abstained", "none"],
      (event) => {
        const key = `${event.variant_key ?? ""}:${event.session_id ?? event.unit_id}`;
        return aiStateBySession.get(key) ?? "none";
      },
    );
  }

  const hasQuState = events.some(
    (event) =>
      event.rewritten !== null ||
      event.qu_filtered !== null ||
      event.props.rewritten !== undefined ||
      event.props.qu_filtered !== undefined,
  );
  if (hasQuState) {
    result.qu_state = buildDimension(
      "qu_state",
      ["qu_rewritten_or_filtered", "raw_query"],
      (event) =>
        event.rewritten === 1 || event.qu_filtered === true
          ? "qu_rewritten_or_filtered"
          : "raw_query",
    );
  }
  return result;
}
