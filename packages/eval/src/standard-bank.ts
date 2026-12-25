import type { PlatformDatabase } from "@verqua/platform";
import { EvalError } from "./errors.js";
import {
  listGoldLabels,
  updateGoldLabel,
  type GoldLabelDto,
} from "./gold-labels.js";
import { getProject } from "./projects.js";
import { upsertGoldLabel, type EvalItemRow } from "./rounds.js";

export type StandardCandidateSource =
  | "arbitration"
  | "human_consistent"
  | "llm_high"
  | "llm_low";

export const STANDARD_CANDIDATE_SOURCES: readonly StandardCandidateSource[] = [
  "arbitration",
  "human_consistent",
  "llm_high",
  "llm_low",
];

export interface StandardBankCandidate {
  item_row_id: string;
  round_id: string;
  round_name: string;
  query_id: string;
  query: string;
  item_id: string;
  title: string;
  category: string | null;
  image_url: string | null;
  price: string | null;
  rank: number;
  grade: number;
  reason: string | null;
  confidence: number | null;
  source: string;
  candidate_source: StandardCandidateSource;
  symptom_tags: string[];
  already_standard: boolean;
}

export interface StandardBankCandidateCounts {
  total: number;
  by_source: Record<StandardCandidateSource, number>;
  by_grade: Record<string, number>;
  with_symptom_tags: number;
}

export interface StandardBankCandidatesResult {
  round_id: string;
  total: number;
  counts: StandardBankCandidateCounts;
  items: StandardBankCandidate[];
}

export interface StandardBankCandidateQuery {
  roundId: string;
  sources?: string[];
  grades?: number[];
  hasSymptomTags?: boolean;
  q?: string;
}

interface CandidateJudgmentRow {
  item_row_id: string;
  source: string;
  grade: number;
  reason: string | null;
  confidence: number | null;
  symptom_tags: string;
  created_at: string;
}

interface CandidateItemRow {
  item_row_id: string;
  round_id: string;
  round_name: string;
  query_id: string;
  query_text: string;
  item_id: string;
  title: string;
  category: string | null;
  image_url: string | null;
  price: string | null;
  attrs: string | null;
  fingerprint: string;
  rank: number;
}

const JUDGMENT_PRIORITY: Record<string, number> = {
  arbitration: 4,
  human: 3,
  reused: 2,
  llm: 1,
};

function parseTags(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((tag): tag is string => typeof tag === "string")
      : [];
  } catch {
    return [];
  }
}

function resolveWinner(
  judgments: CandidateJudgmentRow[],
): CandidateJudgmentRow | null {
  const eligible = judgments.filter((j) => j.source !== "resample");
  if (eligible.length === 0) return null;
  return [...eligible].sort((left, right) => {
    const priority =
      (JUDGMENT_PRIORITY[right.source] ?? 0) - (JUDGMENT_PRIORITY[left.source] ?? 0);
    if (priority !== 0) return priority;
    return left.created_at < right.created_at ? 1 : left.created_at > right.created_at ? -1 : 0;
  })[0]!;
}

function classifySource(winner: CandidateJudgmentRow): StandardCandidateSource {
  if (winner.source === "arbitration") return "arbitration";
  if (winner.source === "human" || winner.source === "reused") return "human_consistent";
  const confidence = winner.confidence === null ? null : Number(winner.confidence);
  return confidence !== null && Number.isFinite(confidence) && confidence >= 0.8
    ? "llm_high"
    : "llm_low";
}

function normalizeStringArray(raw: unknown): string[] {
  if (typeof raw === "string") {
    return raw
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim())
    .filter(Boolean);
}

function normalizeGradeList(raw: unknown): number[] {
  if (typeof raw === "number" && Number.isInteger(raw)) return [raw];
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    const parsed = Number(trimmed);
    return Number.isInteger(parsed) ? [parsed] : [];
  }
  if (!Array.isArray(raw)) return [];
  return raw
    .map((value) => (typeof value === "string" ? Number(value) : value))
    .filter((value): value is number => typeof value === "number" && Number.isInteger(value));
}

export async function listStandardBankCandidates(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  query: StandardBankCandidateQuery,
): Promise<StandardBankCandidatesResult> {
  const project = await getProject(db, tenantId, projectId);
  if (!project) throw new EvalError(404, "project_not_found");
  if (!query.roundId.trim()) {
    throw new EvalError(400, "invalid_request", "round_id is required");
  }
  const round = await db.get<{ id: string; name: string }>(
    "SELECT id, name FROM eval_rounds WHERE id = ? AND tenant_id = ? AND project_id = ?",
    [query.roundId.trim(), tenantId, project.id],
  );
  if (!round) throw new EvalError(404, "round_not_found");

  const itemRows = await db.all<CandidateItemRow>(
    `SELECT i.id AS item_row_id, i.round_id, r.name AS round_name, i.query_id,
            q.text AS query_text, i.item_id, i.title, i.category, i.image_url, i.price,
            i.attrs, i.fingerprint, i.rank
     FROM eval_items i
     INNER JOIN eval_rounds r ON r.id = i.round_id
     INNER JOIN eval_queries q ON q.id = i.query_id
     WHERE i.tenant_id = ? AND r.tenant_id = ? AND r.project_id = ? AND r.id = ?
     ORDER BY i.rank ASC, i.id ASC`,
    [tenantId, tenantId, project.id, round.id],
  );
  const judgmentRows = await db.all<CandidateJudgmentRow>(
    `SELECT item_row_id, source, grade, reason, confidence, symptom_tags, created_at
     FROM eval_judgments WHERE tenant_id = ? AND round_id = ?`,
    [tenantId, round.id],
  );
  const judgmentsByItem = new Map<string, CandidateJudgmentRow[]>();
  for (const row of judgmentRows) {
    const list = judgmentsByItem.get(row.item_row_id) ?? [];
    list.push(row);
    judgmentsByItem.set(row.item_row_id, list);
  }
  const standardRows = await db.all<{ query_id: string; item_id: string }>(
    `SELECT query_id, item_id FROM eval_gold_labels
     WHERE tenant_id = ? AND project_id = ? AND active = ? AND is_standard = ?`,
    [tenantId, project.id, true, true],
  );
  const standardKeys = new Set(standardRows.map((row) => `${row.query_id}::${row.item_id}`));

  const all: StandardBankCandidate[] = [];
  for (const item of itemRows) {
    const winner = resolveWinner(judgmentsByItem.get(item.item_row_id) ?? []);
    if (!winner) continue;
    all.push({
      item_row_id: item.item_row_id,
      round_id: item.round_id,
      round_name: item.round_name,
      query_id: item.query_id,
      query: item.query_text,
      item_id: item.item_id,
      title: item.title,
      category: item.category,
      image_url: item.image_url,
      price: item.price,
      rank: Number(item.rank),
      grade: Number(winner.grade),
      reason: winner.reason ?? null,
      confidence: winner.confidence === null ? null : Number(winner.confidence),
      source: winner.source,
      candidate_source: classifySource(winner),
      symptom_tags: parseTags(winner.symptom_tags),
      already_standard: standardKeys.has(`${item.query_id}::${item.item_id}`),
    });
  }

  const bySource: Record<StandardCandidateSource, number> = {
    arbitration: 0,
    human_consistent: 0,
    llm_high: 0,
    llm_low: 0,
  };
  const byGrade: Record<string, number> = {};
  let withSymptomTags = 0;
  for (const candidate of all) {
    bySource[candidate.candidate_source] += 1;
    const gradeKey = String(candidate.grade);
    byGrade[gradeKey] = (byGrade[gradeKey] ?? 0) + 1;
    if (candidate.symptom_tags.length > 0) withSymptomTags += 1;
  }

  const sourceFilter = new Set(
    (query.sources ?? []).filter((source): source is StandardCandidateSource =>
      (STANDARD_CANDIDATE_SOURCES as readonly string[]).includes(source),
    ),
  );
  const gradeFilter = new Set(query.grades ?? []);
  const search = (query.q ?? "").trim().toLowerCase();

  const filtered = all.filter((candidate) => {
    if (sourceFilter.size > 0 && !sourceFilter.has(candidate.candidate_source)) return false;
    if (gradeFilter.size > 0 && !gradeFilter.has(candidate.grade)) return false;
    if (query.hasSymptomTags === true && candidate.symptom_tags.length === 0) return false;
    if (query.hasSymptomTags === false && candidate.symptom_tags.length > 0) return false;
    if (search) {
      const haystack = `${candidate.query} ${candidate.title} ${candidate.item_id}`.toLowerCase();
      if (!haystack.includes(search)) return false;
    }
    return true;
  });
  filtered.sort((left, right) => {
    const sourcePriority =
      STANDARD_CANDIDATE_SOURCES.indexOf(left.candidate_source) -
      STANDARD_CANDIDATE_SOURCES.indexOf(right.candidate_source);
    if (sourcePriority !== 0) return sourcePriority;
    if (right.grade !== left.grade) return right.grade - left.grade;
    return left.query.localeCompare(right.query) || left.rank - right.rank;
  });

  return {
    round_id: round.id,
    total: filtered.length,
    counts: {
      total: all.length,
      by_source: bySource,
      by_grade: byGrade,
      with_symptom_tags: withSymptomTags,
    },
    items: filtered,
  };
}

export function parseCandidateSourceFilter(raw: unknown): string[] {
  return normalizeStringArray(raw);
}

export function parseGradeFilter(raw: unknown): number[] {
  return normalizeGradeList(raw);
}

export interface PromoteStandardBankItemInput {
  item_row_id: string;
  grade?: number;
  rationale?: string | null;
  symptom_tags?: string[];
}

function normalizePromoteItems(raw: unknown): PromoteStandardBankItemInput[] {
  let source: unknown[] = [];
  if (Array.isArray(raw)) source = raw;
  else if (raw && typeof raw === "object") {
    const record = raw as Record<string, unknown>;
    if (Array.isArray(record.items)) source = record.items;
    else if (Array.isArray(record.from_item_row_ids)) {
      source = record.from_item_row_ids.map((id) => ({ item_row_id: id }));
    } else if (typeof record.item_row_id === "string") source = [record];
  }
  return source
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object")
    .map((entry) => ({
      item_row_id: typeof entry.item_row_id === "string" ? entry.item_row_id.trim() : "",
      ...(typeof entry.grade === "number" ? { grade: entry.grade } : {}),
      ...(entry.rationale === null || typeof entry.rationale === "string"
        ? { rationale: entry.rationale as string | null }
        : {}),
      ...(Array.isArray(entry.symptom_tags)
        ? {
            symptom_tags: entry.symptom_tags.filter(
              (tag): tag is string => typeof tag === "string",
            ),
          }
        : {}),
    }));
}

export async function promoteStandardBankCandidates(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  raw: unknown,
  options: { now?: Date } = {},
): Promise<{ upserted: number; items: GoldLabelDto[] }> {
  const project = await getProject(db, tenantId, projectId);
  if (!project) throw new EvalError(404, "project_not_found");
  const items = normalizePromoteItems(raw);
  if (items.length === 0) {
    throw new EvalError(400, "invalid_request", "items must be a non-empty array");
  }
  const nowIso = (options.now ?? new Date()).toISOString();
  const touched: Array<{ query_id: string; item_id: string }> = [];
  for (const entry of items) {
    if (!entry.item_row_id) {
      throw new EvalError(400, "invalid_request", "item_row_id is required");
    }
    const row = await db.get<CandidateItemRow>(
      `SELECT i.id AS item_row_id, i.round_id, r.name AS round_name, i.query_id,
              q.text AS query_text, i.item_id, i.title, i.category, i.image_url, i.price,
              i.attrs, i.fingerprint, i.rank
       FROM eval_items i
       INNER JOIN eval_rounds r ON r.id = i.round_id
       INNER JOIN eval_queries q ON q.id = i.query_id
       WHERE i.id = ? AND i.tenant_id = ? AND r.tenant_id = ? AND r.project_id = ?`,
      [entry.item_row_id, tenantId, tenantId, project.id],
    );
    if (!row) throw new EvalError(404, "item_not_found");
    const judgments = await db.all<CandidateJudgmentRow>(
      `SELECT item_row_id, source, grade, reason, confidence, symptom_tags, created_at
       FROM eval_judgments WHERE tenant_id = ? AND item_row_id = ?`,
      [tenantId, entry.item_row_id],
    );
    const winner = resolveWinner(judgments);
    const grade = entry.grade ?? (winner ? Number(winner.grade) : undefined);
    if (
      grade === undefined ||
      !Number.isInteger(grade) ||
      grade < 0 ||
      grade >= project.grading_levels
    ) {
      throw new EvalError(
        400,
        "invalid_grade",
        `grade must be an integer in [0, ${project.grading_levels - 1}]`,
      );
    }
    const tags =
      entry.symptom_tags !== undefined
        ? entry.symptom_tags
        : parseTags(winner?.symptom_tags);
    const rationale =
      entry.rationale !== undefined
        ? entry.rationale && entry.rationale.trim()
          ? entry.rationale.trim()
          : null
        : winner?.reason?.trim() || null;
    await upsertGoldLabel(db, {
      tenantId,
      projectId: project.id,
      queryId: row.query_id,
      itemId: row.item_id,
      grade,
      fingerprint: row.fingerprint,
      symptomTags: tags,
      source: "from_round",
      isStandard: true,
      title: row.title,
      category: row.category,
      imageUrl: row.image_url,
      price: row.price,
      attrs: row.attrs,
      rationale,
      now: nowIso,
    });
    touched.push({ query_id: row.query_id, item_id: row.item_id });
  }
  const standard = await listGoldLabels(db, tenantId, project.id, { scope: "standard" });
  const resultItems: GoldLabelDto[] = [];
  for (const ref of touched) {
    const match = standard.find(
      (label) => label.query_id === ref.query_id && label.item_id === ref.item_id,
    );
    if (match && !resultItems.some((item) => item.id === match.id)) {
      resultItems.push(match);
    }
  }
  return { upserted: touched.length, items: resultItems };
}

export async function bulkPromoteGoldLabels(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  rawIds: unknown,
  options: { now?: Date } = {},
): Promise<{ promoted: number; items: GoldLabelDto[] }> {
  const project = await getProject(db, tenantId, projectId);
  if (!project) throw new EvalError(404, "project_not_found");
  const ids = Array.isArray(rawIds)
    ? [...new Set(rawIds.filter((id): id is string => typeof id === "string" && id.trim() !== ""))]
    : [];
  if (ids.length === 0) {
    throw new EvalError(400, "invalid_request", "ids must be a non-empty array");
  }
  const nowIso = (options.now ?? new Date()).toISOString();
  const items: GoldLabelDto[] = [];
  for (const id of ids) {
    const updated = await updateGoldLabel(db, tenantId, project.id, id, {
      is_standard: true,
      now: new Date(nowIso),
    });
    if (updated) items.push(updated);
  }
  if (items.length === 0) throw new EvalError(404, "not_found");
  return { promoted: items.length, items };
}

export interface ProductLookupResult {
  found: boolean;
  source: "round_snapshot" | "gold_label" | null;
  item_id: string;
  title: string | null;
  category: string | null;
  image_url: string | null;
  price: string | null;
  attrs: unknown;
  query: string | null;
}

function parseAttrs(raw: string | null | undefined): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

export async function lookupProductMetadata(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  itemId: string,
  queryText?: string,
): Promise<ProductLookupResult> {
  const project = await getProject(db, tenantId, projectId);
  if (!project) throw new EvalError(404, "project_not_found");
  const trimmedId = itemId.trim();
  if (!trimmedId) throw new EvalError(400, "invalid_request", "item_id is required");
  const trimmedQuery = queryText?.trim() ?? "";

  const snapshotQuery = trimmedQuery
    ? `SELECT i.item_id, i.title, i.category, i.image_url, i.price, i.attrs, q.text AS query_text
       FROM eval_items i
       INNER JOIN eval_rounds r ON r.id = i.round_id
       INNER JOIN eval_queries q ON q.id = i.query_id
       WHERE i.tenant_id = ? AND r.tenant_id = ? AND r.project_id = ?
         AND i.item_id = ? AND q.text = ?
       ORDER BY r.created_at DESC, i.rank ASC LIMIT 1`
    : `SELECT i.item_id, i.title, i.category, i.image_url, i.price, i.attrs, q.text AS query_text
       FROM eval_items i
       INNER JOIN eval_rounds r ON r.id = i.round_id
       INNER JOIN eval_queries q ON q.id = i.query_id
       WHERE i.tenant_id = ? AND r.tenant_id = ? AND r.project_id = ? AND i.item_id = ?
       ORDER BY r.created_at DESC, i.rank ASC LIMIT 1`;
  const snapshot = await db.get<{
    item_id: string;
    title: string;
    category: string | null;
    image_url: string | null;
    price: string | null;
    attrs: string | null;
    query_text: string | null;
  }>(
    snapshotQuery,
    trimmedQuery
      ? [tenantId, tenantId, project.id, trimmedId, trimmedQuery]
      : [tenantId, tenantId, project.id, trimmedId],
  );
  if (snapshot) {
    return {
      found: true,
      source: "round_snapshot",
      item_id: snapshot.item_id,
      title: snapshot.title,
      category: snapshot.category,
      image_url: snapshot.image_url,
      price: snapshot.price,
      attrs: parseAttrs(snapshot.attrs),
      query: snapshot.query_text,
    };
  }

  const label = await db.get<{
    item_id: string;
    title: string | null;
    category: string | null;
    image_url: string | null;
    price: string | null;
    attrs: string | null;
  }>(
    `SELECT item_id, title, category, image_url, price, attrs
     FROM eval_gold_labels
     WHERE tenant_id = ? AND project_id = ? AND item_id = ? AND title IS NOT NULL
     ORDER BY updated_at DESC LIMIT 1`,
    [tenantId, project.id, trimmedId],
  );
  if (label) {
    return {
      found: true,
      source: "gold_label",
      item_id: label.item_id,
      title: label.title,
      category: label.category,
      image_url: label.image_url,
      price: label.price,
      attrs: parseAttrs(label.attrs),
      query: trimmedQuery || null,
    };
  }

  return {
    found: false,
    source: null,
    item_id: trimmedId,
    title: null,
    category: null,
    image_url: null,
    price: null,
    attrs: null,
    query: trimmedQuery || null,
  };
}
