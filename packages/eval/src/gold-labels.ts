import type { PlatformDatabase } from "@verqua/platform";
import { EvalError } from "./errors.js";
import { productFingerprint } from "./fingerprint.js";
import { getProject } from "./projects.js";
import { ensureQuery, upsertGoldLabel } from "./rounds.js";

export interface GoldLabelRow {
  id: string;
  tenant_id: string;
  project_id: string;
  query_id: string;
  item_id: string;
  grade: number;
  fingerprint: string | null;
  symptom_tags: string;
  source: string;
  version: number;
  active: number | boolean;
  created_at: string;
  updated_at: string;
}

export interface GoldLabelDto {
  id: string;
  project_id: string;
  query_id: string;
  query: string | null;
  item_id: string;
  grade: number;
  fingerprint: string | null;
  symptom_tags: string[];
  source: string;
  version: number;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface GoldLabelInput {
  query?: string;
  query_id?: string;
  item_id: string;
  title?: string;
  category?: string | null;
  image_url?: string | null;
  price?: string | number | null;
  attrs?: unknown;
  grade: number;
  fingerprint?: string | null;
  symptom_tags?: unknown;
  source?: string;
}

function parseTags(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function serializeGoldLabel(row: GoldLabelRow & { query_text?: string | null }): GoldLabelDto {
  return {
    id: row.id,
    project_id: row.project_id,
    query_id: row.query_id,
    query: row.query_text ?? null,
    item_id: row.item_id,
    grade: Number(row.grade),
    fingerprint: row.fingerprint,
    symptom_tags: parseTags(row.symptom_tags),
    source: row.source,
    version: Number(row.version),
    active: Boolean(row.active),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function listGoldLabels(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
): Promise<GoldLabelDto[]> {
  const rows = await db.all<GoldLabelRow & { query_text?: string | null }>(
    `SELECT g.id, g.tenant_id, g.project_id, g.query_id, g.item_id, g.grade, g.fingerprint,
            g.symptom_tags, g.source, g.version, g.active, g.created_at, g.updated_at,
            q.text AS query_text
     FROM eval_gold_labels g
     LEFT JOIN eval_queries q ON q.id = g.query_id
     WHERE g.tenant_id = ? AND g.project_id = ? AND g.active = ?
     ORDER BY g.created_at ASC, g.id ASC`,
    [tenantId, projectId, true],
  );
  return rows.map(serializeGoldLabel);
}

function normalizeInputItems(raw: unknown): GoldLabelInput[] {
  if (Array.isArray(raw)) return raw as GoldLabelInput[];
  if (raw && typeof raw === "object") {
    const record = raw as Record<string, unknown>;
    if (Array.isArray(record.items)) return record.items as GoldLabelInput[];
    if (Array.isArray(record.labels)) return record.labels as GoldLabelInput[];
    return [raw as GoldLabelInput];
  }
  return [];
}

export async function upsertGoldLabels(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  rawItems: unknown,
  options: { now?: Date } = {},
): Promise<{ items: GoldLabelDto[]; upserted: number }> {
  const project = await getProject(db, tenantId, projectId);
  if (!project) throw new EvalError(404, "not_found");
  const inputs = normalizeInputItems(rawItems);
  if (inputs.length === 0) {
    throw new EvalError(400, "invalid_request", "labels must be a non-empty array");
  }
  const nowIso = (options.now ?? new Date()).toISOString();
  let upserted = 0;
  for (const item of inputs) {
    if (!item || typeof item !== "object" || typeof item.item_id !== "string" || item.item_id.trim() === "") {
      throw new EvalError(400, "invalid_request", "item_id is required");
    }
    if (
      typeof item.grade !== "number" ||
      !Number.isInteger(item.grade) ||
      item.grade < 0 ||
      item.grade >= project.grading_levels
    ) {
      throw new EvalError(400, "invalid_grade", `grade must be an integer in [0, ${project.grading_levels - 1}]`);
    }
    let queryId = typeof item.query_id === "string" && item.query_id.trim() !== ""
      ? item.query_id.trim()
      : null;
    if (!queryId) {
      const queryText = typeof item.query === "string" ? item.query.trim() : "";
      if (!queryText) {
        throw new EvalError(400, "invalid_request", "query or query_id is required");
      }
      const queryRow = await ensureQuery(db, {
        tenantId,
        projectId,
        text: queryText,
        now: nowIso,
      });
      queryId = queryRow.id;
    } else {
      const existingQuery = await db.get<{ id: string }>(
        "SELECT id FROM eval_queries WHERE id = ? AND tenant_id = ? AND project_id = ?",
        [queryId, tenantId, projectId],
      );
      if (!existingQuery) throw new EvalError(404, "query_not_found");
    }
    const tags = Array.isArray(item.symptom_tags)
      ? item.symptom_tags.filter((tag): tag is string => typeof tag === "string")
      : [];
    const fingerprint =
      typeof item.fingerprint === "string" && item.fingerprint.length > 0
        ? item.fingerprint
        : productFingerprint(project.fingerprint_fields, {
            title: item.title ?? item.item_id,
            category: item.category ?? null,
            image_url: item.image_url ?? null,
            price: item.price ?? null,
            attrs: item.attrs === undefined ? null : typeof item.attrs === "string" ? item.attrs : JSON.stringify(item.attrs),
            item_id: item.item_id.trim(),
          });
    await upsertGoldLabel(db, {
      tenantId,
      projectId,
      queryId,
      itemId: item.item_id.trim(),
      grade: item.grade,
      fingerprint,
      symptomTags: tags,
      source: typeof item.source === "string" && item.source.trim() !== "" ? item.source.trim() : "manual",
      now: nowIso,
    });
    upserted += 1;
  }
  const items = await listGoldLabels(db, tenantId, projectId);
  return { items, upserted };
}

export async function deleteGoldLabel(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  labelId: string,
): Promise<boolean> {
  const result = await db.run(
    "DELETE FROM eval_gold_labels WHERE id = ? AND tenant_id = ? AND project_id = ?",
    [labelId, tenantId, projectId],
  );
  return result.changes > 0;
}

