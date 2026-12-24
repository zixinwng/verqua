import { randomId } from "@verqua/platform";
import { queryHash } from "@verqua/shared";
import { recomputeCluster } from "./clustering.js";
import { CasesError } from "./errors.js";
import {
  inClause,
  isRecord,
  insertHistory,
  resolveCasesProjectId,
  runtimeNow,
  safeJson,
  type CaseClusterRow,
  type CaseItemRow,
  type CasesActor,
  type CasesRuntime,
} from "./model.js";

export interface BatchEvalQueryInput {
  query: string;
  category?: string | null;
  daily_pv?: number | null;
  items?: Array<{
    item_id: string;
    title: string;
    category?: string | null;
    price?: string | number | null;
    rank: number;
  }>;
}

export interface CaseEvalRoundCreator {
  createRound(input: {
    tenantId: string;
    projectId: string;
    name: string;
    queries: BatchEvalQueryInput[];
  }): Promise<{ round_id: string; query_count: number }>;
}

function parseCaseIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    throw new CasesError(422, "invalid_params", "case_ids must be an array");
  }
  const ids: string[] = [];
  for (const value of raw) {
    if (typeof value !== "string" || !value.trim()) {
      throw new CasesError(422, "invalid_params", "case_ids must contain non-empty strings");
    }
    const trimmed = value.trim();
    if (!ids.includes(trimmed)) ids.push(trimmed);
  }
  if (ids.length === 0) {
    throw new CasesError(422, "invalid_params", "case_ids must not be empty");
  }
  if (ids.length > 500) {
    throw new CasesError(422, "invalid_params", "case_ids exceeds 500 items");
  }
  return ids;
}

function optionalProjectKey(raw: Record<string, unknown>): string | undefined {
  if (raw.project_id === undefined || raw.project_id === null) return undefined;
  if (typeof raw.project_id !== "string" || !raw.project_id.trim()) {
    throw new CasesError(422, "invalid_params", "project_id must be a non-empty string");
  }
  return raw.project_id.trim();
}

async function loadScopedCases(
  runtime: CasesRuntime,
  tenantId: string,
  raw: Record<string, unknown>,
): Promise<{ projectId: string; rows: CaseItemRow[]; ids: string[] }> {
  const ids = parseCaseIds(raw.case_ids);
  const projectKey = optionalProjectKey(raw);
  const explicitProjectId = projectKey
    ? await resolveCasesProjectId(runtime.db, tenantId, projectKey)
    : undefined;
  const rows = await runtime.db.all<CaseItemRow>(
    `SELECT * FROM case_items WHERE tenant_id = ? AND id IN (${inClause(ids.length)})
     ORDER BY affected_pv DESC, id ASC`,
    [tenantId, ...ids],
  );
  if (rows.length !== ids.length) {
    throw new CasesError(404, "not_found", "Case not found");
  }
  const projectIds = new Set(rows.map((row) => row.project_id));
  if (projectIds.size > 1) {
    throw new CasesError(
      400,
      "cross_project_operation_forbidden",
      "Cannot batch operate cases from different projects",
    );
  }
  const projectId = rows[0]!.project_id;
  if (explicitProjectId && explicitProjectId !== projectId) {
    throw new CasesError(
      400,
      "cross_project_operation_forbidden",
      "Cases do not belong to the requested project",
    );
  }
  return { projectId, rows, ids };
}

function actorFields(actor: CasesActor): { actorType: string; actorId: string | null } {
  return {
    actorType: actor.type,
    actorId: actor.userId ?? actor.id ?? null,
  };
}

export async function batchAssignCluster(
  runtime: CasesRuntime,
  tenantId: string,
  raw: unknown,
  actor: CasesActor,
): Promise<{
  batch_id: string;
  target_cluster_id: string;
  updated: number;
  skipped: number;
  case_ids: string[];
  affected_cluster_ids: string[];
}> {
  if (!isRecord(raw)) {
    throw new CasesError(422, "invalid_params", "Request body must be an object");
  }
  const { projectId, rows } = await loadScopedCases(runtime, tenantId, raw);
  const clusterId =
    typeof raw.cluster_id === "string" && raw.cluster_id.trim() ? raw.cluster_id.trim() : "";
  if (!clusterId) {
    throw new CasesError(422, "invalid_params", "cluster_id is required");
  }
  const target = await runtime.db.get<CaseClusterRow>(
    "SELECT * FROM case_clusters WHERE id = ? AND tenant_id = ?",
    [clusterId, tenantId],
  );
  if (!target) throw new CasesError(404, "not_found", "Cluster not found");
  if (target.project_id !== projectId) {
    throw new CasesError(
      400,
      "cross_project_operation_forbidden",
      "Target cluster belongs to a different project",
    );
  }
  if (target.status === "closed") {
    throw new CasesError(409, "cluster_closed", "Cannot assign cases to a closed cluster");
  }
  const now = runtimeNow(runtime);
  const batchId = randomId("bat");
  const { actorType, actorId } = actorFields(actor);
  const moved: CaseItemRow[] = [];
  const skipped: string[] = [];
  const affected = new Set<string>([target.id]);
  const updates = rows.filter((row) => row.cluster_id !== target.id);
  for (const row of rows) {
    if (row.cluster_id === target.id) skipped.push(row.id);
    else if (row.cluster_id) affected.add(row.cluster_id);
  }
  if (updates.length > 0) {
    await runtime.db.transaction(async (tx) => {
      const txRuntime: CasesRuntime = { ...runtime, db: tx };
      for (const row of updates) {
        await tx.run(
          "UPDATE case_items SET cluster_id = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
          [target.id, now, row.id, tenantId],
        );
        await insertHistory(txRuntime, {
          tenantId,
          projectId,
          caseId: row.id,
          clusterId: target.id,
          actorType,
          actorId,
          kind: "note",
          payload: {
            type: "batch_assign_cluster",
            batch_id: batchId,
            from_cluster_id: row.cluster_id,
            to_cluster_id: target.id,
          },
          createdAt: now,
        });
        moved.push(row);
      }
    });
  }
  for (const cluster of affected) {
    const exists = await runtime.db.get<{ id: string }>(
      "SELECT id FROM case_clusters WHERE id = ? AND tenant_id = ?",
      [cluster, tenantId],
    );
    if (exists) await recomputeCluster(runtime, tenantId, cluster);
  }
  return {
    batch_id: batchId,
    target_cluster_id: target.id,
    updated: moved.length,
    skipped: skipped.length,
    case_ids: moved.map((row) => row.id),
    affected_cluster_ids: [...affected],
  };
}

export async function batchCloseCases(
  runtime: CasesRuntime,
  tenantId: string,
  raw: unknown,
  actor: CasesActor,
): Promise<{
  batch_id: string;
  mode: "close" | "ignore";
  updated: number;
  skipped: number;
  case_ids: string[];
}> {
  if (!isRecord(raw)) {
    throw new CasesError(422, "invalid_params", "Request body must be an object");
  }
  const { projectId, rows } = await loadScopedCases(runtime, tenantId, raw);
  const mode = raw.mode === undefined ? "close" : raw.mode;
  if (mode !== "close" && mode !== "ignore") {
    throw new CasesError(422, "invalid_params", "mode must be close or ignore");
  }
  let reason: string | undefined;
  if (raw.reason !== undefined && raw.reason !== null) {
    if (typeof raw.reason !== "string") {
      throw new CasesError(422, "invalid_params", "reason must be a string");
    }
    reason = raw.reason.trim() || undefined;
    if (reason && reason.length > 500) {
      throw new CasesError(422, "invalid_params", "reason exceeds 500 characters");
    }
  }
  const now = runtimeNow(runtime);
  const batchId = randomId("bat");
  const { actorType, actorId } = actorFields(actor);
  const updates = rows.filter((row) => row.status !== "closed");
  const skipped = rows.length - updates.length;
  await runtime.db.transaction(async (tx) => {
    const txRuntime: CasesRuntime = { ...runtime, db: tx };
    for (const row of updates) {
      let metadataJson = row.metadata_json;
      if (mode === "ignore") {
        const existing = safeJson<Record<string, unknown> | null>(row.metadata_json, null);
        const metadata = isRecord(existing) ? { ...existing } : {};
        metadata.ignored = true;
        metadata.ignored_at = now;
        metadata.ignored_reason = reason ?? null;
        metadataJson = JSON.stringify(metadata);
      }
      await tx.run(
        "UPDATE case_items SET status = 'closed', metadata_json = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
        [metadataJson, now, row.id, tenantId],
      );
      await insertHistory(txRuntime, {
        tenantId,
        projectId,
        caseId: row.id,
        actorType,
        actorId,
        kind: "transition",
        fromStatus: row.status,
        toStatus: "closed",
        payload: {
          type: mode === "ignore" ? "batch_case_ignored" : "batch_case_closed",
          mode,
          reason: reason ?? null,
          batch_id: batchId,
        },
        createdAt: now,
      });
    }
  });
  return {
    batch_id: batchId,
    mode,
    updated: updates.length,
    skipped,
    case_ids: updates.map((row) => row.id),
  };
}

function mapSnapshotItems(row: CaseItemRow): BatchEvalQueryInput["items"] {
  const snapshot = safeJson<unknown[]>(row.snapshot_items_json, []);
  if (!Array.isArray(snapshot) || snapshot.length === 0) return undefined;
  const items: NonNullable<BatchEvalQueryInput["items"]> = [];
  snapshot.forEach((entry, index) => {
    if (!isRecord(entry)) return;
    const itemId =
      typeof entry.item_id === "string"
        ? entry.item_id
        : typeof entry.product_id === "string"
          ? entry.product_id
          : null;
    const title = typeof entry.title === "string" && entry.title.trim() ? entry.title.trim() : itemId;
    if (!itemId || !title) return;
    const rankRaw = entry.rank;
    const rank = typeof rankRaw === "number" && Number.isInteger(rankRaw) && rankRaw >= 1 ? rankRaw : index + 1;
    items.push({
      item_id: itemId,
      title,
      ...(typeof entry.category === "string" ? { category: entry.category } : {}),
      ...(typeof entry.price === "string" || typeof entry.price === "number"
        ? { price: entry.price }
        : {}),
      rank,
    });
  });
  return items.length > 0 ? items.slice(0, 20) : undefined;
}

export async function batchCreateEval(
  runtime: CasesRuntime,
  tenantId: string,
  raw: unknown,
  actor: CasesActor,
  evalCreator?: CaseEvalRoundCreator,
): Promise<{
  batch_id: string;
  round_id: string;
  query_count: number;
  updated: number;
  case_ids: string[];
}> {
  if (!isRecord(raw)) {
    throw new CasesError(422, "invalid_params", "Request body must be an object");
  }
  if (!evalCreator) {
    throw new CasesError(503, "eval_bridge_unavailable", "Eval round bridge is not configured");
  }
  let name: string | undefined;
  if (raw.name !== undefined && raw.name !== null) {
    if (typeof raw.name !== "string" || !raw.name.trim()) {
      throw new CasesError(422, "invalid_params", "name must be a non-empty string");
    }
    name = raw.name.trim();
    if (name.length > 200) {
      throw new CasesError(422, "invalid_params", "name exceeds 200 characters");
    }
  }
  const { projectId, rows } = await loadScopedCases(runtime, tenantId, raw);
  const seen = new Set<string>();
  const queries: BatchEvalQueryInput[] = [];
  for (const row of rows) {
    const hash = queryHash(row.query);
    if (seen.has(hash)) continue;
    seen.add(hash);
    const items = mapSnapshotItems(row);
    queries.push({
      query: row.query,
      category: null,
      ...(row.affected_pv > 0 ? { daily_pv: row.affected_pv } : {}),
      ...(items ? { items } : {}),
    });
  }
  if (queries.length === 0) {
    throw new CasesError(422, "invalid_params", "case_ids contain no queries");
  }
  const roundName = name ?? `Cases batch ${new Date().toISOString().slice(0, 10)}`;
  let created: { round_id: string; query_count: number };
  try {
    created = await evalCreator.createRound({
      tenantId,
      projectId,
      name: roundName,
      queries,
    });
  } catch (error) {
    if (error instanceof CasesError) throw error;
    if (
      error &&
      typeof error === "object" &&
      typeof (error as { status?: unknown }).status === "number" &&
      typeof (error as { code?: unknown }).code === "string"
    ) {
      const candidate = error as { status: number; code: string; message?: string; details?: unknown };
      throw new CasesError(candidate.status, candidate.code, candidate.message, candidate.details);
    }
    throw new CasesError(
      502,
      "eval_bridge_failed",
      error instanceof Error ? error.message : "Eval bridge failed",
    );
  }
  const now = runtimeNow(runtime);
  const batchId = randomId("bat");
  const { actorType, actorId } = actorFields(actor);
  await runtime.db.transaction(async (tx) => {
    const txRuntime: CasesRuntime = { ...runtime, db: tx };
    for (const row of rows) {
      await insertHistory(txRuntime, {
        tenantId,
        projectId,
        caseId: row.id,
        actorType,
        actorId,
        kind: "note",
        payload: {
          type: "batch_created_eval",
          round_id: created.round_id,
          batch_id: batchId,
        },
        createdAt: now,
      });
    }
  });
  return {
    batch_id: batchId,
    round_id: created.round_id,
    query_count: created.query_count,
    updated: rows.length,
    case_ids: rows.map((row) => row.id),
  };
}
