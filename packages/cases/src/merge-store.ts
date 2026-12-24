import { isRecord, safeJson, type CasesRuntime } from "./model.js";

export interface StoredMergeSuggestion {
  eventId: string;
  clusterId: string | null;
  projectId: string;
  suggestionId: string;
  payload: Record<string, unknown>;
  createdAt: string;
  participants: string[];
  targetClusterId: string | null;
  similarity: number | null;
  reasonCode: string | null;
  reason: string | null;
  pairKey: string | null;
  decided: boolean;
  decisionStatus: string | null;
}

interface HistoryRow {
  id: string;
  project_id: string;
  cluster_id: string | null;
  payload_json: string | null;
  created_at: string;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string" && entry.trim() && !out.includes(entry.trim())) {
      out.push(entry.trim());
    }
  }
  return out;
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return null;
}

export async function loadMergeSuggestions(
  runtime: CasesRuntime,
  tenantId: string,
): Promise<StoredMergeSuggestion[]> {
  const rows = await runtime.db.all<HistoryRow>(
    `SELECT id, project_id, cluster_id, payload_json, created_at
     FROM case_history_events
     WHERE tenant_id = ?
       AND payload_json IS NOT NULL
       AND (payload_json LIKE '%ai_merge_suggestion%')
     ORDER BY created_at ASC, id ASC`,
    [tenantId],
  );
  const decisions = new Map<string, string>();
  const rawSuggestions: Array<{
    row: HistoryRow;
    payload: Record<string, unknown>;
  }> = [];
  for (const row of rows) {
    const payload = safeJson<Record<string, unknown> | null>(row.payload_json, null);
    if (!isRecord(payload)) continue;
    if (payload.type === "ai_merge_suggestion_decision") {
      const suggestionId =
        typeof payload.suggestion_id === "string" && payload.suggestion_id.trim()
          ? payload.suggestion_id.trim()
          : null;
      if (suggestionId) {
        decisions.set(
          suggestionId,
          typeof payload.status === "string" ? payload.status : "decided",
        );
      }
      continue;
    }
    if (payload.type === "ai_merge_suggestion") {
      rawSuggestions.push({ row, payload });
    }
  }
  return rawSuggestions.map(({ row, payload }) => {
    const suggestionId =
      typeof payload.suggestion_id === "string" && payload.suggestion_id.trim()
        ? payload.suggestion_id.trim()
        : row.id;
    const sourceIds = stringList(payload.source_cluster_ids);
    const targetRaw =
      typeof payload.target_cluster_id === "string" && payload.target_cluster_id.trim()
        ? payload.target_cluster_id.trim()
        : null;
    const participants: string[] = [];
    for (const id of sourceIds) {
      if (!participants.includes(id)) participants.push(id);
    }
    if (targetRaw && !participants.includes(targetRaw)) participants.push(targetRaw);
    if (row.cluster_id && !participants.includes(row.cluster_id)) {
      participants.push(row.cluster_id);
    }
    const decisionStatus = decisions.get(suggestionId) ?? null;
    const payloadStatus =
      typeof payload.status === "string" ? payload.status : "pending";
    const decided = decisionStatus !== null || payloadStatus !== "pending";
    const similarity = numberOrNull(payload.similarity) ?? numberOrNull(payload.confidence);
    return {
      eventId: row.id,
      clusterId: row.cluster_id,
      projectId: row.project_id,
      suggestionId,
      payload,
      createdAt: row.created_at,
      participants,
      targetClusterId: targetRaw ?? row.cluster_id ?? participants[0] ?? null,
      similarity,
      reasonCode:
        typeof payload.reason_code === "string" && payload.reason_code.trim()
          ? payload.reason_code.trim()
          : sourceIds.length > 0
            ? "high_centroid_similarity"
            : null,
      reason:
        typeof payload.reason === "string" && payload.reason.trim()
          ? payload.reason.trim()
          : null,
      pairKey:
        typeof payload.pair_key === "string" && payload.pair_key.trim()
          ? payload.pair_key.trim()
          : null,
      decided,
      decisionStatus: decisionStatus ?? (payloadStatus !== "pending" ? payloadStatus : null),
    };
  });
}

export function pairKeyForClusters(left: string, right: string): string {
  return [left, right].sort().join("|");
}

export async function pendingMergeSuggestionClusterIds(
  runtime: CasesRuntime,
  tenantId: string,
  projectId?: string,
): Promise<string[]> {
  const suggestions = await loadMergeSuggestions(runtime, tenantId);
  const ids = new Set<string>();
  for (const suggestion of suggestions) {
    if (suggestion.decided) continue;
    if (projectId && suggestion.projectId !== projectId) continue;
    for (const participant of suggestion.participants) ids.add(participant);
  }
  return [...ids];
}
