import { listEvalPersonas } from "./personas.js";
import { randomId, type PlatformDatabase } from "@verqua/platform";
import { EvalError } from "./errors.js";
import {
  buildProductFromGold,
  countActiveStandardPool,
  evaluateCircuitBreaker,
  getRaterQualification,
  type ExamProductSnapshot,
} from "./exam.js";
import type { GoldLabelRow } from "./gold-labels.js";
import { getProject } from "./projects.js";
import {
  getRoundRow,
  selectQcItemIds,
  serializeJudgment,
  submitJudgment,
  type EvalItemRow,
  type EvalJudgment,
  type EvalJudgmentRow,
} from "./rounds.js";

export interface RatingTaskDto {
  assignment_id: string;
  round_id: string | null;
  round_name: string | null;
  query: { text: string };
  product: ExamProductSnapshot;
  grading: { levels: number };
  persona_id?: string;
  persona?: import("./personas.js").EvalPersona;
}

export interface ArbitrationCaseDto {
  item_row_id: string;
  round_id: string;
  round_name: string;
  query_id: string;
  query: { text: string };
  product: ExamProductSnapshot;
  grading: { levels: number };
  disagreement_type: "human_human" | "human_llm" | "llm_llm" | "resample_overturn";
  judgments: Array<{
    label: "A" | "B";
    grade: number;
    reason: string | null;
    symptom_tags: string[];
  }>;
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

function buildProductFromItem(item: EvalItemRow): ExamProductSnapshot {
  return {
    item_id: item.item_id,
    title: item.title,
    category: item.category,
    image_url: item.image_url,
    price: item.price,
    attrs: parseAttrs(item.attrs),
  };
}

interface RegularCandidate {
  round_id: string;
  round_name: string;
  mode: string;
  item: EvalItemRow;
  query_text: string;
}

async function loadPendingRegularItems(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  userId: string,
  roundId?: string,
): Promise<RegularCandidate[]> {
  const roundClauses = [
    "r.tenant_id = ?",
    "r.project_id = ?",
    "r.status IN ('draft', 'rating', 'arbitrating')",
  ];
  const params: unknown[] = [tenantId, projectId];
  if (roundId && roundId.trim() !== "") {
    roundClauses.push("r.id = ?");
    params.push(roundId.trim());
  }
  const rows = await db.all<EvalItemRow & { round_name: string; round_mode: string; query_text: string }>(
    `SELECT i.*, r.name AS round_name, r.mode AS round_mode, q.text AS query_text
     FROM eval_items i
     INNER JOIN eval_rounds r ON r.id = i.round_id
     INNER JOIN eval_queries q ON q.id = i.query_id
     WHERE ${roundClauses.join(" AND ")}
     ORDER BY r.created_at ASC, i.rank ASC, i.id ASC`,
    params,
  );
  if (rows.length === 0) return [];

  const roundIds = [...new Set(rows.map((r) => r.round_id))];
  const placeholders = roundIds.map(() => "?").join(", ");
  const judgments = await db.all<EvalJudgmentRow>(
    `SELECT * FROM eval_judgments WHERE tenant_id = ? AND round_id IN (${placeholders})`,
    [tenantId, ...roundIds],
  );
  const byItem = new Map<string, EvalJudgment[]>();
  for (const j of judgments.map(serializeJudgment)) {
    const list = byItem.get(j.item_row_id) ?? [];
    list.push(j);
    byItem.set(j.item_row_id, list);
  }

  const candidates: RegularCandidate[] = [];
  for (const row of rows) {
    const itemJudgments = byItem.get(row.id) ?? [];
    if (itemJudgments.some((j) => j.source === "arbitration" || j.source === "reused")) continue;
    const humans = itemJudgments.filter((j) => j.source === "human");
    if (humans.some((j) => j.annotator_id === userId)) continue;
    const llms = itemJudgments.filter((j) => j.source === "llm");

    let needsHuman = false;
    if (row.round_mode === "human") {
      needsHuman = humans.length < 2;
    } else if (row.round_mode === "llm_human") {
      needsHuman = humans.length < 1;
    } else {
      // llm_cascade / llm_panel: needs human review if unjudged or low confidence
      needsHuman =
        humans.length === 0 &&
        (llms.length === 0 || llms.some((l) => l.confidence !== null && l.confidence < 0.8));
    }
    if (needsHuman) {
      candidates.push({
        round_id: row.round_id,
        round_name: row.round_name,
        mode: row.round_mode,
        item: row,
        query_text: row.query_text,
      });
    }
  }
  return candidates;
}

export async function getNextRatingTask(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  userId: string,
  options: { roundId?: string; now?: Date; forceMixRoll?: number } = {},
): Promise<{
  task: RatingTaskDto | null;
  qualification: "qualified" | "required" | "suspended" | "exempt";
  suspend_reason?: string | null;
  pending_count: number;
}> {
  const project = await getProject(db, tenantId, projectId);
  if (!project) throw new EvalError(404, "project_not_found");

  const regular = await loadPendingRegularItems(
    db,
    tenantId,
    project.id,
    userId,
    options.roundId,
  );
  const poolSize = await countActiveStandardPool(db, tenantId, project.id);

  // Qualification gate
  if (project.qc_config.require_exam && poolSize > 0) {
    const qual = await getRaterQualification(db, tenantId, project.id, userId);
    if (!qual) {
      return { task: null, qualification: "required", pending_count: regular.length };
    }
    if (qual.status === "suspended") {
      return {
        task: null,
        qualification: "suspended",
        suspend_reason: qual.suspend_reason,
        pending_count: regular.length,
      };
    }
  }

  const qualState: "qualified" | "exempt" =
    project.qc_config.require_exam && poolSize > 0 ? "qualified" : "exempt";
  const personaMap = new Map<string, import("./personas.js").EvalPersona>();
  try {
    for (const persona of await listEvalPersonas(db, tenantId, project.id)) {
      personaMap.set(persona.id, persona);
    }
  } catch {
    // Isolated DBs without persona table simply omit persona card on tasks.
  }

  // Priority 1: pending resample task not judged by this user
  const resampleRow = await db.get<{
    id: string;
    round_id: string;
    item_row_id: string;
  }>(
    options.roundId
      ? `SELECT id, round_id, item_row_id FROM eval_resample_tasks
         WHERE tenant_id = ? AND project_id = ? AND round_id = ? AND status = 'pending'
         ORDER BY created_at ASC LIMIT 1`
      : `SELECT id, round_id, item_row_id FROM eval_resample_tasks
         WHERE tenant_id = ? AND project_id = ? AND status = 'pending'
         ORDER BY created_at ASC LIMIT 1`,
    options.roundId ? [tenantId, project.id, options.roundId] : [tenantId, project.id],
  );
  if (resampleRow) {
    const item = await db.get<EvalItemRow & { round_name: string; query_text: string }>(
      `SELECT i.*, r.name AS round_name, q.text AS query_text
       FROM eval_items i
       INNER JOIN eval_rounds r ON r.id = i.round_id
       INNER JOIN eval_queries q ON q.id = i.query_id
       WHERE i.id = ? AND i.tenant_id = ?`,
      [resampleRow.item_row_id, tenantId],
    );
    const alreadyJudgedByUser = await db.get<{ id: string }>(
      `SELECT id FROM eval_judgments WHERE round_id = ? AND item_row_id = ? AND annotator_id = ? LIMIT 1`,
      [resampleRow.round_id, resampleRow.item_row_id, userId],
    );
    if (item && !alreadyJudgedByUser) {
      return {
        task: {
          assignment_id: resampleRow.id,
          round_id: item.round_id,
          round_name: item.round_name,
          query: { text: item.query_text },
          product: buildProductFromItem(item),
          grading: { levels: project.grading_levels },
          ...(item.persona_id && personaMap.get(item.persona_id)
            ? { persona_id: item.persona_id, persona: personaMap.get(item.persona_id)! }
            : {}),
        },
        qualification: qualState,
        pending_count: regular.length + 1,
      };
    }
  }

  // Priority 2: existing unsubmitted golden assignment OR random in-task mix (only when regular exists)
  const existingGolden = await db.get<{ id: string; gold_label_id: string; round_id: string | null }>(
    `SELECT id, gold_label_id, round_id FROM eval_golden_assignments
     WHERE tenant_id = ? AND project_id = ? AND user_id = ? AND status = 'assigned'
     ORDER BY created_at ASC LIMIT 1`,
    [tenantId, project.id, userId],
  );
  if (existingGolden) {
    const gold = await db.get<GoldLabelRow & { query_text?: string | null }>(
      `SELECT g.*, q.text AS query_text FROM eval_gold_labels g
       LEFT JOIN eval_queries q ON q.id = g.query_id
       WHERE g.id = ? AND g.tenant_id = ?`,
      [existingGolden.gold_label_id, tenantId],
    );
    if (gold) {
      return {
        task: {
          assignment_id: existingGolden.id,
          round_id: existingGolden.round_id,
          round_name: regular[0]?.round_name ?? null,
          query: { text: gold.query_text ?? gold.query_id },
          product: buildProductFromGold(gold),
          grading: { levels: project.grading_levels },
        },
        qualification: qualState,
        pending_count: regular.length,
      };
    }
  }

  if (regular.length > 0 && poolSize > 0 && project.qc_config.golden_mix_ratio > 0) {
    const roll = options.forceMixRoll ?? Math.random();
    if (roll < project.qc_config.golden_mix_ratio) {
      const now = options.now ?? new Date();
      const cutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const seen = await db.all<{ gold_label_id: string }>(
        `SELECT DISTINCT gold_label_id FROM eval_golden_results
         WHERE tenant_id = ? AND project_id = ? AND user_id = ? AND created_at >= ?`,
        [tenantId, project.id, userId, cutoff],
      );
      const seenSet = new Set(seen.map((s) => s.gold_label_id));
      const pool = await db.all<GoldLabelRow & { query_text?: string | null }>(
        `SELECT g.*, q.text AS query_text FROM eval_gold_labels g
         LEFT JOIN eval_queries q ON q.id = g.query_id
         WHERE g.tenant_id = ? AND g.project_id = ? AND g.active = ? AND g.is_standard = ?
         ORDER BY g.use_count ASC, g.created_at ASC`,
        [tenantId, project.id, true, true],
      );
      const pick = pool.find((g) => !seenSet.has(g.id)) ?? pool[0];
      if (pick) {
        const assignmentId = randomId("ega");
        await db.run(
          `INSERT INTO eval_golden_assignments
            (id, tenant_id, project_id, round_id, user_id, gold_label_id, status, created_at, submitted_at)
           VALUES (?, ?, ?, ?, ?, ?, 'assigned', ?, NULL)`,
          [assignmentId, tenantId, project.id, regular[0]!.round_id, userId, pick.id, now.toISOString()],
        );
        return {
          task: {
            assignment_id: assignmentId,
            round_id: regular[0]!.round_id,
            round_name: regular[0]!.round_name,
            query: { text: pick.query_text ?? pick.query_id },
            product: buildProductFromGold(pick),
            grading: { levels: project.grading_levels },
          },
          qualification: qualState,
          pending_count: regular.length,
        };
      }
    }
  }

  // Priority 3: regular unjudged item
  const next = regular[0];
  if (!next) {
    return { task: null, qualification: qualState, pending_count: 0 };
  }
  return {
    task: {
      assignment_id: `item:${next.round_id}:${next.item.id}`,
      round_id: next.round_id,
      round_name: next.round_name,
      query: { text: next.query_text },
      product: buildProductFromItem(next.item),
      grading: { levels: project.grading_levels },
      ...(next.item.persona_id && personaMap.get(next.item.persona_id)
        ? { persona_id: next.item.persona_id, persona: personaMap.get(next.item.persona_id)! }
        : {}),
    },
    qualification: qualState,
    pending_count: regular.length,
  };
}

export async function submitRatingTask(
  db: PlatformDatabase,
  tenantId: string,
  userId: string,
  assignmentId: string,
  input: { grade: number; reason?: string | null; symptomTags?: unknown; personalizationFit?: number | null; now?: Date },
): Promise<{ result: "recorded" }> {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();

  // Case 1: Opaque in-task golden assignment (does NOT pollute eval_judgments)
  if (assignmentId.startsWith("ega_")) {
    const ga = await db.get<{
      id: string;
      project_id: string;
      round_id: string | null;
      gold_label_id: string;
      status: string;
    }>(
      `SELECT id, project_id, round_id, gold_label_id, status
       FROM eval_golden_assignments WHERE id = ? AND tenant_id = ? AND user_id = ?`,
      [assignmentId, tenantId, userId],
    );
    if (!ga) throw new EvalError(404, "not_found");
    if (ga.status !== "assigned") throw new EvalError(409, "already_submitted");
    const project = await getProject(db, tenantId, ga.project_id);
    if (!project) throw new EvalError(404, "project_not_found");
    if (!Number.isInteger(input.grade) || input.grade < 0 || input.grade >= project.grading_levels) {
      throw new EvalError(400, "invalid_grade");
    }
    const reason = input.reason?.trim() ? input.reason.trim() : null;
    if (input.grade < 2 && !reason) {
      throw new EvalError(400, "reason_required");
    }
    const gold = await db.get<GoldLabelRow>(
      "SELECT * FROM eval_gold_labels WHERE id = ? AND tenant_id = ?",
      [ga.gold_label_id, tenantId],
    );
    if (!gold) throw new EvalError(404, "gold_label_not_found");

    const isCorrect = input.grade === Number(gold.grade);
    await db.run(
      `UPDATE eval_golden_assignments SET status = 'submitted', submitted_at = ? WHERE id = ?`,
      [nowIso, ga.id],
    );
    await db.run(
      `INSERT INTO eval_golden_results
        (id, tenant_id, project_id, round_id, user_id, gold_label_id, context, expected_grade, submitted_grade, is_correct, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'in_task', ?, ?, ?, ?, ?)`,
      [
        randomId("egr"),
        tenantId,
        ga.project_id,
        ga.round_id,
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
    await evaluateCircuitBreaker(db, tenantId, ga.project_id, userId, project.qc_config, now);
    return { result: "recorded" };
  }

  // Case 2: QC resample task
  if (assignmentId.startsWith("ers_")) {
    const rs = await db.get<{
      id: string;
      project_id: string;
      round_id: string;
      item_row_id: string;
      original_grade: number;
      status: string;
    }>(
      `SELECT id, project_id, round_id, item_row_id, original_grade, status
       FROM eval_resample_tasks WHERE id = ? AND tenant_id = ?`,
      [assignmentId, tenantId],
    );
    if (!rs) throw new EvalError(404, "not_found");
    if (rs.status !== "pending") throw new EvalError(409, "already_submitted");
    await submitJudgment(db, {
      tenantId,
      roundId: rs.round_id,
      itemRowId: rs.item_row_id,
      grade: input.grade,
      reason: input.reason ?? null,
      source: "resample",
      symptomTags: input.symptomTags,
      personalizationFit: input.personalizationFit,
      annotatorId: userId,
      now,
    });
    const overturned = input.grade !== Number(rs.original_grade);
    await db.run(
      `UPDATE eval_resample_tasks
       SET status = 'submitted', assigned_user_id = ?, regrade = ?, overturned = ?, submitted_at = ?
       WHERE id = ?`,
      [userId, input.grade, overturned, nowIso, rs.id],
    );
    if (overturned) {
      await db.run(
        `UPDATE eval_rounds SET status = 'arbitrating' WHERE id = ? AND tenant_id = ? AND status = 'done'`,
        [rs.round_id, tenantId],
      );
    }
    return { result: "recorded" };
  }

  // Case 3: Regular item task (`item:<roundId>:<itemRowId>`)
  if (assignmentId.startsWith("item:")) {
    const [, roundId, itemRowId] = assignmentId.split(":");
    if (!roundId || !itemRowId) throw new EvalError(400, "invalid_request");
    await submitJudgment(db, {
      tenantId,
      roundId,
      itemRowId,
      grade: input.grade,
      reason: input.reason ?? null,
      source: "human",
      symptomTags: input.symptomTags,
      personalizationFit: input.personalizationFit,
      annotatorId: userId,
      now,
    });
    const round = await getRoundRow(db, tenantId, roundId);
    if (round && round.status === "draft") {
      await db.run(
        `UPDATE eval_rounds SET status = 'rating' WHERE id = ? AND tenant_id = ?`,
        [roundId, tenantId],
      );
    }
    return { result: "recorded" };
  }

  throw new EvalError(400, "invalid_request", "unknown assignment_id format");
}

export async function triggerRoundResample(
  db: PlatformDatabase,
  tenantId: string,
  roundId: string,
  now: Date = new Date(),
): Promise<{ sampled: number; skipped: number; already_in_progress?: boolean }> {
  const round = await getRoundRow(db, tenantId, roundId);
  if (!round) throw new EvalError(404, "not_found");
  if (round.status !== "done") throw new EvalError(409, "round_not_done");

  const existing = await db.get<{ cnt: number | string }>(
    `SELECT COUNT(*) AS cnt FROM eval_resample_tasks WHERE round_id = ? AND tenant_id = ? AND status = 'pending'`,
    [roundId, tenantId],
  );
  if (Number(existing?.cnt ?? 0) > 0) {
    return { sampled: 0, skipped: 0, already_in_progress: true };
  }

  const project = await getProject(db, tenantId, round.project_id);
  if (!project) throw new EvalError(404, "project_not_found");

  const items = await db.all<{ id: string; query_id: string }>(
    `SELECT id, query_id FROM eval_items WHERE round_id = ? AND tenant_id = ? ORDER BY id ASC`,
    [roundId, tenantId],
  );
  if (items.length === 0 || project.qc_ratio <= 0) {
    return { sampled: 0, skipped: 0 };
  }

  let selectedIds = selectQcItemIds(
    items.map((i) => i.id),
    project.qc_ratio,
  );
  if (selectedIds.length === 0) {
    selectedIds = [items[0]!.id];
  }

  const itemMap = new Map(items.map((i) => [i.id, i]));
  const nowIso = now.toISOString();
  let sampled = 0;
  let skipped = 0;

  for (const itemRowId of selectedIds) {
    const item = itemMap.get(itemRowId);
    if (!item) continue;
    const votes = await db.all<{ source: string; grade: number; created_at: string }>(
      `SELECT source, grade, created_at FROM eval_judgments
       WHERE round_id = ? AND item_row_id = ? AND source != 'resample' ORDER BY created_at DESC`,
      [roundId, itemRowId],
    );
    const priority: Record<string, number> = { arbitration: 4, human: 3, reused: 2, llm: 1 };
    votes.sort((a, b) => (priority[b.source] ?? 0) - (priority[a.source] ?? 0));
    if (votes.length === 0) {
      skipped += 1;
      continue;
    }
    await db.run(
      `INSERT INTO eval_resample_tasks
        (id, tenant_id, project_id, round_id, item_row_id, query_id, original_grade, status, assigned_user_id, regrade, overturned, created_at, submitted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, NULL, ?, NULL)`,
      [randomId("ers"), tenantId, round.project_id, roundId, itemRowId, item.query_id, Number(votes[0]!.grade), nowIso],
    );
    sampled += 1;
  }

  return { sampled, skipped };
}

export interface DetectedDisagreement {
  item_row_id: string;
  round_id: string;
  round_name: string;
  query_id: string;
  query_text: string;
  item: EvalItemRow;
  disagreement_type: "human_human" | "human_llm" | "llm_llm" | "resample_overturn";
  ballotA: { grade: number; reason: string | null; symptom_tags: string[]; annotator_id: string | null };
  ballotB: { grade: number; reason: string | null; symptom_tags: string[]; annotator_id: string | null };
}

export async function findProjectDisagreements(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  roundId?: string,
): Promise<DetectedDisagreement[]> {
  const clauses = ["i.tenant_id = ?", "r.project_id = ?"];
  const params: unknown[] = [tenantId, projectId];
  if (roundId && roundId.trim() !== "") {
    clauses.push("r.id = ?");
    params.push(roundId.trim());
  }
  const items = await db.all<EvalItemRow & { round_name: string; query_text: string }>(
    `SELECT i.*, r.name AS round_name, q.text AS query_text
     FROM eval_items i
     INNER JOIN eval_rounds r ON r.id = i.round_id
     INNER JOIN eval_queries q ON q.id = i.query_id
     WHERE ${clauses.join(" AND ")}
     ORDER BY r.created_at DESC, i.rank ASC`,
    params,
  );
  if (items.length === 0) return [];
  const roundIds = [...new Set(items.map((i) => i.round_id))];
  const placeholders = roundIds.map(() => "?").join(", ");
  const judgments = await db.all<EvalJudgmentRow>(
    `SELECT * FROM eval_judgments WHERE tenant_id = ? AND round_id IN (${placeholders}) ORDER BY created_at ASC, id ASC`,
    [tenantId, ...roundIds],
  );
  const byItem = new Map<string, EvalJudgment[]>();
  for (const j of judgments.map(serializeJudgment)) {
    const list = byItem.get(j.item_row_id) ?? [];
    list.push(j);
    byItem.set(j.item_row_id, list);
  }

  const out: DetectedDisagreement[] = [];
  for (const item of items) {
    const list = byItem.get(item.id) ?? [];
    if (list.length < 2) continue;
    const latestArb = [...list].reverse().find((j) => j.source === "arbitration");
    const relevant = latestArb
      ? list.filter((j) => j.created_at > latestArb.created_at && j.source !== "arbitration")
      : list.filter((j) => j.source !== "arbitration");
    if (relevant.length === 0) continue;

    const humans = relevant.filter((j) => j.source === "human");
    const llms = relevant.filter((j) => j.source === "llm");
    const resamples = relevant.filter((j) => j.source === "resample");

    // 1. QC resample overturn
    if (resamples.length > 0) {
      const qc = resamples[resamples.length - 1]!;
      const orig = humans[humans.length - 1] ?? llms[llms.length - 1];
      if (orig && qc.grade !== orig.grade) {
        out.push({
          item_row_id: item.id,
          round_id: item.round_id,
          round_name: item.round_name,
          query_id: item.query_id,
          query_text: item.query_text,
          item,
          disagreement_type: "resample_overturn",
          ballotA: { grade: orig.grade, reason: orig.reason, symptom_tags: orig.symptom_tags, annotator_id: orig.annotator_id },
          ballotB: { grade: qc.grade, reason: qc.reason, symptom_tags: qc.symptom_tags, annotator_id: qc.annotator_id },
        });
        continue;
      }
    }

    // 2. Dual human disagreement
    if (humans.length >= 2) {
      const h1 = humans[humans.length - 2]!;
      const h2 = humans[humans.length - 1]!;
      if (h1.grade !== h2.grade) {
        out.push({
          item_row_id: item.id,
          round_id: item.round_id,
          round_name: item.round_name,
          query_id: item.query_id,
          query_text: item.query_text,
          item,
          disagreement_type: "human_human",
          ballotA: { grade: h1.grade, reason: h1.reason, symptom_tags: h1.symptom_tags, annotator_id: h1.annotator_id },
          ballotB: { grade: h2.grade, reason: h2.reason, symptom_tags: h2.symptom_tags, annotator_id: h2.annotator_id },
        });
        continue;
      }
    }

    // 3. Human vs LLM disagreement
    if (humans.length === 1 && llms.length >= 1) {
      const h = humans[0]!;
      const l = llms[llms.length - 1]!;
      if (h.grade !== l.grade) {
        out.push({
          item_row_id: item.id,
          round_id: item.round_id,
          round_name: item.round_name,
          query_id: item.query_id,
          query_text: item.query_text,
          item,
          disagreement_type: "human_llm",
          ballotA: { grade: h.grade, reason: h.reason, symptom_tags: h.symptom_tags, annotator_id: h.annotator_id },
          ballotB: { grade: l.grade, reason: l.reason, symptom_tags: l.symptom_tags, annotator_id: l.annotator_id },
        });
        continue;
      }
    }

    // 4. Dual LLM disagreement
    if (llms.length >= 2 && humans.length === 0) {
      const l1 = llms[llms.length - 2]!;
      const l2 = llms[llms.length - 1]!;
      if (l1.grade !== l2.grade) {
        out.push({
          item_row_id: item.id,
          round_id: item.round_id,
          round_name: item.round_name,
          query_id: item.query_id,
          query_text: item.query_text,
          item,
          disagreement_type: "llm_llm",
          ballotA: { grade: l1.grade, reason: l1.reason, symptom_tags: l1.symptom_tags, annotator_id: l1.annotator_id },
          ballotB: { grade: l2.grade, reason: l2.reason, symptom_tags: l2.symptom_tags, annotator_id: l2.annotator_id },
        });
      }
    }
  }
  return out;
}

export interface EvalPendingCounts {
  arbitration_pending: number;
  manual_review_pending: number;
}

/**
 * Side-effect free pending work counts for the overview inbox. Never creates
 * golden assignments or mutates any eval state.
 */
export async function getEvalPendingCounts(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  userId?: string | null,
): Promise<EvalPendingCounts> {
  const disagreements = await findProjectDisagreements(db, tenantId, projectId);
  const regular = await loadPendingRegularItems(
    db,
    tenantId,
    projectId,
    userId ?? "__anonymous__",
  );
  return {
    arbitration_pending: disagreements.length,
    manual_review_pending: regular.length,
  };
}

export async function getNextArbitrationCase(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  userId: string,
  options: { roundId?: string; isAdmin?: boolean } = {},
): Promise<{ case: ArbitrationCaseDto | null; pending_count: number }> {
  const project = await getProject(db, tenantId, projectId);
  if (!project) throw new EvalError(404, "project_not_found");
  const all = await findProjectDisagreements(db, tenantId, project.id, options.roundId);
  if (all.length === 0) return { case: null, pending_count: 0 };

  const nonSelf = all.filter(
    (d) => d.ballotA.annotator_id !== userId && d.ballotB.annotator_id !== userId,
  );
  const pick = nonSelf[0] ?? (options.isAdmin ? all[0] : null);
  if (!pick) return { case: null, pending_count: all.length };

  const flip = Math.random() < 0.5;
  const first = flip ? pick.ballotB : pick.ballotA;
  const second = flip ? pick.ballotA : pick.ballotB;

  return {
    case: {
      item_row_id: pick.item_row_id,
      round_id: pick.round_id,
      round_name: pick.round_name,
      query_id: pick.query_id,
      query: { text: pick.query_text },
      product: buildProductFromItem(pick.item),
      grading: { levels: project.grading_levels },
      disagreement_type: pick.disagreement_type,
      judgments: [
        { label: "A", grade: first.grade, reason: first.reason, symptom_tags: first.symptom_tags },
        { label: "B", grade: second.grade, reason: second.reason, symptom_tags: second.symptom_tags },
      ],
    },
    pending_count: all.length,
  };
}

export interface WorkbenchSummary {
  project_id: string;
  pending_tasks: number;
  pending_arbitrations: number;
  total_pending: number;
  can_arbitrate: boolean;
}

/**
 * Pure read model for sidebar badges. Never creates golden assignments,
 * resample tasks or any other rows.
 */
export async function getWorkbenchSummary(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  userId: string,
  options: { roundId?: string; canArbitrate?: boolean } = {},
): Promise<WorkbenchSummary> {
  const project = await getProject(db, tenantId, projectId);
  if (!project) throw new EvalError(404, "project_not_found");
  const regular = await loadPendingRegularItems(
    db,
    tenantId,
    project.id,
    userId,
    options.roundId,
  );
  const resampleRows = options.roundId
    ? await db.all<{ round_id: string; item_row_id: string }>(
        `SELECT round_id, item_row_id FROM eval_resample_tasks
         WHERE tenant_id = ? AND project_id = ? AND round_id = ? AND status = 'pending'`,
        [tenantId, project.id, options.roundId],
      )
    : await db.all<{ round_id: string; item_row_id: string }>(
        `SELECT round_id, item_row_id FROM eval_resample_tasks
         WHERE tenant_id = ? AND project_id = ? AND status = 'pending'`,
        [tenantId, project.id],
      );
  let pendingResample = 0;
  for (const row of resampleRows) {
    const already = await db.get<{ id: string }>(
      `SELECT id FROM eval_judgments WHERE round_id = ? AND item_row_id = ? AND annotator_id = ? LIMIT 1`,
      [row.round_id, row.item_row_id, userId],
    );
    if (!already) pendingResample += 1;
  }
  const disagreements = await findProjectDisagreements(
    db,
    tenantId,
    project.id,
    options.roundId,
  );
  const pendingTasks = regular.length + pendingResample;
  const pendingArbitrations = disagreements.length;
  return {
    project_id: project.id,
    pending_tasks: pendingTasks,
    pending_arbitrations: pendingArbitrations,
    total_pending: pendingTasks + pendingArbitrations,
    can_arbitrate: Boolean(options.canArbitrate),
  };
}
