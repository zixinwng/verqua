import type { VerquaEventEnvelope } from "@verqua/platform";
import {
  AUTOPILOT_BRIEF_COMPLETED_EVENT,
  AUTOPILOT_TRIAGE_BRIEF_EVENT,
  type AutopilotBriefCompletedEventPayload,
} from "@verqua/shared";
import type { CaseSeverity, CaseSignalType } from "./db/schema.shared.js";
import { ingestBadcases } from "./ingest.js";
import {
  resolveCasesProjectId,
  inClause,
  insertHistory,
  isRecord,
  runtimeNow,
  type CasesRuntime,
  type CaseClusterRow,
  type CaseItemRow,
} from "./model.js";
import { organizeCases } from "./organize.js";

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function intakeItems(payload: Record<string, unknown>): Array<Record<string, unknown>> {
  const list =
    (Array.isArray(payload.items) && payload.items) ||
    (Array.isArray(payload.low_score_queries) && payload.low_score_queries) ||
    (Array.isArray(payload.queries) && payload.queries) ||
    [];
  const threshold =
    typeof payload.low_score_max_score === "number" ? payload.low_score_max_score : undefined;
  return (list as unknown[]).filter((entry): entry is Record<string, unknown> => {
    if (!isRecord(entry)) return false;
    if (threshold !== undefined && typeof entry.avg_score === "number") {
      return entry.avg_score <= threshold;
    }
    return typeof entry.query === "string";
  });
}

export async function handleEvalRoundCompleted(
  runtime: CasesRuntime,
  event: VerquaEventEnvelope<unknown>,
): Promise<void> {
  if (!isRecord(event.payload)) return;
  const payload = event.payload;
  const roundId =
    typeof payload.round_id === "string"
      ? payload.round_id
      : typeof payload.roundId === "string"
        ? payload.roundId
        : "unknown";
  const rawItems = intakeItems(payload);
  if (rawItems.length === 0) return;
  const items = rawItems.map((entry) => {
    const zeroResult = entry.zero_result === true;
    const signalTypeRaw = entry.signal_type;
    const signalType: CaseSignalType =
      typeof signalTypeRaw === "string"
        ? (signalTypeRaw as CaseSignalType)
        : zeroResult
          ? "zero_result"
          : "low_relevance";
    const affected =
      typeof entry.affected_pv === "number"
        ? entry.affected_pv
        : typeof entry.daily_pv === "number"
          ? entry.daily_pv
          : 0;
    const item: Record<string, unknown> = {
      query: entry.query,
      source: "queryjudge",
      signal_type: signalType,
      severity: zeroResult ? "high" : ("medium" as CaseSeverity),
      affected_pv: affected,
      round_id: roundId,
    };
    if (typeof entry.trace_id === "string") item.trace_id = entry.trace_id;
    if (Array.isArray(entry.symptom_tags)) item.symptom_tags = stringArray(entry.symptom_tags);
    if (Array.isArray(entry.reasons)) item.reasons = stringArray(entry.reasons);
    if (Array.isArray(entry.top_k_items)) item.snapshot_items = entry.top_k_items;
    else if (Array.isArray(entry.snapshot_items)) item.snapshot_items = entry.snapshot_items;
    if (typeof entry.description === "string") item.description = entry.description;
    if (typeof entry.title === "string") item.title = entry.title;
    if (typeof entry.experiment_id === "string") item.experiment_id = entry.experiment_id;
    if (typeof entry.variant_key === "string") item.variant_key = entry.variant_key;
    if (typeof entry.ruleset_version === "string") item.ruleset_version = entry.ruleset_version;
    return item;
  });
  await ingestBadcases(
    runtime,
    event.tenantId,
    {
      ...(event.projectId ? { project_id: event.projectId } : {}),
      source: "queryjudge",
      batch_id: `eval_round_${roundId}`,
      items,
    },
    { type: "system", id: "eval" },
  );
  try {
    const projectId = event.projectId
      ? event.projectId
      : await resolveCasesProjectId(runtime.db, event.tenantId);
    await organizeCases(runtime, event.tenantId, {
      projectId,
      batchId: `eval_round_${roundId}`,
    });
  } catch {
    // Organization is best-effort; deterministic clustering remains intact.
  }
}

export async function handleAutopilotTriageBrief(
  runtime: CasesRuntime,
  event: VerquaEventEnvelope<unknown>,
): Promise<void> {
  if (event.type !== AUTOPILOT_TRIAGE_BRIEF_EVENT) return;
  if (!isRecord(event.payload)) return;
  const payload = event.payload;
  const brief = isRecord(payload.brief) ? payload.brief : payload;
  const briefId = typeof brief.brief_id === "string" ? brief.brief_id.trim() : "";
  if (!briefId) return;
  const clusterId =
    typeof payload.cluster_id === "string" && payload.cluster_id.trim()
      ? payload.cluster_id.trim()
      : typeof brief.cluster_id === "string"
        ? brief.cluster_id
        : "";
  if (!clusterId) return;
  const projectId = event.projectId;
  const cluster = await runtime.db.get<CaseClusterRow>(
    projectId
      ? "SELECT * FROM case_clusters WHERE id = ? AND tenant_id = ? AND project_id = ?"
      : "SELECT * FROM case_clusters WHERE id = ? AND tenant_id = ?",
    projectId ? [clusterId, event.tenantId, projectId] : [clusterId, event.tenantId],
  );
  if (!cluster) return;
  const existing = await runtime.db.get<{ id: string }>(
    `SELECT id FROM case_history_events
     WHERE tenant_id = ? AND cluster_id = ? AND kind = 'brief' AND payload_json LIKE ?
     LIMIT 1`,
    [event.tenantId, clusterId, `%"brief_id":"${briefId}"%`],
  );
  if (existing) return;
  const now = runtimeNow(runtime);
  await insertHistory(runtime, {
    tenantId: event.tenantId,
    projectId: cluster.project_id,
    clusterId,
    actorType: "system",
    actorId: typeof brief.generated_by === "string" ? brief.generated_by : null,
    kind: "brief",
    payload: {
      type: "autopilot.triage_brief",
      brief_id: briefId,
      run_id: typeof payload.run_id === "string" ? payload.run_id : brief.run_id ?? null,
      track: typeof payload.track === "string" ? payload.track : brief.track ?? null,
      title: typeof brief.title === "string" ? brief.title : null,
      summary: typeof brief.summary === "string" ? brief.summary : null,
      root_cause_category:
        typeof brief.root_cause_category === "string" ? brief.root_cause_category : null,
      affected_pv: typeof brief.affected_pv === "number" ? brief.affected_pv : null,
      recommended_actions: stringArray(brief.recommended_actions),
      problem_patterns: stringArray(brief.problem_patterns),
      source: typeof brief.source === "string" ? brief.source : null,
      detail: brief,
    },
    createdAt: now,
  });
}

export async function handleAutopilotBriefCompleted(
  runtime: CasesRuntime,
  event: VerquaEventEnvelope<unknown>,
): Promise<void> {
  if (event.type !== AUTOPILOT_BRIEF_COMPLETED_EVENT) return;
  if (!isRecord(event.payload)) return;
  const payload = event.payload as unknown as AutopilotBriefCompletedEventPayload;
  const runId = typeof payload.run_id === "string" ? payload.run_id.trim() : "";
  const clusterId = typeof payload.cluster_id === "string" ? payload.cluster_id.trim() : "";
  if (!runId || !clusterId) return;
  const projectId = event.projectId;
  const cluster = await runtime.db.get<CaseClusterRow>(
    projectId
      ? "SELECT * FROM case_clusters WHERE id = ? AND tenant_id = ? AND project_id = ?"
      : "SELECT * FROM case_clusters WHERE id = ? AND tenant_id = ?",
    projectId ? [clusterId, event.tenantId, projectId] : [clusterId, event.tenantId],
  );
  if (!cluster) return;
  const existing = await runtime.db.get<{ id: string }>(
    `SELECT id FROM case_history_events
     WHERE tenant_id = ? AND cluster_id = ? AND kind = 'note'
       AND payload_json LIKE ? AND payload_json LIKE ?
     LIMIT 1`,
    [
      event.tenantId,
      clusterId,
      `%"autopilot.brief_completed"%`,
      `%"run_id":"${runId}"%`,
    ],
  );
  if (existing) return;
  const now = runtimeNow(runtime);
  await insertHistory(runtime, {
    tenantId: event.tenantId,
    projectId: cluster.project_id,
    clusterId,
    actorType: "system",
    actorId: typeof payload.completed_by === "string" ? payload.completed_by : null,
    kind: "note",
    payload: {
      type: "autopilot.brief_completed",
      run_id: runId,
      track: typeof payload.track === "string" ? payload.track : "model",
      completion_source:
        typeof payload.completion_source === "string" ? payload.completion_source : "manual",
      completed_by: typeof payload.completed_by === "string" ? payload.completed_by : null,
      completed_at: typeof payload.completed_at === "string" ? payload.completed_at : now,
      note: typeof payload.note === "string" ? payload.note : null,
      external_ref: typeof payload.external_ref === "string" ? payload.external_ref : null,
    },
    createdAt: now,
  });
}

export async function handleRulesetEvent(
  runtime: CasesRuntime,
  event: VerquaEventEnvelope<unknown>,
): Promise<void> {
  if (!isRecord(event.payload)) return;
  const payload = event.payload;
  const version =
    typeof payload.ruleset_version === "string" ? payload.ruleset_version.trim() : "";
  if (!version) return;
  const clusterIds = new Set<string>(stringArray(payload.cluster_ids));
  if (typeof payload.cluster_id === "string") clusterIds.add(payload.cluster_id);
  if (typeof payload.source_cluster_id === "string" && payload.source_cluster_id.trim()) {
    clusterIds.add(payload.source_cluster_id.trim());
  }
  const caseIds = new Set<string>(stringArray(payload.case_ids));
  if (typeof payload.case_id === "string") caseIds.add(payload.case_id);
  const now = runtimeNow(runtime);
  const isRollback = event.type === "rules.ruleset.rolled_back";

  for (const clusterId of clusterIds) {
    const row = await runtime.db.get<CaseClusterRow>(
      event.projectId
        ? "SELECT * FROM case_clusters WHERE id = ? AND tenant_id = ? AND project_id = ?"
        : "SELECT * FROM case_clusters WHERE id = ? AND tenant_id = ?",
      event.projectId ? [clusterId, event.tenantId, event.projectId] : [clusterId, event.tenantId],
    );
    if (!row) continue;
    if (isRollback) {
      await insertHistory(runtime, {
        tenantId: event.tenantId,
        projectId: row.project_id,
        clusterId,
        actorType: "system",
        actorId: null,
        kind: "evidence",
        fromStatus: row.status,
        toStatus: row.status,
        payload: {
          type: event.type,
          ruleset_version: version,
          rolled_back: true,
          ...(typeof payload.reason === "string" ? { reason: payload.reason } : {}),
        },
        createdAt: now,
      });
      continue;
    }
    const nextStatus = row.status === "closed" ? "closed" : "fixing";
    await runtime.db.run(
      `UPDATE case_clusters SET linked_ruleset_version = ?, status = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`,
      [version, nextStatus, now, clusterId, event.tenantId],
    );
    await insertHistory(runtime, {
      tenantId: event.tenantId,
      projectId: row.project_id,
      clusterId,
      actorType: "system",
      actorId: null,
      kind: "transition",
      fromStatus: row.status,
      toStatus: nextStatus,
      payload: { type: event.type, ruleset_version: version },
      createdAt: now,
    });
  }

  for (const caseId of caseIds) {
    const row = await runtime.db.get<CaseItemRow>(
      event.projectId
        ? "SELECT * FROM case_items WHERE id = ? AND tenant_id = ? AND project_id = ?"
        : "SELECT * FROM case_items WHERE id = ? AND tenant_id = ?",
      event.projectId ? [caseId, event.tenantId, event.projectId] : [caseId, event.tenantId],
    );
    if (!row) continue;
    if (isRollback) {
      await insertHistory(runtime, {
        tenantId: event.tenantId,
        projectId: row.project_id,
        caseId,
        actorType: "system",
        actorId: null,
        kind: "evidence",
        fromStatus: row.status,
        toStatus: row.status,
        payload: {
          type: event.type,
          ruleset_version: version,
          rolled_back: true,
          ...(typeof payload.reason === "string" ? { reason: payload.reason } : {}),
        },
        createdAt: now,
      });
      continue;
    }
    const nextStatus = row.status === "closed" ? "closed" : "fixing";
    await runtime.db.run(
      `UPDATE case_items SET linked_ruleset_version = ?, status = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`,
      [version, nextStatus, now, caseId, event.tenantId],
    );
    await insertHistory(runtime, {
      tenantId: event.tenantId,
      projectId: row.project_id,
      caseId,
      actorType: "system",
      actorId: null,
      kind: "transition",
      fromStatus: row.status,
      toStatus: nextStatus,
      payload: { type: event.type, ruleset_version: version },
      createdAt: now,
    });
  }
}

export async function handleExperimentConcluded(
  runtime: CasesRuntime,
  event: VerquaEventEnvelope<unknown>,
): Promise<void> {
  if (!isRecord(event.payload)) return;
  const payload = event.payload;
  const decision = payload.decision;
  if (decision !== "rollout" && decision !== "rollback") return;
  const experimentId =
    typeof payload.experiment_id === "string" ? payload.experiment_id.trim() : "";
  const rulesetVersion =
    typeof payload.ruleset_version === "string" ? payload.ruleset_version.trim() : "";
  const clusterIds = new Set<string>(stringArray(payload.cluster_ids));
  const caseIds = new Set<string>(stringArray(payload.case_ids));

  const matchesEntity = (ids: Set<string>, experimentCol: string | null): boolean => {
    if (ids.size > 0) return true;
    return Boolean(experimentId) || Boolean(rulesetVersion);
  };

  const clusterClauses: string[] = [];
  const clusterParams: unknown[] = [event.tenantId];
  if (clusterIds.size > 0) {
    clusterClauses.push(`id IN (${inClause(clusterIds.size)})`);
    clusterParams.push(...clusterIds);
  }
  if (experimentId) {
    clusterClauses.push("linked_experiment_id = ?");
    clusterParams.push(experimentId);
  }
  if (rulesetVersion) {
    clusterClauses.push("linked_ruleset_version = ?");
    clusterParams.push(rulesetVersion);
  }
  if (matchesEntity(clusterIds, null) && clusterClauses.length > 0) {
    const clusterProjectClause = event.projectId ? " AND project_id = ?" : "";
    if (event.projectId) clusterParams.push(event.projectId);
    const clusters = await runtime.db.all<CaseClusterRow>(
      `SELECT * FROM case_clusters WHERE tenant_id = ? AND (${clusterClauses.join(" OR ")})${clusterProjectClause}`,
      clusterParams,
    );
    const autoClose = payload.trust === "auto" || payload.auto_close === true;
    const nextStatus =
      decision === "rollout" ? (autoClose ? "closed" : "verified") : "attributed";
    const now = runtimeNow(runtime);
    for (const cluster of clusters) {
      await runtime.db.run(
        `UPDATE case_clusters
         SET status = ?, linked_experiment_id = COALESCE(?, linked_experiment_id),
             linked_ruleset_version = COALESCE(?, linked_ruleset_version), updated_at = ?
         WHERE id = ? AND tenant_id = ?`,
        [nextStatus, experimentId || null, rulesetVersion || null, now, cluster.id, event.tenantId],
      );
      await insertHistory(runtime, {
        tenantId: event.tenantId,
        projectId: cluster.project_id,
        clusterId: cluster.id,
        actorType: "system",
        actorId: null,
        kind: "transition",
        fromStatus: cluster.status,
        toStatus: nextStatus,
        payload: {
          type: event.type,
          decision,
          experiment_id: experimentId || null,
          ruleset_version: rulesetVersion || null,
          ...(typeof payload.reason === "string" ? { reason: payload.reason } : {}),
        },
        createdAt: now,
      });
    }
  }

  const caseClauses: string[] = [];
  const caseParams: unknown[] = [event.tenantId];
  if (caseIds.size > 0) {
    caseClauses.push(`id IN (${inClause(caseIds.size)})`);
    caseParams.push(...caseIds);
  }
  if (experimentId) {
    caseClauses.push("(linked_experiment_id = ? OR experiment_id = ?)");
    caseParams.push(experimentId, experimentId);
  }
  if (rulesetVersion) {
    caseClauses.push("linked_ruleset_version = ?");
    caseParams.push(rulesetVersion);
  }
  if (matchesEntity(caseIds, null) && caseClauses.length > 0) {
    const caseProjectClause = event.projectId ? " AND project_id = ?" : "";
    if (event.projectId) caseParams.push(event.projectId);
    const cases = await runtime.db.all<CaseItemRow>(
      `SELECT * FROM case_items WHERE tenant_id = ? AND (${caseClauses.join(" OR ")})${caseProjectClause}`,
      caseParams,
    );
    const autoClose = payload.trust === "auto" || payload.auto_close === true;
    const nextStatus =
      decision === "rollout" ? (autoClose ? "closed" : "verified") : "attributed";
    const now = runtimeNow(runtime);
    for (const row of cases) {
      await runtime.db.run(
        `UPDATE case_items
         SET status = ?, linked_experiment_id = COALESCE(?, linked_experiment_id),
             linked_ruleset_version = COALESCE(?, linked_ruleset_version), updated_at = ?
         WHERE id = ? AND tenant_id = ?`,
        [nextStatus, experimentId || null, rulesetVersion || null, now, row.id, event.tenantId],
      );
      await insertHistory(runtime, {
        tenantId: event.tenantId,
        projectId: row.project_id,
        caseId: row.id,
        actorType: "system",
        actorId: null,
        kind: "transition",
        fromStatus: row.status,
        toStatus: nextStatus,
        payload: {
          type: event.type,
          decision,
          experiment_id: experimentId || null,
          ruleset_version: rulesetVersion || null,
          ...(typeof payload.reason === "string" ? { reason: payload.reason } : {}),
        },
        createdAt: now,
      });
    }
  }
}
