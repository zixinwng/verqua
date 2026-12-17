import { randomId, resolveTenantProject, type PlatformDatabase, type ProjectRow } from "@verqua/platform";
import { EvalError } from "./errors.js";
import {
  DEFAULT_SYMPTOM_TAGS_CONFIG,
  parseSymptomTagsConfig,
  validateSymptomTagsConfig,
  type SymptomTagsConfig,
} from "./symptom-tags.js";

export interface EvalProjectConfigRow {
  id: string;
  tenant_id: string;
  project_id: string;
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
  projectId?: string;
  name: string;
  slug?: string;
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

export function serializeProject(
  project: Pick<ProjectRow, "id" | "tenant_id" | "name" | "created_at" | "updated_at">,
  config?: EvalProjectConfigRow | null,
): EvalProject {
  let fields: unknown = DEFAULT_FINGERPRINT_FIELDS;
  if (config) {
    try {
      fields = JSON.parse(config.fingerprint_fields);
    } catch {
      fields = [];
    }
  }
  const fingerprint_fields = Array.isArray(fields)
    ? fields.filter((value): value is string => typeof value === "string")
    : [];
  return {
    id: project.id,
    tenant_id: project.tenant_id,
    name: project.name,
    grading_levels: config?.grading_levels ?? 4,
    fingerprint_fields,
    qc_ratio: config?.qc_ratio ?? 0.1,
    symptom_tags_config: config
      ? parseSymptomTagsConfig(config.symptom_tags_config)
      : DEFAULT_SYMPTOM_TAGS_CONFIG,
    created_at: config?.created_at ?? project.created_at,
    updated_at: config?.updated_at ?? project.updated_at,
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

function slugifyProjectName(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return base || "project";
}

async function ensureEvalConfigRow(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  at: string,
): Promise<EvalProjectConfigRow> {
  const existing = await db.get<EvalProjectConfigRow>(
    `SELECT id, tenant_id, project_id, grading_levels, fingerprint_fields, qc_ratio, symptom_tags_config, created_at, updated_at
     FROM eval_project_configs WHERE tenant_id = ? AND project_id = ?`,
    [tenantId, projectId],
  );
  if (existing) return existing;
  const row: EvalProjectConfigRow = {
    id: randomId("evc"),
    tenant_id: tenantId,
    project_id: projectId,
    grading_levels: 4,
    fingerprint_fields: JSON.stringify(DEFAULT_FINGERPRINT_FIELDS),
    qc_ratio: 0.1,
    symptom_tags_config: JSON.stringify(DEFAULT_SYMPTOM_TAGS_CONFIG),
    created_at: at,
    updated_at: at,
  };
  await db.run(
    `INSERT INTO eval_project_configs
      (id, tenant_id, project_id, grading_levels, fingerprint_fields, qc_ratio, symptom_tags_config, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.tenant_id,
      row.project_id,
      row.grading_levels,
      row.fingerprint_fields,
      row.qc_ratio,
      row.symptom_tags_config,
      row.created_at,
      row.updated_at,
    ],
  );
  return row;
}

export async function createProject(
  db: PlatformDatabase,
  input: CreateProjectInput,
): Promise<EvalProject> {
  const levels = input.gradingLevels ?? 4;
  const symptomInput = input.symptomTagsConfig ?? DEFAULT_SYMPTOM_TAGS_CONFIG;
  const invalid = validateFields({
    name: input.projectId ? input.name || "default" : input.name,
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
  let platformProject: ProjectRow | null = null;
  if (input.projectId) {
    platformProject = await resolveTenantProject(db, input.tenantId, input.projectId);
    if (!platformProject) {
      throw new EvalError(404, "project_not_found", "platform project not found");
    }
  } else {
    const existingDefault = await db.get<{ id: string }>(
      "SELECT id FROM projects WHERE tenant_id = ? AND is_default = ?",
      [input.tenantId, true],
    );
    const id = randomId("proj");
    const slugBase = input.slug?.trim() || slugifyProjectName(input.name);
    const slugConflict = await db.get<{ id: string }>(
      "SELECT id FROM projects WHERE tenant_id = ? AND slug = ?",
      [input.tenantId, slugBase],
    );
    const slug = slugConflict ? `${slugBase}-${id.slice(-4)}` : slugBase;
    await db.run(
      `INSERT INTO projects
        (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
         field_mapping_json, status, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        input.tenantId,
        slug,
        input.name.trim(),
        null,
        null,
        null,
        "{}",
        "active",
        !existingDefault,
        now,
        now,
      ],
    );
    platformProject = (await resolveTenantProject(db, input.tenantId, id))!;
  }

  const existingCfg = await db.get<EvalProjectConfigRow>(
    `SELECT id, tenant_id, project_id, grading_levels, fingerprint_fields, qc_ratio, symptom_tags_config, created_at, updated_at
     FROM eval_project_configs WHERE tenant_id = ? AND project_id = ?`,
    [input.tenantId, platformProject.id],
  );
  const fingerprintFieldsJson = JSON.stringify(input.fingerprintFields ?? DEFAULT_FINGERPRINT_FIELDS);
  const qcRatio = input.qcRatio ?? 0.1;
  const symptomTagsJson = JSON.stringify(validatedTags.config);
  let cfgRow: EvalProjectConfigRow;
  if (existingCfg) {
    cfgRow = {
      ...existingCfg,
      grading_levels: levels,
      fingerprint_fields: fingerprintFieldsJson,
      qc_ratio: qcRatio,
      symptom_tags_config: symptomTagsJson,
      updated_at: now,
    };
    await db.run(
      `UPDATE eval_project_configs
       SET grading_levels = ?, fingerprint_fields = ?, qc_ratio = ?, symptom_tags_config = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`,
      [levels, fingerprintFieldsJson, qcRatio, symptomTagsJson, now, existingCfg.id, input.tenantId],
    );
  } else {
    cfgRow = {
      id: randomId("evc"),
      tenant_id: input.tenantId,
      project_id: platformProject.id,
      grading_levels: levels,
      fingerprint_fields: fingerprintFieldsJson,
      qc_ratio: qcRatio,
      symptom_tags_config: symptomTagsJson,
      created_at: now,
      updated_at: now,
    };
    await db.run(
      `INSERT INTO eval_project_configs
        (id, tenant_id, project_id, grading_levels, fingerprint_fields, qc_ratio, symptom_tags_config, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        cfgRow.id,
        cfgRow.tenant_id,
        cfgRow.project_id,
        cfgRow.grading_levels,
        cfgRow.fingerprint_fields,
        cfgRow.qc_ratio,
        cfgRow.symptom_tags_config,
        cfgRow.created_at,
        cfgRow.updated_at,
      ],
    );
  }
  return serializeProject(platformProject, cfgRow);
}

export async function getProject(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
): Promise<EvalProject | null> {
  const project = await resolveTenantProject(db, tenantId, projectId);
  if (!project) return null;
  const cfg = await ensureEvalConfigRow(db, tenantId, project.id, project.created_at);
  return serializeProject(project, cfg);
}

export async function listProjects(
  db: PlatformDatabase,
  tenantId: string,
): Promise<EvalProject[]> {
  const projects = await db.all<ProjectRow>(
    `SELECT id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
            field_mapping_json, status, is_default, created_at, updated_at
     FROM projects WHERE tenant_id = ?
     ORDER BY is_default DESC, created_at ASC, id ASC`,
    [tenantId],
  );
  const configs = await db.all<EvalProjectConfigRow>(
    `SELECT id, tenant_id, project_id, grading_levels, fingerprint_fields, qc_ratio, symptom_tags_config, created_at, updated_at
     FROM eval_project_configs WHERE tenant_id = ?`,
    [tenantId],
  );
  const cfgMap = new Map(configs.map((c) => [c.project_id, c]));
  return projects.map((project) => serializeProject(project, cfgMap.get(project.id) ?? null));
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
  const project = await resolveTenantProject(db, tenantId, projectId);
  if (!project) return { ok: false, error: "not_found" };
  const now = (patch.now ?? new Date()).toISOString();
  const existingRow = await ensureEvalConfigRow(db, tenantId, project.id, now);
  const existing = serializeProject(project, existingRow);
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

  const updatedCfg: EvalProjectConfigRow = {
    ...existingRow,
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
    `UPDATE eval_project_configs
     SET grading_levels = ?, fingerprint_fields = ?, qc_ratio = ?, symptom_tags_config = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ?`,
    [
      updatedCfg.grading_levels,
      updatedCfg.fingerprint_fields,
      updatedCfg.qc_ratio,
      updatedCfg.symptom_tags_config,
      updatedCfg.updated_at,
      existingRow.id,
      tenantId,
    ],
  );
  return { ok: true, project: serializeProject(project, updatedCfg) };
}
