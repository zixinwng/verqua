import type { ItemPersonalizationTrace, ParsedQuery } from "@verqua/shared";
import { resolvePersonalizationConfig } from "./config.js";
import type { Candidate } from "../pipeline/types.js";
import type { RankOrderEntry } from "../pipeline/types.js";

const SKU_OR_MODEL_RE = /\b[A-Za-z]{1,}\d{2,}[A-Za-z0-9-]*\b/u;
const BRAND_NUMBER_RE = /\b[A-Za-z]{2,}\s+\d{1,4}\b/u;

export function isExactIntentQuery(
  query: string,
  parsedQuery?: ParsedQuery | null,
): boolean {
  for (const term of parsedQuery?.terms ?? []) {
    if (term.entity_type === "model") return true;
    if (
      term.required &&
      (term.entity_type === "brand" || term.entity_type === "product")
    ) {
      return true;
    }
  }
  const trimmed = query.trim();
  if (!trimmed) return false;
  return SKU_OR_MODEL_RE.test(trimmed) || BRAND_NUMBER_RE.test(trimmed);
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function minMaxNormalize(
  values: Map<string, number>,
): Map<string, number> {
  let min = Infinity;
  let max = -Infinity;
  for (const value of values.values()) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  const out = new Map<string, number>();
  const span = max - min;
  for (const [key, value] of values) {
    out.set(key, span > 0 ? (value - min) / span : 1);
  }
  return out;
}

export interface PersonalizationGuardResult {
  orderedIds: string[];
  finalScores: Record<string, number>;
  items: ItemPersonalizationTrace[];
}

export function applyPersonalizationGuard(input: {
  candidates: Candidate[];
  order: RankOrderEntry[];
  details?: Record<
    string,
    { personalization_score: number; personalization_reasons: string[] }
  >;
  params: Record<string, unknown>;
  query: string;
  parsedQuery?: ParsedQuery | null;
  topK: number;
  isBuiltin: boolean;
}): PersonalizationGuardResult {
  const config = resolvePersonalizationConfig(input.params);
  const baseEntries = input.candidates.map((candidate, index) => ({
    candidate,
    id: candidate.item.item_id,
    base_rank: index + 1,
    base_score: candidate.score,
  }));
  if (baseEntries.length === 0) {
    return { orderedIds: [], finalScores: {}, items: [] };
  }

  const orderById = new Map(input.order.map((entry) => [entry.item_id, entry]));
  const baseScores = new Map(baseEntries.map((entry) => [entry.id, entry.base_score]));
  const rawPersScores = new Map<string, number>();
  for (const entry of baseEntries) {
    const raw = input.isBuiltin
      ? (input.details?.[entry.id]?.personalization_score ?? 0)
      : (orderById.get(entry.id)?.score ?? entry.base_score);
    rawPersScores.set(entry.id, Number.isFinite(raw) ? raw : 0);
  }
  const normBase = minMaxNormalize(baseScores);
  const normPers = minMaxNormalize(rawPersScores);

  const exactIntent =
    config.exact_intent_guard &&
    isExactIntentQuery(input.query, input.parsedQuery);
  const alphaEff = exactIntent
    ? config.blend_weight * config.exact_intent_factor
    : config.blend_weight;

  const blendedById = new Map<string, number>();
  for (const entry of baseEntries) {
    const blended =
      (1 - alphaEff) * (normBase.get(entry.id) ?? 1) +
      alphaEff * (normPers.get(entry.id) ?? 0);
    blendedById.set(entry.id, round6(blended));
  }

  const top1Base = Math.max(...baseEntries.map((entry) => entry.base_score));
  const isFloorEligible = (entry: { base_score: number }): boolean =>
    config.min_base_score_ratio <= 0 ||
    top1Base <= 0 ||
    entry.base_score >= config.min_base_score_ratio * top1Base;

  const comparator = (
    a: (typeof baseEntries)[number],
    b: (typeof baseEntries)[number],
  ) => {
    const diff = (blendedById.get(b.id) ?? 0) - (blendedById.get(a.id) ?? 0);
    if (diff !== 0) return diff;
    if (a.base_rank !== b.base_rank) return a.base_rank - b.base_rank;
    return a.id.localeCompare(b.id);
  };

  const eligibleSorted = baseEntries.filter(isFloorEligible).sort(comparator);
  const ineligibleSorted = baseEntries.filter((e) => !isFloorEligible(e)).sort(comparator);
  const remaining = [...eligibleSorted, ...ineligibleSorted];

  // Greedy slot placement guaranteeing final_rank >= base_rank - max_rank_boost.
  const maxBoost = Math.max(0, Math.floor(config.max_rank_boost));
  const placed: typeof baseEntries = [];
  for (let slot = 1; slot <= baseEntries.length; slot += 1) {
    let pickIndex = remaining.findIndex(
      (entry) => entry.base_rank - maxBoost <= slot,
    );
    if (pickIndex < 0) pickIndex = 0;
    const [picked] = remaining.splice(pickIndex, 1);
    if (picked) placed.push(picked);
  }

  const finalScores: Record<string, number> = {};
  const orderedIds: string[] = [];
  const items: ItemPersonalizationTrace[] = placed.map((entry, index) => {
    const finalRank = index + 1;
    const blended = blendedById.get(entry.id) ?? 0;
    const persScore = rawPersScores.get(entry.id) ?? 0;
    finalScores[entry.id] = blended;
    orderedIds.push(entry.id);

    const floorBlocked = !isFloorEligible(entry);
    const baseReasons = input.isBuiltin
      ? [...(input.details?.[entry.id]?.personalization_reasons ?? [])]
      : ["external_personalized_rerank"];
    if (floorBlocked) baseReasons.push("relevance_floor_blocked");

    return {
      item_id: entry.id,
      base_rank: entry.base_rank,
      final_rank: finalRank,
      rank_delta: entry.base_rank - finalRank,
      base_score: round6(entry.base_score),
      personalization_score: round6(persScore),
      personalization_delta: round6(blended - (normBase.get(entry.id) ?? 1)),
      personalization_reasons: baseReasons,
      ...(floorBlocked ? { floor_blocked: true } : {}),
    };
  });

  return { orderedIds, finalScores, items };
}
