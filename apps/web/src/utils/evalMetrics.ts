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

export interface ParsedQueryItemInput {
  item_id: string;
  title: string;
  category?: string | null;
  image_url?: string | null;
  price?: string | number | null;
  attrs?: unknown;
  rank: number;
}

export interface ParsedQueryInput {
  query: string;
  category?: string | null;
  daily_pv?: number | null;
  items?: ParsedQueryItemInput[];
}

function toNullableNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function normalizeParsedItems(raw: unknown): ParsedQueryItemInput[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ParsedQueryItemInput[] = [];
  for (let idx = 0; idx < raw.length; idx += 1) {
    const entry = raw[idx];
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    const itemId =
      typeof rec.item_id === "string" && rec.item_id.trim() !== ""
        ? rec.item_id.trim()
        : typeof rec.product_id === "string" && rec.product_id.trim() !== ""
          ? rec.product_id.trim()
          : "";
    if (!itemId) continue;
    const title =
      typeof rec.title === "string" && rec.title.trim() !== "" ? rec.title.trim() : itemId;
    const rankNum = toNullableNumber(rec.rank);
    out.push({
      item_id: itemId,
      title,
      ...(typeof rec.category === "string" ? { category: rec.category } : {}),
      ...(typeof rec.image_url === "string" ? { image_url: rec.image_url } : {}),
      ...(rec.price !== undefined && rec.price !== null ? { price: rec.price as string | number } : {}),
      ...(rec.attrs !== undefined ? { attrs: rec.attrs } : {}),
      rank: rankNum !== null && Number.isInteger(rankNum) && rankNum >= 1 ? rankNum : idx + 1,
    });
  }
  return out;
}

function normalizeParsedQueryRow(row: unknown): ParsedQueryInput | null {
  if (typeof row === "string" && row.trim() !== "") {
    return { query: row.trim() };
  }
  if (!row || typeof row !== "object") return null;
  const record = row as Record<string, unknown>;
  const query =
    typeof record.query === "string"
      ? record.query
      : typeof record.text === "string"
        ? record.text
        : "";
  if (!query.trim()) return null;
  const category =
    typeof record.category === "string" && record.category.trim() !== ""
      ? record.category
      : null;
  const dailyPv = toNullableNumber(record.daily_pv ?? record.dailyPv);
  const items = normalizeParsedItems(record.items);
  return {
    query: query.trim(),
    ...(category ? { category } : {}),
    ...(dailyPv !== null ? { daily_pv: dailyPv } : {}),
    ...(items ? { items } : {}),
  };
}

export function parseQueryBatch(raw: string): ParsedQueryInput[] {
  const text = raw.trim();
  if (!text) return [];
  // Try full JSON document (array or object with queries[])
  if (text.startsWith("[") || (text.startsWith("{") && !text.includes("\n{"))) {
    try {
      const parsed = JSON.parse(text) as unknown;
      const rows = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as { queries?: unknown }).queries)
          ? ((parsed as { queries: unknown[] }).queries)
          : [parsed];
      return rows.map(normalizeParsedQueryRow).filter((x): x is ParsedQueryInput => x !== null);
    } catch {
      // Fall through to JSONL if it starts with '{' and has multiple lines
    }
  }
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  // JSONL support
  if (lines.length > 0 && lines.every((line) => line.startsWith("{") && line.endsWith("}"))) {
    return lines
      .map((line) => normalizeParsedQueryRow(JSON.parse(line)))
      .filter((x): x is ParsedQueryInput => x !== null);
  }
  const result: ParsedQueryInput[] = [];
  for (const trimmed of lines) {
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
