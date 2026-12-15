import { randomId, type PlatformDatabase } from "@verqua/platform";
import { EvalError } from "./errors.js";
import {
  DEFAULT_SYMPTOM_TAGS_CONFIG,
  parseSymptomTagsConfig,
  validateSymptomTagsConfig,
  type SymptomTagsConfig,
} from "./symptom-tags.js";

export interface EvalProjectRow {
  id: string;
  tenant_id: string;
  name: string;
  grading_levels: number;
  fingerprint_fields: string;
  qc_ratio: number;
  symptom_tags_config: string;
  created_at: string;
  updated_at: string;
}

export interface EvalProject {
  id: string;
  tenant_id: string;
  name: string;
  grading_levels: number;
  fingerprint_fields: string[];
  qc_ratio: number;
  symptom_tags_config: SymptomTagsConfig;
  created_at: string;
  updated_at: string;
}

export interface ProjectValidationError {
  ok: false;
  error: "invalid_request";
  detail: string;
}

export interface CreateProjectInput {
  tenantId: string;
  name: string;
  gradingLevels?: number;
  fingerprintFields?: string[];
  qcRatio?: number;
  symptomTagsConfig?: unknown;
  now?: Date;
}

export interface UpdateProjectInput {
  name?: string;
  gradingLevels?: number;
  fingerprintFields?: string[];
  qcRatio?: number;
  symptomTagsConfig?: unknown;
  now?: Date;
}

export const DEFAULT_FINGERPRINT_FIELDS = [
  "title",
  "category",
  "image_url",
  "price",
];

export function parseGradingLevels(raw: unknown, fallback = 4): number {
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 2 && raw <= 20) {
    return raw;
  }
  return fallback;
}

export function serializeProject(row: EvalProjectRow): EvalProject {
  let fields: unknown = [];
  try {
    fields = JSON.parse(row.fingerprint_fields);
  } catch {
    fields = [];
  }
  const fingerprint_fields = Array.isArray(fields)
    ? fields.filter((value): value is string => typeof value === "string")
    : [];
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    name: row.name,
    grading_levels: row.grading_levels,
    fingerprint_fields,
    qc_ratio: row.qc_ratio,
    symptom_tags_config: parseSymptomTagsConfig(row.symptom_tags_config),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function validateFields(input: {
  name?: unknown;
  gradingLevels?: unknown;
  fingerprintFields?: unknown;
  qcRatio?: unknown;
  symptomTagsConfig?: unknown;
  levels: number;
}): ProjectValidationError | null {
  if (input.name !== undefined) {
    if (typeof input.name !== "string" || input.name.trim() === "") {
      return { ok: false, error: "invalid_request", detail: "name must be a non-empty string" };
    }
  }
  if (input.gradingLevels !== undefined) {
    if (
      typeof input.gradingLevels !== "number" ||
      !Number.isInteger(input.gradingLevels) ||
      input.gradingLevels < 2 ||
      input.gradingLevels > 20
    ) {
      return {
        ok: false,
        error: "invalid_request",
        detail: "grading_levels must be an integer between 2 and 20",
      };
    }
  }
  if (input.fingerprintFields !== undefined) {
    if (
      !Array.isArray(input.fingerprintFields) ||
      input.fingerprintFields.some((value) => typeof value !== "string" || value.trim() === "")
    ) {
      return {
        ok: false,
        error: "invalid_request",
        detail: "fingerprint_fields must be an array of non-empty strings",
      };
    }
  }
  if (input.qcRatio !== undefined) {
    if (
      typeof input.qcRatio !== "number" ||
      !Number.isFinite(input.qcRatio) ||
      input.qcRatio < 0 ||
      input.qcRatio > 1
    ) {
      return {
        ok: false,
        error: "invalid_request",
        detail: "qc_ratio must be a number between 0 and 1",
      };
    }
  }
  if (input.symptomTagsConfig !== undefined) {
    const validated = validateSymptomTagsConfig(input.symptomTagsConfig, input.levels);
    if (!validated.ok) return validated;
  }
  return null;
}

export async function createProject(
  db: PlatformDatabase,
  input: CreateProjectInput,
): Promise<EvalProject> {
  const levels = input.gradingLevels ?? 4;
  const symptomInput = input.symptomTagsConfig ?? DEFAULT_SYMPTOM_TAGS_CONFIG;
  const invalid = validateFields({
    name: input.name,
    gradingLevels: levels,
    fingerprintFields: input.fingerprintFields ?? DEFAULT_FINGERPRINT_FIELDS,
    qcRatio: input.qcRatio ?? 0.1,
    symptomTagsConfig: symptomInput,
    levels,
  });
  if (invalid) throw new EvalError(400, "invalid_request", invalid.detail);
  const validatedTags = validateSymptomTagsConfig(symptomInput, levels);
  if (!validatedTags.ok) throw new EvalError(400, "invalid_request", validatedTags.detail);

  const now = (input.now ?? new Date()).toISOString();
  const row: EvalProjectRow = {
    id: randomId("evp"),
    tenant_id: input.tenantId,
    name: input.name.trim(),
    grading_levels: levels,
    fingerprint_fields: JSON.stringify(input.fingerprintFields ?? DEFAULT_FINGERPRINT_FIELDS),
    qc_ratio: input.qcRatio ?? 0.1,
    symptom_tags_config: JSON.stringify(validatedTags.config),
    created_at: now,
    updated_at: now,
  };
  await db.run(
    `INSERT INTO eval_projects
      (id, tenant_id, name, grading_levels, fingerprint_fields, qc_ratio, symptom_tags_config, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.tenant_id,
      row.name,
      row.grading_levels,
      row.fingerprint_fields,
      row.qc_ratio,
      row.symptom_tags_config,
      row.created_at,
      row.updated_at,
    ],
  );
  return serializeProject(row);
}

export async function getProject(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
): Promise<EvalProject | null> {
  const row = await db.get<EvalProjectRow>(
    `SELECT id, tenant_id, name, grading_levels, fingerprint_fields, qc_ratio, symptom_tags_config, created_at, updated_at
     FROM eval_projects WHERE id = ? AND tenant_id = ?`,
    [projectId, tenantId],
  );
  return row ? serializeProject(row) : null;
}

export async function listProjects(
  db: PlatformDatabase,
  tenantId: string,
): Promise<EvalProject[]> {
  const rows = await db.all<EvalProjectRow>(
    `SELECT id, tenant_id, name, grading_levels, fingerprint_fields, qc_ratio, symptom_tags_config, created_at, updated_at
     FROM eval_projects WHERE tenant_id = ? ORDER BY created_at ASC, id ASC`,
    [tenantId],
  );
  return rows.map(serializeProject);
}

export type UpdateProjectResult =
  | { ok: true; project: EvalProject }
  | { ok: false; error: "invalid_request" | "not_found"; detail?: string };

export async function updateProject(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  patch: UpdateProjectInput,
): Promise<UpdateProjectResult> {
  const existingRow = await db.get<EvalProjectRow>(
    `SELECT id, tenant_id, name, grading_levels, fingerprint_fields, qc_ratio, symptom_tags_config, created_at, updated_at
     FROM eval_projects WHERE id = ? AND tenant_id = ?`,
    [projectId, tenantId],
  );
  if (!existingRow) return { ok: false, error: "not_found" };
  const existing = serializeProject(existingRow);
  const levels = patch.gradingLevels ?? existing.grading_levels;
  const invalid = validateFields({
    name: patch.name,
    gradingLevels: patch.gradingLevels,
    fingerprintFields: patch.fingerprintFields,
    qcRatio: patch.qcRatio,
    symptomTagsConfig: patch.symptomTagsConfig,
    levels,
  });
  if (invalid) return invalid;
  const validatedTags = validateSymptomTagsConfig(
    patch.symptomTagsConfig !== undefined
      ? patch.symptomTagsConfig
      : existing.symptom_tags_config,
    levels,
  );
  if (!validatedTags.ok) return validatedTags;

  const now = (patch.now ?? new Date()).toISOString();
  const updated: EvalProjectRow = {
    ...existingRow,
    name: patch.name !== undefined ? patch.name.trim() : existingRow.name,
    grading_levels: levels,
    fingerprint_fields:
      patch.fingerprintFields !== undefined
        ? JSON.stringify(patch.fingerprintFields)
        : existingRow.fingerprint_fields,
    qc_ratio: patch.qcRatio ?? existingRow.qc_ratio,
    symptom_tags_config: JSON.stringify(validatedTags.config),
    updated_at: now,
  };
  await db.run(
    `UPDATE eval_projects
     SET name = ?, grading_levels = ?, fingerprint_fields = ?, qc_ratio = ?, symptom_tags_config = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ?`,
    [
      updated.name,
      updated.grading_levels,
      updated.fingerprint_fields,
      updated.qc_ratio,
      updated.symptom_tags_config,
      updated.updated_at,
      projectId,
      tenantId,
    ],
  );
  return { ok: true, project: serializeProject(updated) };
}
