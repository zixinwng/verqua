import type { PlatformDatabase } from "@verqua/platform";

export interface PersonalizationMetricItem {
  id: string;
  query_id: string;
  item_id: string;
  persona_id?: string | null;
  rank: number;
  attrs?: string | null | Record<string, unknown>;
}

export interface PersonalizationMetricJudgment {
  item_row_id: string;
  grade: number;
  personalization_fit?: number | null;
  source?: string;
  created_at?: string;
}

export interface PersonalizationMetricPersona {
  id: string;
  cohort?: string | null;
}

export interface PersonalizationMetrics {
  source: "eval_persona_judgments";
  known: boolean;
  updated_at: string | null;
  pair_count: number;
  ndcg_personalized_at_10: number | null;
  relevance_floor_violation_rate: number | null;
  inter_persona_diversity: number | null;
  cold_start_parity: number | null;
}

const SOURCE_PRIORITY: Record<string, number> = {
  arbitration: 4,
  human: 3,
  reused: 2,
  resample: 2,
  llm: 1,
};

function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

function dcg(gains: number[]): number {
  return gains.reduce((sum, g, idx) => sum + g / Math.log2(idx + 2), 0);
}

function ndcgForOrder(gains: number[], idealSortedGains: number[]): number {
  const k = 10;
  const topGains = gains.slice(0, k);
  const ideal = idealSortedGains.slice(0, k);
  const idcg = dcg(ideal);
  if (idcg === 0) return 0;
  return dcg(topGains) / idcg;
}

function parseBaseRank(attrs: unknown, fallbackRank: number): number {
  let obj: Record<string, unknown> | null = null;
  if (typeof attrs === "string") {
    try {
      const parsed = JSON.parse(attrs) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) obj = parsed as Record<string, unknown>;
    } catch {
      obj = null;
    }
  } else if (attrs && typeof attrs === "object") {
    obj = attrs as Record<string, unknown>;
  }
  const meta = obj?._personalization as Record<string, unknown> | undefined;
  const base = meta?.base_rank;
  return typeof base === "number" && Number.isFinite(base) && base >= 1 ? base : fallbackRank;
}

export function computePersonalizationMetrics(input: {
  items: PersonalizationMetricItem[];
  judgments: PersonalizationMetricJudgment[];
  personas: PersonalizationMetricPersona[];
}): PersonalizationMetrics {
  const bestByItem = new Map<string, PersonalizationMetricJudgment>();
  let updatedAt: string | null = null;
  for (const j of input.judgments) {
    if (j.source === "resample") continue;
    const prev = bestByItem.get(j.item_row_id);
    const pNew = SOURCE_PRIORITY[j.source ?? ""] ?? 0;
    const pOld = prev ? (SOURCE_PRIORITY[prev.source ?? ""] ?? 0) : -1;
    if (!prev || pNew >= pOld) bestByItem.set(j.item_row_id, j);
    if (j.created_at && (!updatedAt || j.created_at > updatedAt)) updatedAt = j.created_at;
  }

  const cohortByPersona = new Map<string, string>();
  for (const p of input.personas) cohortByPersona.set(p.id, p.cohort ?? "");

  const groups = new Map<string, { queryId: string; personaId: string; items: PersonalizationMetricItem[] }>();
  for (const item of input.items) {
    if (!item.persona_id) continue;
    if (cohortByPersona.size > 0 && !cohortByPersona.has(item.persona_id)) continue;
    const key = `${item.query_id}::${item.persona_id}`;
    const group = groups.get(key) ?? { queryId: item.query_id, personaId: item.persona_id, items: [] };
    group.items.push(item);
    groups.set(key, group);
  }
  const sortedGroups = [...groups.values()].sort(
    (a, b) => a.queryId.localeCompare(b.queryId) || a.personaId.localeCompare(b.personaId),
  );

  const ndcgList: number[] = [];
  let top5Total = 0;
  let top5Violations = 0;
  const top10ByQuery = new Map<string, Array<{ personaId: string; ids: string[] }>>();
  const coldNdcgList: number[] = [];
  const baseNdcgList: number[] = [];
  let pairCount = 0;

  for (const group of sortedGroups) {
    const byRank = [...group.items].sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id));
    const serpTop10 = byRank.slice(0, 10).map((i) => i.item_id);
    const qList = top10ByQuery.get(group.queryId) ?? [];
    qList.push({ personaId: group.personaId, ids: serpTop10 });
    top10ByQuery.set(group.queryId, qList);

    const scored: Array<{ item: PersonalizationMetricItem; grade: number; fit: number | null }> = [];
    for (const item of byRank) {
      const j = bestByItem.get(item.id);
      if (!j) continue;
      scored.push({
        item,
        grade: j.grade,
        fit: j.personalization_fit === undefined ? null : j.personalization_fit,
      });
      if (item.rank >= 1 && item.rank <= 5) {
        top5Total += 1;
        if (j.grade <= 1) top5Violations += 1;
      }
    }
    if (scored.length === 0) continue;
    pairCount += 1;

    const jointGains = scored.map(({ grade, fit }) =>
      grade > 0 ? (2 ** grade - 1) * (1 + 0.25 * (fit ?? 0)) : 0,
    );
    const jointIdeal = [...jointGains].sort((a, b) => b - a);
    ndcgList.push(ndcgForOrder(jointGains, jointIdeal));

    if (cohortByPersona.get(group.personaId) === "cold_start") {
      const relGains = scored.map(({ grade }) => (grade > 0 ? 2 ** grade - 1 : 0));
      const relIdeal = [...relGains].sort((a, b) => b - a);
      const coldNdcg = ndcgForOrder(relGains, relIdeal);
      const baseOrdered = [...scored].sort(
        (a, b) => parseBaseRank(a.item.attrs, a.item.rank) - parseBaseRank(b.item.attrs, b.item.rank),
      );
      const baseNdcg = ndcgForOrder(
        baseOrdered.map(({ grade }) => (grade > 0 ? 2 ** grade - 1 : 0)),
        relIdeal,
      );
      coldNdcgList.push(coldNdcg);
      baseNdcgList.push(baseNdcg);
    }
  }

  const mean = (arr: number[]): number =>
    arr.reduce((sum, v) => sum + v, 0) / arr.length;

  const ndcgPersonalized = ndcgList.length > 0 ? round6(mean(ndcgList)) : null;
  const violationRate = top5Total > 0 ? round6(top5Violations / top5Total) : null;

  const diversityList: number[] = [];
  for (const entries of (pairCount > 0 ? [...top10ByQuery.values()] : [])) {
    for (let i = 0; i < entries.length; i += 1) {
      for (let j = i + 1; j < entries.length; j += 1) {
        if (entries[i]!.personaId === entries[j]!.personaId) continue;
        const a = entries[i]!.ids;
        const b = entries[j]!.ids;
        const denom = Math.min(10, Math.max(a.length, b.length));
        if (denom === 0) continue;
        const setB = new Set(b);
        const inter = a.filter((id) => setB.has(id)).length;
        diversityList.push(1 - inter / denom);
      }
    }
  }
  const diversity = diversityList.length > 0 ? round6(mean(diversityList)) : null;
  const coldParity =
    coldNdcgList.length > 0 ? round6(mean(coldNdcgList) - mean(baseNdcgList)) : null;

  const known =
    ndcgPersonalized !== null ||
    violationRate !== null ||
    diversity !== null ||
    coldParity !== null;

  return {
    source: "eval_persona_judgments",
    known,
    updated_at: updatedAt,
    pair_count: pairCount,
    ndcg_personalized_at_10: ndcgPersonalized,
    relevance_floor_violation_rate: violationRate,
    inter_persona_diversity: diversity,
    cold_start_parity: coldParity,
  };
}

export async function computeRoundPersonalizationMetrics(
  db: PlatformDatabase,
  roundId: string,
): Promise<PersonalizationMetrics> {
  const round = await db.get<{ id: string; project_id: string }>(
    "SELECT id, project_id FROM eval_rounds WHERE id = ?",
    [roundId],
  );
  const items = round
    ? await db.all<PersonalizationMetricItem & { persona_id: string }>(
        `SELECT id, query_id, item_id, persona_id, rank, attrs FROM eval_items WHERE round_id = ?`,
        [roundId],
      )
    : [];
  const judgments = round
    ? await db.all<PersonalizationMetricJudgment>(
        `SELECT item_row_id, grade, personalization_fit, source, created_at FROM eval_judgments WHERE round_id = ?`,
        [roundId],
      ).catch(() =>
        db.all<PersonalizationMetricJudgment>(
          `SELECT item_row_id, grade, source, created_at FROM eval_judgments WHERE round_id = ?`,
          [roundId],
        ),
      )
    : [];
  const personas = round
    ? await db
        .all<PersonalizationMetricPersona>(
          `SELECT id, cohort FROM eval_personas WHERE project_id = ?`,
          [round.project_id],
        )
        .catch(() => [] as PersonalizationMetricPersona[])
    : [];
  return computePersonalizationMetrics({ items, judgments, personas });
}
