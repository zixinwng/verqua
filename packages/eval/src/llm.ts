import {
  decryptSecret,
  DEFAULT_LLM_MAX_TOKENS,
  randomId,
  resolveLlmClient,
  tryGenerateStructured,
  type EncryptionKeyInput,
  type LlmClient,
  type LlmProviderRow,
  type PlatformDatabase,
} from "@verqua/platform";
import { findLowScoreQueries, type LowScoreQuery, type LowScoreResult } from "./low-score.js";
import { getProject } from "./projects.js";
import {
  buildDefaultJudgePrompt,
  effectiveJudgePromptForConfig,
  resolveJudgePrompt,
  type ResolvedJudgePrompt,
} from "./judge-prompt.js";
import { getRoundRow, submitJudgment, type EvalItemRow, type EvalJudgment } from "./rounds.js";
import { listEvalPersonas } from "./personas.js";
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
  personalization_fit?: number | null;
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
  persona?: { name: string; cohort?: string; profile?: unknown } | null;
}

export interface CascadeAnnotationResult extends LlmAnnotationResult {
  escalated: boolean;
  votes: LlmAnnotationResult[];
}

export interface CascadeOptions {
  confidenceThreshold?: number;
  symptomTagsConfig?: SymptomTagsConfig;
  systemPrompt?: string;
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
  return buildDefaultJudgePrompt(levels);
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
    ...(input.persona ? { persona: input.persona } : {}),
  });
  const baseSystemPrompt = input.systemPrompt ?? buildSystemPrompt(input.levels);
  const systemPrompt = input.persona
    ? `${baseSystemPrompt}\n\nThis item is evaluated for a specific user persona card. In addition to relevance grade, also return personalization_fit between 0 and 2 (integer: 0 = poor fit to persona preferences/price band, 1 = moderate fit, 2 = strong fit while relevant) in the same JSON object.`
    : baseSystemPrompt;
  const result = await client.generateStructured<unknown>({
    system: systemPrompt,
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
  const rawFit = parsed.personalization_fit;
  const fit =
    typeof rawFit === "number" && Number.isFinite(rawFit)
      ? Math.min(2, Math.max(0, Math.round(rawFit)))
      : null;
  return {
    grade,
    reason: typeof parsed.reason === "string" ? parsed.reason : "",
    confidence,
    symptom_tags: symptomTags,
    ...(input.persona ? { personalization_fit: fit } : {}),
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
    ...(options.systemPrompt ? { systemPrompt: options.systemPrompt } : {}),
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
    ...(options.systemPrompt ? { systemPrompt: options.systemPrompt } : {}),
  });
  return {
    // Conservative tie-break: use the secondary judge's grade when the
    // primary is under-confident; record both votes for audit.
    grade: second.grade,
    reason: second.reason || first.reason,
    confidence: second.confidence ?? first.confidence,
    symptom_tags: [...new Set([...first.symptom_tags, ...second.symptom_tags])],
    ...(first.personalization_fit !== undefined || second.personalization_fit !== undefined
      ? { personalization_fit: second.personalization_fit ?? first.personalization_fit ?? null }
      : {}),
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
    "SELECT tenant_id FROM projects WHERE id = ?",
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
  const prompt = effectiveJudgePromptForConfig(project);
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
      systemPrompt: prompt.systemPrompt,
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
  const metadata = {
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
    ["done", kappa, ece, input.samples.length, JSON.stringify(metadata), completedAt, id],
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
  promptVersion?: string,
): Promise<EvalCalibrationRunRow | null> {
  const rows = await db.all<EvalCalibrationRunRow>(
    `SELECT id, tenant_id, project_id, model, llm_config_id, status, kappa, ece, sample_count, metadata, created_at, completed_at
     FROM eval_calibration_runs
     WHERE project_id = ? AND status = ? AND kappa IS NOT NULL AND kappa >= ?
     ORDER BY created_at DESC, id DESC LIMIT 20`,
    [projectId, "done", kappaThreshold],
  );
  if (rows.length === 0) return null;
  if (!promptVersion) return serializeCalibrationRun(rows[0]!);
  let legacyFallback: EvalCalibrationRunRow | null = null;
  for (const row of rows) {
    let metadata: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(row.metadata) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        metadata = parsed as Record<string, unknown>;
      }
    } catch {
      metadata = {};
    }
    if (metadata.prompt_version === promptVersion) return serializeCalibrationRun(row);
    if (metadata.prompt_version === undefined && legacyFallback === null) {
      legacyFallback = row;
    }
  }
  return legacyFallback ? serializeCalibrationRun(legacyFallback) : null;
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
  prompt_version?: string;
  prompt_source?: "locked" | "config";
  prompt_sha256?: string;
}

export async function preannotateRound(
  db: PlatformDatabase,
  input: PreannotateRoundInput,
): Promise<PreannotateRoundResult> {
  const round = await getRoundRow(db, input.tenantId, input.roundId);
  if (!round) return { annotated: 0, judgments: [] };
  const project = await getProject(db, input.tenantId, round.project_id);
  if (!project) return { annotated: 0, judgments: [] };
  const prompt: ResolvedJudgePrompt = await resolveJudgePrompt(db, project, {
    preferLocked: true,
  });
  const items = await db.all<EvalItemRow & { query_text: string }>(
    `SELECT i.id, i.tenant_id, i.round_id, i.query_id, i.item_id, i.persona_id, i.title, i.category, i.image_url, i.price, i.attrs, i.rank, i.fingerprint, i.created_at, q.text AS query_text
     FROM eval_items i INNER JOIN eval_queries q ON q.id = i.query_id
     WHERE i.round_id = ? ORDER BY i.rank ASC, i.id ASC`,
    [input.roundId],
  );
  const personaMap = new Map<string, { name: string; cohort?: string; profile: import("@verqua/shared").UserProfileV1 }>();
  if (items.some((it) => Boolean(it.persona_id))) {
    const personas = await listEvalPersonas(db, input.tenantId, project.id).catch(() => []);
    for (const p of personas) personaMap.set(p.id, { name: p.name, cohort: p.cohort, profile: p.profile });
  }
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
        ...(item.persona_id && personaMap.get(item.persona_id)
          ? { persona: personaMap.get(item.persona_id)! }
          : {}),
      },
      {
        confidenceThreshold: input.confidenceThreshold ?? 0.8,
        symptomTagsConfig: parseSymptomTagsConfig(project.symptom_tags_config),
        systemPrompt: prompt.systemPrompt,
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
      ...(annotation.personalization_fit !== undefined ? { personalizationFit: annotation.personalization_fit } : {}),
      llmConfigId: input.llmConfigId ?? null,
      ...(input.now ? { now: input.now } : {}),
    });
    judgments.push(judgment);
  }
  if (round.status === "draft") {
    await db.run(
      `UPDATE eval_rounds SET status = ? WHERE id = ? AND tenant_id = ?`,
      ["rating", input.roundId, input.tenantId],
    );
  }
  try {
    const parsedConfig = JSON.parse(round.config || "{}") as unknown;
    if (parsedConfig && typeof parsedConfig === "object" && !Array.isArray(parsedConfig)) {
      const nextConfig = {
        ...(parsedConfig as Record<string, unknown>),
        prompt_version: prompt.promptVersion,
        prompt_source: prompt.source,
      };
      await db.run(
        `UPDATE eval_rounds SET config = ? WHERE id = ? AND tenant_id = ?`,
        [JSON.stringify(nextConfig), input.roundId, input.tenantId],
      );
    }
  } catch {
    // ignore malformed legacy config
  }
  return {
    annotated: judgments.length,
    judgments,
    prompt_version: prompt.promptVersion,
    prompt_source: prompt.source,
    prompt_sha256: prompt.promptSha256,
  };
}

export function createDeterministicEvalLlmClient(): LlmClient {
  return {
    provider: "openai_compatible",
    model: "deterministic-fallback",
    async generateStructured<T>(request: {
      system: string;
      user: string;
      parse?: (value: unknown) => T;
    }) {
      let query = "";
      let title = "";
      let levels = 4;
      try {
        const parsed = JSON.parse(request.user) as {
          query?: unknown;
          item?: { title?: unknown };
          grading_levels?: unknown;
        };
        if (typeof parsed.query === "string") query = parsed.query;
        if (typeof parsed.item?.title === "string") title = parsed.item.title;
        if (
          typeof parsed.grading_levels === "number" &&
          Number.isInteger(parsed.grading_levels) &&
          parsed.grading_levels >= 2
        ) {
          levels = parsed.grading_levels;
        }
      } catch {
        // fall through to conservative defaults
      }
      const tokens = query
        .toLowerCase()
        .split(/\s+/u)
        .map((token) => token.trim())
        .filter(Boolean);
      const normalizedTitle = title.toLowerCase();
      const overlap = tokens.some((token) => normalizedTitle.includes(token));
      const grade = overlap ? Math.min(levels - 1, 2) : 0;
      const data = {
        grade,
        reason: overlap
          ? "deterministic_fallback: title matches query terms"
          : "deterministic_fallback: no relevant title match",
        confidence: 0.5,
        symptom_tags: overlap ? [] : ["low_relevance"],
      };
      const raw = JSON.stringify(data);
      return {
        data: request.parse ? request.parse(data) : (data as unknown as T),
        raw,
        provider: "openai_compatible" as const,
        model: "deterministic-fallback",
        latencyMs: 0,
      };
    },
  };
}

export interface ResolvedEvalLlm {
  client: LlmClient;
  source: "llm" | "fallback";
  llmConfigId: string | null;
  model: string;
}

export async function resolveEvalLlmClient(
  db: PlatformDatabase,
  tenantId: string,
  options: {
    llmClient?: LlmClient | null;
    encryptionKey?: EncryptionKeyInput;
    llmConfigId?: string | null;
  } = {},
): Promise<ResolvedEvalLlm> {
  const requestedId = options.llmConfigId ?? null;
  if (options.llmClient) {
    return {
      client: options.llmClient,
      source: "llm",
      llmConfigId: requestedId,
      model: options.llmClient.model,
    };
  }
  if (options.encryptionKey) {
    try {
      const row = requestedId
        ? await db.get<LlmProviderRow>(
            `SELECT id, tenant_id, name, kind, base_url, model, encrypted_api_key, is_default, created_at
             FROM llm_providers WHERE tenant_id = ? AND id = ?`,
            [tenantId, requestedId],
          )
        : await db.get<LlmProviderRow>(
            `SELECT id, tenant_id, name, kind, base_url, model, encrypted_api_key, is_default, created_at
             FROM llm_providers WHERE tenant_id = ? AND is_default = ?
             ORDER BY created_at ASC, id ASC LIMIT 1`,
            [tenantId, true],
          );
      if (row && row.kind === "openai_compatible" && row.base_url && row.encrypted_api_key) {
        const apiKey = await decryptSecret(options.encryptionKey, row.encrypted_api_key);
        const client = resolveLlmClient({
          provider: row.kind,
          baseUrl: row.base_url,
          apiKey,
          model: row.model,
        });
        if (client) {
          return {
            client,
            source: "llm",
            llmConfigId: row.id,
            model: row.model,
          };
        }
      }
    } catch {
      // Degrade to deterministic fallback when a tenant provider cannot be resolved.
    }
  }
  const fallback = createDeterministicEvalLlmClient();
  return {
    client: fallback,
    source: "fallback",
    llmConfigId: requestedId,
    model: fallback.model,
  };
}

export interface EvalAiInsights {
  summary: string;
  degradation_patterns: string[];
  recommended_actions: string[];
  source: "llm" | "heuristic";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
    .map((entry) => entry.trim());
}

export function buildHeuristicInsights(
  queries: LowScoreQuery[],
  metrics: Record<string, unknown> | null = null,
): EvalAiInsights {
  const total = queries.length;
  const zeroResult = queries.filter((query) => query.zero_result).length;
  const tagCounts = new Map<string, number>();
  for (const query of queries) {
    for (const tag of query.symptom_tags) {
      tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    }
  }
  const topTags = [...tagCounts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, 3);
  const patterns: string[] = [];
  if (zeroResult > 0) {
    patterns.push(`零结果查询 ${zeroResult} 个，占比 ${total > 0 ? Math.round((zeroResult / total) * 100) : 0}%`);
  }
  for (const [tag, count] of topTags) {
    patterns.push(`症状 ${tag} 出现 ${count} 次`);
  }
  const ndcgDelta =
    metrics && typeof metrics.ndcg_delta === "number" ? metrics.ndcg_delta : null;
  const candidateNdcg =
    metrics && typeof metrics.candidate_ndcg === "number" ? metrics.candidate_ndcg : null;
  if (ndcgDelta !== null && ndcgDelta < 0) {
    patterns.push(`门禁 NDCG 下降 ${Math.abs(ndcgDelta).toFixed(4)}`);
  }
  if (patterns.length === 0) {
    patterns.push(total === 0 ? "未发现明显低分查询退化模式" : "低分查询集中在长尾相关性不足");
  }

  const actions: string[] = [];
  if (zeroResult > 0) actions.push("针对零结果查询补充召回或兜底规则");
  if (topTags.length > 0) {
    actions.push(`围绕主要症状 ${topTags.map(([tag]) => tag).join("、")} 生成并沙箱验证干预规则`);
  }
  actions.push("将低分查询推送到问题治理队列以跟踪闭环");
  if (ndcgDelta !== null && ndcgDelta < 0) {
    actions.push("复核候选排序变化并回滚负向规则");
  }

  const summaryParts = [
    `本轮共识别 ${total} 个低分查询`,
    zeroResult > 0 ? `其中零结果 ${zeroResult} 个` : "零结果查询为 0",
    candidateNdcg !== null ? `候选 NDCG=${candidateNdcg.toFixed(4)}` : "",
    topTags.length > 0 ? `主要症状：${topTags.map(([tag]) => tag).join("、")}` : "",
  ].filter(Boolean);
  return {
    summary: `${summaryParts.join("，")}。`,
    degradation_patterns: patterns.slice(0, 6),
    recommended_actions: actions.slice(0, 6),
    source: "heuristic",
  };
}

export async function generateAiInsights(
  db: PlatformDatabase,
  input: {
    tenantId: string;
    roundId: string;
    maxScore?: number;
    symptomTag?: string;
    llmClient: LlmClient;
  },
): Promise<{
  insights: EvalAiInsights;
  lowScore: LowScoreResult;
  metrics: Record<string, unknown> | null;
}> {
  const round = await getRoundRow(db, input.tenantId, input.roundId);
  if (!round) throw new Error("round_not_found");
  const lowScore = await findLowScoreQueries(db, input.roundId, {
    maxScore: input.maxScore ?? 1.5,
    limit: 100,
    ...(input.symptomTag ? { symptomTag: input.symptomTag } : {}),
  });
  const gateRow = await db.get<{ metrics: string | null }>(
    `SELECT metrics FROM eval_gate_runs
     WHERE tenant_id = ? AND (candidate_round_id = ? OR baseline_round_id = ?)
     ORDER BY created_at DESC, id DESC LIMIT 1`,
    [input.tenantId, input.roundId, input.roundId],
  );
  let metrics: Record<string, unknown> | null = null;
  if (gateRow?.metrics) {
    try {
      const parsed = JSON.parse(gateRow.metrics) as unknown;
      if (isRecord(parsed)) metrics = parsed;
    } catch {
      metrics = null;
    }
  }
  const heuristic = buildHeuristicInsights(lowScore.queries, metrics);
  const attempt = await tryGenerateStructured<unknown>(input.llmClient, {
    system:
      "You are an offline search quality analyst. Return strict JSON with summary (string), degradation_patterns (string array), recommended_actions (string array).",
    user: JSON.stringify({
      round_id: round.id,
      metrics,
      low_score_queries: lowScore.queries.slice(0, 20).map((query) => ({
        query: query.query,
        avg_score: query.avg_score,
        zero_result: query.zero_result,
        symptom_tags: query.symptom_tags,
      })),
    }),
    temperature: 0.1,
    maxTokens: DEFAULT_LLM_MAX_TOKENS,
  });
  if (attempt.ok && isRecord(attempt.result.data)) {
    const data = attempt.result.data;
    const summary = typeof data.summary === "string" ? data.summary.trim() : "";
    const patterns = stringList(data.degradation_patterns);
    const actions = stringList(data.recommended_actions);
    if (summary && patterns.length > 0 && actions.length > 0) {
      return {
        insights: {
          summary,
          degradation_patterns: patterns,
          recommended_actions: actions,
          source: "llm",
        },
        lowScore,
        metrics,
      };
    }
  }
  return { insights: heuristic, lowScore, metrics };
}

export async function countRoundProgress(
  db: PlatformDatabase,
  roundId: string,
): Promise<{
  total: number;
  llm_annotated: number;
  judged: number;
  remaining: number;
  progress: number;
}> {
  const totalRow = await db.get<{ n: number | string }>(
    "SELECT COUNT(*) AS n FROM eval_items WHERE round_id = ?",
    [roundId],
  );
  const total = Number(totalRow?.n ?? 0);
  const llmRow = await db.get<{ n: number | string }>(
    `SELECT COUNT(DISTINCT item_row_id) AS n FROM eval_judgments
     WHERE round_id = ? AND source = ?`,
    [roundId, "llm"],
  );
  const judgedRow = await db.get<{ n: number | string }>(
    "SELECT COUNT(DISTINCT item_row_id) AS n FROM eval_judgments WHERE round_id = ?",
    [roundId],
  );
  const llmAnnotated = Number(llmRow?.n ?? 0);
  const judged = Number(judgedRow?.n ?? 0);
  return {
    total,
    llm_annotated: llmAnnotated,
    judged,
    remaining: Math.max(0, total - llmAnnotated),
    progress: total === 0 ? 1 : Math.min(1, llmAnnotated / total),
  };
}
