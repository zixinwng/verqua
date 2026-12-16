import type { EvalItem, EvalJudgment, EvalRoundDetail } from "../api/client";

export const JUDGMENT_SOURCES = [
  "human",
  "llm",
  "arbitration",
  "reused",
  "resample",
] as const;

export type JudgmentSource = (typeof JUDGMENT_SOURCES)[number];

const SOURCE_PRIORITY: Record<string, number> = {
  arbitration: 4,
  human: 3,
  reused: 2,
  llm: 1,
  resample: 0,
};

export interface ResolvedItemJudgment {
  grade: number | null;
  source: string | null;
  reason: string | null;
  confidence: number | null;
  symptomTags: string[];
  judgments: EvalJudgment[];
}

export function resolveItemJudgment(
  itemRowId: string,
  judgments: EvalJudgment[],
): ResolvedItemJudgment {
  const votes = judgments
    .filter((judgment) => judgment.item_row_id === itemRowId && judgment.source !== "resample")
    .slice()
    .sort((left, right) => {
      const priority =
        (SOURCE_PRIORITY[right.source] ?? 0) - (SOURCE_PRIORITY[left.source] ?? 0);
      if (priority !== 0) return priority;
      if (left.created_at !== right.created_at) {
        return left.created_at < right.created_at ? 1 : -1;
      }
      return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
    });
  const winner = votes[0] ?? null;
  const tags = new Set<string>();
  for (const judgment of votes) {
    for (const tag of judgment.symptom_tags ?? []) tags.add(tag);
  }
  return {
    grade: winner ? winner.grade : null,
    source: winner ? winner.source : null,
    reason: winner ? winner.reason : null,
    confidence: winner ? winner.confidence : null,
    symptomTags: [...tags],
    judgments: votes,
  };
}

export function allRoundItems(detail: EvalRoundDetail | null): EvalItem[] {
  if (!detail) return [];
  return detail.queries.flatMap((query) => query.items ?? []);
}

export interface RoundSummary {
  totalQueries: number;
  totalItems: number;
  judgedItems: number;
  averageGrade: number | null;
  sourceCounts: Record<string, number>;
  totalJudgments: number;
}

export function computeRoundSummary(detail: EvalRoundDetail | null): RoundSummary {
  if (!detail) {
    return {
      totalQueries: 0,
      totalItems: 0,
      judgedItems: 0,
      averageGrade: null,
      sourceCounts: {},
      totalJudgments: 0,
    };
  }
  const judgments = detail.judgments ?? [];
  const items = allRoundItems(detail);
  const resolved = items.map((item) => resolveItemJudgment(item.id, judgments));
  const grades = resolved
    .map((entry) => entry.grade)
    .filter((grade): grade is number => grade !== null);
  const sourceCounts: Record<string, number> = {};
  for (const judgment of judgments) {
    sourceCounts[judgment.source] = (sourceCounts[judgment.source] ?? 0) + 1;
  }
  return {
    totalQueries: detail.queries.length,
    totalItems: items.length,
    judgedItems: grades.length,
    averageGrade:
      grades.length === 0
        ? null
        : grades.reduce((sum, grade) => sum + grade, 0) / grades.length,
    sourceCounts,
    totalJudgments: judgments.length,
  };
}

export function ndcgAtK(rankedGrades: number[], k: number): number {
  const slice = rankedGrades.slice(0, Math.max(0, k));
  if (slice.length === 0) return 0;
  const gain = (grade: number) => 2 ** grade - 1;
  const dcg = (grades: number[]) =>
    grades.reduce((sum, grade, index) => sum + gain(grade) / Math.log2(index + 2), 0);
  const ideal = [...slice].sort((left, right) => right - left);
  const idcg = dcg(ideal);
  if (idcg === 0) return 0;
  return dcg(slice) / idcg;
}

export interface QueryMetricValues {
  ndcg: number;
  precision: number;
  mrr: number;
}

export function computeQueryMetrics(grades: number[], k = 10): QueryMetricValues {
  const top = grades.slice(0, Math.max(0, k));
  const denominator = Math.max(1, Math.min(k, grades.length));
  const relevant = top.filter((grade) => grade >= 2).length;
  const firstRelevantIndex = top.findIndex((grade) => grade >= 2);
  return {
    ndcg: ndcgAtK(grades, k),
    precision: relevant / denominator,
    mrr: firstRelevantIndex >= 0 ? 1 / (firstRelevantIndex + 1) : 0,
  };
}

export interface RoundMetricValues extends QueryMetricValues {
  k: number;
  queryCount: number;
}

export function computeRoundMetrics(
  detail: EvalRoundDetail | null,
  k = 10,
): RoundMetricValues {
  if (!detail) return { k, queryCount: 0, ndcg: 0, precision: 0, mrr: 0 };
  const judgments = detail.judgments ?? [];
  const perQuery = detail.queries.map((query) => {
    const grades = query.items
      .slice()
      .sort((left, right) => left.rank - right.rank)
      .map((item) => resolveItemJudgment(item.id, judgments).grade ?? 0);
    return computeQueryMetrics(grades, k);
  });
  const count = perQuery.length;
  if (count === 0) return { k, queryCount: 0, ndcg: 0, precision: 0, mrr: 0 };
  return {
    k,
    queryCount: count,
    ndcg: perQuery.reduce((sum, value) => sum + value.ndcg, 0) / count,
    precision: perQuery.reduce((sum, value) => sum + value.precision, 0) / count,
    mrr: perQuery.reduce((sum, value) => sum + value.mrr, 0) / count,
  };
}

export interface ParsedQueryInput {
  query: string;
  category?: string | null;
  daily_pv?: number | null;
}

function toNullableNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function parseQueryBatch(raw: string): ParsedQueryInput[] {
  const text = raw.trim();
  if (!text) return [];
  if (text.startsWith("[") || text.startsWith("{")) {
    const parsed = JSON.parse(text) as unknown;
    const rows = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray((parsed as { queries?: unknown }).queries)
        ? ((parsed as { queries: unknown[] }).queries)
        : [];
    const result: ParsedQueryInput[] = [];
    for (const row of rows) {
      if (typeof row === "string" && row.trim() !== "") {
        result.push({ query: row.trim() });
        continue;
      }
      if (!row || typeof row !== "object") continue;
      const record = row as Record<string, unknown>;
      const query =
        typeof record.query === "string"
          ? record.query
          : typeof record.text === "string"
            ? record.text
            : "";
      if (!query.trim()) continue;
      const category =
        typeof record.category === "string" && record.category.trim() !== ""
          ? record.category
          : null;
      const dailyPv = toNullableNumber(record.daily_pv ?? record.dailyPv);
      result.push({
        query: query.trim(),
        ...(category ? { category } : {}),
        ...(dailyPv !== null ? { daily_pv: dailyPv } : {}),
      });
    }
    return result;
  }
  const result: ParsedQueryInput[] = [];
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(",").map((part) => part.trim());
    const query = parts[0] ?? "";
    if (!query) continue;
    if (query.toLowerCase() === "query" && parts.length > 1) continue;
    const entry: ParsedQueryInput = { query };
    if (parts[1]) entry.category = parts[1];
    if (parts[2]) {
      const dailyPv = toNullableNumber(parts[2]);
      if (dailyPv !== null) entry.daily_pv = dailyPv;
    }
    result.push(entry);
  }
  return result;
}

export function formatSigned(value: number | null | undefined, digits = 3): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(digits)}`;
}

export function formatMetric(value: number): string {
  return Number.isFinite(value) ? value.toFixed(3) : "—";
}

export function downloadTextFile(filename: string, content: string, mime: string): void {
  if (typeof document === "undefined") return;
  const blob = new Blob([content], { type: mime });
  const url = typeof URL.createObjectURL === "function"
    ? URL.createObjectURL(blob)
    : `data:${mime};charset=utf-8,${encodeURIComponent(content)}`;
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  if (url.startsWith("blob:") && typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(url);
  }
}
