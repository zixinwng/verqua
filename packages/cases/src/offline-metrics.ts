import { safeJson, isRecord, type CaseItemRow, type CasesRuntime } from "./model.js";

export interface CaseOfflineMetrics {
  known: boolean;
  round_id: string | null;
  round_name: string | null;
  round_status: string | null;
  gate_run_id: string | null;
  ndcg: number | null;
  topk_avg_score: number | null;
  low_score_count: number | null;
  low_score_rate: number | null;
  avg_relevance_score: number | null;
  item_count: number | null;
  source: "eval_round" | "metadata" | "none";
}

export interface ClusterOfflineRoundLink {
  round_id: string;
  round_name: string | null;
  status: string | null;
  href: string;
}

export interface ClusterOfflineAggregate {
  known: boolean;
  coverage: number;
  case_count: number;
  known_case_count: number;
  avg_ndcg: number | null;
  avg_relevance_score: number | null;
  low_score_rate: number | null;
  low_score_count: number;
  topk_avg_score: number | null;
  round_ids: string[];
  rounds: ClusterOfflineRoundLink[];
}

export function emptyOfflineMetrics(): CaseOfflineMetrics {
  return {
    known: false,
    round_id: null,
    round_name: null,
    round_status: null,
    gate_run_id: null,
    ndcg: null,
    topk_avg_score: null,
    low_score_count: null,
    low_score_rate: null,
    avg_relevance_score: null,
    item_count: null,
    source: "none",
  };
}

export function emptyOfflineAggregate(caseCount = 0): ClusterOfflineAggregate {
  return {
    known: false,
    coverage: 0,
    case_count: caseCount,
    known_case_count: 0,
    avg_ndcg: null,
    avg_relevance_score: null,
    low_score_rate: null,
    low_score_count: 0,
    topk_avg_score: null,
    round_ids: [],
    rounds: [],
  };
}

export function aggregateOfflineMetrics(list: CaseOfflineMetrics[]): ClusterOfflineAggregate {
  const caseCount = list.length;
  if (caseCount === 0) return emptyOfflineAggregate(0);
  let knownCount = 0;
  const ndcgs: number[] = [];
  const relevance: number[] = [];
  const topk: number[] = [];
  let totalLow = 0;
  let totalItems = 0;
  let hasLowCounts = false;
  const roundIds = new Set<string>();
  const rounds = new Map<string, ClusterOfflineRoundLink>();
  for (const entry of list) {
    if (entry.known) knownCount += 1;
    if (entry.ndcg !== null && Number.isFinite(entry.ndcg)) ndcgs.push(entry.ndcg);
    if (entry.avg_relevance_score !== null && Number.isFinite(entry.avg_relevance_score)) {
      relevance.push(entry.avg_relevance_score);
    }
    if (entry.topk_avg_score !== null && Number.isFinite(entry.topk_avg_score)) {
      topk.push(entry.topk_avg_score);
    }
    if (entry.low_score_count !== null) {
      hasLowCounts = true;
      totalLow += entry.low_score_count;
    }
    if (entry.item_count !== null) totalItems += entry.item_count;
    if (entry.round_id) {
      roundIds.add(entry.round_id);
      if (!rounds.has(entry.round_id)) {
        rounds.set(entry.round_id, {
          round_id: entry.round_id,
          round_name: entry.round_name,
          status: entry.round_status,
          href: `/eval/rounds/${entry.round_id}`,
        });
      }
    }
  }
  const mean = (values: number[]): number | null =>
    values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  const known =
    knownCount > 0 ||
    ndcgs.length > 0 ||
    relevance.length > 0 ||
    topk.length > 0 ||
    hasLowCounts;
  return {
    known,
    coverage: caseCount > 0 ? knownCount / caseCount : 0,
    case_count: caseCount,
    known_case_count: knownCount,
    avg_ndcg: mean(ndcgs),
    avg_relevance_score: mean(relevance),
    low_score_rate:
      hasLowCounts && totalItems > 0 ? totalLow / totalItems : null,
    low_score_count: hasLowCounts ? totalLow : 0,
    topk_avg_score: mean(topk),
    round_ids: [...roundIds],
    rounds: [...rounds.values()],
  };
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function computeNdcg(rankedGrades: Array<{ rank: number; grade: number }>): number | null {
  if (rankedGrades.length === 0) return null;
  const sorted = [...rankedGrades].sort((left, right) => left.rank - right.rank).slice(0, 10);
  const dcg = sorted.reduce(
    (sum, entry, index) =>
      sum + (Math.pow(2, entry.grade) - 1) / Math.log2(index + 2),
    0,
  );
  const ideal = [...sorted]
    .map((entry) => entry.grade)
    .sort((left, right) => right - left)
    .reduce((sum, grade, index) => sum + (Math.pow(2, grade) - 1) / Math.log2(index + 2), 0);
  if (ideal <= 0) return null;
  return dcg / ideal;
}

interface OfflineRoundRow {
  id: string;
  name: string | null;
  status: string | null;
}

interface OfflineGateRow {
  id: string;
  metrics: string | null;
  candidate_round_id: string | null;
  baseline_round_id: string | null;
}

interface OfflineQueryRow {
  id: string;
  query_hash: string;
}

interface OfflineItemRow {
  id: string;
  query_id: string;
  rank: number;
  item_id: string;
}

interface OfflineGoldRow {
  query_id: string;
  item_id: string;
  grade: number;
}

interface OfflineJudgmentRow {
  item_row_id: string;
  grade: number;
}

export class OfflineMetricsLoader {
  private readonly rounds = new Map<string, OfflineRoundRow | null>();
  private readonly gates = new Map<string, OfflineGateRow | null>();
  private readonly queries = new Map<string, OfflineQueryRow[]>();
  private readonly gold = new Map<string, Map<string, number>>();
  private readonly roundItems = new Map<string, OfflineItemRow[]>();
  private readonly roundJudgments = new Map<string, Map<string, number>>();

  constructor(
    private readonly runtime: CasesRuntime,
    private readonly tenantId: string,
    private readonly projectId: string,
  ) {}

  private async safeAll<T>(sql: string, params: unknown[]): Promise<T[]> {
    try {
      return await this.runtime.db.all<T>(sql, params);
    } catch {
      return [];
    }
  }

  private async roundRow(roundId: string): Promise<OfflineRoundRow | null> {
    if (this.rounds.has(roundId)) return this.rounds.get(roundId) ?? null;
    const rows = await this.safeAll<OfflineRoundRow>(
      "SELECT id, name, status FROM eval_rounds WHERE id = ? AND tenant_id = ? LIMIT 1",
      [roundId, this.tenantId],
    );
    const row = rows[0] ?? null;
    this.rounds.set(roundId, row);
    return row;
  }

  private async gateFor(
    roundId: string | null,
    hintId: string | null,
  ): Promise<{ gate_run_id: string; ndcg: number | null } | null> {
    if (hintId) {
      const cached = this.gates.get(`id:${hintId}`);
      if (cached !== undefined) {
        return cached ? this.gateResult(cached) : null;
      }
      const rows = await this.safeAll<OfflineGateRow>(
        `SELECT id, metrics, candidate_round_id, baseline_round_id
         FROM eval_gate_runs
         WHERE tenant_id = ? AND project_id = ? AND id = ? LIMIT 1`,
        [this.tenantId, this.projectId, hintId],
      );
      const row = rows[0] ?? null;
      this.gates.set(`id:${hintId}`, row);
      if (row) return this.gateResult(row);
    }
    if (!roundId) return null;
    const cacheKey = `round:${roundId}`;
    const cached = this.gates.get(cacheKey);
    if (cached !== undefined) {
      return cached ? this.gateResult(cached) : null;
    }
    const rows = await this.safeAll<OfflineGateRow>(
      `SELECT id, metrics, candidate_round_id, baseline_round_id
       FROM eval_gate_runs
       WHERE tenant_id = ? AND project_id = ?
         AND (candidate_round_id = ? OR baseline_round_id = ?)
       ORDER BY created_at DESC LIMIT 10`,
      [this.tenantId, this.projectId, roundId, roundId],
    );
    let chosen: OfflineGateRow | null = null;
    for (const row of rows) {
      if (this.gateResult(row).ndcg !== null) {
        chosen = row;
        break;
      }
      if (!chosen) chosen = row;
    }
    this.gates.set(cacheKey, chosen);
    return chosen ? this.gateResult(chosen) : null;
  }

  private gateResult(row: OfflineGateRow): { gate_run_id: string; ndcg: number | null } {
    const parsed = safeJson<Record<string, unknown> | null>(row.metrics, null);
    const ndcg = isRecord(parsed)
      ? asNumber(parsed.candidate_ndcg) ?? asNumber(parsed.baseline_ndcg)
      : null;
    return { gate_run_id: row.id, ndcg };
  }

  private async queriesForHash(queryHash: string): Promise<OfflineQueryRow[]> {
    if (this.queries.has(queryHash)) return this.queries.get(queryHash) ?? [];
    const rows = await this.safeAll<OfflineQueryRow>(
      `SELECT id, query_hash FROM eval_queries
       WHERE tenant_id = ? AND project_id = ? AND query_hash = ?`,
      [this.tenantId, this.projectId, queryHash],
    );
    this.queries.set(queryHash, rows);
    return rows;
  }

  private async goldForQuery(queryId: string): Promise<Map<string, number>> {
    if (this.gold.has(queryId)) return this.gold.get(queryId) ?? new Map();
    const rows = await this.safeAll<OfflineGoldRow>(
      `SELECT query_id, item_id, grade FROM eval_gold_labels
       WHERE tenant_id = ? AND project_id = ? AND query_id = ? AND active = TRUE`,
      [this.tenantId, this.projectId, queryId],
    );
    const map = new Map<string, number>();
    for (const row of rows) {
      const grade = asNumber(row.grade);
      if (grade !== null) map.set(row.item_id, grade);
    }
    this.gold.set(queryId, map);
    return map;
  }

  private async itemsForRound(roundId: string): Promise<OfflineItemRow[]> {
    if (this.roundItems.has(roundId)) return this.roundItems.get(roundId) ?? [];
    const rows = await this.safeAll<OfflineItemRow>(
      `SELECT id, query_id, rank, item_id FROM eval_items
       WHERE tenant_id = ? AND round_id = ? ORDER BY rank ASC`,
      [this.tenantId, roundId],
    );
    this.roundItems.set(roundId, rows);
    return rows;
  }

  private async judgmentsForRound(roundId: string): Promise<Map<string, number>> {
    if (this.roundJudgments.has(roundId)) {
      return this.roundJudgments.get(roundId) ?? new Map();
    }
    const rows = await this.safeAll<OfflineJudgmentRow>(
      `SELECT item_row_id, grade FROM eval_judgments
       WHERE tenant_id = ? AND round_id = ?
       ORDER BY created_at ASC, id ASC`,
      [this.tenantId, roundId],
    );
    const map = new Map<string, number>();
    for (const row of rows) {
      const grade = asNumber(row.grade);
      if (grade !== null) map.set(row.item_row_id, grade);
    }
    this.roundJudgments.set(roundId, map);
    return map;
  }

  async forCase(row: CaseItemRow): Promise<CaseOfflineMetrics> {
    const metadata = safeJson<Record<string, unknown> | null>(row.metadata_json, null);
    const meta = isRecord(metadata) ? metadata : {};
    const roundId =
      row.source_round_id ??
      asString(meta.round_id) ??
      asString(meta.eval_round_id) ??
      null;
    const gateHint = asString(meta.gate_run_id);
    const round = roundId ? await this.roundRow(roundId) : null;
    const gate = await this.gateFor(roundId, gateHint);
    const roundQueries = await this.queriesForHash(row.query_hash);
    const grades: number[] = [];
    const rankedGrades: Array<{ rank: number; grade: number }> = [];
    let itemCount: number | null = null;
    for (const query of roundQueries) {
      const gold = await this.goldForQuery(query.id);
      if (roundId) {
        const items = await this.itemsForRound(roundId);
        const judgments = await this.judgmentsForRound(roundId);
        const queryItems = items.filter((item) => item.query_id === query.id);
        if (queryItems.length > 0) {
          const scored = queryItems
            .map((item) => {
              const grade =
                gold.get(item.item_id) ?? judgments.get(item.id) ?? null;
              return grade === null ? null : { rank: Number(item.rank) || 1, grade };
            })
            .filter((entry): entry is { rank: number; grade: number } => entry !== null);
          if (scored.length > 0) {
            for (const entry of scored) {
              grades.push(entry.grade);
              rankedGrades.push(entry);
            }
            itemCount = (itemCount ?? 0) + scored.length;
            continue;
          }
        }
      }
      if (gold.size > 0) {
        for (const grade of gold.values()) grades.push(grade);
        itemCount = (itemCount ?? 0) + gold.size;
      }
    }

    const snapshot = safeJson<unknown[]>(row.snapshot_items_json, []);
    const snapshotGrades: number[] = [];
    const snapshotScores: number[] = [];
    if (Array.isArray(snapshot)) {
      for (const entry of snapshot) {
        if (!isRecord(entry)) continue;
        const grade = asNumber(entry.grade);
        if (grade !== null) snapshotGrades.push(grade);
        const score = asNumber(entry.score);
        if (score !== null) snapshotScores.push(score);
      }
    }
    if (snapshotGrades.length > 0) {
      for (const grade of snapshotGrades) grades.push(grade);
      itemCount = Math.max(itemCount ?? 0, snapshotGrades.length);
      for (const [index, grade] of snapshotGrades.entries()) {
        rankedGrades.push({ rank: index + 1, grade });
      }
    }

    const metadataAvg = asNumber(meta.avg_score);
    const metadataNdcg = asNumber(meta.ndcg);
    const metadataLow = asNumber(meta.low_score_count);

    const avg = (values: number[]): number | null =>
      values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
    const avgRelevance = avg(grades);
    const topkAvg =
      avgRelevance ??
      metadataAvg ??
      (snapshotScores.length > 0 ? avg(snapshotScores) : null);
    const lowScoreCount =
      grades.length > 0
        ? grades.filter((grade) => grade <= 1).length
        : metadataLow;
    const totalItems = itemCount ?? (grades.length > 0 ? grades.length : metadataLow !== null ? null : null);
    const ndcg = metadataNdcg ?? gate?.ndcg ?? computeNdcg(rankedGrades);
    const known =
      ndcg !== null ||
      topkAvg !== null ||
      lowScoreCount !== null ||
      avgRelevance !== null ||
      roundId !== null;
    return {
      known,
      round_id: roundId,
      round_name: round?.name ?? null,
      round_status: round?.status ?? null,
      gate_run_id: gate?.gate_run_id ?? gateHint,
      ndcg,
      topk_avg_score: topkAvg,
      low_score_count: lowScoreCount,
      low_score_rate:
        lowScoreCount !== null && totalItems !== null && totalItems > 0
          ? lowScoreCount / totalItems
          : null,
      avg_relevance_score: avgRelevance,
      item_count: totalItems,
      source: roundId ? "eval_round" : known ? "metadata" : "none",
    };
  }
}

export function createOfflineMetricsLoader(
  runtime: CasesRuntime,
  tenantId: string,
  projectId: string,
): OfflineMetricsLoader {
  return new OfflineMetricsLoader(runtime, tenantId, projectId);
}
