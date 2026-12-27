import {
  DEFAULT_LLM_MAX_TOKENS,
  randomId,
  resolveRuntimeLlmClient,
  tryGenerateStructured,
} from "@verqua/platform";
import { sha256Hex } from "@verqua/shared";
import type { ClusterSignalBucket } from "./db/schema.shared.js";
import {
  recomputeCluster,
  signalBucketFor,
} from "./clustering.js";
import { generateMergeSuggestions } from "./merge-suggestions.js";
import {
  inClause,
  insertHistory,
  parseStringArray,
  runtimeNow,
  type CaseClusterRow,
  type CaseItemRow,
  type CasesRuntime,
} from "./model.js";

const MAX_AI_CASES = 80;

export interface OrganizedClusterGroup {
  cluster_id: string;
  title: string;
  case_ids: string[];
  created: boolean;
}

export interface OrganizeClustersResult {
  applied: boolean;
  source: "ai" | "deterministic" | "none";
  fallback: boolean;
  llm_error?: string;
  clusters: OrganizedClusterGroup[];
}

export interface OrganizeClustersInput {
  batchId?: string;
  projectId?: string;
  caseIds?: string[];
  useAi?: boolean;
}

interface LlmClusterGroup {
  title: string;
  summary: string | null;
  existingClusterId: string | null;
  caseIds: string[];
}

interface LlmClusterPlan {
  groups: LlmClusterGroup[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parsePlan(
  raw: unknown,
  knownCases: Map<string, CaseItemRow>,
  existingClusters: Map<string, CaseClusterRow>,
): LlmClusterPlan {
  if (!isRecord(raw) || !Array.isArray(raw.clusters)) {
    throw new Error("clusters array is required");
  }
  const seen = new Set<string>();
  const groups: LlmClusterGroup[] = [];
  for (const entry of raw.clusters) {
    if (!isRecord(entry)) continue;
    const caseIdsRaw = Array.isArray(entry.case_ids) ? entry.case_ids : [];
    const caseIds: string[] = [];
    for (const value of caseIdsRaw) {
      if (typeof value !== "string" || seen.has(value) || !knownCases.has(value)) {
        continue;
      }
      seen.add(value);
      caseIds.push(value);
    }
    if (caseIds.length === 0) continue;
    const existingIdRaw = entry.existing_cluster_id;
    const existingClusterId =
      typeof existingIdRaw === "string" && existingClusters.has(existingIdRaw)
        ? existingIdRaw
        : null;
    const firstCase = knownCases.get(caseIds[0]!);
    const titleRaw = typeof entry.title === "string" ? entry.title.trim() : "";
    const title =
      titleRaw ||
      (existingClusterId ? existingClusters.get(existingClusterId)!.title : "") ||
      (firstCase?.query ?? "未命名问题簇").slice(0, 120);
    const summary =
      typeof entry.summary === "string" && entry.summary.trim()
        ? entry.summary.trim().slice(0, 1000)
        : null;
    groups.push({
      title: title.slice(0, 120),
      summary,
      existingClusterId,
      caseIds,
    });
  }
  if (groups.length === 0) {
    throw new Error("no valid cluster groups returned");
  }
  return { groups };
}

function dominantBucket(cases: CaseItemRow[]): ClusterSignalBucket {
  const counts = new Map<string, number>();
  for (const row of cases) {
    const bucket = signalBucketFor(row.signal_type);
    counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
  }
  let best: string = "mixed";
  let bestCount = 0;
  let tied = false;
  for (const [bucket, count] of counts) {
    if (count > bestCount) {
      best = bucket;
      bestCount = count;
      tied = false;
    } else if (count === bestCount && count > 0) {
      tied = true;
    }
  }
  if (worstIsMixed(tied, counts)) return "mixed";
  return best as ClusterSignalBucket;
}

function worstIsMixed(tied: boolean, counts: Map<string, number>): boolean {
  return tied && counts.size > 1;
}

async function deterministicResult(
  cases: CaseItemRow[],
  existingClusters: Map<string, CaseClusterRow>,
  llmError?: string,
): Promise<OrganizeClustersResult> {
  const byCluster = new Map<string, string[]>();
  for (const row of cases) {
    const key = row.cluster_id ?? "unassigned";
    const list = byCluster.get(key) ?? [];
    list.push(row.id);
    byCluster.set(key, list);
  }
  const clusters: OrganizedClusterGroup[] = [];
  for (const [clusterId, caseIds] of byCluster) {
    const cluster = existingClusters.get(clusterId);
    const firstCase = cases.find((row) => row.id === caseIds[0]);
    clusters.push({
      cluster_id: clusterId,
      title: cluster?.title ?? (firstCase?.query ?? "未分组"),
      case_ids: caseIds,
      created: false,
    });
  }
  return {
    applied: false,
    source: cases.length === 0 ? "none" : "deterministic",
    fallback: true,
    ...(llmError ? { llm_error: llmError } : {}),
    clusters,
  };
}

function buildPrompt(
  projectId: string,
  cases: CaseItemRow[],
  existingClusters: CaseClusterRow[],
): { system: string; user: string } {
  const system = [
    "你是 Verqua 问题治理模块的问题簇整理助手。",
    "请把同一批 Badcase 按用户搜索意图与根因语义归并为 1 个或多个问题簇；优先复用现有开放问题簇；只有语义不同才新建簇。",
    '只输出 JSON：{"clusters":[{"title":"簇标题","summary":"归并依据摘要","existing_cluster_id":"可选：已有簇 ID","case_ids":["cas_..."]}]}。',
    "每个 case_id 只能出现在一个簇中，不要编造未提供的 case_id。",
  ].join("\n");
  const user = JSON.stringify({
    project_id: projectId,
    cases: cases.slice(0, MAX_AI_CASES).map((row) => ({
      id: row.id,
      query: row.query,
      signal_type: row.signal_type,
      severity: row.severity,
      affected_pv: Number(row.affected_pv ?? 0),
      symptom_tags: parseStringArray(row.symptom_tags_json),
      reasons: parseStringArray(row.reasons_json),
    })),
    existing_clusters: existingClusters.slice(0, 50).map((row) => ({
      id: row.id,
      title: row.title,
      signal_bucket: row.signal_bucket,
      case_count: Number(row.case_count ?? 0),
      affected_pv: Number(row.affected_pv ?? 0),
    })),
  });
  return { system, user };
}

async function fetchTargetCases(
  runtime: CasesRuntime,
  tenantId: string,
  input: OrganizeClustersInput,
): Promise<CaseItemRow[]> {
  const clauses = ["tenant_id = ?"];
  const params: unknown[] = [tenantId];
  if (input.projectId) {
    clauses.push("project_id = ?");
    params.push(input.projectId);
  }
  if (input.batchId) {
    clauses.push("batch_id = ?");
    params.push(input.batchId);
  }
  if (input.caseIds && input.caseIds.length > 0) {
    clauses.push(`id IN (${inClause(input.caseIds.length)})`);
    params.push(...input.caseIds);
  }
  if (!input.batchId && (!input.caseIds || input.caseIds.length === 0)) {
    return [];
  }
  const rows = await runtime.db.all<CaseItemRow>(
    `SELECT * FROM case_items
     WHERE ${clauses.join(" AND ")}
     ORDER BY affected_pv DESC, id ASC
     LIMIT 200`,
    params,
  );
  return rows;
}

export async function organizeCases(
  runtime: CasesRuntime,
  tenantId: string,
  input: OrganizeClustersInput = {},
): Promise<OrganizeClustersResult> {
  const cases = await fetchTargetCases(runtime, tenantId, input);
  const projectId = input.projectId ?? cases[0]?.project_id;
  if (cases.length === 0 || !projectId) {
    return normalizeEmpty(await deterministicResult(cases, new Map()));
  }
  const clusterRows = await runtime.db.all<CaseClusterRow>(
    `SELECT * FROM case_clusters
     WHERE tenant_id = ? AND project_id = ? AND status <> 'closed'
     ORDER BY affected_pv DESC, case_count DESC, id ASC LIMIT 100`,
    [tenantId, projectId],
  );
  const existingClusters = new Map(clusterRows.map((row) => [row.id, row]));

  const client = await resolveRuntimeLlmClient(runtime, tenantId);
  if (input.useAi === false || !client) {
    return normalizeEmpty(
      await deterministicResult(
        cases,
        existingClusters,
        client ? undefined : "llm_not_configured",
      ),
    );
  }

  const { system, user } = buildPrompt(projectId, cases, clusterRows);
  const caseMap = new Map(cases.map((row) => [row.id, row]));
  const attempt = await tryGenerateStructured<LlmClusterPlan>(client, {
    system,
    user,
    temperature: 0.1,
    maxTokens: DEFAULT_LLM_MAX_TOKENS,
    parse: (raw) => parsePlan(raw, caseMap, existingClusters),
  });
  if (!attempt.ok) {
    return normalizeEmpty(
      await deterministicResult(cases, existingClusters, attempt.error.code),
    );
  }

  const plan = attempt.result.data;
  const now = runtimeNow(runtime);
  const createdIds: string[] = [];
  const resultGroups: OrganizedClusterGroup[] = [];
  const affectedClusterIds = new Set<string>();
  const usedExisting = new Set<string>();

  await runtime.db.transaction(async (tx) => {
    const txRuntime: CasesRuntime = { ...runtime, db: tx };
    for (let index = 0; index < plan.groups.length; index += 1) {
      const group = plan.groups[index]!;
      const groupCases = group.caseIds
        .map((caseId) => caseMap.get(caseId))
        .filter((row): row is CaseItemRow => Boolean(row));
      if (groupCases.length === 0) continue;

      let clusterId: string;
      let title: string;
      let created = false;
      const reusable =
        group.existingClusterId &&
        !usedExisting.has(group.existingClusterId) &&
        existingClusters.has(group.existingClusterId)
          ? existingClusters.get(group.existingClusterId)!
          : null;
      if (reusable) {
        clusterId = reusable.id;
        title = reusable.title;
        usedExisting.add(clusterId);
      } else {
        clusterId = randomId("clu");
        title = group.title;
        created = true;
        createdIds.push(clusterId);
        const bucket = dominantBucket(groupCases);
        let clusterKey = `ck_ai_${sha256Hex(
          `${projectId}\u0000${title}\u0000${now}\u0000${index}`,
        ).slice(0, 40)}`;
        for (let attemptNo = 2; attemptNo <= 12; attemptNo += 1) {
          const exists = await tx.get<{ id: string }>(
            "SELECT id FROM case_clusters WHERE tenant_id = ? AND project_id = ? AND cluster_key = ?",
            [tenantId, projectId, clusterKey],
          );
          if (!exists) break;
          clusterKey = `${clusterKey}-${attemptNo}`;
        }
        await tx.run(
          `INSERT INTO case_clusters (
             id, tenant_id, project_id, cluster_key, title, status, signal_bucket,
             root_cause_category, root_cause_summary, confidence, recommendation,
             affected_pv, case_count, centroid_embedding_json, assignee_id,
             linked_ruleset_version, linked_experiment_id, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, 'open', ?, NULL, ?, NULL, NULL, 0, 0, NULL, NULL, NULL, NULL, ?, ?)`,
          [
            clusterId,
            tenantId,
            projectId,
            clusterKey,
            title,
            bucket,
            group.summary,
            now,
            now,
          ],
        );
        await insertHistory(txRuntime, {
          tenantId,
          projectId,
          clusterId,
          actorType: "system",
          actorId: null,
          kind: "note",
          payload: {
            type: "ai_cluster_created",
            title,
            summary: group.summary,
            case_ids: group.caseIds,
            source: "ai",
          },
          createdAt: now,
        });
      }

      for (const row of groupCases) {
        const previousClusterId = row.cluster_id;
        if (previousClusterId !== clusterId) {
          await tx.run(
            "UPDATE case_items SET cluster_id = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
            [clusterId, now, row.id, tenantId],
          );
          if (previousClusterId) affectedClusterIds.add(previousClusterId);
          await insertHistory(txRuntime, {
            tenantId,
            projectId,
            caseId: row.id,
            clusterId,
            actorType: "system",
            actorId: null,
            kind: "note",
            payload: {
              type: "ai_cluster_assignment",
              source: "ai",
              previous_cluster_id: previousClusterId,
              cluster_id: clusterId,
              cluster_title: title,
              summary: group.summary,
            },
            createdAt: now,
          });
          row.cluster_id = clusterId;
        }
      }
      affectedClusterIds.add(clusterId);
      resultGroups.push({
        cluster_id: clusterId,
        title,
        case_ids: groupCases.map((row) => row.id),
        created,
      });
    }
  });

  for (const clusterId of affectedClusterIds) {
    await recomputeCluster(runtime, tenantId, clusterId);
  }

  try {
    await generateMergeSuggestions(runtime, tenantId, { projectId });
  } catch {
    // Merge suggestion generation is best-effort and never blocks organization.
  }

  return {
    applied: resultGroups.length > 0,
    source: "ai",
    fallback: false,
    clusters: resultGroups,
  };
}

function normalizeEmpty(result: OrganizeClustersResult): OrganizeClustersResult {
  return result;
}

export function createCaseOrganizer(runtime: CasesRuntime) {
  return (tenantId: string, input: OrganizeClustersInput = {}) =>
    organizeCases(runtime, tenantId, input);
}
