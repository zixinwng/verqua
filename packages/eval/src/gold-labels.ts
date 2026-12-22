import type { PlatformDatabase } from "@verqua/platform";
import { EvalError } from "./errors.js";
import { productFingerprint } from "./fingerprint.js";
import { getProject } from "./projects.js";
import { ensureQuery, upsertGoldLabel, type EvalItemRow } from "./rounds.js";

export type GoldLabelScope = "standard" | "reuse" | "all";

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
  is_standard: number | boolean;
  title: string | null;
  category: string | null;
  image_url: string | null;
  price: string | null;
  attrs: string | null;
  rationale: string | null;
  use_count: number;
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
  title: string | null;
  category: string | null;
  image_url: string | null;
  price: string | null;
  attrs: string | null;
  rationale: string | null;
  grade: number;
  fingerprint: string | null;
  symptom_tags: string[];
  source: string;
  is_standard: boolean;
  use_count: number;
  version: number;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface GoldLabelInput {
  query?: string;
  query_id?: string;
  item_id: string;
  title?: string | null;
  category?: string | null;
  image_url?: string | null;
  price?: string | number | null;
  attrs?: unknown;
  rationale?: string | null;
  grade: number;
  fingerprint?: string | null;
  symptom_tags?: unknown;
  source?: string;
  is_standard?: boolean;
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

function serializeGoldLabel(
  row: GoldLabelRow & { query_text?: string | null },
): GoldLabelDto {
  return {
    id: row.id,
    project_id: row.project_id,
    query_id: row.query_id,
    query: row.query_text ?? null,
    item_id: row.item_id,
    title: row.title ?? null,
    category: row.category ?? null,
    image_url: row.image_url ?? null,
    price: row.price ?? null,
    attrs: row.attrs ?? null,
    rationale: row.rationale ?? null,
    grade: Number(row.grade),
    fingerprint: row.fingerprint,
    symptom_tags: parseTags(row.symptom_tags),
    source: row.source,
    is_standard: Boolean(row.is_standard),
    use_count: Number(row.use_count ?? 0),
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
  options: { scope?: GoldLabelScope } = {},
): Promise<GoldLabelDto[]> {
  const scope = options.scope ?? "all";
  const clauses = ["g.tenant_id = ?", "g.project_id = ?", "g.active = ?"];
  const params: unknown[] = [tenantId, projectId, true];
  if (scope === "standard") {
    clauses.push("g.is_standard = ?");
    params.push(true);
  } else if (scope === "reuse") {
    clauses.push("g.is_standard = ?");
    params.push(false);
  }
  const rows = await db.all<GoldLabelRow & { query_text?: string | null }>(
    `SELECT g.id, g.tenant_id, g.project_id, g.query_id, g.item_id, g.grade, g.fingerprint,
            g.symptom_tags, g.source, g.is_standard, g.title, g.category, g.image_url, g.price,
            g.attrs, g.rationale, g.use_count, g.version, g.active, g.created_at, g.updated_at,
            q.text AS query_text
     FROM eval_gold_labels g
     LEFT JOIN eval_queries q ON q.id = g.query_id
     WHERE ${clauses.join(" AND ")}
     ORDER BY g.created_at ASC, g.id ASC`,
    params,
  );
  const dtos = rows.map(serializeGoldLabel);
  // Backfill missing product snapshot metadata from latest eval_items row.
  for (const dto of dtos) {
    if (!dto.title) {
      const snap = await db.get<{
        title: string;
        category: string | null;
        image_url: string | null;
        price: string | null;
        attrs: string | null;
      }>(
        `SELECT title, category, image_url, price, attrs
         FROM eval_items
         WHERE tenant_id = ? AND query_id = ? AND item_id = ?
         ORDER BY created_at DESC LIMIT 1`,
        [tenantId, dto.query_id, dto.item_id],
      );
      if (snap) {
        dto.title = snap.title;
        dto.category = dto.category ?? snap.category;
        dto.image_url = dto.image_url ?? snap.image_url;
        dto.price = dto.price ?? snap.price;
        dto.attrs = dto.attrs ?? snap.attrs;
      }
    }
  }
  return dtos;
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

export async function addStandardFromRoundItem(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  input: {
    itemRowId: string;
    grade?: number;
    rationale?: string | null;
    now?: Date;
  },
): Promise<{ item: GoldLabelDto; upserted: number }> {
  const project = await getProject(db, tenantId, projectId);
  if (!project) throw new EvalError(404, "not_found");
  const item = await db.get<EvalItemRow>(
    `SELECT id, tenant_id, round_id, query_id, item_id, title, category, image_url, price, attrs, rank, fingerprint, created_at
     FROM eval_items WHERE id = ? AND tenant_id = ?`,
    [input.itemRowId, tenantId],
  );
  if (!item) throw new EvalError(404, "item_not_found");

  let grade = input.grade;
  let tags: string[] = [];
  if (grade === undefined || grade === null) {
    const judgments = await db.all<{ source: string; grade: number; symptom_tags: string; created_at: string }>(
      `SELECT source, grade, symptom_tags, created_at
       FROM eval_judgments WHERE round_id = ? AND item_row_id = ? AND source != 'resample'
       ORDER BY created_at DESC`,
      [item.round_id, item.id],
    );
    const priority: Record<string, number> = { arbitration: 4, human: 3, reused: 2, llm: 1 };
    judgments.sort((a, b) => (priority[b.source] ?? 0) - (priority[a.source] ?? 0));
    if (judgments.length === 0) {
      throw new EvalError(400, "invalid_grade", "item has no judgment yet; please provide grade");
    }
    grade = Number(judgments[0]!.grade);
    tags = parseTags(judgments[0]!.symptom_tags);
  }
  if (!Number.isInteger(grade) || grade < 0 || grade >= project.grading_levels) {
    throw new EvalError(400, "invalid_grade", `grade must be an integer in [0, ${project.grading_levels - 1}]`);
  }
  const nowIso = (input.now ?? new Date()).toISOString();
  await upsertGoldLabel(db, {
    tenantId,
    projectId: project.id,
    queryId: item.query_id,
    itemId: item.item_id,
    grade,
    fingerprint: item.fingerprint,
    symptomTags: tags,
    source: "from_round",
    isStandard: true,
    title: item.title,
    category: item.category,
    imageUrl: item.image_url,
    price: item.price,
    attrs: item.attrs,
    rationale: input.rationale?.trim() || null,
    now: nowIso,
  });
  const all = await listGoldLabels(db, tenantId, project.id, { scope: "standard" });
  const match = all.find((x) => x.query_id === item.query_id && x.item_id === item.item_id);
  if (!match) throw new EvalError(500, "gold_label_missing");
  return { item: match, upserted: 1 };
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
    let queryId =
      typeof item.query_id === "string" && item.query_id.trim() !== ""
        ? item.query_id.trim()
        : null;
    if (!queryId) {
      const queryText = typeof item.query === "string" ? item.query.trim() : "";
      if (!queryText) {
        throw new EvalError(400, "invalid_request", "query or query_id is required");
      }
      const queryRow = await ensureQuery(db, {
        tenantId,
        projectId: project.id,
        text: queryText,
        now: nowIso,
      });
      queryId = queryRow.id;
    } else {
      const existingQuery = await db.get<{ id: string }>(
        "SELECT id FROM eval_queries WHERE id = ? AND tenant_id = ? AND project_id = ?",
        [queryId, tenantId, project.id],
      );
      if (!existingQuery) throw new EvalError(404, "query_not_found");
    }
    const tags = Array.isArray(item.symptom_tags)
      ? item.symptom_tags.filter((tag): tag is string => typeof tag === "string")
      : [];
    const attrs =
      item.attrs === undefined || item.attrs === null
        ? null
        : typeof item.attrs === "string"
          ? item.attrs
          : JSON.stringify(item.attrs);
    const price =
      item.price === undefined || item.price === null
        ? null
        : typeof item.price === "number"
          ? String(item.price)
          : String(item.price);
    const title =
      typeof item.title === "string" && item.title.trim() !== "" ? item.title.trim() : null;
    const category =
      typeof item.category === "string" && item.category.trim() !== ""
        ? item.category.trim()
        : null;
    const imageUrl =
      typeof item.image_url === "string" && item.image_url.trim() !== ""
        ? item.image_url.trim()
        : null;
    const rationale =
      typeof item.rationale === "string" && item.rationale.trim() !== ""
        ? item.rationale.trim()
        : null;
    const fingerprint =
      typeof item.fingerprint === "string" && item.fingerprint.length > 0
        ? item.fingerprint
        : productFingerprint(project.fingerprint_fields, {
            title: title ?? item.item_id,
            category,
            image_url: imageUrl,
            price,
            attrs,
            item_id: item.item_id.trim(),
          });
    await upsertGoldLabel(db, {
      tenantId,
      projectId: project.id,
      queryId,
      itemId: item.item_id.trim(),
      grade: item.grade,
      fingerprint,
      symptomTags: tags,
      source: typeof item.source === "string" && item.source.trim() !== "" ? item.source.trim() : "manual",
      isStandard: item.is_standard ?? true,
      title,
      category,
      imageUrl,
      price,
      attrs,
      rationale,
      now: nowIso,
    });
    upserted += 1;
  }
  const items = await listGoldLabels(db, tenantId, project.id);
  return { items, upserted };
}

export async function updateGoldLabel(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  labelId: string,
  patch: {
    grade?: number;
    rationale?: string | null;
    is_standard?: boolean;
    active?: boolean;
    now?: Date;
  },
): Promise<GoldLabelDto | null> {
  const project = await getProject(db, tenantId, projectId);
  if (!project) throw new EvalError(404, "not_found");
  const existing = await db.get<GoldLabelRow>(
    `SELECT * FROM eval_gold_labels WHERE id = ? AND tenant_id = ? AND project_id = ?`,
    [labelId, tenantId, project.id],
  );
  if (!existing) return null;
  const sets: string[] = [];
  const params: unknown[] = [];
  if (patch.grade !== undefined) {
    if (!Number.isInteger(patch.grade) || patch.grade < 0 || patch.grade >= project.grading_levels) {
      throw new EvalError(400, "invalid_grade");
    }
    sets.push("grade = ?");
    params.push(patch.grade);
  }
  if (patch.rationale !== undefined) {
    sets.push("rationale = ?");
    params.push(patch.rationale && patch.rationale.trim() ? patch.rationale.trim() : null);
  }
  if (patch.is_standard !== undefined) {
    sets.push("is_standard = ?");
    params.push(Boolean(patch.is_standard));
  }
  if (patch.active !== undefined) {
    sets.push("active = ?");
    params.push(Boolean(patch.active));
  }
  if (sets.length > 0) {
    sets.push("updated_at = ?");
    params.push((patch.now ?? new Date()).toISOString(), labelId, tenantId, project.id);
    await db.run(
      `UPDATE eval_gold_labels SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ? AND project_id = ?`,
      params,
    );
  }
  const updated = await db.get<GoldLabelRow & { query_text?: string | null }>(
    `SELECT g.*, q.text AS query_text FROM eval_gold_labels g
     LEFT JOIN eval_queries q ON q.id = g.query_id
     WHERE g.id = ? AND g.tenant_id = ?`,
    [labelId, tenantId],
  );
  return updated ? serializeGoldLabel(updated) : null;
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
