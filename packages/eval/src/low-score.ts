import type { PlatformDatabase } from "@verqua/platform";
import { queryHash } from "./fingerprint.js";
import { parseSymptomTagList } from "./symptom-tags.js";

export interface LowScoreTopItem {
  rank: number;
  product_id: string;
  item_id: string;
  title: string;
  grade: number | null;
  symptom_tags: string[];
}

export interface LowScoreQuery {
  query_id: string;
  query: string;
  query_hash: string;
  avg_score: number;
  zero_result: boolean;
  error_tags: string[];
  symptom_tags: string[];
  reasons: string[];
  daily_pv: number | null;
  category: string | null;
  top_k_items: LowScoreTopItem[];
}

export interface LowScoreCursor {
  avgScore: number;
  text: string;
  id: string;
}

export interface LowScoreOptions {
  maxScore?: number;
  limit?: number;
  topK?: number;
  relevanceThreshold?: number;
  symptomTag?: string;
  cursor?: string | null;
}

export interface LowScoreResult {
  total: number;
  queries: LowScoreQuery[];
  next_cursor: string | null;
}

interface QueryMetaRow {
  id: string;
  text: string;
  query_hash: string;
  category: string | null;
  daily_pv: number | null;
}

interface ItemRow {
  id: string;
  query_id: string;
  item_id: string;
  title: string;
  rank: number;
}

interface JudgmentRow {
  id: string;
  item_row_id: string;
  source: string;
  grade: number;
  reason: string | null;
  symptom_tags: string;
  created_at: string;
}

interface GoldRow {
  query_id: string;
  item_id: string;
  grade: number;
  symptom_tags: string;
}

interface ResolvedItemGrade {
  grade: number | null;
  reason: string | null;
  symptom_tags: string[];
}

const SOURCE_PRIORITY: Record<string, number> = {
  arbitration: 4,
  human: 3,
  reused: 2,
  llm: 1,
  resample: 0,
};

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/u, "");
}

function fromBase64Url(value: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/u.test(value)) return null;
  try {
    const padded = value.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

export function encodeLowScoreCursor(cursor: LowScoreCursor): string {
  return toBase64Url(
    JSON.stringify({ avgScore: cursor.avgScore, text: cursor.text, id: cursor.id }),
  );
}

export function decodeLowScoreCursor(raw: string): LowScoreCursor | null {
  const decoded = fromBase64Url(raw);
  if (decoded === null) return null;
  try {
    const parsed = JSON.parse(decoded) as Record<string, unknown>;
    if (
      typeof parsed.avgScore !== "number" ||
      !Number.isFinite(parsed.avgScore) ||
      typeof parsed.text !== "string" ||
      typeof parsed.id !== "string"
    ) {
      return null;
    }
    return { avgScore: parsed.avgScore, text: parsed.text, id: parsed.id };
  } catch {
    return null;
  }
}

function parseConfigQueryIds(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as {
      query_ids?: unknown;
      gate_queries?: Array<{ query_id?: unknown }>;
    };
    const ids: string[] = [];
    if (Array.isArray(parsed.query_ids)) {
      for (const id of parsed.query_ids) if (typeof id === "string") ids.push(id);
    }
    if (Array.isArray(parsed.gate_queries)) {
      for (const entry of parsed.gate_queries) {
        if (typeof entry?.query_id === "string") ids.push(entry.query_id);
      }
    }
    return ids;
  } catch {
    return [];
  }
}

function resolveGrades(
  items: ItemRow[],
  judgments: JudgmentRow[],
  goldByItem: Map<string, GoldRow>,
): Map<string, ResolvedItemGrade> {
  const byItem = new Map<string, JudgmentRow[]>();
  for (const judgment of judgments) {
    const list = byItem.get(judgment.item_row_id) ?? [];
    list.push(judgment);
    byItem.set(judgment.item_row_id, list);
  }
  const result = new Map<string, ResolvedItemGrade>();
  for (const item of items) {
    const votes = (byItem.get(item.id) ?? []).filter(
      (judgment) => judgment.source !== "resample",
    );
    votes.sort((a, b) => {
      const priority = (SOURCE_PRIORITY[b.source] ?? 0) - (SOURCE_PRIORITY[a.source] ?? 0);
      if (priority !== 0) return priority;
      const time = a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0;
      if (time !== 0) return time;
      return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
    });
    const winner = votes[0];
    const gold = goldByItem.get(item.item_id);
    if (winner) {
      const tags = new Set<string>();
      for (const vote of votes) {
        for (const tag of parseSymptomTagList(vote.symptom_tags)) tags.add(tag);
      }
      if (gold) {
        for (const tag of parseSymptomTagList(gold.symptom_tags)) tags.add(tag);
      }
      result.set(item.id, {
        grade: winner.grade,
        reason: winner.reason,
        symptom_tags: [...tags],
      });
    } else if (gold) {
      result.set(item.id, {
        grade: gold.grade,
        reason: null,
        symptom_tags: parseSymptomTagList(gold.symptom_tags),
      });
    } else {
      result.set(item.id, { grade: null, reason: null, symptom_tags: [] });
    }
  }
  return result;
}

export async function findLowScoreQueries(
  db: PlatformDatabase,
  roundId: string,
  options: LowScoreOptions = {},
): Promise<LowScoreResult> {
  const round = await db.get<{
    id: string;
    project_id: string;
    config: string;
  }>("SELECT id, project_id, config FROM eval_rounds WHERE id = ?", [roundId]);
  if (!round) return { total: 0, queries: [], next_cursor: null };

  const maxScore = options.maxScore ?? 1.5;
  const limit = Math.max(0, options.limit ?? 50);
  const topK = Math.max(1, options.topK ?? 5);
  const relevanceThreshold = options.relevanceThreshold ?? 1;

  const items = await db.all<ItemRow>(
    `SELECT id, query_id, item_id, title, rank
     FROM eval_items WHERE round_id = ? ORDER BY rank ASC, id ASC`,
    [roundId],
  );
  const configQueryIds = parseConfigQueryIds(round.config);
  const queryIdSet = new Set<string>([
    ...items.map((item) => item.query_id),
    ...configQueryIds,
  ]);
  if (queryIdSet.size === 0) return { total: 0, queries: [], next_cursor: null };

  const judgments = await db.all<JudgmentRow>(
    `SELECT id, item_row_id, source, grade, reason, symptom_tags, created_at
     FROM eval_judgments WHERE round_id = ?`,
    [roundId],
  );
  const goldRows = await db.all<GoldRow>(
    `SELECT query_id, item_id, grade, symptom_tags
     FROM eval_gold_labels WHERE project_id = ? AND active = ?`,
    [round.project_id, true],
  );
  const goldByQuery = new Map<string, Map<string, GoldRow>>();
  for (const gold of goldRows) {
    const map = goldByQuery.get(gold.query_id) ?? new Map<string, GoldRow>();
    map.set(gold.item_id, gold);
    goldByQuery.set(gold.query_id, map);
  }

  const itemsByQuery = new Map<string, ItemRow[]>();
  for (const item of items) {
    const list = itemsByQuery.get(item.query_id) ?? [];
    list.push(item);
    itemsByQuery.set(item.query_id, list);
  }

  const queries: QueryMetaRow[] = [];
  for (const queryId of queryIdSet) {
    const row = await db.get<QueryMetaRow>(
      `SELECT id, text, query_hash, category, daily_pv FROM eval_queries WHERE id = ?`,
      [queryId],
    );
    if (row) queries.push(row);
  }

  interface Candidate {
    meta: QueryMetaRow;
    avgScore: number;
    items: ItemRow[];
    resolved: Map<string, ResolvedItemGrade>;
  }
 const candidates: Candidate[] = [];
  for (const meta of queries) {
    const queryItems = itemsByQuery.get(meta.id) ?? [];
    const resolved = resolveGrades(
      queryItems,
      judgments,
      goldByQuery.get(meta.id) ?? new Map<string, GoldRow>(),
    );
    const grades: number[] = [];
    for (const item of queryItems) {
      const grade = resolved.get(item.id)?.grade;
      if (grade !== null && grade !== undefined) grades.push(grade);
    }
    const avgScore =
      grades.length === 0
        ? 0
        : grades.reduce((sum, value) => sum + value, 0) / grades.length;
    if (avgScore > maxScore) continue;
    candidates.push({ meta, avgScore, items: queryItems, resolved });
  }

  const buildQuery = (candidate: Candidate): LowScoreQuery => {
    const topItems: LowScoreTopItem[] = candidate.items
      .slice()
      .sort((a, b) => a.rank - b.rank || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .slice(0, topK)
      .map((item) => {
        const resolved = candidate.resolved.get(item.id);
        return {
          rank: item.rank,
          product_id: item.item_id,
          item_id: item.item_id,
          title: item.title,
          grade: resolved?.grade ?? null,
          symptom_tags: resolved?.symptom_tags ?? [],
        };
      });
    const zeroResult = candidate.items.length === 0;
    const errorTags: string[] = [];
    if (zeroResult) {
      errorTags.push("zero_result");
    } else {
      const hasRelevant = topItems.some(
        (item) => item.grade !== null && item.grade >= relevanceThreshold,
      );
      if (!hasRelevant) errorTags.push("no_relevant_top_k");
      errorTags.push("low_relevance");
    }
    const symptomTags: string[] = [];
    const seenTags = new Set<string>();
    for (const item of topItems) {
      for (const tag of item.symptom_tags) {
        if (seenTags.has(tag)) continue;
        seenTags.add(tag);
        symptomTags.push(tag);
      }
    }
    const reasons: string[] = [];
    const seenReasons = new Set<string>();
    for (const item of candidate.items) {
      const reason = candidate.resolved.get(item.id)?.reason;
      if (!reason) continue;
      const trimmed = reason.trim();
      if (!trimmed || seenReasons.has(trimmed)) continue;
      seenReasons.add(trimmed);
      reasons.push(trimmed);
      if (reasons.length >= 5) break;
    }
    return {
      query_id: candidate.meta.id,
      query: candidate.meta.text,
      query_hash: queryHash(candidate.meta.text),
      avg_score: candidate.avgScore,
      zero_result: zeroResult,
      error_tags: errorTags,
      symptom_tags: symptomTags,
      reasons,
      daily_pv: candidate.meta.daily_pv,
      category: candidate.meta.category,
      top_k_items: topItems,
    };
  };

  let filtered = candidates;
  if (options.symptomTag !== undefined) {
    const tag = options.symptomTag;
    filtered = candidates.filter((candidate) => {
      const query = buildQuery(candidate);
      return query.symptom_tags.includes(tag);
    });
  }
  filtered.sort(
    (a, b) =>
      a.avgScore - b.avgScore ||
      (a.meta.text < b.meta.text ? -1 : a.meta.text > b.meta.text ? 1 : 0) ||
      (a.meta.id < b.meta.id ? -1 : a.meta.id > b.meta.id ? 1 : 0),
  );

  const cursor = options.cursor ? decodeLowScoreCursor(options.cursor) : null;
  if (options.cursor && cursor === null) {
    return { total: filtered.length, queries: [], next_cursor: null };
  }
  const afterCursor =
    cursor === null
      ? filtered
      : filtered.filter((candidate) => {
          if (candidate.avgScore !== cursor.avgScore) {
            return candidate.avgScore > cursor.avgScore;
          }
          if (candidate.meta.text !== cursor.text) {
            return candidate.meta.text > cursor.text;
          }
          return candidate.meta.id > cursor.id;
        });
  const selected = limit > 0 ? afterCursor.slice(0, limit) : [];
  const nextCursor =
    selected.length > 0 && afterCursor.length > selected.length
      ? encodeLowScoreCursor({
          avgScore: selected[selected.length - 1]!.avgScore,
          text: selected[selected.length - 1]!.meta.text,
          id: selected[selected.length - 1]!.meta.id,
        })
      : null;

  return {
    total: filtered.length,
    queries: selected.map(buildQuery),
    next_cursor: nextCursor,
  };
}
