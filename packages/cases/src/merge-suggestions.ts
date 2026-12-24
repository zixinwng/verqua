import { randomId } from "@verqua/platform";
import { getCluster, mergeClusters } from "./clustering.js";
import {
  cosineSimilarity,
  parseCentroid,
} from "./domain/similarity.js";
import { CasesError } from "./errors.js";
import {
  loadMergeSuggestions,
  pairKeyForClusters,
  type StoredMergeSuggestion,
} from "./merge-store.js";
import {
  insertHistory,
  resolveCasesProjectId,
  runtimeNow,
  type CaseClusterRow,
  type CasesActor,
  type CasesRuntime,
  type ClusterDto,
} from "./model.js";

export interface MergeSuggestionCard {
  suggestion_id: string;
  status: "pending";
  similarity: number | null;
  reason_code: string | null;
  reason: string | null;
  target_cluster_id: string;
  created_at: string;
  a: ClusterDto;
  b: ClusterDto;
}

export interface MergeSuggestionPage {
  items: MergeSuggestionCard[];
  total: number;
}

const DEFAULT_THRESHOLD = 0.82;
const MAX_GENERATED = 10;

function isOpen(cluster: ClusterDto | null): cluster is ClusterDto {
  return Boolean(cluster && cluster.status !== "closed");
}

async function resolvePair(
  runtime: CasesRuntime,
  tenantId: string,
  suggestion: StoredMergeSuggestion,
): Promise<{ a: ClusterDto; b: ClusterDto; target: ClusterDto } | null> {
  if (suggestion.participants.length < 2) return null;
  const unique = suggestion.participants.filter(
    (id, index, list) => list.indexOf(id) === index,
  );
  const first = unique[0];
  const second = unique[1];
  if (!first || !second) return null;
  let a: ClusterDto;
  let b: ClusterDto;
  try {
    a = await getCluster(runtime, tenantId, first);
    b = await getCluster(runtime, tenantId, second);
  } catch {
    return null;
  }
  if (!isOpen(a) || !isOpen(b)) return null;
  if (a.project_id !== b.project_id) return null;
  const target =
    suggestion.targetClusterId === b.cluster_id
      ? b
      : suggestion.targetClusterId === a.cluster_id
        ? a
        : Number(a.affected_pv ?? 0) >= Number(b.affected_pv ?? 0)
          ? a
          : b;
  return { a, b, target };
}

export async function listMergeSuggestions(
  runtime: CasesRuntime,
  tenantId: string,
  filters: { project_id?: string; limit?: number; offset?: number } = {},
): Promise<MergeSuggestionPage> {
  const suggestions = await loadMergeSuggestions(runtime, tenantId);
  const cards: MergeSuggestionCard[] = [];
  for (const suggestion of suggestions) {
    if (suggestion.decided) continue;
    if (filters.project_id && suggestion.projectId !== filters.project_id) continue;
    const pair = await resolvePair(runtime, tenantId, suggestion);
    if (!pair) continue;
    if (filters.project_id && pair.a.project_id !== filters.project_id) continue;
    cards.push({
      suggestion_id: suggestion.suggestionId,
      status: "pending",
      similarity: suggestion.similarity,
      reason_code: suggestion.reasonCode,
      reason: suggestion.reason,
      target_cluster_id: pair.target.cluster_id,
      created_at: suggestion.createdAt,
      a: pair.a,
      b: pair.b,
    });
  }
  cards.sort(
    (left, right) =>
      (right.similarity ?? 0) - (left.similarity ?? 0) ||
      right.created_at.localeCompare(left.created_at) ||
      left.suggestion_id.localeCompare(right.suggestion_id),
  );
  const total = cards.length;
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
  const offset = Math.max(filters.offset ?? 0, 0);
  return { items: cards.slice(offset, offset + limit), total };
}

export async function generateMergeSuggestions(
  runtime: CasesRuntime,
  tenantId: string,
  input: { projectId?: string; projectKey?: string; threshold?: number } = {},
): Promise<{ generated: number; items: MergeSuggestionCard[]; total: number; project_id: string }> {
  const projectId = input.projectId
    ? await resolveCasesProjectId(runtime.db, tenantId, input.projectId)
    : await resolveCasesProjectId(runtime.db, tenantId, input.projectKey);
  const threshold = input.threshold ?? DEFAULT_THRESHOLD;
  if (typeof threshold !== "number" || !Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw new CasesError(422, "invalid_params", "threshold must be between 0 and 1");
  }
  const clusters = await runtime.db.all<CaseClusterRow>(
    `SELECT * FROM case_clusters
     WHERE tenant_id = ? AND project_id = ? AND status <> 'closed'
     ORDER BY affected_pv DESC, id ASC`,
    [tenantId, projectId],
  );
  const existing = await loadMergeSuggestions(runtime, tenantId);
  const usedPairs = new Set<string>();
  for (const suggestion of existing) {
    const pairIds = suggestion.participants.filter((id, index, list) => list.indexOf(id) === index);
    if (pairIds.length >= 2) {
      usedPairs.add(suggestion.pairKey ?? pairKeyForClusters(pairIds[0]!, pairIds[1]!));
    }
  }
  interface CandidatePair {
    left: CaseClusterRow;
    right: CaseClusterRow;
    target: CaseClusterRow;
    score: number;
    pairKey: string;
  }
  const pairs: CandidatePair[] = [];
  for (let i = 0; i < clusters.length; i += 1) {
    for (let j = i + 1; j < clusters.length; j += 1) {
      const left = clusters[i]!;
      const right = clusters[j]!;
      const pairKey = pairKeyForClusters(left.id, right.id);
      if (usedPairs.has(pairKey)) continue;
      const leftCentroid = parseCentroid(left.centroid_embedding_json);
      const rightCentroid = parseCentroid(right.centroid_embedding_json);
      if (!leftCentroid || !rightCentroid) continue;
      const score = cosineSimilarity(leftCentroid.vector, rightCentroid.vector);
      if (score < threshold) continue;
      const target =
        Number(left.affected_pv ?? 0) >= Number(right.affected_pv ?? 0) ? left : right;
      pairs.push({ left, right, target, score, pairKey });
    }
  }
  pairs.sort(
    (a, b) => b.score - a.score || a.pairKey.localeCompare(b.pairKey),
  );
  const now = runtimeNow(runtime);
  let generated = 0;
  for (const pair of pairs.slice(0, MAX_GENERATED)) {
    const suggestionId = randomId("msg");
    const similarity = Math.round(pair.score * 1000) / 1000;
    await insertHistory(runtime, {
      tenantId,
      projectId,
      clusterId: pair.target.id,
      actorType: "system",
      actorId: null,
      kind: "note",
      payload: {
        type: "ai_merge_suggestion",
        suggestion_id: suggestionId,
        pair_key: pair.pairKey,
        source_cluster_ids: [pair.left.id, pair.right.id],
        target_cluster_id: pair.target.id,
        similarity,
        reason_code: "high_centroid_similarity",
        status: "pending",
        created_at: now,
      },
      createdAt: now,
    });
    generated += 1;
  }
  const page = await listMergeSuggestions(runtime, tenantId, { project_id: projectId });
  return {
    generated,
    items: page.items,
    total: page.total,
    project_id: projectId,
  };
}

function findPendingSuggestion(
  suggestions: StoredMergeSuggestion[],
  suggestionId: string,
): StoredMergeSuggestion {
  const suggestion = suggestions.find(
    (entry) => entry.suggestionId === suggestionId || entry.eventId === suggestionId,
  );
  if (!suggestion) {
    throw new CasesError(404, "not_found", "Merge suggestion not found");
  }
  if (suggestion.decided) {
    throw new CasesError(409, "suggestion_already_decided", "Merge suggestion is already decided");
  }
  return suggestion;
}

async function assertSuggestionProject(
  runtime: CasesRuntime,
  tenantId: string,
  suggestion: StoredMergeSuggestion,
  projectKey: unknown,
): Promise<string> {
  let expectedProject: string | undefined;
  if (projectKey !== undefined && projectKey !== null) {
    if (typeof projectKey !== "string" || !projectKey.trim()) {
      throw new CasesError(422, "invalid_params", "project_id must be a non-empty string");
    }
    expectedProject = await resolveCasesProjectId(runtime.db, tenantId, projectKey.trim());
  }
  if (expectedProject && suggestion.projectId !== expectedProject) {
    throw new CasesError(
      400,
      "cross_project_operation_forbidden",
      "Merge suggestion belongs to a different project",
    );
  }
  return expectedProject ?? suggestion.projectId;
}

function actorFields(actor?: CasesActor): { actorType: string; actorId: string | null } {
  return {
    actorType: actor?.type ?? "system",
    actorId: actor ? (actor.userId ?? actor.id ?? null) : null,
  };
}

export async function confirmMergeSuggestion(
  runtime: CasesRuntime,
  tenantId: string,
  suggestionId: string,
  input: { projectKey?: unknown; actor?: CasesActor } = {},
): Promise<{
  suggestion_id: string;
  status: "accepted";
  merge: Awaited<ReturnType<typeof mergeClusters>>;
}> {
  const suggestions = await loadMergeSuggestions(runtime, tenantId);
  const suggestion = findPendingSuggestion(suggestions, suggestionId);
  await assertSuggestionProject(runtime, tenantId, suggestion, input.projectKey);
  const pair = await resolvePair(runtime, tenantId, suggestion);
  if (!pair) {
    throw new CasesError(404, "not_found", "Suggestion clusters are no longer available");
  }
  const merge = await mergeClusters(runtime, tenantId, {
    cluster_ids: [pair.a.cluster_id, pair.b.cluster_id],
    target_cluster_id: pair.target.cluster_id,
  });
  const now = runtimeNow(runtime);
  const { actorType, actorId } = actorFields(input.actor);
  await insertHistory(runtime, {
    tenantId,
    projectId: pair.target.project_id,
    clusterId: pair.target.cluster_id,
    actorType,
    actorId,
    kind: "note",
    payload: {
      type: "ai_merge_suggestion_decision",
      suggestion_id: suggestion.suggestionId,
      status: "accepted",
      target_cluster_id: pair.target.cluster_id,
      merged_cluster_ids: [pair.a.cluster_id, pair.b.cluster_id],
      decided_at: now,
    },
    createdAt: now,
  });
  return { suggestion_id: suggestion.suggestionId, status: "accepted", merge };
}

export async function ignoreMergeSuggestion(
  runtime: CasesRuntime,
  tenantId: string,
  suggestionId: string,
  input: { projectKey?: unknown; actor?: CasesActor } = {},
): Promise<{ suggestion_id: string; status: "ignored" }> {
  const suggestions = await loadMergeSuggestions(runtime, tenantId);
  const suggestion = findPendingSuggestion(suggestions, suggestionId);
  const projectId = await assertSuggestionProject(
    runtime,
    tenantId,
    suggestion,
    input.projectKey,
  );
  const now = runtimeNow(runtime);
  const { actorType, actorId } = actorFields(input.actor);
  const clusterId = suggestion.clusterId ?? suggestion.targetClusterId ?? suggestion.participants[0] ?? null;
  if (!clusterId) {
    throw new CasesError(404, "not_found", "Suggestion cluster not found");
  }
  await insertHistory(runtime, {
    tenantId,
    projectId,
    clusterId,
    actorType,
    actorId,
    kind: "note",
    payload: {
      type: "ai_merge_suggestion_decision",
      suggestion_id: suggestion.suggestionId,
      status: "ignored",
      decided_at: now,
    },
    createdAt: now,
  });
  return { suggestion_id: suggestion.suggestionId, status: "ignored" };
}

