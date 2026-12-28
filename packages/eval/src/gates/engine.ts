import {
  GATE_K,
  type GateMetrics,
  type GateQueryMeta,
  type GateThresholds,
  type GateVerdictResult,
} from "./types.js";

export interface GateSideData {
  overallNdcg: number | null;
  perQuery: Map<string, number>;
  pairCountByQuery: Map<string, number>;
}

export interface GatePersonalizationVerdictInput {
  ndcg_personalized_at_10?: number | null;
  relevance_floor_violation_rate?: number | null;
  inter_persona_diversity?: number | null;
  cold_start_parity?: number | null;
}

export interface GateVerdictInput {
  queries: GateQueryMeta[];
  baseline: GateSideData;
  candidate: GateSideData;
  thresholds: GateThresholds;
  personalization?: GatePersonalizationVerdictInput | null;
}

export function evaluateGateVerdict(input: GateVerdictInput): GateVerdictResult {
  const { queries, baseline, candidate, thresholds } = input;

  const zeroRate = (side: GateSideData): number => {
    if (queries.length === 0) return 0;
    const zero = queries.filter(
      (query) => (side.pairCountByQuery.get(query.query_id) ?? 0) === 0,
    ).length;
    return zero / queries.length;
  };

  const baselineNdcg = baseline.overallNdcg;
  const candidateNdcg = candidate.overallNdcg;
  const ndcgDelta =
    baselineNdcg === null || candidateNdcg === null
      ? null
      : candidateNdcg - baselineNdcg;
  const zeroResultRateDelta = zeroRate(candidate) - zeroRate(baseline);

  const targetQueries = queries.filter((query) => query.role === "target");
  let targetBoth = 0;
  let targetImproved = 0;
  interface QueryDelta {
    query: GateQueryMeta;
    base: number;
    target: number;
    delta: number;
  }
  const deltas: QueryDelta[] = [];
  for (const query of queries) {
    const base = baseline.perQuery.get(query.query_id);
    const target = candidate.perQuery.get(query.query_id);
    if (base === undefined || target === undefined) continue;
    deltas.push({ query, base, target, delta: target - base });
    if (query.role === "target") {
      targetBoth += 1;
      if (target - base > 0) targetImproved += 1;
    }
  }
  void targetQueries;
  const targetImprovedRatio = targetBoth === 0 ? null : targetImproved / targetBoth;

  const regressedQueries = deltas
    .filter((entry) => entry.delta < 0)
    .sort(
      (a, b) =>
        a.delta - b.delta ||
        (a.query.query < b.query.query ? -1 : a.query.query > b.query.query ? 1 : 0),
    )
    .map((entry) => ({
      query_id: entry.query.query_id,
      query: entry.query.query,
      role: entry.query.role,
      base_score: entry.base,
      target_score: entry.target,
      delta: entry.delta,
    }));

  const failedChecks: string[] = [];
  const EPSILON = 1e-12;
  if (targetBoth === 0) {
    failedChecks.push("insufficient_data");
  } else {
    if (ndcgDelta !== null && ndcgDelta < -thresholds.max_ndcg_drop - EPSILON) {
      failedChecks.push("max_ndcg_drop");
    }
    if (
      deltas.some(
        (entry) => entry.delta < -thresholds.max_single_query_drop - EPSILON,
      )
    ) {
      failedChecks.push("max_single_query_drop");
    }
    if (zeroResultRateDelta > thresholds.max_zero_result_rate_increase + EPSILON) {
      failedChecks.push("max_zero_result_rate_increase");
    }
    if (
      targetImprovedRatio !== null &&
      targetImprovedRatio < thresholds.min_improved_target_queries_ratio - EPSILON
    ) {
      failedChecks.push("min_improved_target_queries_ratio");
    }
  }

  const pChecks: string[] = [];
  const pers = input.personalization ?? null;
  if (pers) {
    if (
      thresholds.max_relevance_floor_violation_rate !== undefined &&
      thresholds.max_relevance_floor_violation_rate !== null &&
      pers.relevance_floor_violation_rate !== null &&
      pers.relevance_floor_violation_rate !== undefined &&
      pers.relevance_floor_violation_rate > thresholds.max_relevance_floor_violation_rate + EPSILON
    ) {
      pChecks.push("max_relevance_floor_violation_rate");
    }
    if (
      thresholds.min_inter_persona_diversity !== undefined &&
      thresholds.min_inter_persona_diversity !== null &&
      pers.inter_persona_diversity !== null &&
      pers.inter_persona_diversity !== undefined &&
      pers.inter_persona_diversity < thresholds.min_inter_persona_diversity - EPSILON
    ) {
      pChecks.push("min_inter_persona_diversity");
    }
    if (
      thresholds.max_cold_start_parity_drop !== undefined &&
      thresholds.max_cold_start_parity_drop !== null &&
      pers.cold_start_parity !== null &&
      pers.cold_start_parity !== undefined &&
      pers.cold_start_parity < -thresholds.max_cold_start_parity_drop - EPSILON
    ) {
      pChecks.push("max_cold_start_parity_drop");
    }
  }
  for (const code of pChecks) {
    if (!failedChecks.includes(code)) failedChecks.push(code);
  }

  const metrics: GateMetrics = {
    k: GATE_K,
    baseline_ndcg: baselineNdcg,
    candidate_ndcg: candidateNdcg,
    ndcg_delta: ndcgDelta,
    zero_result_rate_delta: zeroResultRateDelta,
    target_improved_ratio: targetImprovedRatio,
    regressed_query_count: regressedQueries.length,
    ...(pers
      ? {
          ndcg_personalized_at_10: pers.ndcg_personalized_at_10 ?? null,
          relevance_floor_violation_rate: pers.relevance_floor_violation_rate ?? null,
          inter_persona_diversity: pers.inter_persona_diversity ?? null,
          cold_start_parity: pers.cold_start_parity ?? null,
        }
      : {}),
  };
  const verdict =
    targetBoth === 0 && pChecks.length === 0
      ? "inconclusive"
      : failedChecks.length === 0
        ? "pass"
        : "fail";
  return { verdict, metrics, failedChecks, regressedQueries };
}

export function ndcgAtK(rankedGrades: number[], k: number): number {
  const slice = rankedGrades.slice(0, k);
  const gain = (grade: number) => 2 ** grade - 1;
  const dcg = (grades: number[]) =>
    grades.reduce((sum, grade, index) => sum + gain(grade) / Math.log2(index + 2), 0);
  const ideal = [...slice].sort((a, b) => b - a);
  const idcg = dcg(ideal);
  if (idcg === 0) return 0;
  return dcg(slice) / idcg;
}
