import { computeRoundPersonalizationMetrics } from "../personalization-metrics.js";
import type { DomainEventBus, PlatformDatabase } from "@verqua/platform";
import { parseSymptomTagList } from "../symptom-tags.js";
import { evaluateGateVerdict, ndcgAtK, type GateSideData } from "./engine.js";
import {
  DEFAULT_GATE_THRESHOLDS,
  GATE_K,
  type GateQueryMeta,
  type GateThresholds,
} from "./types.js";

export interface GateCompletionDeps {
  bus?: DomainEventBus;
  now?: () => Date;
}

interface GateRunRow {
  id: string;
  tenant_id: string;
  project_id: string;
  mode: string;
  status: string;
  verdict: string | null;
  source_ref: string;
  baseline_round_id: string | null;
  candidate_round_id: string | null;
  thresholds: string;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

function parseGateQueries(config: string): GateQueryMeta[] {
  try {
    const parsed = JSON.parse(config) as { gate_queries?: unknown };
    if (!Array.isArray(parsed.gate_queries)) return [];
    return parsed.gate_queries.flatMap((entry) => {
      if (!entry || typeof entry !== "object") return [];
      const value = entry as Record<string, unknown>;
      if (
        typeof value.query_id !== "string" ||
        typeof value.query !== "string" ||
        (value.role !== "target" && value.role !== "guardrail")
      ) {
        return [];
      }
      return [
        {
          query_id: value.query_id,
          query: value.query,
          role: value.role,
        } satisfies GateQueryMeta,
      ];
    });
  } catch {
    return [];
  }
}

export async function loadRoundSideData(
  db: PlatformDatabase,
  roundId: string,
  queries: GateQueryMeta[],
): Promise<GateSideData> {
  const perQuery = new Map<string, number>();
  const pairCountByQuery = new Map<string, number>();

  for (const query of queries) {
    const items = await db.all<{
      id: string;
      item_id: string;
      rank: number;
    }>(
      `SELECT id, item_id, rank FROM eval_items WHERE round_id = ? AND query_id = ? ORDER BY rank ASC, id ASC`,
      [roundId, query.query_id],
    );
    pairCountByQuery.set(query.query_id, items.length);
    if (items.length === 0) continue;

    const round = await db.get<{ project_id: string }>(
      `SELECT project_id FROM eval_rounds WHERE id = ?`,
      [roundId],
    );
    const projectId = round?.project_id ?? "";
    const grades: number[] = [];
    for (const item of items) {
      const votes = await db.all<{
        source: string;
        grade: number;
        created_at: string;
        id: string;
      }>(
        `SELECT source, grade, created_at, id FROM eval_judgments
         WHERE round_id = ? AND item_row_id = ? AND source != ?`,
        [roundId, item.id, "resample"],
      );
      const priority: Record<string, number> = {
        arbitration: 4,
        human: 3,
        reused: 2,
        llm: 1,
      };
      votes.sort((a, b) => {
        const diff = (priority[b.source] ?? 0) - (priority[a.source] ?? 0);
        if (diff !== 0) return diff;
        if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
        return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
      });
      let grade: number | undefined = votes[0]?.grade;
      if (grade === undefined) {
        const gold = await db.get<{ grade: number }>(
          `SELECT grade FROM eval_gold_labels
           WHERE project_id = ? AND query_id = ? AND item_id = ? AND active = ?
           ORDER BY version DESC LIMIT 1`,
          [projectId, query.query_id, item.item_id, true],
        );
        grade = gold?.grade ?? 0;
      }
      grades.push(grade);
    }
    perQuery.set(query.query_id, ndcgAtK(grades, GATE_K));
  }

  const values = [...perQuery.values()];
  const overallNdcg =
    values.length === 0
      ? null
      : values.reduce((sum, value) => sum + value, 0) / values.length;
  return { overallNdcg, perQuery, pairCountByQuery };
}

export async function maybeCompleteGateForRound(
  db: PlatformDatabase,
  roundId: string,
  deps: GateCompletionDeps = {},
): Promise<void> {
  const round = await db.get<{
    id: string;
    tenant_id: string;
    project_id: string;
    status: string;
    config: string;
  }>(
    `SELECT id, tenant_id, project_id, status, config FROM eval_rounds WHERE id = ?`,
    [roundId],
  );
  if (!round || round.status !== "done") return;
  let gateRunId: string | null = null;
  try {
    const parsed = JSON.parse(round.config) as { gate_run_id?: unknown };
    if (typeof parsed.gate_run_id === "string") gateRunId = parsed.gate_run_id;
  } catch {
    return;
  }
  if (!gateRunId) return;

  const gate = await db.get<GateRunRow>(
    `SELECT id, tenant_id, project_id, mode, status, verdict, source_ref, baseline_round_id, candidate_round_id, thresholds, created_at, updated_at, completed_at
     FROM eval_gate_runs WHERE id = ? AND candidate_round_id = ?`,
    [gateRunId, roundId],
  );
  if (!gate || (gate.status !== "running" && gate.status !== "queued")) return;

  if (gate.baseline_round_id) {
    const baseline = await db.get<{ status: string }>(
      `SELECT status FROM eval_rounds WHERE id = ?`,
      [gate.baseline_round_id],
    );
    if (baseline?.status !== "done") return;
  }

  const queries = parseGateQueries(round.config);
  let queryMeta = queries;
  if (queryMeta.length === 0) {
    const rows = await db.all<{ query_id: string; text: string }>(
      `SELECT DISTINCT i.query_id AS query_id, q.text AS text
       FROM eval_items i INNER JOIN eval_queries q ON q.id = i.query_id
       WHERE i.round_id = ?`,
      [roundId],
    );
    queryMeta = rows.map((row) => ({
      query_id: row.query_id,
      query: row.text,
      role: "target" as const,
    }));
  }

  const baseline = gate.baseline_round_id
    ? await loadRoundSideData(db, gate.baseline_round_id, queryMeta)
    : {
        overallNdcg: null,
        perQuery: new Map<string, number>(),
        pairCountByQuery: new Map<string, number>(),
      };
  const candidate = await loadRoundSideData(db, roundId, queryMeta);
  let thresholds: GateThresholds;
  try {
    thresholds = JSON.parse(gate.thresholds) as GateThresholds;
  } catch {
    thresholds = { ...DEFAULT_GATE_THRESHOLDS };
  }
  const result = evaluateGateVerdict({
    queries: queryMeta,
    baseline,
    candidate,
    thresholds,
  });
  const now = (deps.now ? deps.now() : new Date()).toISOString();
  const updated = await db.run(
    `UPDATE eval_gate_runs
     SET status = ?, verdict = ?, metrics = ?, failed_checks = ?, regressed_queries = ?, completed_at = ?, updated_at = ?
     WHERE id = ? AND status IN (?, ?)`,
    [
      "completed",
      result.verdict,
      JSON.stringify(result.metrics),
      JSON.stringify(result.failedChecks),
      JSON.stringify(result.regressedQueries),
      now,
      now,
      gateRunId,
      "queued",
      "running",
    ],
  );
  if (updated.changes === 0) return;

  if (deps.bus) {
    const sourceRef = (() => {
      try {
        return JSON.parse(gate.source_ref) as Record<string, unknown>;
      } catch {
        return {};
      }
    })();
    await deps.bus.publish({
      type: "eval.gate.completed",
      tenantId: gate.tenant_id,
      projectId: gate.project_id,
      source: "eval",
      occurredAt: now,
      payload: {
        gate_run_id: gateRunId,
        round_id: gate.candidate_round_id,
        status: "completed",
        mode: gate.mode,
        verdict: result.verdict,
        source_ref: sourceRef,
        metrics: result.metrics,
        failed_checks: result.failedChecks,
        regressed_queries: result.regressedQueries,
        completed_at: now,
      },
    });
  }
}
