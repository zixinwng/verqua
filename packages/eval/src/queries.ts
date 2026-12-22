import { randomId, type PlatformDatabase } from "@verqua/platform";
import { EvalError } from "./errors.js";
import { queryHash } from "./fingerprint.js";
import { getProject } from "./projects.js";

export interface EvalQueryLibraryRow {
  id: string;
  tenant_id: string;
  project_id: string;
  text: string;
  query_hash: string;
  category: string | null;
  query_type: string | null;
  daily_pv: number | null;
  created_at: string;
}

export interface ListProjectQueriesInput {
  q?: string;
  category?: string;
  queryType?: string;
  limit?: number;
  offset?: number;
}

export interface ProjectQueryInput {
  query?: string;
  text?: string;
  query_text?: string;
  category?: string | null;
  query_type?: string | null;
  queryType?: string | null;
  daily_pv?: number | string | null;
  frequency?: number | string | null;
}

export async function listProjectQueries(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  input: ListProjectQueriesInput = {},
): Promise<{
  items: EvalQueryLibraryRow[];
  total: number;
  categories: string[];
  query_types: string[];
}> {
  const project = await getProject(db, tenantId, projectId);
  if (!project) throw new EvalError(404, "project_not_found");

  const clauses = ["tenant_id = ?", "project_id = ?"];
  const params: unknown[] = [tenantId, project.id];
  if (input.q && input.q.trim() !== "") {
    clauses.push("LOWER(text) LIKE ?");
    params.push(`%${input.q.trim().toLowerCase()}%`);
  }
  if (input.category && input.category.trim() !== "") {
    clauses.push("category = ?");
    params.push(input.category.trim());
  }
  if (input.queryType && input.queryType.trim() !== "") {
    clauses.push("query_type = ?");
    params.push(input.queryType.trim());
  }

  const limit = Math.min(Math.max(Number(input.limit ?? 50) || 50, 1), 500);
  const offset = Math.max(Number(input.offset ?? 0) || 0, 0);

  const totalRow = await db.get<{ total: number | string }>(
    `SELECT COUNT(*) AS total FROM eval_queries WHERE ${clauses.join(" AND ")}`,
    params,
  );
  const items = await db.all<EvalQueryLibraryRow>(
    `SELECT id, tenant_id, project_id, text, query_hash, category, query_type, daily_pv, created_at
     FROM eval_queries
     WHERE ${clauses.join(" AND ")}
     ORDER BY COALESCE(daily_pv, -1) DESC, created_at DESC, id ASC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );

  const catRows = await db.all<{ category: string | null }>(
    `SELECT DISTINCT category FROM eval_queries WHERE tenant_id = ? AND project_id = ? AND category IS NOT NULL ORDER BY category ASC`,
    [tenantId, project.id],
  );
  const typeRows = await db.all<{ query_type: string | null }>(
    `SELECT DISTINCT query_type FROM eval_queries WHERE tenant_id = ? AND project_id = ? AND query_type IS NOT NULL ORDER BY query_type ASC`,
    [tenantId, project.id],
  );

  return {
    items: items.map((row) => ({
      ...row,
      daily_pv: row.daily_pv === null ? null : Number(row.daily_pv),
    })),
    total: Number(totalRow?.total ?? 0),
    categories: catRows.map((r) => r.category!).filter(Boolean),
    query_types: typeRows.map((r) => r.query_type!).filter(Boolean),
  };
}

function toNullablePv(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num) || num < 0) return null;
  return Math.trunc(num);
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      out.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  out.push(current.trim());
  return out;
}

function parseContentRows(
  format: string | undefined,
  content: string,
): { rows: ProjectQueryInput[]; skipped: number } {
  const text = content.trim();
  if (!text) return { rows: [], skipped: 0 };
  const resolvedFormat =
    format === "jsonl" || format === "json" || format === "csv"
      ? format
      : text.startsWith("[")
        ? "json"
        : text.startsWith("{")
          ? "jsonl"
          : "csv";

  const rows: ProjectQueryInput[] = [];
  let skipped = 0;

  if (resolvedFormat === "json") {
    const parsed = JSON.parse(text) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object" && Array.isArray((parsed as { queries?: unknown }).queries)
        ? (parsed as { queries: unknown[] }).queries
        : [];
    for (const entry of list) {
      if (typeof entry === "string") rows.push({ query: entry });
      else if (entry && typeof entry === "object") rows.push(entry as ProjectQueryInput);
      else skipped += 1;
    }
    return { rows, skipped };
  }

  if (resolvedFormat === "jsonl") {
    for (const rawLine of text.split(/\r?\n/u)) {
      const line = rawLine.trim();
      if (!line) continue;
      try {
        const parsed = JSON.parse(line) as unknown;
        if (typeof parsed === "string") rows.push({ query: parsed });
        else if (parsed && typeof parsed === "object") rows.push(parsed as ProjectQueryInput);
        else skipped += 1;
      } catch {
        skipped += 1;
      }
    }
    return { rows, skipped };
  }

  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return { rows: [], skipped: 0 };
  const firstCols = parseCsvLine(lines[0]!).map((c) => c.toLowerCase());
  const hasHeader = firstCols.some((c) =>
    ["text", "query", "query_text", "category", "query_type", "daily_pv", "frequency"].includes(c),
  );
  const header = hasHeader ? firstCols : ["text", "category", "daily_pv", "query_type"];
  const startIdx = hasHeader ? 1 : 0;

  for (let i = startIdx; i < lines.length; i += 1) {
    const cols = parseCsvLine(lines[i]!);
    if (cols.length === 0 || !cols[0]) {
      skipped += 1;
      continue;
    }
    const record: Record<string, string> = {};
    header.forEach((col, idx) => {
      record[col] = cols[idx] ?? "";
    });
    const textVal = record.text || record.query || record.query_text || cols[0] || "";
    if (!textVal.trim()) {
      skipped += 1;
      continue;
    }
    rows.push({
      text: textVal.trim(),
      category: record.category?.trim() || null,
      query_type: record.query_type?.trim() || null,
      daily_pv: record.daily_pv || record.frequency || null,
    });
  }
  return { rows, skipped };
}

export async function importProjectQueries(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  input: {
    queries?: Array<ProjectQueryInput | string>;
    format?: "csv" | "jsonl" | "json";
    content?: string;
    now?: Date;
  },
): Promise<{ imported: number; duplicates: number; skipped: number; total: number }> {
  const project = await getProject(db, tenantId, projectId);
  if (!project) throw new EvalError(404, "project_not_found");

  let rows: Array<ProjectQueryInput | string> = [];
  let skipped = 0;

  if (Array.isArray(input.queries)) {
    rows = input.queries;
  } else if (typeof input.content === "string") {
    try {
      const parsed = parseContentRows(input.format, input.content);
      rows = parsed.rows;
      skipped = parsed.skipped;
    } catch {
      throw new EvalError(400, "invalid_request", "unable to parse query import content");
    }
  } else {
    throw new EvalError(400, "invalid_request", "queries or content is required");
  }

  const nowIso = (input.now ?? new Date()).toISOString();
  let imported = 0;
  let duplicates = 0;
  const seenInBatch = new Set<string>();

  for (const raw of rows) {
    const entry: ProjectQueryInput = typeof raw === "string" ? { query: raw } : raw;
    const text = (entry.text ?? entry.query ?? entry.query_text ?? "").trim();
    if (!text) {
      skipped += 1;
      continue;
    }
    const hash = queryHash(text);
    const category =
      typeof entry.category === "string" && entry.category.trim() !== ""
        ? entry.category.trim()
        : null;
    const queryTypeRaw = entry.query_type ?? entry.queryType;
    const queryType =
      typeof queryTypeRaw === "string" && queryTypeRaw.trim() !== ""
        ? queryTypeRaw.trim()
        : null;
    const dailyPv = toNullablePv(entry.daily_pv ?? entry.frequency);

    const existing = await db.get<EvalQueryLibraryRow>(
      `SELECT id, tenant_id, project_id, text, query_hash, category, query_type, daily_pv, created_at
       FROM eval_queries WHERE project_id = ? AND query_hash = ?`,
      [project.id, hash],
    );
    if (existing || seenInBatch.has(hash)) {
      duplicates += 1;
      if (existing) {
        const sets: string[] = [];
        const params: unknown[] = [];
        if (category !== null) {
          sets.push("category = ?");
          params.push(category);
        }
        if (queryType !== null) {
          sets.push("query_type = ?");
          params.push(queryType);
        }
        if (dailyPv !== null) {
          sets.push("daily_pv = ?");
          params.push(dailyPv);
        }
        if (sets.length > 0) {
          params.push(existing.id, tenantId);
          await db.run(
            `UPDATE eval_queries SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`,
            params,
          );
        }
      }
      continue;
    }

    seenInBatch.add(hash);
    await db.run(
      `INSERT INTO eval_queries
        (id, tenant_id, project_id, text, query_hash, category, query_type, daily_pv, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [randomId("evq"), tenantId, project.id, text, hash, category, queryType, dailyPv, nowIso],
    );
    imported += 1;
  }

  const totalRow = await db.get<{ total: number | string }>(
    "SELECT COUNT(*) AS total FROM eval_queries WHERE tenant_id = ? AND project_id = ?",
    [tenantId, project.id],
  );
  return {
    imported,
    duplicates,
    skipped,
    total: Number(totalRow?.total ?? 0),
  };
}

export async function deleteProjectQuery(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  queryId: string,
): Promise<boolean> {
  const project = await getProject(db, tenantId, projectId);
  if (!project) throw new EvalError(404, "project_not_found");
  const existing = await db.get<{ id: string }>(
    "SELECT id FROM eval_queries WHERE id = ? AND tenant_id = ? AND project_id = ?",
    [queryId, tenantId, project.id],
  );
  if (!existing) return false;
  const used = await db.get<{ id: string }>(
    "SELECT id FROM eval_items WHERE query_id = ? LIMIT 1",
    [queryId],
  );
  if (used) {
    throw new EvalError(409, "query_in_use", "query is referenced by an evaluation round");
  }
  const result = await db.run(
    "DELETE FROM eval_queries WHERE id = ? AND tenant_id = ? AND project_id = ?",
    [queryId, tenantId, project.id],
  );
  return result.changes > 0;
}
