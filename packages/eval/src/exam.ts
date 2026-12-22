import { randomId, type PlatformDatabase } from "@verqua/platform";
import { EvalError } from "./errors.js";
import { getProject, type EvalQcConfig } from "./projects.js";
import type { GoldLabelRow } from "./gold-labels.js";

export interface RaterQualificationDto {
  id: string;
  project_id: string;
  user_id: string;
  status: "qualified" | "suspended";
  exam_score: number | null;
  exam_total: number | null;
  exam_correct: number | null;
  qualified_at: string | null;
  suspended_at: string | null;
  suspend_reason: string | null;
  updated_at: string;
}

export interface ExamProductSnapshot {
  item_id: string;
  title: string;
  category: string | null;
  image_url: string | null;
  price: string | null;
  attrs: Record<string, unknown> | null;
}

export interface ExamQuestionDto {
  assignment_id: string;
  seq: number;
  query: { text: string };
  product: ExamProductSnapshot;
  grading: { levels: number };
}

export interface ExamBatchResultDto {
  batch_id: string;
  total: number;
  correct: number;
  score: number;
  passed: boolean;
  pass_score: number;
}

interface QualificationRow {
  id: string;
  tenant_id: string;
  project_id: string;
  user_id: string;
  status: "qualified" | "suspended";
  exam_score: number | null;
  exam_total: number | null;
  exam_correct: number | null;
  qualified_at: string | null;
  suspended_at: string | null;
  suspend_reason: string | null;
  updated_at: string;
}

interface ExamAttemptRow {
  id: string;
  tenant_id: string;
  project_id: string;
  user_id: string;
  batch_id: string;
  gold_label_id: string;
  seq: number;
  submitted_grade: number | null;
  submitted_reason: string | null;
  is_correct: number | boolean | null;
  created_at: string;
  submitted_at: string | null;
}

function parseAttrs(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function buildProductFromGold(row: GoldLabelRow): ExamProductSnapshot {
  return {
    item_id: row.item_id,
    title: row.title && row.title.trim() !== "" ? row.title.trim() : row.item_id,
    category: row.category ?? null,
    image_url: row.image_url ?? null,
    price: row.price ?? null,
    attrs: parseAttrs(row.attrs),
  };
}

function serializeQualification(row: QualificationRow): RaterQualificationDto {
  return {
    id: row.id,
    project_id: row.project_id,
    user_id: row.user_id,
    status: row.status,
    exam_score: row.exam_score === null ? null : Number(row.exam_score),
    exam_total: row.exam_total === null ? null : Number(row.exam_total),
    exam_correct: row.exam_correct === null ? null : Number(row.exam_correct),
    qualified_at: row.qualified_at,
    suspended_at: row.suspended_at,
    suspend_reason: row.suspend_reason,
    updated_at: row.updated_at,
  };
}

export async function getRaterQualification(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  userId: string,
): Promise<RaterQualificationDto | null> {
  const row = await db.get<QualificationRow>(
    `SELECT * FROM eval_rater_qualifications WHERE tenant_id = ? AND project_id = ? AND user_id = ?`,
    [tenantId, projectId, userId],
  );
  return row ? serializeQualification(row) : null;
}

export async function countActiveStandardPool(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
): Promise<number> {
  const row = await db.get<{ total: number | string }>(
    `SELECT COUNT(*) AS total FROM eval_gold_labels
     WHERE tenant_id = ? AND project_id = ? AND active = ? AND is_standard = ?`,
    [tenantId, projectId, true, true],
  );
  return Number(row?.total ?? 0);
}

export async function getExamStatus(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  userId: string,
): Promise<{
  require_exam: boolean;
  standard_pool_size: number;
  exam_size: number;
  exam_pass_score: number;
  qualification: RaterQualificationDto | null;
}> {
  const project = await getProject(db, tenantId, projectId);
  if (!project) throw new EvalError(404, "project_not_found");
  const poolSize = await countActiveStandardPool(db, tenantId, project.id);
  const qualification = await getRaterQualification(db, tenantId, project.id, userId);
  return {
    require_exam: project.qc_config.require_exam,
    standard_pool_size: poolSize,
    exam_size: Math.min(project.qc_config.exam_size, poolSize),
    exam_pass_score: project.qc_config.exam_pass_score,
    qualification,
  };
}

export async function startExam(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  userId: string,
  now: Date = new Date(),
): Promise<{ batch_id: string; total: number; answered: number }> {
  const project = await getProject(db, tenantId, projectId);
  if (!project) throw new EvalError(404, "project_not_found");

  // Idempotent: if user has an unanswered attempt in their latest batch, return that batch.
  const latestUnanswered = await db.get<{ batch_id: string }>(
    `SELECT batch_id FROM eval_exam_attempts
     WHERE tenant_id = ? AND project_id = ? AND user_id = ? AND submitted_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
    [tenantId, project.id, userId],
  );
  if (latestUnanswered) {
    const counts = await db.get<{ total: number | string; answered: number | string }>(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN submitted_at IS NOT NULL THEN 1 ELSE 0 END) AS answered
       FROM eval_exam_attempts WHERE batch_id = ? AND tenant_id = ?`,
      [latestUnanswered.batch_id, tenantId],
    );
    return {
      batch_id: latestUnanswered.batch_id,
      total: Number(counts?.total ?? 0),
      answered: Number(counts?.answered ?? 0),
    };
  }

  const pool = await db.all<GoldLabelRow>(
    `SELECT * FROM eval_gold_labels
     WHERE tenant_id = ? AND project_id = ? AND active = ? AND is_standard = ?
     ORDER BY use_count ASC, created_at ASC`,
    [tenantId, project.id, true, true],
  );
  if (pool.length === 0) {
    throw new EvalError(400, "golden_pool_empty", "no standard questions configured for exam");
  }

  const count = Math.min(project.qc_config.exam_size, pool.length);
  const shuffled = [...pool].sort(() => Math.random() - 0.5).slice(0, count);
  const batchId = randomId("exb");
  const at = now.toISOString();
  for (let i = 0; i < shuffled.length; i += 1) {
    await db.run(
      `INSERT INTO eval_exam_attempts
        (id, tenant_id, project_id, user_id, batch_id, gold_label_id, seq, submitted_grade, submitted_reason, is_correct, created_at, submitted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, NULL)`,
      [randomId("exa"), tenantId, project.id, userId, batchId, shuffled[i]!.id, i + 1, at],
    );
  }
  return { batch_id: batchId, total: shuffled.length, answered: 0 };
}

export async function getNextExamQuestion(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  userId: string,
): Promise<{
  question: ExamQuestionDto | null;
  progress: { total: number; answered: number } | null;
  result: ExamBatchResultDto | null;
}> {
  const project = await getProject(db, tenantId, projectId);
  if (!project) throw new EvalError(404, "project_not_found");

  const unanswered = await db.get<ExamAttemptRow>(
    `SELECT * FROM eval_exam_attempts
     WHERE tenant_id = ? AND project_id = ? AND user_id = ? AND submitted_at IS NULL
     ORDER BY created_at DESC, seq ASC LIMIT 1`,
    [tenantId, project.id, userId],
  );
  if (unanswered) {
    const gold = await db.get<GoldLabelRow & { query_text?: string | null }>(
      `SELECT g.*, q.text AS query_text FROM eval_gold_labels g
       LEFT JOIN eval_queries q ON q.id = g.query_id
       WHERE g.id = ? AND g.tenant_id = ?`,
      [unanswered.gold_label_id, tenantId],
    );
    const counts = await db.get<{ total: number | string; answered: number | string }>(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN submitted_at IS NOT NULL THEN 1 ELSE 0 END) AS answered
       FROM eval_exam_attempts WHERE batch_id = ? AND tenant_id = ?`,
      [unanswered.batch_id, tenantId],
    );
    if (gold) {
      return {
        question: {
          assignment_id: unanswered.id,
          seq: Number(unanswered.seq),
          query: { text: gold.query_text ?? gold.query_id },
          product: buildProductFromGold(gold),
          grading: { levels: project.grading_levels },
        },
        progress: {
          total: Number(counts?.total ?? 0),
          answered: Number(counts?.answered ?? 0),
        },
        result: null,
      };
    }
  }

  const latest = await db.get<{ batch_id: string }>(
    `SELECT batch_id FROM eval_exam_attempts
     WHERE tenant_id = ? AND project_id = ? AND user_id = ?
     ORDER BY submitted_at DESC, created_at DESC LIMIT 1`,
    [tenantId, project.id, userId],
  );
  if (!latest) return { question: null, progress: null, result: null };

  const stats = await db.get<{ total: number | string; correct: number | string }>(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN is_correct = ? THEN 1 ELSE 0 END) AS correct
     FROM eval_exam_attempts WHERE batch_id = ? AND tenant_id = ?`,
    [true, latest.batch_id, tenantId],
  );
  const total = Number(stats?.total ?? 0);
  const correct = Number(stats?.correct ?? 0);
  const score = total > 0 ? correct / total : 0;
  return {
    question: null,
    progress: { total, answered: total },
    result: {
      batch_id: latest.batch_id,
      total,
      correct,
      score,
      passed: score >= project.qc_config.exam_pass_score,
      pass_score: project.qc_config.exam_pass_score,
    },
  };
}

export async function submitExamAnswer(
  db: PlatformDatabase,
  tenantId: string,
  userId: string,
  assignmentId: string,
  input: { grade: number; reason?: string | null; now?: Date },
): Promise<{ result: "recorded" }> {
  const attempt = await db.get<ExamAttemptRow>(
    `SELECT * FROM eval_exam_attempts WHERE id = ? AND tenant_id = ? AND user_id = ?`,
    [assignmentId, tenantId, userId],
  );
  if (!attempt) throw new EvalError(404, "not_found");
  if (attempt.submitted_at !== null) {
    throw new EvalError(409, "already_submitted");
  }
  const project = await getProject(db, tenantId, attempt.project_id);
  if (!project) throw new EvalError(404, "project_not_found");
  if (
    !Number.isInteger(input.grade) ||
    input.grade < 0 ||
    input.grade >= project.grading_levels
  ) {
    throw new EvalError(400, "invalid_grade");
  }
  const gold = await db.get<GoldLabelRow>(
    "SELECT * FROM eval_gold_labels WHERE id = ? AND tenant_id = ?",
    [attempt.gold_label_id, tenantId],
  );
  if (!gold) throw new EvalError(404, "gold_label_not_found");

  const nowIso = (input.now ?? new Date()).toISOString();
  const isCorrect = input.grade === Number(gold.grade);
  const reason = input.reason?.trim() ? input.reason.trim() : null;

  await db.run(
    `UPDATE eval_exam_attempts
     SET submitted_grade = ?, submitted_reason = ?, is_correct = ?, submitted_at = ?
     WHERE id = ? AND tenant_id = ?`,
    [input.grade, reason, isCorrect, nowIso, attempt.id, tenantId],
  );
  await db.run(
    `INSERT INTO eval_golden_results
      (id, tenant_id, project_id, round_id, user_id, gold_label_id, context, expected_grade, submitted_grade, is_correct, reason, created_at)
     VALUES (?, ?, ?, NULL, ?, ?, 'exam', ?, ?, ?, ?, ?)`,
    [
      randomId("egr"),
      tenantId,
      attempt.project_id,
      userId,
      gold.id,
      Number(gold.grade),
      input.grade,
      isCorrect,
      reason,
      nowIso,
    ],
  );
  await db.run(
    `UPDATE eval_gold_labels SET use_count = use_count + 1 WHERE id = ? AND tenant_id = ?`,
    [gold.id, tenantId],
  );

  // Check if batch finished
  const remaining = await db.get<{ cnt: number | string }>(
    `SELECT COUNT(*) AS cnt FROM eval_exam_attempts
     WHERE batch_id = ? AND tenant_id = ? AND submitted_at IS NULL`,
    [attempt.batch_id, tenantId],
  );
  if (Number(remaining?.cnt ?? 0) === 0) {
    const stats = await db.get<{ total: number | string; correct: number | string }>(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN is_correct = ? THEN 1 ELSE 0 END) AS correct
       FROM eval_exam_attempts WHERE batch_id = ? AND tenant_id = ?`,
      [true, attempt.batch_id, tenantId],
    );
    const total = Number(stats?.total ?? 0);
    const correct = Number(stats?.correct ?? 0);
    const score = total > 0 ? correct / total : 0;
    if (score >= project.qc_config.exam_pass_score) {
      const existing = await db.get<{ id: string }>(
        `SELECT id FROM eval_rater_qualifications
         WHERE tenant_id = ? AND project_id = ? AND user_id = ?`,
        [tenantId, attempt.project_id, userId],
      );
      if (existing) {
        await db.run(
          `UPDATE eval_rater_qualifications
           SET status = 'qualified', exam_score = ?, exam_total = ?, exam_correct = ?,
               qualified_at = ?, suspended_at = NULL, suspend_reason = NULL, updated_at = ?
           WHERE id = ?`,
          [score, total, correct, nowIso, nowIso, existing.id],
        );
      } else {
        await db.run(
          `INSERT INTO eval_rater_qualifications
            (id, tenant_id, project_id, user_id, status, exam_score, exam_total, exam_correct, qualified_at, suspended_at, suspend_reason, updated_at)
           VALUES (?, ?, ?, ?, 'qualified', ?, ?, ?, ?, NULL, NULL, ?)`,
          [randomId("erq"), tenantId, attempt.project_id, userId, score, total, correct, nowIso, nowIso],
        );
      }
    }
  }
  return { result: "recorded" };
}

export async function evaluateCircuitBreaker(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  userId: string,
  qcConfig: EvalQcConfig,
  now: Date = new Date(),
): Promise<{
  triggered: boolean;
  reason: string | null;
  action: "alert" | "suspend";
  consecutive_wrong: number;
  window_accuracy: number | null;
}> {
  const results = await db.all<{ is_correct: number | boolean }>(
    `SELECT is_correct FROM eval_golden_results
     WHERE tenant_id = ? AND project_id = ? AND user_id = ? AND context = 'in_task'
     ORDER BY created_at DESC, id DESC
     LIMIT ?`,
    [tenantId, projectId, userId, Math.max(qcConfig.breaker_window_size, qcConfig.breaker_consecutive_wrong)],
  );
  let consecutiveWrong = 0;
  for (const row of results) {
    if (!row.is_correct) consecutiveWrong += 1;
    else break;
  }
  const windowSlice = results.slice(0, qcConfig.breaker_window_size);
  const windowAccuracy =
    windowSlice.length >= qcConfig.breaker_window_size
      ? windowSlice.filter((r) => Boolean(r.is_correct)).length / windowSlice.length
      : null;

  let reason: string | null = null;
  if (consecutiveWrong >= qcConfig.breaker_consecutive_wrong) {
    reason = `consecutive_wrong:${consecutiveWrong}`;
  } else if (windowAccuracy !== null && windowAccuracy < qcConfig.breaker_min_accuracy) {
    reason = `window_accuracy:${windowAccuracy.toFixed(2)}`;
  }

  if (reason && qcConfig.breaker_action === "suspend") {
    const nowIso = now.toISOString();
    const existing = await db.get<{ id: string }>(
      `SELECT id FROM eval_rater_qualifications WHERE tenant_id = ? AND project_id = ? AND user_id = ?`,
      [tenantId, projectId, userId],
    );
    if (existing) {
      await db.run(
        `UPDATE eval_rater_qualifications
         SET status = 'suspended', suspended_at = ?, suspend_reason = ?, updated_at = ?
         WHERE id = ?`,
        [nowIso, reason, nowIso, existing.id],
      );
    } else {
      await db.run(
        `INSERT INTO eval_rater_qualifications
          (id, tenant_id, project_id, user_id, status, exam_score, exam_total, exam_correct, qualified_at, suspended_at, suspend_reason, updated_at)
         VALUES (?, ?, ?, ?, 'suspended', NULL, NULL, NULL, NULL, ?, ?, ?)`,
        [randomId("erq"), tenantId, projectId, userId, nowIso, reason, nowIso],
      );
    }
  }

  return {
    triggered: reason !== null,
    reason,
    action: qcConfig.breaker_action,
    consecutive_wrong: consecutiveWrong,
    window_accuracy: windowAccuracy,
  };
}

export async function unsuspendRater(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  userId: string,
  now: Date = new Date(),
): Promise<RaterQualificationDto | null> {
  const existing = await db.get<QualificationRow>(
    `SELECT * FROM eval_rater_qualifications WHERE tenant_id = ? AND project_id = ? AND user_id = ?`,
    [tenantId, projectId, userId],
  );
  if (!existing) return null;
  const nowIso = now.toISOString();
  await db.run(
    `UPDATE eval_rater_qualifications
     SET status = 'qualified', suspended_at = NULL, suspend_reason = NULL, updated_at = ?
     WHERE id = ?`,
    [nowIso, existing.id],
  );
  return getRaterQualification(db, tenantId, projectId, userId);
}

export async function getProjectQcHealth(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
): Promise<{
  qualifications: RaterQualificationDto[];
  suspended_raters: RaterQualificationDto[];
  golden_stats: { served: number; correct: number; accuracy: number | null };
  alerts: Array<{ user_id: string; reason: string; created_at: string }>;
}> {
  const project = await getProject(db, tenantId, projectId);
  if (!project) throw new EvalError(404, "project_not_found");
  const qualRows = await db.all<QualificationRow>(
    `SELECT * FROM eval_rater_qualifications WHERE tenant_id = ? AND project_id = ? ORDER BY updated_at DESC`,
    [tenantId, project.id],
  );
  const qualifications = qualRows.map(serializeQualification);
  const suspended_raters = qualifications.filter((q) => q.status === "suspended");

  const stats = await db.get<{ served: number | string; correct: number | string }>(
    `SELECT COUNT(*) AS served,
            SUM(CASE WHEN is_correct = ? THEN 1 ELSE 0 END) AS correct
     FROM eval_golden_results WHERE tenant_id = ? AND project_id = ? AND context = 'in_task'`,
    [true, tenantId, project.id],
  );
  const served = Number(stats?.served ?? 0);
  const correct = Number(stats?.correct ?? 0);

  const alerts = suspended_raters.map((q) => ({
    user_id: q.user_id,
    reason: q.suspend_reason ?? "circuit_breaker",
    created_at: q.suspended_at ?? q.updated_at,
  }));

  return {
    qualifications,
    suspended_raters,
    golden_stats: {
      served,
      correct,
      accuracy: served > 0 ? correct / served : null,
    },
    alerts,
  };
}
