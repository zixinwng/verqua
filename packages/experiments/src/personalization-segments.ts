import type { PlatformDatabase } from "@verqua/platform";
import { computeUserIdHash } from "@verqua/shared";
import { welchTTest } from "./stats.js";
import type { NormalizedExperimentEvent } from "./events.js";

export type PersonalizationSliceDimension =
  | "user_maturity"
  | "profile_coverage"
  | "query_intent";

export interface SliceSignificance {
  p_value: number;
  ci95_low: number | null;
  ci95_high: number | null;
  significant: boolean;
  diff: number;
  relative_lift: number | null;
}

export interface PersonalizationSliceRow {
  dimension: PersonalizationSliceDimension;
  segment: string;
  variant_key: string;
  is_control: boolean;
  exposures: number;
  clicks: number;
  conversions: number;
  gmv: number;
  zero_results: number;
  ctr: number | null;
  cvr: number | null;
  gmv_per_exposure: number | null;
  zero_result_rate: number | null;
  vs_control: {
    ctr: SliceSignificance | null;
    cvr: SliceSignificance | null;
    gmv: SliceSignificance | null;
  };
}

export interface PersonalizationSlicesResult {
  user_maturity: PersonalizationSliceRow[];
  profile_coverage: PersonalizationSliceRow[];
  query_intent: PersonalizationSliceRow[];
}

interface TraceMeta {
  profileStatus?: string;
  cohort?: string;
  query?: string;
}

export function buildExposureTraceIndex(
  events: NormalizedExperimentEvent[],
): Map<string, TraceMeta> {
  const map = new Map<string, TraceMeta>();
  const ingest = (event: NormalizedExperimentEvent) => {
    const tid = event.trace_id;
    if (!tid) return;
    const cur = map.get(tid) ?? {};
    const ps = event.props.profile_status ?? event.context.profile_status;
    const co = event.props.cohort ?? event.context.cohort;
    if (cur.profileStatus === undefined && typeof ps === "string" && ps) cur.profileStatus = ps;
    if (cur.cohort === undefined && typeof co === "string" && co) cur.cohort = co;
    if (cur.query === undefined && typeof event.query === "string" && event.query) {
      cur.query = event.query;
    }
    map.set(tid, cur);
  };
  // Pass 1: exposure/search events carry primary labels
  for (const event of events) {
    if (event.event_name === "exposure" || event.event_name === "search") ingest(event);
  }
  // Pass 2: fill gaps from remaining events on same trace
  for (const event of events) {
    if (event.event_name !== "exposure" && event.event_name !== "search") ingest(event);
  }
  return map;
}

export function classifyMaturityForEvent(
  event: NormalizedExperimentEvent,
  traceIndex?: Map<string, TraceMeta>,
  userCohorts?: Map<string, string>,
): "cold_start" | "warm" | "active" {
  const direct = event.props.cohort ?? event.context.cohort;
  const traceCohort = event.trace_id ? traceIndex?.get(event.trace_id)?.cohort : undefined;
  const candidate =
    (typeof direct === "string" && direct) ||
    (typeof traceCohort === "string" && traceCohort) ||
    (userCohorts?.get(event.unit_id) ?? "") ||
    "";
  if (candidate === "warm" || candidate === "active" || candidate === "cold_start") {
    return candidate;
  }
  return "cold_start";
}

export function isColdStartEvent(
  event: NormalizedExperimentEvent,
  userCohorts?: Map<string, string>,
): boolean {
  return classifyMaturityForEvent(event, undefined, userCohorts) === "cold_start";
}

export function classifyProfileCoverageForEvent(
  event: NormalizedExperimentEvent,
  traceIndex: Map<string, TraceMeta>,
): "profile_hit" | "profile_miss" | "profile_fallback" | null {
  const direct = event.props.profile_status ?? event.context.profile_status;
  const tracePs = event.trace_id ? traceIndex.get(event.trace_id)?.profileStatus : undefined;
  const ps = typeof direct === "string" && direct ? direct : tracePs;
  if (ps === "hit") return "profile_hit";
  if (ps === "miss") return "profile_miss";
  if (ps === "timeout_fallback") return "profile_fallback";
  return null;
}

const SKU_OR_MODEL_RE = /\b[A-Za-z]{1,}\d{2,}[A-Za-z0-9-]*\b/u;
const BRAND_NUMBER_RE = /\b[A-Za-z]{2,}\s+\d{1,4}\b/u;

export function classifyQueryIntentForEvent(
  event: NormalizedExperimentEvent,
  traceIndex?: Map<string, TraceMeta>,
): "broad" | "specific" {
  const intentProp = event.props.intent_type ?? event.context.intent_type;
  if (intentProp === "broad" || intentProp === "specific") return intentProp;
  const query =
    (typeof event.query === "string" && event.query) ||
    (event.trace_id ? traceIndex?.get(event.trace_id)?.query : undefined) ||
    "";
  if (!query) return "broad";
  return SKU_OR_MODEL_RE.test(query) || BRAND_NUMBER_RE.test(query) ? "specific" : "broad";
}

function meanVar(values: number[]): { mean: number; variance: number; n: number } {
  const n = values.length;
  if (n === 0) return { mean: 0, variance: 0, n: 0 };
  const mean = values.reduce((s, v) => s + v, 0) / n;
  if (n < 2) return { mean, variance: 0, n };
  const variance = values.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1);
  return { mean, variance, n };
}

interface PerUnitObservations {
  ctr: number[];
  cvr: number[];
  gmv: number[];
}

function perUnitObservations(events: NormalizedExperimentEvent[]): PerUnitObservations {
  const byUnit = new Map<string, { exp: number; click: number; conv: number; gmv: number }>();
  for (const ev of events) {
    const u = ev.unit_id || ev.session_id || "anon";
    const rec = byUnit.get(u) ?? { exp: 0, click: 0, conv: 0, gmv: 0 };
    if (ev.event_name === "exposure") rec.exp += 1;
    else if (ev.event_name === "click") rec.click += 1;
    else if (ev.event_name === "conversion") {
      rec.conv += 1;
      if (typeof ev.value === "number" && Number.isFinite(ev.value)) rec.gmv += ev.value;
    }
    byUnit.set(u, rec);
  }
  const exposed = [...byUnit.values()].filter((r) => r.exp > 0);
  return {
    ctr: exposed.map((r) => (r.click > 0 ? 1 : 0)),
    cvr: exposed.map((r) => (r.conv > 0 ? 1 : 0)),
    gmv: exposed.map((r) => r.gmv),
  };
}

function significanceBetween(
  controlObs: number[],
  variantObs: number[],
  alpha: number,
): SliceSignificance | null {
  if (controlObs.length < 2 || variantObs.length < 2) return null;
  const c = meanVar(controlObs);
  const v = meanVar(variantObs);
  const res = welchTTest(c.mean, c.variance, c.n, v.mean, v.variance, v.n, alpha);
  return {
    p_value: res.p,
    ci95_low: res.ci_low,
    ci95_high: res.ci_high,
    significant: Number.isFinite(res.p) && res.p < alpha,
    diff: res.diff,
    relative_lift: res.relative_lift,
  };
}

export function buildPersonalizationSlices(
  events: NormalizedExperimentEvent[],
  variants: Array<{ variant_key: string; is_control?: boolean }>,
  userCohorts?: Map<string, string>,
  alpha = 0.05,
): PersonalizationSlicesResult {
  const traceIndex = buildExposureTraceIndex(events);
  const controlVariant = variants.find((v) => v.is_control) ?? variants[0];

  const buildDim = (
    dimension: PersonalizationSliceDimension,
    order: string[],
    classify: (ev: NormalizedExperimentEvent) => string | null,
  ): PersonalizationSliceRow[] => {
    const rows: PersonalizationSliceRow[] = [];
    for (const segment of order) {
      const sliceEvents = events.filter((ev) => classify(ev) === segment);
      if (sliceEvents.length === 0) continue;
      const byVariant = new Map<string, NormalizedExperimentEvent[]>();
      for (const ev of sliceEvents) {
        if (!ev.variant_key) continue;
        const list = byVariant.get(ev.variant_key) ?? [];
        list.push(ev);
        byVariant.set(ev.variant_key, list);
      }
      const ctrlObs = controlVariant
        ? perUnitObservations(byVariant.get(controlVariant.variant_key) ?? [])
        : null;

      for (const variant of variants) {
        const vEvents = byVariant.get(variant.variant_key) ?? [];
        if (vEvents.length === 0) continue;
        let exposures = 0;
        let clicks = 0;
        let conversions = 0;
        let gmv = 0;
        let zeroResults = 0;
        for (const ev of vEvents) {
          if (ev.event_name === "exposure") {
            exposures += 1;
            if (ev.result_count === 0) zeroResults += 1;
          } else if (ev.event_name === "click") clicks += 1;
          else if (ev.event_name === "conversion") {
            conversions += 1;
            if (typeof ev.value === "number" && Number.isFinite(ev.value)) gmv += ev.value;
          } else if (ev.event_name === "zero_result" && !ev.policy_blocked) {
            zeroResults += 1;
          }
        }
        const isControl = controlVariant
          ? variant.variant_key === controlVariant.variant_key
          : Boolean(variant.is_control);
        const obs = perUnitObservations(vEvents);
        rows.push({
          dimension,
          segment,
          variant_key: variant.variant_key,
          is_control: isControl,
          exposures,
          clicks,
          conversions,
          gmv: Math.round(gmv * 100) / 100,
          zero_results: zeroResults,
          ctr: exposures > 0 ? clicks / exposures : null,
          cvr: exposures > 0 ? conversions / exposures : null,
          gmv_per_exposure: exposures > 0 ? gmv / exposures : null,
          zero_result_rate: exposures > 0 ? zeroResults / exposures : null,
          vs_control:
            !isControl && ctrlObs
              ? {
                  ctr: significanceBetween(ctrlObs.ctr, obs.ctr, alpha),
                  cvr: significanceBetween(ctrlObs.cvr, obs.cvr, alpha),
                  gmv: significanceBetween(ctrlObs.gmv, obs.gmv, alpha),
                }
              : { ctr: null, cvr: null, gmv: null },
        });
      }
    }
    return rows;
  };

  return {
    user_maturity: buildDim("user_maturity", ["cold_start", "warm", "active"], (ev) =>
      classifyMaturityForEvent(ev, traceIndex, userCohorts),
    ),
    profile_coverage: buildDim(
      "profile_coverage",
      ["profile_hit", "profile_miss", "profile_fallback"],
      (ev) => classifyProfileCoverageForEvent(ev, traceIndex),
    ),
    query_intent: buildDim("query_intent", ["broad", "specific"], (ev) =>
      classifyQueryIntentForEvent(ev, traceIndex),
    ),
  };
}

export async function loadExperimentUserCohorts(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  events: NormalizedExperimentEvent[],
): Promise<Map<string, string>> {
  const unitIds = [...new Set(events.map((e) => e.unit_id).filter(Boolean))];
  if (unitIds.length === 0) return new Map();
  const rows = await db
    .all<{ user_id_hash: string; cohort: string }>(
      `SELECT user_id_hash, cohort FROM tel_user_profiles WHERE tenant_id = ? AND project_id = ?`,
      [tenantId, projectId],
    )
    .catch(() => [] as Array<{ user_id_hash: string; cohort: string }>);
  if (rows.length === 0) return new Map();
  const hashMap = new Map(rows.map((r) => [r.user_id_hash, r.cohort]));
  const out = new Map<string, string>();
  for (const uid of unitIds) {
    const co = hashMap.get(computeUserIdHash(uid));
    if (co) out.set(uid, co);
  }
  return out;
}
