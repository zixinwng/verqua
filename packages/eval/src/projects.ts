import { randomId, resolveTenantProject, type PlatformDatabase, type ProjectRow } from "@verqua/platform";
import { EvalError } from "./errors.js";
import {
  MAX_LLM_PROMPT_CHARS,
  MAX_SCORING_GUIDELINES_CHARS,
  parseJudgeConfig,
  promptFingerprint,
  type EvalJudgeConfig,
  type EvalLockedPrompt,
} from "./judge-prompt.js";
import {
  DEFAULT_SYMPTOM_TAGS_CONFIG,
  parseSymptomTagsConfig,
  validateSymptomTagsConfig,
  type SymptomTagsConfig,
} from "./symptom-tags.js";

export interface EvalQcConfig {
  kappa_threshold: number;
  require_exam: boolean;
  exam_size: number;
  exam_pass_score: number;
  golden_mix_ratio: number;
  breaker_consecutive_wrong: number;
  breaker_window_size: number;
  breaker_min_accuracy: number;
  breaker_action: "alert" | "suspend";
}

export const DEFAULT_QC_CONFIG: EvalQcConfig = {
  kappa_threshold: 0.6,
  require_exam: true,
  exam_size: 10,
  exam_pass_score: 0.8,
  golden_mix_ratio: 0.05,
  breaker_consecutive_wrong: 2,
  breaker_window_size: 20,
  breaker_min_accuracy: 0.7,
  breaker_action: "suspend",
};

export function parseQcConfig(raw: string | unknown | null | undefined): EvalQcConfig {
  let obj: Record<string, unknown> = {};
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      obj = {};
    }
  } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    obj = raw as Record<string, unknown>;
  }
  const num = (v: unknown, fallback: number, min: number, max: number) =>
    typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : fallback;
  const int = (v: unknown, fallback: number, min: number, max: number) =>
    typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : fallback;
  return {
    kappa_threshold: num(obj.kappa_threshold, DEFAULT_QC_CONFIG.kappa_threshold, 0, 1),
    require_exam: typeof obj.require_exam === "boolean" ? obj.require_exam : DEFAULT_QC_CONFIG.require_exam,
    exam_size: int(obj.exam_size, DEFAULT_QC_CONFIG.exam_size, 1, 100),
    exam_pass_score: num(obj.exam_pass_score, DEFAULT_QC_CONFIG.exam_pass_score, 0, 1),
    golden_mix_ratio: num(obj.golden_mix_ratio, DEFAULT_QC_CONFIG.golden_mix_ratio, 0, 1),
    breaker_consecutive_wrong: int(obj.breaker_consecutive_wrong, DEFAULT_QC_CONFIG.breaker_consecutive_wrong, 1, 50),
    breaker_window_size: int(obj.breaker_window_size, DEFAULT_QC_CONFIG.breaker_window_size, 1, 500),
    breaker_min_accuracy: num(obj.breaker_min_accuracy, DEFAULT_QC_CONFIG.breaker_min_accuracy, 0, 1),
    breaker_action: obj.breaker_action === "alert" ? "alert" : "suspend",
  };
}

export interface EvalProjectConfigRow {
  id: string;
  tenant_id: string;
  project_id: string;
  grading_levels: number;
  fingerprint_fields: string;
  qc_ratio: number;
  qc_config: string;
  symptom_tags_config: string;
  judge_config?: string;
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
  qc_config: EvalQcConfig;
  symptom_tags_config: SymptomTagsConfig;
  scoring_guidelines: string;
  llm_prompt: string;
  prompt_version: string;
  locked_prompt: EvalLockedPrompt | null;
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
  projectId: string;
  gradingLevels?: number;
  fingerprintFields?: string[];
  qcRatio?: number;
  qcConfig?: Partial<EvalQcConfig>;
  symptomTagsConfig?: unknown;
  now?: Date;
}

export interface UpdateProjectInput {
  gradingLevels?: number;
  fingerprintFields?: string[];
  qcRatio?: number;
  qcConfig?: Partial<EvalQcConfig>;
  symptomTagsConfig?: unknown;
  scoringGuidelines?: unknown;
  llmPrompt?: unknown;
  judgeConfig?: Partial<{ locked_prompt: EvalLockedPrompt | null }>;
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
  const gradingLevels = config?.grading_levels ?? 4;
  const symptomTags = config
    ? parseSymptomTagsConfig(config.symptom_tags_config)
    : DEFAULT_SYMPTOM_TAGS_CONFIG;
  const judge = parseJudgeConfig(config?.judge_config);
  const fingerprint = promptFingerprint({
    grading_levels: gradingLevels,
    scoring_guidelines: judge.scoring_guidelines,
    llm_prompt: judge.llm_prompt,
    symptom_tags_config: symptomTags,
  });
  return {
    id: project.id,
    tenant_id: project.tenant_id,
    name: project.name,
    grading_levels: gradingLevels,
    fingerprint_fields,
    qc_ratio: config?.qc_ratio ?? 0.1,
    qc_config: parseQcConfig(config?.qc_config),
    symptom_tags_config: symptomTags,
    scoring_guidelines: judge.scoring_guidelines,
    llm_prompt: judge.llm_prompt,
    prompt_version: fingerprint.promptVersion,
    locked_prompt: judge.locked_prompt,
    created_at: config?.created_at ?? project.created_at,
    updated_at: config?.updated_at ?? project.updated_at,
  };
}

function validateFields(input: {
  gradingLevels?: unknown;
  fingerprintFields?: unknown;
  qcRatio?: unknown;
  symptomTagsConfig?: unknown;
  levels: number;
}): ProjectValidationError | null {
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

async function ensureEvalConfigRow(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  at: string,
): Promise<EvalProjectConfigRow> {
  const existing = await db.get<EvalProjectConfigRow>(
    `SELECT id, tenant_id, project_id, grading_levels, fingerprint_fields, qc_ratio, qc_config, symptom_tags_config, judge_config, created_at, updated_at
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
    qc_config: JSON.stringify(DEFAULT_QC_CONFIG),
    symptom_tags_config: JSON.stringify(DEFAULT_SYMPTOM_TAGS_CONFIG),
    judge_config: JSON.stringify({ scoring_guidelines: "", llm_prompt: "", locked_prompt: null }),
    created_at: at,
    updated_at: at,
  };
  await db.run(
    `INSERT INTO eval_project_configs
      (id, tenant_id, project_id, grading_levels, fingerprint_fields, qc_ratio, qc_config, symptom_tags_config, judge_config, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.tenant_id,
      row.project_id,
      row.grading_levels,
      row.fingerprint_fields,
      row.qc_ratio,
      row.qc_config,
      row.symptom_tags_config,
      row.judge_config ?? "{}",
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
  if (typeof input.projectId !== "string" || input.projectId.trim() === "") {
    throw new EvalError(400, "invalid_request", "projectId is required");
  }
  const levels = input.gradingLevels ?? 4;
  const symptomInput = input.symptomTagsConfig ?? DEFAULT_SYMPTOM_TAGS_CONFIG;
  const invalid = validateFields({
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
  const platformProject = await resolveTenantProject(db, input.tenantId, input.projectId);
  if (!platformProject) {
    throw new EvalError(404, "project_not_found", "platform project not found");
  }

  const existingCfg = await db.get<EvalProjectConfigRow>(
    `SELECT id, tenant_id, project_id, grading_levels, fingerprint_fields, qc_ratio, qc_config, symptom_tags_config, judge_config, created_at, updated_at
     FROM eval_project_configs WHERE tenant_id = ? AND project_id = ?`,
    [input.tenantId, platformProject.id],
  );
  const fingerprintFieldsJson = JSON.stringify(input.fingerprintFields ?? DEFAULT_FINGERPRINT_FIELDS);
  const qcRatio = input.qcRatio ?? 0.1;
  const qcConfigJson = JSON.stringify(
    parseQcConfig({ ...DEFAULT_QC_CONFIG, ...(input.qcConfig ?? {}) }),
  );
  const symptomTagsJson = JSON.stringify(validatedTags.config);
  let cfgRow: EvalProjectConfigRow;
  if (existingCfg) {
    cfgRow = {
      ...existingCfg,
      grading_levels: levels,
      fingerprint_fields: fingerprintFieldsJson,
      qc_ratio: qcRatio,
      qc_config: qcConfigJson,
      symptom_tags_config: symptomTagsJson,
      judge_config: existingCfg.judge_config ?? "{}",
      updated_at: now,
    };
    await db.run(
      `UPDATE eval_project_configs
       SET grading_levels = ?, fingerprint_fields = ?, qc_ratio = ?, qc_config = ?, symptom_tags_config = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`,
      [levels, fingerprintFieldsJson, qcRatio, qcConfigJson, symptomTagsJson, now, existingCfg.id, input.tenantId],
    );
  } else {
    cfgRow = {
      id: randomId("evc"),
      tenant_id: input.tenantId,
      project_id: platformProject.id,
      grading_levels: levels,
      fingerprint_fields: fingerprintFieldsJson,
      qc_ratio: qcRatio,
      qc_config: qcConfigJson,
      symptom_tags_config: symptomTagsJson,
      judge_config: JSON.stringify({ scoring_guidelines: "", llm_prompt: "", locked_prompt: null }),
      created_at: now,
      updated_at: now,
    };
    await db.run(
      `INSERT INTO eval_project_configs
        (id, tenant_id, project_id, grading_levels, fingerprint_fields, qc_ratio, qc_config, symptom_tags_config, judge_config, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        cfgRow.id,
        cfgRow.tenant_id,
        cfgRow.project_id,
        cfgRow.grading_levels,
        cfgRow.fingerprint_fields,
        cfgRow.qc_ratio,
        cfgRow.qc_config,
        cfgRow.symptom_tags_config,
        cfgRow.judge_config ?? "{}",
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

  const existingJudge = parseJudgeConfig(existingRow.judge_config);
  let nextScoringGuidelines = existingJudge.scoring_guidelines;
  let nextLlmPrompt = existingJudge.llm_prompt;
  if (patch.scoringGuidelines !== undefined) {
    if (
      typeof patch.scoringGuidelines !== "string" ||
      patch.scoringGuidelines.length > MAX_SCORING_GUIDELINES_CHARS
    ) {
      return {
        ok: false,
        error: "invalid_request",
        detail: `scoring_guidelines must be a string up to ${MAX_SCORING_GUIDELINES_CHARS} characters`,
      };
    }
    nextScoringGuidelines = patch.scoringGuidelines;
  }
  if (patch.llmPrompt !== undefined) {
    if (
      typeof patch.llmPrompt !== "string" ||
      patch.llmPrompt.length > MAX_LLM_PROMPT_CHARS
    ) {
      return {
        ok: false,
        error: "invalid_request",
        detail: `llm_prompt must be a string up to ${MAX_LLM_PROMPT_CHARS} characters`,
      };
    }
    nextLlmPrompt = patch.llmPrompt;
  }
  const nextJudge: EvalJudgeConfig = {
    scoring_guidelines: nextScoringGuidelines,
    llm_prompt: nextLlmPrompt,
    locked_prompt:
      patch.judgeConfig?.locked_prompt !== undefined
        ? patch.judgeConfig.locked_prompt
        : existingJudge.locked_prompt,
  };

  const mergedQcConfig =
    patch.qcConfig !== undefined
      ? parseQcConfig({ ...existing.qc_config, ...patch.qcConfig })
      : existing.qc_config;

  const updatedCfg: EvalProjectConfigRow = {
    ...existingRow,
    grading_levels: levels,
    fingerprint_fields:
      patch.fingerprintFields !== undefined
        ? JSON.stringify(patch.fingerprintFields)
        : existingRow.fingerprint_fields,
    qc_ratio: patch.qcRatio ?? existingRow.qc_ratio,
    qc_config: JSON.stringify(mergedQcConfig),
    symptom_tags_config: JSON.stringify(validatedTags.config),
    judge_config: JSON.stringify(nextJudge),
    updated_at: now,
  };
  await db.run(
    `UPDATE eval_project_configs
     SET grading_levels = ?, fingerprint_fields = ?, qc_ratio = ?, qc_config = ?, symptom_tags_config = ?, judge_config = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ?`,
    [
      updatedCfg.grading_levels,
      updatedCfg.fingerprint_fields,
      updatedCfg.qc_ratio,
      updatedCfg.qc_config,
      updatedCfg.symptom_tags_config,
      updatedCfg.judge_config ?? "{}",
      updatedCfg.updated_at,
      existingRow.id,
      tenantId,
    ],
  );
  return { ok: true, project: serializeProject(project, updatedCfg) };
}
