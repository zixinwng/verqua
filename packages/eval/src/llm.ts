import {
  randomId,
  type LlmClient,
  type PlatformDatabase,
} from "@verqua/platform";
import { getProject } from "./projects.js";
import { getRoundRow, submitJudgment, type EvalItemRow, type EvalJudgment } from "./rounds.js";
import {
  filterLlmSymptomTags,
  parseSymptomTagsConfig,
  type SymptomTagsConfig,
} from "./symptom-tags.js";

export interface EvalCalibrationRunRow {
  id: string;
  tenant_id: string;
  project_id: string;
  model: string;
  llm_config_id: string | null;
  status: "running" | "done";
  kappa: number | null;
  ece: number | null;
  sample_count: number;
  metadata: string;
  created_at: string;
  completed_at: string | null;
}

export interface LlmAnnotationResult {
  grade: number;
  reason: string;
  confidence: number | null;
  symptom_tags: string[];
}

export interface AnnotateItemInput {
  query: string;
  item: {
    item_id?: string;
    title: string;
    category?: string | null;
    price?: string | number | null;
    attrs?: unknown;
  };
  levels: number;
  symptomTagsConfig?: SymptomTagsConfig;
  systemPrompt?: string;
}

export interface CascadeAnnotationResult extends LlmAnnotationResult {
  escalated: boolean;
  votes: LlmAnnotationResult[];
}

export interface CascadeOptions {
  confidenceThreshold?: number;
  symptomTagsConfig?: SymptomTagsConfig;
}

export interface CalibrationSample {
  query: string;
  item: AnnotateItemInput["item"];
  expectedGrade: number;
}

export interface RunCalibrationInput {
  projectId: string;
  model: string;
  llmClient: LlmClient;
  samples: CalibrationSample[];
  llmConfigId?: string | null;
  tenantId?: string;
  symptomTagsConfig?: SymptomTagsConfig;
}

export interface RecordCalibrationRunInput {
  projectId: string;
  tenantId?: string;
  model: string;
  llmConfigId?: string | null;
  kappa: number;
  ece?: number | null;
  sampleCount?: number;
  metadata?: Record<string, unknown>;
  now?: Date;
}

function buildSystemPrompt(levels: number): string {
  return [
    "You are an offline search relevance judge.",
    `Assign an integer relevance grade from 0 to ${levels - 1}.`,
    "Return strict JSON with fields: grade, reason, confidence (0..1), symptom_tags (string array).",
    "Low grades (0 or 1) must include a concrete reason.",
  ].join(" ");
}

export async function annotateItem(
  client: LlmClient,
  input: AnnotateItemInput,
): Promise<LlmAnnotationResult> {
  const user = JSON.stringify({
    query: input.query,
    item: input.item,
    grading_levels: input.levels,
    symptom_tags: input.symptomTagsConfig?.tags.map((tag) => tag.key) ?? [],
  });
  const result = await client.generateStructured<unknown>({
    system: input.systemPrompt ?? buildSystemPrompt(input.levels),
    user,
    parse: (value) => {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new Error("expected a JSON object");
      }
      return value;
    },
  });
  const parsed = result.data as Record<string, unknown>;
  const grade = parsed.grade;
  if (
    typeof grade !== "number" ||
    !Number.isInteger(grade) ||
    grade < 0 ||
    grade >= input.levels
  ) {
    throw new Error("invalid grade from LLM");
  }
  const confidence =
    typeof parsed.confidence === "number" &&
    Number.isFinite(parsed.confidence) &&
    parsed.confidence >= 0 &&
    parsed.confidence <= 1
      ? parsed.confidence
      : null;
  let symptomTags: string[];
  if (input.symptomTagsConfig) {
    symptomTags = filterLlmSymptomTags(input.symptomTagsConfig, parsed.symptom_tags).tags;
  } else {
    symptomTags = Array.isArray(parsed.symptom_tags)
      ? parsed.symptom_tags.filter((tag): tag is string => typeof tag === "string")
      : [];
  }
  return {
    grade,
    reason: typeof parsed.reason === "string" ? parsed.reason : "",
    confidence,
    symptom_tags: symptomTags,
  };
}

export async function cascadeAnnotateItem(
  primary: LlmClient,
  secondary: LlmClient | null | undefined,
  input: AnnotateItemInput,
  options: CascadeOptions = {},
): Promise<CascadeAnnotationResult> {
  const threshold = options.confidenceThreshold ?? 0.8;
  const first = await annotateItem(primary, {
    ...input,
    ...(options.symptomTagsConfig
      ? { symptomTagsConfig: options.symptomTagsConfig }
      : {}),
  });
  const confident =
    first.confidence !== null && first.confidence >= threshold;
  if (confident || !secondary) {
    return { ...first, escalated: false, votes: [first] };
  }
  const second = await annotateItem(secondary, {
    ...input,
    ...(options.symptomTagsConfig
      ? { symptomTagsConfig: options.symptomTagsConfig }
      : {}),
  });
  return {
    // Conservative tie-break: use the secondary judge's grade when the
    // primary is under-confident; record both votes for audit.
    grade: second.grade,
    reason: second.reason || first.reason,
    confidence: second.confidence ?? first.confidence,
    symptom_tags: [...new Set([...first.symptom_tags, ...second.symptom_tags])],
    escalated: true,
    votes: [first, second],
  };
}

/** Quadratic weighted Cohen's kappa over `(expected, actual)` grade pairs. */
export function computeWeightedKappa(
  pairs: Array<{ expected: number; actual: number }>,
  levels: number,
): number {
  if (pairs.length === 0 || levels <= 1) return 0;
  const matrix = Array.from({ length: levels }, () =>
    Array.from({ length: levels }, () => 0),
  );
  for (const pair of pairs) {
    if (
      pair.expected < 0 ||
      pair.expected >= levels ||
      pair.actual < 0 ||
      pair.actual >= levels
    ) {
      continue;
    }
    matrix[pair.expected]![pair.actual] += 1;
  }
  const total = pairs.length;
  const rowSums = matrix.map((row) => row.reduce((sum, value) => sum + value, 0));
  const colSums = Array.from({ length: levels }, (_, col) =>
    matrix.reduce((sum, row) => sum + row[col]!, 0),
  );
  const weight = (a: number, b: number) =>
    1 - ((a - b) * (a - b)) / ((levels - 1) * (levels - 1));
  let observed = 0;
  let expected = 0;
  for (let a = 0; a < levels; a += 1) {
    for (let b = 0; b < levels; b += 1) {
      const w = weight(a, b);
      observed += w * matrix[a]![b]!;
      expected += w * (rowSums[a]! * colSums[b]!);
    }
  }
  observed /= total;
  expected /= total * total;
  if (Math.abs(1 - expected) < 1e-12) {
    return observed >= 1 - 1e-12 ? 1 : 0;
  }
  return (observed - expected) / (1 - expected);
}

/** Expected calibration error over confidence/correct pairs (CONTRACTS §3.4). */
export function computeEce(
  items: Array<{ confidence: number | null; correct: boolean | null }>,
  bucketCount = 10,
): number | null {
  const total = items.length;
  if (total === 0 || bucketCount <= 0) return null;
  const buckets = Array.from({ length: bucketCount }, () => ({
    count: 0,
    correct: 0,
    confidenceSum: 0,
  }));
  let valid = 0;
  for (const item of items) {
    if (item.confidence === null || item.correct === null) continue;
    valid += 1;
    const index = Math.min(
      bucketCount - 1,
      Math.max(0, Math.floor(item.confidence * bucketCount)),
    );
    const bucket = buckets[index]!;
    bucket.count += 1;
    bucket.correct += item.correct ? 1 : 0;
    bucket.confidenceSum += item.confidence;
  }
  if (valid === 0 || valid / total < 0.5) return null;
  let ece = 0;
  for (const bucket of buckets) {
    if (bucket.count === 0) continue;
    const accuracy = bucket.correct / bucket.count;
    const meanConfidence = bucket.confidenceSum / bucket.count;
    ece += (bucket.count / valid) * Math.abs(accuracy - meanConfidence);
  }
  return ece;
}

async function tenantForProject(
  db: PlatformDatabase,
  projectId: string,
): Promise<string> {
  const row = await db.get<{ tenant_id: string }>(
    "SELECT tenant_id FROM eval_projects WHERE id = ?",
    [projectId],
  );
  if (!row) throw new Error("eval project not found");
  return row.tenant_id;
}

function serializeCalibrationRun(row: EvalCalibrationRunRow): EvalCalibrationRunRow {
  return row;
}

export async function recordCalibrationRun(
  db: PlatformDatabase,
  input: RecordCalibrationRunInput,
): Promise<EvalCalibrationRunRow> {
  const tenantId = input.tenantId ?? (await tenantForProject(db, input.projectId));
  const now = (input.now ?? new Date()).toISOString();
  const row: EvalCalibrationRunRow = {
    id: randomId("evc"),
    tenant_id: tenantId,
    project_id: input.projectId,
    model: input.model,
    llm_config_id: input.llmConfigId ?? null,
    status: "done",
    kappa: input.kappa,
    ece: input.ece ?? null,
    sample_count: input.sampleCount ?? 0,
    metadata: JSON.stringify(input.metadata ?? {}),
    created_at: now,
    completed_at: now,
  };
  await db.run(
    `INSERT INTO eval_calibration_runs
      (id, tenant_id, project_id, model, llm_config_id, status, kappa, ece, sample_count, metadata, created_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.tenant_id,
      row.project_id,
      row.model,
      row.llm_config_id,
      row.status,
      row.kappa,
      row.ece,
      row.sample_count,
      row.metadata,
      row.created_at,
      row.completed_at,
    ],
  );
  return serializeCalibrationRun(row);
}

export async function runCalibration(
  db: PlatformDatabase,
  input: RunCalibrationInput,
): Promise<EvalCalibrationRunRow> {
  const tenantId = input.tenantId ?? (await tenantForProject(db, input.projectId));
  const project = await getProject(db, tenantId, input.projectId);
  if (!project) throw new Error("eval project not found");
  const startedAt = new Date().toISOString();
  const id = randomId("evc");
  await db.run(
    `INSERT INTO eval_calibration_runs
      (id, tenant_id, project_id, model, llm_config_id, status, kappa, ece, sample_count, metadata, created_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      tenantId,
      input.projectId,
      input.model,
      input.llmConfigId ?? null,
      "running",
      null,
      null,
      input.samples.length,
      "{}",
      startedAt,
      null,
    ],
  );

  const pairs: Array<{ expected: number; actual: number }> = [];
  const eceItems: Array<{ confidence: number | null; correct: boolean | null }> = [];
  for (const sample of input.samples) {
    const result = await annotateItem(input.llmClient, {
      query: sample.query,
      item: sample.item,
      levels: project.grading_levels,
      ...(input.symptomTagsConfig ?? project.symptom_tags_config
        ? {
            symptomTagsConfig:
              input.symptomTagsConfig ?? project.symptom_tags_config,
          }
        : {}),
    });
    pairs.push({ expected: sample.expectedGrade, actual: result.grade });
    eceItems.push({
      confidence: result.confidence,
      correct: result.grade === sample.expectedGrade,
    });
  }
  const kappa = computeWeightedKappa(pairs, project.grading_levels);
  const ece = computeEce(eceItems);
  const completedAt = new Date().toISOString();
  await db.run(
    `UPDATE eval_calibration_runs
     SET status = ?, kappa = ?, ece = ?, sample_count = ?, completed_at = ?
     WHERE id = ?`,
    ["done", kappa, ece, input.samples.length, completedAt, id],
  );
  const row = await db.get<EvalCalibrationRunRow>(
    `SELECT id, tenant_id, project_id, model, llm_config_id, status, kappa, ece, sample_count, metadata, created_at, completed_at
     FROM eval_calibration_runs WHERE id = ?`,
    [id],
  );
  if (!row) throw new Error("calibration run disappeared");
  return serializeCalibrationRun(row);
}

export async function findCalibratedLlm(
  db: PlatformDatabase,
  projectId: string,
  kappaThreshold = 0.6,
): Promise<EvalCalibrationRunRow | null> {
  const row = await db.get<EvalCalibrationRunRow>(
    `SELECT id, tenant_id, project_id, model, llm_config_id, status, kappa, ece, sample_count, metadata, created_at, completed_at
     FROM eval_calibration_runs
     WHERE project_id = ? AND status = ? AND kappa IS NOT NULL AND kappa >= ?
     ORDER BY created_at DESC, id DESC LIMIT 1`,
    [projectId, "done", kappaThreshold],
  );
  return row ? serializeCalibrationRun(row) : null;
}

export interface PreannotateRoundInput {
  tenantId: string;
  roundId: string;
  llmClient: LlmClient;
  secondaryClient?: LlmClient | null;
  llmConfigId?: string | null;
  confidenceThreshold?: number;
  now?: Date;
}

export interface PreannotateRoundResult {
  annotated: number;
  judgments: EvalJudgment[];
}

export async function preannotateRound(
  db: PlatformDatabase,
  input: PreannotateRoundInput,
): Promise<PreannotateRoundResult> {
  const round = await getRoundRow(db, input.tenantId, input.roundId);
  if (!round) return { annotated: 0, judgments: [] };
  const project = await getProject(db, input.tenantId, round.project_id);
  if (!project) return { annotated: 0, judgments: [] };
  const items = await db.all<EvalItemRow & { query_text: string }>(
    `SELECT i.id, i.tenant_id, i.round_id, i.query_id, i.item_id, i.title, i.category, i.image_url, i.price, i.attrs, i.rank, i.fingerprint, i.created_at, q.text AS query_text
     FROM eval_items i INNER JOIN eval_queries q ON q.id = i.query_id
     WHERE i.round_id = ? ORDER BY i.rank ASC, i.id ASC`,
    [input.roundId],
  );
  const judgments: EvalJudgment[] = [];
  for (const item of items) {
    const existing = await db.get<{ id: string }>(
      `SELECT id FROM eval_judgments WHERE round_id = ? AND item_row_id = ? AND source = ? LIMIT 1`,
      [input.roundId, item.id, "llm"],
    );
    if (existing) continue;
    const annotation = await cascadeAnnotateItem(
      input.llmClient,
      input.secondaryClient ?? null,
      {
        query: item.query_text,
        item: {
          item_id: item.item_id,
          title: item.title,
          category: item.category,
          price: item.price,
          ...(item.attrs ? { attrs: item.attrs } : {}),
        },
        levels: project.grading_levels,
        symptomTagsConfig: parseSymptomTagsConfig(project.symptom_tags_config),
      },
      {
        confidenceThreshold: input.confidenceThreshold ?? 0.8,
        symptomTagsConfig: parseSymptomTagsConfig(project.symptom_tags_config),
      },
    );
    const judgment = await submitJudgment(db, {
      tenantId: input.tenantId,
      roundId: input.roundId,
      itemRowId: item.id,
      source: "llm",
      grade: annotation.grade,
      reason: annotation.reason,
      confidence: annotation.confidence,
      symptomTags: annotation.symptom_tags,
      llmConfigId: input.llmConfigId ?? null,
      ...(input.now ? { now: input.now } : {}),
    });
    judgments.push(judgment);
  }
  return { annotated: judgments.length, judgments };
}
