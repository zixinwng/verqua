import { randomId } from "@verqua/platform";
import { normalizeQuery, sha256Hex } from "@verqua/shared";
import {
  CASE_SEVERITIES,
  CLUSTER_ROOT_CAUSE_CATEGORIES,
  CLUSTER_SIGNAL_BUCKETS,
  type CaseSignalType,
  type ClusterStatus,
} from "./db/schema.shared.js";
import { CasesError } from "./errors.js";
import { escapeLikePattern } from "./filters.js";
import { pendingMergeSuggestionClusterIds } from "./merge-store.js";
import {
  centroidFromQueries,
  cosineSimilarity,
  embedQuery,
  parseCentroid,
} from "./domain/similarity.js";
import {
  inClause,
  insertHistory,
  parseStringArray,
  runtimeNow,
  serializeAttribution,
  serializeCluster,
  type AttributionDto,
  type CaseAttributionRow,
  type CaseClusterRow,
  type CasesRuntime,
  type CaseItemRow,
  type ClusterDto,
  type ClusterRepresentativeQuery,
} from "./model.js";

const VECTOR_MATCH_THRESHOLD = 0.65;
const CLUSTER_STATUS_RANK: Record<ClusterStatus, number> = {
  open: 0,
  attributed: 1,
  fixing: 2,
  verified: 3,
  closed: 4,
};
const ATTENTION_STATUSES = new Set<string>(["open", "attributed"]);

export type ClusterQueue =
  | "all"
  | "pending_attribution"
  | "merge_suggestion"
  | "handoff_sent"
  | "to_verify";

export interface ClusterListFilters {
  project_id?: string;
  status?: string | readonly string[];
  attention?: boolean;
  queue?: ClusterQueue | string;
  limit?: number;
  offset?: number;
  sort?: string;
  search?: string;
  signal?: string;
  signal_bucket?: string;
  signal_type?: string;
  root_cause?: string;
  root_cause_category?: string;
  severity?: string;
}

export interface ClusterQueueCounts {
  all: number;
  pending_attribution: number;
  merge_suggestion: number;
  handoff_sent: number;
  to_verify: number;
}

export interface ClusterPageResult {
  items: ClusterDto[];
  total: number;
  limit: number;
  offset: number;
  queue_counts: ClusterQueueCounts;
}

const ALL_QUEUES: readonly ClusterQueue[] = [
  "all",
  "pending_attribution",
  "merge_suggestion",
  "handoff_sent",
  "to_verify",
];

export function signalBucketFor(signalType: CaseSignalType | string) {
  switch (signalType) {
    case "zero_result":
      return "zero_result" as const;
    case "low_relevance":
      return "low_relevance" as const;
    case "low_ctr":
      return "low_ctr" as const;
    case "feedback":
      return "feedback" as const;
    default:
      return "mixed" as const;
  }
}

export async function recomputeCluster(
  runtime: CasesRuntime,
  tenantId: string,
  clusterId: string,
): Promise<void> {
  const aggregate = await runtime.db.get<{
    total_pv: number | string | null;
    total_cases: number | string;
    max_severity_rank: number | string | null;
  }>(
    `SELECT COALESCE(SUM(affected_pv), 0) AS total_pv, COUNT(*) AS total_cases,
            MAX(CASE severity
                  WHEN 'critical' THEN 3
                  WHEN 'high' THEN 2
                  WHEN 'medium' THEN 1
                  ELSE 0
                END) AS max_severity_rank
     FROM case_items WHERE tenant_id = ? AND cluster_id = ?`,
    [tenantId, clusterId],
  );
  const derivedSeverity = derivedSeverityFromRank(Number(aggregate?.max_severity_rank ?? 1));
  const members = await runtime.db.all<{ query: string }>(
    `SELECT query FROM case_items
     WHERE tenant_id = ? AND cluster_id = ?
     ORDER BY affected_pv DESC, id ASC LIMIT 50`,
    [tenantId, clusterId],
  );
  const centroid = centroidFromQueries(members.map((member) => member.query));
  await runtime.db.run(
    `UPDATE case_clusters SET
       affected_pv = ?, case_count = ?, centroid_embedding_json = ?,
       severity = CASE WHEN severity_source = 'human' THEN severity ELSE ? END,
       updated_at = ?
     WHERE id = ? AND tenant_id = ?`,
    [
      Number(aggregate?.total_pv ?? 0),
      Number(aggregate?.total_cases ?? 0),
      centroid ? JSON.stringify(centroid) : null,
      derivedSeverity,
      runtimeNow(runtime),
      clusterId,
      tenantId,
    ],
  );
}

function derivedSeverityFromRank(rank: number): "low" | "medium" | "high" | "critical" {
  if (rank >= 3) return "critical";
  if (rank === 2) return "high";
  if (rank === 1) return "medium";
  return "low";
}

export async function assignCaseToCluster(
  runtime: CasesRuntime,
  caseId: string,
  tenantId: string,
  projectId: string,
  query: string,
  signalType: CaseSignalType,
  options: { excludeClusterId?: string } = {},
): Promise<string> {
  const now = runtimeNow(runtime);
  const embedded = embedQuery(query);
  const clusters = await runtime.db.all<CaseClusterRow>(
    `SELECT * FROM case_clusters
     WHERE tenant_id = ? AND project_id = ? AND status <> 'closed'
     ORDER BY affected_pv DESC, case_count DESC, id ASC`,
    [tenantId, projectId],
  );
  let best: { id: string; score: number } | null = null;
  for (const cluster of clusters) {
    if (options.excludeClusterId && cluster.id === options.excludeClusterId) continue;
    const centroid = parseCentroid(cluster.centroid_embedding_json);
    if (!centroid) continue;
    const score = cosineSimilarity(centroid.vector, embedded);
    if (score < VECTOR_MATCH_THRESHOLD) continue;
    if (!best || score > best.score || (score === best.score && cluster.id < best.id)) {
      best = { id: cluster.id, score };
    }
  }

  let clusterId: string;
  if (best) {
    clusterId = best.id;
    await runtime.db.run(
      "UPDATE case_items SET cluster_id = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
      [clusterId, now, caseId, tenantId],
    );
  } else {
    const bucket = signalBucketFor(signalType);
    const baseKey = `ck_${sha256Hex(`${bucket}\u0000${normalizeQuery(query)}`).slice(0, 40)}`;
    let clusterKey = baseKey;
    for (let attempt = 2; attempt <= 12; attempt += 1) {
      const exists = await runtime.db.get<{ id: string }>(
        "SELECT id FROM case_clusters WHERE tenant_id = ? AND project_id = ? AND cluster_key = ?",
        [tenantId, projectId, clusterKey],
      );
      if (!exists) break;
      clusterKey = `${baseKey}-${attempt}`;
    }
    clusterId = randomId("clu");
    await runtime.db.run(
      `INSERT INTO case_clusters (
         id, tenant_id, project_id, cluster_key, title, status, signal_bucket,
         root_cause_category, root_cause_summary, confidence, recommendation,
         affected_pv, case_count, centroid_embedding_json, assignee_id,
         linked_ruleset_version, linked_experiment_id, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 'open', ?, NULL, NULL, NULL, NULL, 0, 0, NULL, NULL, NULL, NULL, ?, ?)`,
      [
        clusterId,
        tenantId,
        projectId,
        clusterKey,
        query.trim().slice(0, 120),
        bucket,
        now,
        now,
      ],
    );
    await runtime.db.run(
      "UPDATE case_items SET cluster_id = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
      [clusterId, now, caseId, tenantId],
    );
    await insertHistory(runtime, {
      tenantId,
      projectId,
      clusterId,
      actorType: "system",
      actorId: null,
      kind: "evidence",
      payload: { type: "cluster_created", case_id: caseId, query },
      createdAt: now,
    });
  }
  await recomputeCluster(runtime, tenantId, clusterId);
  return clusterId;
}

async function representativesFor(
  runtime: CasesRuntime,
  tenantId: string,
  clusterIds: readonly string[],
): Promise<Map<string, ClusterRepresentativeQuery[]>> {
  const out = new Map<string, ClusterRepresentativeQuery[]>();
  if (clusterIds.length === 0) return out;
  const rows = await runtime.db.all<CaseItemRow>(
    `SELECT * FROM case_items
     WHERE tenant_id = ? AND cluster_id IN (${inClause(clusterIds.length)})
     ORDER BY affected_pv DESC, id ASC`,
    [tenantId, ...clusterIds],
  );
  for (const row of rows) {
    if (!row.cluster_id) continue;
    const list = out.get(row.cluster_id) ?? [];
    if (list.length >= 5) continue;
    list.push({
      case_id: row.id,
      query: row.query,
      query_hash: row.query_hash,
      affected_pv: Number(row.affected_pv ?? 0),
      symptom_tags: parseStringArray(row.symptom_tags_json),
    });
    out.set(row.cluster_id, list);
  }
  return out;
}

async function clustersWithHistoryPayload(
  runtime: CasesRuntime,
  tenantId: string,
  predicate: (payload: Record<string, unknown>) => boolean,
): Promise<string[]> {
  const rows = await runtime.db.all<{ cluster_id: string | null; payload_json: string | null }>(
    `SELECT cluster_id, payload_json FROM case_history_events
     WHERE tenant_id = ? AND cluster_id IS NOT NULL`,
    [tenantId],
  );
  const ids = new Set<string>();
  for (const row of rows) {
    if (!row.cluster_id || !row.payload_json) continue;
    try {
      const payload: unknown = JSON.parse(row.payload_json);
      if (payload && typeof payload === "object" && !Array.isArray(payload)) {
        if (predicate(payload as Record<string, unknown>)) ids.add(row.cluster_id);
      }
    } catch {
      // Ignore malformed historical payloads.
    }
  }
  return [...ids];
}

interface ClusterFilterContext {
  baseClauses: string[];
  baseParams: unknown[];
  mergeSuggestionIds?: string[];
  handoffIds?: string[];
}

async function buildClusterFilterContext(
  runtime: CasesRuntime,
  tenantId: string,
  filters: ClusterListFilters,
): Promise<ClusterFilterContext> {
  const statuses =
    typeof filters.status === "string"
      ? filters.status.split(",").map((value) => value.trim()).filter(Boolean)
      : filters.status
        ? [...filters.status]
        : [];
  const baseClauses = ["c.tenant_id = ?"];
  const baseParams: unknown[] = [tenantId];
  if (filters.project_id) {
    baseClauses.push("c.project_id = ?");
    baseParams.push(filters.project_id);
  }
  let effectiveStatuses = statuses;
  if (filters.attention) {
    effectiveStatuses =
      effectiveStatuses.length > 0
        ? effectiveStatuses.filter((status) => ATTENTION_STATUSES.has(status))
        : [...ATTENTION_STATUSES];
  }
  if (effectiveStatuses.length > 0) {
    baseClauses.push(`c.status IN (${inClause(effectiveStatuses.length)})`);
    baseParams.push(...effectiveStatuses);
  }
  const signal = filters.signal_bucket ?? filters.signal ?? filters.signal_type;
  if (signal) {
    if (!(CLUSTER_SIGNAL_BUCKETS as readonly string[]).includes(signal)) {
      throw new CasesError(422, "invalid_params", "signal is invalid");
    }
    baseClauses.push("c.signal_bucket = ?");
    baseParams.push(signal);
  }
  const rootCause = filters.root_cause_category ?? filters.root_cause;
  if (rootCause) {
    if (!(CLUSTER_ROOT_CAUSE_CATEGORIES as readonly string[]).includes(rootCause)) {
      throw new CasesError(422, "invalid_params", "root_cause is invalid");
    }
    baseClauses.push("c.root_cause_category = ?");
    baseParams.push(rootCause);
  }
  if (filters.severity) {
    if (!(CASE_SEVERITIES as readonly string[]).includes(filters.severity)) {
      throw new CasesError(422, "invalid_params", "severity is invalid");
    }
    baseClauses.push("c.severity = ?");
    baseParams.push(filters.severity);
  }
  const search = filters.search?.trim();
  if (search) {
    if (search.length > 200) {
      throw new CasesError(422, "invalid_params", "search exceeds 200 characters");
    }
    const pattern = `%${escapeLikePattern(search.toLowerCase())}%`;
    baseClauses.push(
      `(LOWER(c.title) LIKE ? ESCAPE '\\' OR LOWER(c.id) LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM case_items ci WHERE ci.tenant_id = c.tenant_id AND ci.project_id = c.project_id AND ci.cluster_id = c.id AND LOWER(ci.query) LIKE ? ESCAPE '\\'))`,
    );
    baseParams.push(pattern, pattern, pattern);
  }
  const context: ClusterFilterContext = { baseClauses, baseParams };
  // Precompute history-backed queue membership once for both list and counts.
  const queue = typeof filters.queue === "string" ? filters.queue.trim() : "";
  if (queue === "merge_suggestion") {
    context.mergeSuggestionIds = await pendingMergeSuggestionClusterIds(
      runtime,
      tenantId,
      filters.project_id,
    );
  } else if (queue === "handoff_sent") {
    context.handoffIds = await clustersWithHistoryPayload(
      runtime,
      tenantId,
      (payload) => payload.type === "cluster.handoff" || payload.event === "cluster.handoff",
    );
  }
  return context;
}

async function resolveQueueIds(
  runtime: CasesRuntime,
  tenantId: string,
  context: ClusterFilterContext,
  queue: ClusterQueue,
): Promise<{ ids: string[] | null }> {
  if (queue === "merge_suggestion") {
    if (!context.mergeSuggestionIds) {
      context.mergeSuggestionIds = await pendingMergeSuggestionClusterIds(runtime, tenantId);
    }
    return { ids: context.mergeSuggestionIds };
  }
  if (queue === "handoff_sent") {
    if (!context.handoffIds) {
      context.handoffIds = await clustersWithHistoryPayload(
        runtime,
        tenantId,
        (payload) => payload.type === "cluster.handoff" || payload.event === "cluster.handoff",
      );
    }
    return { ids: context.handoffIds };
  }
  return { ids: null };
}

async function clausesForQueue(
  runtime: CasesRuntime,
  tenantId: string,
  context: ClusterFilterContext,
  queue: ClusterQueue,
  params: unknown[],
): Promise<string[] | null> {
  if (queue === "all") return [];
  if (queue === "pending_attribution") {
    return ["(c.root_cause_category IS NULL OR c.status = 'open')"];
  }
  if (queue === "to_verify") {
    return ["c.status IN ('fixing', 'verified')"];
  }
  const { ids } = await resolveQueueIds(runtime, tenantId, context, queue);
  if (!ids || ids.length === 0) return null;
  params.push(...ids);
  if (queue === "merge_suggestion") {
    return [`c.id IN (${inClause(ids.length)})`, "c.status <> 'closed'"];
  }
  return [`c.id IN (${inClause(ids.length)})`];
}

async function countClusters(
  runtime: CasesRuntime,
  tenantId: string,
  context: ClusterFilterContext,
  queue: ClusterQueue,
): Promise<number> {
  const params = [...context.baseParams];
  const queueClauses = await clausesForQueue(runtime, tenantId, context, queue, params);
  if (queueClauses === null) return 0;
  const clauses = [...context.baseClauses, ...queueClauses];
  const row = await runtime.db.get<{ total: number | string }>(
    `SELECT COUNT(*) AS total FROM case_clusters c WHERE ${clauses.join(" AND ")}`,
    params,
  );
  return Number(row?.total ?? 0);
}

export async function listClustersPage(
  runtime: CasesRuntime,
  tenantId: string,
  filters: ClusterListFilters = {},
): Promise<ClusterPageResult> {
  const context = await buildClusterFilterContext(runtime, tenantId, filters);
  const queueRaw = typeof filters.queue === "string" ? filters.queue.trim() : "";
  const queue: ClusterQueue = (ALL_QUEUES as readonly string[]).includes(queueRaw)
    ? (queueRaw as ClusterQueue)
    : "all";
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
  const offset = Math.max(filters.offset ?? 0, 0);

  const queue_counts: ClusterQueueCounts = {
    all: await countClusters(runtime, tenantId, context, "all"),
    pending_attribution: await countClusters(runtime, tenantId, context, "pending_attribution"),
    merge_suggestion: await countClusters(runtime, tenantId, context, "merge_suggestion"),
    handoff_sent: await countClusters(runtime, tenantId, context, "handoff_sent"),
    to_verify: await countClusters(runtime, tenantId, context, "to_verify"),
  };

  const params = [...context.baseParams];
  const queueClauses = await clausesForQueue(runtime, tenantId, context, queue, params);
  if (queueClauses === null) {
    return { items: [], total: 0, limit, offset, queue_counts };
  }
  const clauses = [...context.baseClauses, ...queueClauses];
  const where = clauses.join(" AND ");
  const totalRow = await runtime.db.get<{ total: number | string }>(
    `SELECT COUNT(*) AS total FROM case_clusters c WHERE ${where}`,
    params,
  );
  const order =
    filters.sort === "updated_at_desc"
      ? "c.updated_at DESC, c.id ASC"
      : filters.sort === "affected_pv_asc"
        ? "c.affected_pv ASC, c.id ASC"
        : "c.affected_pv DESC, c.id ASC";
  const rows = await runtime.db.all<CaseClusterRow>(
    `SELECT c.* FROM case_clusters c
     WHERE ${where}
     ORDER BY ${order}
     LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );
  const representatives = await representativesFor(
    runtime,
    tenantId,
    rows.map((row) => row.id),
  );
  return {
    items: rows.map((row) => serializeCluster(row, representatives.get(row.id) ?? [])),
    total: Number(totalRow?.total ?? 0),
    limit,
    offset,
    queue_counts,
  };
}

export async function listClusters(
  runtime: CasesRuntime,
  tenantId: string,
  filters: ClusterListFilters = {},
): Promise<ClusterDto[]> {
  const page = await listClustersPage(runtime, tenantId, filters);
  return page.items;
}

export async function getClusterRow(
  runtime: CasesRuntime,
  tenantId: string,
  clusterId: string,
): Promise<CaseClusterRow> {
  const row = await runtime.db.get<CaseClusterRow>(
    "SELECT * FROM case_clusters WHERE id = ? AND tenant_id = ?",
    [clusterId, tenantId],
  );
  if (!row) throw new CasesError(404, "not_found", "Cluster not found");
  return row;
}

export type ClusterDetailDto = ClusterDto & { attributions: AttributionDto[] };

export async function getCluster(
  runtime: CasesRuntime,
  tenantId: string,
  clusterId: string,
): Promise<ClusterDetailDto> {
  const row = await getClusterRow(runtime, tenantId, clusterId);
  const representatives = await representativesFor(runtime, tenantId, [clusterId]);
  const attributionRows = await runtime.db.all<CaseAttributionRow>(
    `SELECT * FROM case_attributions
     WHERE tenant_id = ? AND cluster_id = ?
     ORDER BY created_at DESC, id DESC LIMIT 20`,
    [tenantId, clusterId],
  );
  return {
    ...serializeCluster(row, representatives.get(clusterId) ?? []),
    attributions: attributionRows.map(serializeAttribution),
  };
}

export async function mergeClusters(
  runtime: CasesRuntime,
  tenantId: string,
  input: { cluster_ids: string[]; target_cluster_id?: string },
): Promise<{ target: ClusterDto; moved_cases: number; source_cluster_ids: string[] }> {
  const ids = [...new Set(input.cluster_ids ?? [])];
  if (ids.length < 2) {
    throw new CasesError(422, "invalid_params", "cluster_ids requires at least two clusters");
  }
  const rows = await runtime.db.all<CaseClusterRow>(
    `SELECT * FROM case_clusters WHERE tenant_id = ? AND id IN (${inClause(ids.length)})`,
    [tenantId, ...ids],
  );
  if (rows.length !== ids.length) {
    throw new CasesError(404, "not_found", "Cluster not found");
  }
  const projectIds = new Set(rows.map((row) => row.project_id));
  if (projectIds.size > 1) {
    throw new CasesError(
      400,
      "cross_project_operation_forbidden",
      "Cannot merge clusters from different projects",
    );
  }
  const target =
    input.target_cluster_id === undefined
      ? [...rows].sort(
          (left, right) =>
            Number(right.affected_pv) - Number(left.affected_pv) ||
            left.id.localeCompare(right.id),
        )[0]!
      : rows.find((row) => row.id === input.target_cluster_id);
  if (!target) throw new CasesError(404, "not_found", "Target cluster not found");

  const sourceIds = ids.filter((id) => id !== target.id);
  const furthest = rows.reduce<ClusterStatus>((best, row) =>
    CLUSTER_STATUS_RANK[row.status] > CLUSTER_STATUS_RANK[best] ? row.status : best,
  "open");
  const now = runtimeNow(runtime);
  const moved = await runtime.db.transaction(async (tx) => {
    const moveResult = await tx.run(
      `UPDATE case_items SET cluster_id = ?, updated_at = ?
       WHERE tenant_id = ? AND cluster_id IN (${inClause(sourceIds.length)})`,
      [target.id, now, tenantId, ...sourceIds],
    );
    for (const sourceId of sourceIds) {
      await tx.run(
        "UPDATE case_clusters SET status = 'closed', updated_at = ? WHERE id = ? AND tenant_id = ?",
        [now, sourceId, tenantId],
      );
    }
    await tx.run(
      "UPDATE case_clusters SET status = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
      [furthest, now, target.id, tenantId],
    );
    return moveResult.changes;
  });
  await recomputeCluster(runtime, tenantId, target.id);
  for (const sourceId of sourceIds) {
    await recomputeCluster(runtime, tenantId, sourceId);
    await insertHistory(runtime, {
      tenantId,
      projectId: target.project_id,
      clusterId: sourceId,
      actorType: "system",
      actorId: null,
      kind: "transition",
      fromStatus: "merged",
      toStatus: "closed",
      payload: { target_cluster_id: target.id },
      createdAt: now,
    });
  }
  await insertHistory(runtime, {
    tenantId,
    projectId: target.project_id,
    clusterId: target.id,
    actorType: "system",
    actorId: null,
    kind: "note",
    payload: { type: "cluster_merged", source_cluster_ids: sourceIds, moved_cases: moved },
    createdAt: now,
  });
  return {
    target: await getCluster(runtime, tenantId, target.id),
    moved_cases: moved,
    source_cluster_ids: sourceIds,
  };
}

export async function splitCluster(
  runtime: CasesRuntime,
  tenantId: string,
  input: { cluster_id: string; case_ids: string[]; target_cluster_id?: string; title?: string },
): Promise<{ cluster_id: string; created_cluster_id?: string; moved_cases: number }> {
  const source = await getClusterRow(runtime, tenantId, input.cluster_id);
  const caseIds = [...new Set(input.case_ids ?? [])];
  if (caseIds.length === 0) {
    throw new CasesError(422, "invalid_params", "case_ids is required");
  }
  const members = await runtime.db.all<CaseItemRow>(
    `SELECT * FROM case_items WHERE tenant_id = ? AND id IN (${inClause(caseIds.length)})`,
    [tenantId, ...caseIds],
  );
  if (
    members.length !== caseIds.length ||
    members.some((member) => member.cluster_id !== source.id)
  ) {
    throw new CasesError(422, "invalid_params", "Cases must belong to the source cluster");
  }
  let targetId: string;
  let createdClusterId: string | undefined;
  if (input.target_cluster_id !== undefined) {
    if (input.target_cluster_id === source.id) {
      throw new CasesError(422, "invalid_params", "Target cluster must differ from source");
    }
    const targetCluster = await getClusterRow(runtime, tenantId, input.target_cluster_id);
    if (targetCluster.project_id !== source.project_id) {
      throw new CasesError(
        400,
        "cross_project_operation_forbidden",
        "Cannot split cases into a cluster from another project",
      );
    }
    targetId = input.target_cluster_id;
  } else {
    const buckets = new Set(members.map((member) => signalBucketFor(member.signal_type)));
    const bucket = buckets.size === 1 ? [...buckets][0]! : "mixed";
    targetId = randomId("clu");
    createdClusterId = targetId;
    const now = runtimeNow(runtime);
    const title = input.title ?? (members[0]?.query ?? source.title).trim().slice(0, 120);
    const clusterKey = `ck_${sha256Hex(`${bucket}\u0000${normalizeQuery(title)}\u0000${targetId}`).slice(0, 40)}`;
    await runtime.db.run(
      `INSERT INTO case_clusters (
         id, tenant_id, project_id, cluster_key, title, status, signal_bucket,
         root_cause_category, root_cause_summary, confidence, recommendation,
         affected_pv, case_count, centroid_embedding_json, assignee_id,
         linked_ruleset_version, linked_experiment_id, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 'open', ?, NULL, NULL, NULL, NULL, 0, 0, NULL, NULL, NULL, NULL, ?, ?)`,
      [targetId, tenantId, source.project_id, clusterKey, title, bucket, now, now],
    );
  }
  const now = runtimeNow(runtime);
  await runtime.db.transaction(async (tx) => {
    await tx.run(
      `UPDATE case_items SET cluster_id = ?, updated_at = ?
       WHERE tenant_id = ? AND id IN (${inClause(caseIds.length)})`,
      [targetId, now, tenantId, ...caseIds],
    );
  });
  await recomputeCluster(runtime, tenantId, source.id);
  await recomputeCluster(runtime, tenantId, targetId);
  await insertHistory(runtime, {
    tenantId,
    projectId: source.project_id,
    clusterId: source.id,
    actorType: "system",
    actorId: null,
    kind: "note",
    payload: { type: "cluster_split", target_cluster_id: targetId, case_ids: caseIds },
    createdAt: now,
  });
  return {
    cluster_id: targetId,
    ...(createdClusterId ? { created_cluster_id: createdClusterId } : {}),
    moved_cases: caseIds.length,
  };
}

export async function reclusterCluster(
  runtime: CasesRuntime,
  tenantId: string,
  clusterId: string,
): Promise<{ cluster_id: string; moved_cases: number; processed: number; moved_to_cluster_ids: string[] }> {
  const source = await getClusterRow(runtime, tenantId, clusterId);
  const members = await runtime.db.all<CaseItemRow>(
    `SELECT * FROM case_items
     WHERE tenant_id = ? AND cluster_id = ?
     ORDER BY affected_pv DESC, id ASC LIMIT 500`,
    [tenantId, clusterId],
  );
  let moved = 0;
  const movedTo = new Set<string>();
  for (const member of members) {
    const targetId = await assignCaseToCluster(
      runtime,
      member.id,
      tenantId,
      source.project_id,
      member.query,
      member.signal_type,
      { excludeClusterId: clusterId },
    );
    if (targetId !== clusterId) {
      moved += 1;
      movedTo.add(targetId);
    }
  }
  await recomputeCluster(runtime, tenantId, clusterId);
  for (const targetId of movedTo) await recomputeCluster(runtime, tenantId, targetId);
  return {
    cluster_id: clusterId,
    moved_cases: moved,
    processed: members.length,
    moved_to_cluster_ids: [...movedTo],
  };
}
