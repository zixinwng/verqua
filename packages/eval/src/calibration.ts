import { randomId, type LlmClient, type PlatformDatabase } from "@verqua/platform";
import { EvalError } from "./errors.js";
import { listGoldLabels, type GoldLabelScope } from "./gold-labels.js";
import {
  annotateItem,
  computeEce,
  computeWeightedKappa,
  createDeterministicEvalLlmClient,
} from "./llm.js";
import { getProject } from "./projects.js";
import {
  effectiveJudgePromptForConfig,
  promptFingerprint,
} from "./judge-prompt.js";

export interface GoldCalibrationRunInput {
  tenantId: string;
  projectId: string;
  llmConfigId?: string | null;
  llmClient?: LlmClient | null;
  kappaThreshold?: number;
  scope?: GoldLabelScope;
  now?: Date;
}

export interface CalibrationItemResult {
  label_id: string;
  query: string;
  item_id: string;
  title: string;
  expected: number;
  actual: number;
  correct: boolean;
  confidence: number | null;
  reason: string;
}

export interface CalibrationRunDto {
  id: string;
  tenant_id: string;
  project_id: string;
  model: string;
  llm_config_id: string | null;
  status: string;
  kappa: number | null;
  ece: number | null;
  accuracy: number | null;
  confusion_matrix: number[][];
  items?: CalibrationItemResult[];
  passed: boolean;
  kappa_threshold: number;
  sample_count: number;
  metadata: Record<string, unknown>;
  prompt_version: string | null;
  prompt_sha256: string | null;
  prompt_matches_current: boolean;
  created_at: string;
  completed_at: string | null;
}

interface CalibrationRow {
  id: string;
  tenant_id: string;
  project_id: string;
  model: string;
  llm_config_id: string | null;
  status: string;
  kappa: number | null;
  ece: number | null;
  sample_count: number;
  metadata: string;
  created_at: string;
  completed_at: string | null;
}

export function computeConfusionMatrix(
  pairs: Array<{ expected: number; actual: number }>,
  levels: number,
): number[][] {
  const matrix = Array.from({ length: levels }, () =>
    Array.from({ length: levels }, () => 0),
  );
  for (const pair of pairs) {
    if (
      pair.expected >= 0 &&
      pair.expected < levels &&
      pair.actual >= 0 &&
      pair.actual < levels
    ) {
      matrix[pair.expected]![pair.actual] += 1;
    }
  }
  return matrix;
}

function serializeRun(
  row: CalibrationRow,
  currentPromptSha: string | null = null,
): CalibrationRunDto {
  let metadata: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.metadata) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      metadata = parsed as Record<string, unknown>;
    }
  } catch {
    metadata = {};
  }
  const kappaThreshold =
    typeof metadata.kappa_threshold === "number" ? metadata.kappa_threshold : 0.6;
  const confusionMatrix = Array.isArray(metadata.confusion_matrix)
    ? (metadata.confusion_matrix as number[][])
    : [];
  const items = Array.isArray(metadata.items)
    ? (metadata.items as CalibrationItemResult[])
    : undefined;
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    model: row.model,
    llm_config_id: row.llm_config_id,
    status: row.status,
    kappa: row.kappa === null ? null : Number(row.kappa),
    ece: row.ece === null ? null : Number(row.ece),
    accuracy: typeof metadata.accuracy === "number" ? metadata.accuracy : null,
    confusion_matrix: confusionMatrix,
    ...(items ? { items } : {}),
    passed:
      typeof metadata.passed === "boolean"
        ? metadata.passed
        : row.kappa !== null && Number(row.kappa) >= kappaThreshold,
    kappa_threshold: kappaThreshold,
    sample_count: Number(row.sample_count ?? 0),
    metadata,
    prompt_version:
      typeof metadata.prompt_version === "string" ? metadata.prompt_version : null,
    prompt_sha256:
      typeof metadata.prompt_sha256 === "string" ? metadata.prompt_sha256 : null,
    prompt_matches_current: Boolean(
      currentPromptSha &&
        typeof metadata.prompt_sha256 === "string" &&
        metadata.prompt_sha256 === currentPromptSha,
    ),
    created_at: row.created_at,
    completed_at: row.completed_at,
  };
}

export async function listCalibrationRuns(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
): Promise<CalibrationRunDto[]> {
  const rows = await db.all<CalibrationRow>(
    `SELECT id, tenant_id, project_id, model, llm_config_id, status, kappa, ece, sample_count, metadata, created_at, completed_at
     FROM eval_calibration_runs
     WHERE tenant_id = ? AND project_id = ?
     ORDER BY created_at DESC, id DESC`,
    [tenantId, projectId],
  );
  const project = await getProject(db, tenantId, projectId);
  const currentSha = project
    ? promptFingerprint(project).promptSha256
    : null;
  return rows.map((row) => serializeRun(row, currentSha));
}

/**
 * Runs the LLM judge against a project's curated standard bank (or specified
 * scope) and records kappa, ECE, accuracy, confusion matrix, and per-item results.
 */
export async function runGoldLabelCalibration(
  db: PlatformDatabase,
  input: GoldCalibrationRunInput,
): Promise<CalibrationRunDto> {
  const project = await getProject(db, input.tenantId, input.projectId);
  if (!project) throw new EvalError(404, "not_found");
  const scope: GoldLabelScope = input.scope ?? "standard";
  const labels = await listGoldLabels(db, input.tenantId, project.id, { scope });
  if (labels.length === 0) {
    throw new EvalError(422, "gold_labels_empty");
  }
  const client = input.llmClient ?? createDeterministicEvalLlmClient();
  const prompt = effectiveJudgePromptForConfig(project);
  const threshold = input.kappaThreshold ?? project.qc_config.kappa_threshold ?? 0.6;
  const now = input.now ?? new Date();
  const startedAt = now.toISOString();
  const id = randomId("evc");
  await db.run(
    `INSERT INTO eval_calibration_runs
      (id, tenant_id, project_id, model, llm_config_id, status, kappa, ece, sample_count, metadata, created_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.tenantId,
      project.id,
      client.model,
      input.llmConfigId ?? null,
      "running",
      null,
      null,
      labels.length,
      "{}",
      startedAt,
      null,
    ],
  );
  const pairs: Array<{ expected: number; actual: number }> = [];
  const eceItems: Array<{ confidence: number | null; correct: boolean | null }> = [];
  const itemResults: CalibrationItemResult[] = [];
  for (const label of labels) {
    const itemTitle = label.title && label.title.trim() !== "" ? label.title.trim() : label.item_id;
    const annotation = await annotateItem(client, {
      query: label.query ?? label.query_id,
      item: {
        item_id: label.item_id,
        title: itemTitle,
        category: label.category,
        price: label.price,
        ...(label.attrs ? { attrs: label.attrs } : {}),
      },
      levels: project.grading_levels,
      symptomTagsConfig: project.symptom_tags_config,
      systemPrompt: prompt.systemPrompt,
    });
    const correct = annotation.grade === label.grade;
    pairs.push({ expected: label.grade, actual: annotation.grade });
    eceItems.push({
      confidence: annotation.confidence,
      correct,
    });
    itemResults.push({
      label_id: label.id,
      query: label.query ?? label.query_id,
      item_id: label.item_id,
      title: itemTitle,
      expected: label.grade,
      actual: annotation.grade,
      correct,
      confidence: annotation.confidence,
      reason: annotation.reason,
    });
  }
  const kappa = computeWeightedKappa(pairs, project.grading_levels);
  const ece = computeEce(eceItems);
  const accuracy =
    pairs.length === 0
      ? 0
      : pairs.filter((pair) => pair.expected === pair.actual).length / pairs.length;
  const confusionMatrix = computeConfusionMatrix(pairs, project.grading_levels);
  const passed = kappa >= threshold;
  const completedAt = (input.now ? new Date(input.now.getTime() + 1) : new Date()).toISOString();
  const metadata = {
    passed,
    accuracy,
    confusion_matrix: confusionMatrix,
    kappa_threshold: threshold,
    levels: project.grading_levels,
    scope,
    items: itemResults,
    prompt_version: prompt.promptVersion,
    prompt_sha256: prompt.promptSha256,
    system_prompt_sha256: prompt.systemPromptSha256,
    system_prompt: prompt.systemPrompt,
    scoring_guidelines: prompt.scoringGuidelines,
    llm_prompt: prompt.llmPrompt,
  };
  await db.run(
    `UPDATE eval_calibration_runs
     SET status = ?, kappa = ?, ece = ?, sample_count = ?, metadata = ?, completed_at = ?
     WHERE id = ?`,
    ["done", kappa, ece, labels.length, JSON.stringify(metadata), completedAt, id],
  );
  const row = await db.get<CalibrationRow>(
    `SELECT id, tenant_id, project_id, model, llm_config_id, status, kappa, ece, sample_count, metadata, created_at, completed_at
     FROM eval_calibration_runs WHERE id = ?`,
    [id],
  );
  if (!row) throw new EvalError(500, "calibration_run_missing");
  return serializeRun(row, prompt.promptSha256);
}
