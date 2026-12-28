import {
  buildSanitizedPersonalizationTrace,
  buildSanitizedUserSnapshot,
} from "./personalization-snapshot.js";
import { randomId } from "@verqua/platform";
import { queryHash } from "@verqua/shared";
import type { CaseSeverity, CaseSignalType, CaseSource } from "./db/schema.shared.js";
import { CasesError } from "./errors.js";
import { assignCaseToCluster, recomputeCluster } from "./clustering.js";
import {
  insertHistory,
  parseStringArray,
  resolveCasesProjectId,
  runtimeNow,
  type CasesActor,
  type CasesRuntime,
  type CaseItemRow,
  type IngestBatchResult,
} from "./model.js";
import {
  IMPORT_LIMITS,
  parseImportContent,
  parseImportInput,
  validateIngestBatch,
  type ImportIssue,
  type IngestBatchInput,
  type IngestItemInput,
} from "./validation.js";

const SEVERITY_RANK: Record<CaseSeverity, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

function unionStrings(current: readonly string[], incoming?: readonly string[]): string[] {
  const out = [...current];
  for (const value of incoming ?? []) {
    if (!out.includes(value)) out.push(value);
  }
  return out.slice(0, 50);
}

function maxSeverity(current: CaseSeverity, incoming?: CaseSeverity): CaseSeverity {
  if (incoming === undefined) return current;
  return SEVERITY_RANK[incoming] > SEVERITY_RANK[current] ? incoming : current;
}

interface GroupedObservation {
  queryHash: string;
  query: string;
  source: CaseSource;
  signalType: CaseSignalType;
  severity: CaseSeverity;
  affectedPv: number;
  title?: string;
  description?: string;
  tags: string[];
  reasons: string[];
  experimentId?: string;
  variantKey?: string;
  rulesetVersion?: string;
  roundId?: string;
  snapshotItems?: Array<Record<string, unknown>>;
  userContextSnapshot?: Record<string, unknown>;
  personalizationTrace?: Array<Record<string, unknown>>;
  metadata?: Record<string, unknown>;
  traceId?: string;
}

function groupItems(
  input: IngestBatchInput,
  hashes: Map<IngestItemInput, string>,
): Map<string, GroupedObservation> {
  const groups = new Map<string, GroupedObservation>();
  for (const item of input.items) {
    const hash = hashes.get(item);
    if (!hash) continue;
    const tags = unionStrings([], item.symptom_tags);
    const reasons = unionStrings([], item.reasons);
    const metadata = item.metadata;
    const traceId =
      input.trace_id ??
      (metadata && typeof metadata.trace_id === "string" ? metadata.trace_id : undefined);
    const existing = groups.get(hash);
    if (!existing) {
      groups.set(hash, {
        queryHash: hash,
        query: item.query,
        source: item.source ?? input.source ?? "manual",
        signalType: item.signal_type ?? "low_relevance",
        severity: item.severity ?? "medium",
        affectedPv: item.affected_pv ?? 0,
        ...(item.title === undefined ? {} : { title: item.title }),
        ...(item.description === undefined ? {} : { description: item.description }),
        tags,
        reasons,
        ...(item.experiment_id === undefined ? {} : { experimentId: item.experiment_id }),
        ...(item.variant_key === undefined ? {} : { variantKey: item.variant_key }),
        ...(item.ruleset_version === undefined ? {} : { rulesetVersion: item.ruleset_version }),
        ...(item.round_id === undefined ? {} : { roundId: item.round_id }),
        ...(item.snapshot_items === undefined ? {} : { snapshotItems: item.snapshot_items }),
        ...(() => {
          const snap = buildSanitizedUserSnapshot(item.user_context_snapshot ?? item.user_context);
          return snap ? { userContextSnapshot: snap } : {};
        })(),
        ...(() => {
          const trace = buildSanitizedPersonalizationTrace(item.personalization_trace);
          return trace ? { personalizationTrace: trace } : {};
        })(),
        ...(metadata === undefined ? {} : { metadata }),
        ...(traceId === undefined ? {} : { traceId }),
      });
      continue;
    }
    existing.affectedPv = Math.max(existing.affectedPv, item.affected_pv ?? 0);
    existing.severity = maxSeverity(existing.severity, item.severity);
    existing.tags = unionStrings(existing.tags, item.symptom_tags);
    existing.reasons = unionStrings(existing.reasons, item.reasons);
    if (item.signal_type && item.signal_type !== existing.signalType) {
      existing.signalType = "other";
    }
    if (existing.title === undefined && item.title !== undefined) existing.title = item.title;
    if (existing.description === undefined && item.description !== undefined) {
      existing.description = item.description;
    }
    if (existing.experimentId === undefined && item.experiment_id !== undefined) {
      existing.experimentId = item.experiment_id;
    }
    if (existing.variantKey === undefined && item.variant_key !== undefined) {
      existing.variantKey = item.variant_key;
    }
    if (existing.roundId === undefined && item.round_id !== undefined) {
      existing.roundId = item.round_id;
    }
    if (existing.rulesetVersion === undefined && item.ruleset_version !== undefined) {
      existing.rulesetVersion = item.ruleset_version;
    }
    if (existing.snapshotItems === undefined && item.snapshot_items !== undefined) {
      existing.snapshotItems = item.snapshot_items;
    }
    if (existing.traceId === undefined && traceId !== undefined) existing.traceId = traceId;
    if (existing.userContextSnapshot === undefined) {
      const snap = buildSanitizedUserSnapshot(item.user_context_snapshot ?? item.user_context);
      if (snap) existing.userContextSnapshot = snap;
    }
    if (existing.personalizationTrace === undefined) {
      const trace = buildSanitizedPersonalizationTrace(item.personalization_trace);
      if (trace) existing.personalizationTrace = trace;
    }
  }
  return groups;
}

async function ingestValidated(
  runtime: CasesRuntime,
  tenantId: string,
  input: IngestBatchInput,
  actor: CasesActor,
): Promise<IngestBatchResult> {
  const projectId = await resolveCasesProjectId(runtime.db, tenantId, input.project_id);
  const batchId = input.batch_id ?? randomId("ing");
  const hashes = new Map<IngestItemInput, string>();
  for (const item of input.items) hashes.set(item, queryHash(item.query));
  const groups = groupItems(input, hashes);
  const actorType = actor.type;
  const actorId = actor.userId ?? actor.id ?? null;
  let ingested = 0;
  let deduplicated = 0;
  let reopened = 0;
  const clusterIds = new Set<string>();

  for (const group of groups.values()) {
    const now = runtimeNow(runtime);
    const tagsJson = group.tags.length === 0 ? null : JSON.stringify(group.tags);
    const reasonsJson = group.reasons.length === 0 ? null : JSON.stringify(group.reasons);
    const snapshotJson =
      group.snapshotItems === undefined ? null : JSON.stringify(group.snapshotItems);
    const metadataJson =
      group.metadata === undefined ? null : JSON.stringify(group.metadata);
    const userSnapshotJson = group.userContextSnapshot ? JSON.stringify(group.userContextSnapshot) : null;
    const persTraceJson = group.personalizationTrace ? JSON.stringify(group.personalizationTrace) : null;

    const existing = await runtime.db.get<CaseItemRow>(
      `SELECT * FROM case_items
       WHERE tenant_id = ? AND project_id = ? AND query_hash = ? AND status <> 'closed'
       ORDER BY updated_at DESC, id DESC LIMIT 1`,
      [tenantId, projectId, group.queryHash],
    );
    let resolvedCaseId: string;
    let targetSignalType: CaseSignalType = group.signalType;
    let mergeKind: "create" | "merge" | "reopen" = "create";

    if (existing) {
      mergeKind = "merge";
      resolvedCaseId = existing.id;
      deduplicated += 1;
      const mergedTags = unionStrings(parseStringArray(existing.symptom_tags_json), group.tags);
      const mergedReasons = unionStrings(parseStringArray(existing.reasons_json), group.reasons);
      const signalConflict =
        group.signalType !== existing.signal_type && existing.signal_type !== "other";
      targetSignalType = signalConflict ? "other" : existing.signal_type;
      const severity = maxSeverity(existing.severity, group.severity);
      await runtime.db.run(
        `UPDATE case_items SET
           affected_pv = affected_pv + ?, occurrence_count = occurrence_count + 1,
           severity = ?, signal_type = ?, symptom_tags_json = ?, reasons_json = ?,
           snapshot_items_json = COALESCE(snapshot_items_json, ?),
           metadata_json = COALESCE(metadata_json, ?),
           title = COALESCE(title, ?), description = COALESCE(description, ?),
           experiment_id = COALESCE(experiment_id, ?), variant_key = COALESCE(variant_key, ?),
           source_round_id = COALESCE(source_round_id, ?),
           linked_ruleset_version = COALESCE(linked_ruleset_version, ?),
           linked_experiment_id = COALESCE(linked_experiment_id, ?),
           batch_id = COALESCE(batch_id, ?),
           user_context_snapshot_json = COALESCE(user_context_snapshot_json, ?),
           personalization_trace_json = COALESCE(personalization_trace_json, ?),
           updated_at = ?
         WHERE id = ? AND tenant_id = ?`,
        [
          group.affectedPv,
          severity,
          targetSignalType,
          mergedTags.length === 0 ? null : JSON.stringify(mergedTags),
          mergedReasons.length === 0 ? null : JSON.stringify(mergedReasons),
          snapshotJson,
          metadataJson,
          group.title ?? null,
          group.description ?? null,
          group.experimentId ?? null,
          group.variantKey ?? null,
          group.roundId ?? null,
          group.rulesetVersion ?? null,
          group.experimentId ?? null,
          batchId,
          userSnapshotJson,
          persTraceJson,
          now,
          existing.id,
          tenantId,
        ],
      );
    } else {
      const closed = await runtime.db.get<CaseItemRow>(
        `SELECT * FROM case_items
         WHERE tenant_id = ? AND project_id = ? AND query_hash = ? AND status = 'closed'
         ORDER BY updated_at DESC, id DESC LIMIT 1`,
        [tenantId, projectId, group.queryHash],
      );
      if (closed) {
        mergeKind = "reopen";
        resolvedCaseId = closed.id;
        deduplicated += 1;
        reopened += 1;
        targetSignalType = closed.signal_type;
        const mergedTags = unionStrings(parseStringArray(closed.symptom_tags_json), group.tags);
        const mergedReasons = unionStrings(parseStringArray(closed.reasons_json), group.reasons);
        const severity = maxSeverity(closed.severity, group.severity);
        let nextClusterId = closed.cluster_id;
        if (nextClusterId) {
          const oldCluster = await runtime.db.get<{ status: string }>(
            "SELECT status FROM case_clusters WHERE id = ? AND tenant_id = ?",
            [nextClusterId, tenantId],
          );
          if (oldCluster?.status === "closed") nextClusterId = null;
        }
        await runtime.db.run(
          `UPDATE case_items SET
             status = 'reopened', recurrence_count = recurrence_count + 1,
             occurrence_count = occurrence_count + 1, affected_pv = affected_pv + ?,
             severity = ?, symptom_tags_json = ?, reasons_json = ?,
             title = COALESCE(title, ?), description = COALESCE(description, ?),
             experiment_id = COALESCE(experiment_id, ?), variant_key = COALESCE(variant_key, ?),
             source_round_id = COALESCE(source_round_id, ?),
             linked_ruleset_version = COALESCE(linked_ruleset_version, ?),
             linked_experiment_id = COALESCE(linked_experiment_id, ?),
             user_context_snapshot_json = COALESCE(user_context_snapshot_json, ?),
             personalization_trace_json = COALESCE(personalization_trace_json, ?),
             cluster_id = ?, updated_at = ?
           WHERE id = ? AND tenant_id = ?`,
          [
            group.affectedPv,
            severity,
            mergedTags.length === 0 ? null : JSON.stringify(mergedTags),
            mergedReasons.length === 0 ? null : JSON.stringify(mergedReasons),
            group.title ?? null,
            group.description ?? null,
            group.experimentId ?? null,
            group.variantKey ?? null,
            group.roundId ?? null,
            group.rulesetVersion ?? null,
            group.experimentId ?? null,
            userSnapshotJson,
            persTraceJson,
            nextClusterId,
            now,
            closed.id,
            tenantId,
          ],
        );
        await insertHistory(runtime, {
          tenantId,
          projectId,
          caseId: closed.id,
          actorType: "system",
          actorId: null,
          kind: "transition",
          fromStatus: "closed",
          toStatus: "reopened",
          payload: { reason: "recurrence", query_hash: group.queryHash },
          createdAt: now,
        });
      } else {
        resolvedCaseId = randomId("cas");
        ingested += 1;
        await runtime.db.run(
          `INSERT INTO case_items (
             id, tenant_id, project_id, query, query_hash, title, description, source, status,
             severity, signal_type, affected_pv, occurrence_count, recurrence_count,
             symptom_tags_json, reasons_json, snapshot_items_json, metadata_json,
             user_context_snapshot_json, personalization_trace_json, batch_id,
             cluster_id, source_round_id, experiment_id, variant_key,
             linked_ruleset_version, linked_experiment_id, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, 1, 0, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
          [
            resolvedCaseId,
            tenantId,
            projectId,
            group.query,
            group.queryHash,
            group.title ?? null,
            group.description ?? null,
            group.source,
            group.severity,
            group.signalType,
            group.affectedPv,
            tagsJson,
            reasonsJson,
            snapshotJson,
            metadataJson,
            userSnapshotJson,
            persTraceJson,
            batchId,
            group.roundId ?? null,
            group.experimentId ?? null,
            group.variantKey ?? null,
            group.rulesetVersion ?? null,
            group.experimentId ?? null,
            now,
            now,
          ],
        );
      }
    }

    await insertHistory(runtime, {
      tenantId,
      projectId,
      caseId: resolvedCaseId,
      actorType: mergeKind === "reopen" ? "system" : actorType,
      actorId: mergeKind === "reopen" ? null : actorId,
      kind: mergeKind === "create" ? "evidence" : "evidence",
      payload:
        mergeKind === "create"
          ? {
              type: "ingest_context",
              source: group.source,
              signal_type: group.signalType,
              batch_id: batchId,
              trace_id: group.traceId ?? null,
              round_id: group.roundId ?? null,
              ruleset_version: group.rulesetVersion ?? null,
              experiment_id: group.experimentId ?? null,
              metadata: group.metadata ?? null,
            }
          : {
              type: mergeKind === "reopen" ? "ingest_reopen" : "ingest_merge",
              source: group.source,
              affected_pv: group.affectedPv,
              batch_id: batchId,
              trace_id: group.traceId ?? null,
              round_id: group.roundId ?? null,
              ruleset_version: group.rulesetVersion ?? null,
              metadata: group.metadata ?? null,
            },
      createdAt: now,
    });

    const currentCase = await runtime.db.get<CaseItemRow>(
      "SELECT * FROM case_items WHERE id = ? AND tenant_id = ?",
      [resolvedCaseId, tenantId],
    );
    let clusterId = currentCase?.cluster_id ?? null;
    if (clusterId) {
      const clusterStatus = await runtime.db.get<{ status: string }>(
        "SELECT status FROM case_clusters WHERE id = ? AND tenant_id = ?",
        [clusterId, tenantId],
      );
      if (!clusterStatus || clusterStatus.status === "closed") clusterId = null;
    }
    if (!clusterId) {
      clusterId = await assignCaseToCluster(
        runtime,
        resolvedCaseId,
        tenantId,
        projectId,
        group.query,
        targetSignalType,
      );
    } else {
      await recomputeCluster(runtime, tenantId, clusterId);
    }
    clusterIds.add(clusterId);
  }

  const result: IngestBatchResult = {
    ingested,
    deduplicated,
    cluster_ids: [...clusterIds],
    batch_id: batchId,
  };
  if (reopened > 0) result.reopened = reopened;
  if (groups.size > 0 && ingested === 0) result.duplicate = true;
  return result;
}

export interface ImportResult {
  dry_run: boolean;
  total: number;
  valid: number;
  invalid: number;
  created: number;
  deduplicated: number;
  reopened?: number;
  issues: ImportIssue[];
  cluster_ids: string[];
  batch_id: string;
  preview?: Record<string, unknown>[];
  duplicate?: boolean;
}

export async function importCases(
  runtime: CasesRuntime,
  tenantId: string,
  rawInput: unknown,
  actor: CasesActor = { type: "system", id: "import" },
): Promise<ImportResult> {
  const input = parseImportInput(rawInput);
  if (input.content.length > IMPORT_LIMITS.maxBytes) {
    throw new CasesError(413, "batch_too_large");
  }
  const parsed = parseImportContent(input);
  const batchId = input.import_batch_id ?? randomId("imp");
  const dryRun = input.dry_run ?? false;
  const skipInvalid = input.skip_invalid ?? false;
  const previewItem = (item: IngestItemInput): Record<string, unknown> => ({
    query: item.query,
    ...(item.signal_type === undefined ? {} : { signal_type: item.signal_type }),
    ...(item.severity === undefined ? {} : { severity: item.severity }),
    ...(item.affected_pv === undefined ? {} : { affected_pv: item.affected_pv }),
    ...(item.symptom_tags === undefined ? {} : { symptom_tags: item.symptom_tags }),
    ...(item.reasons === undefined ? {} : { reasons: item.reasons }),
  });
  if (dryRun) {
    return {
      dry_run: true,
      total: parsed.total,
      valid: parsed.items.length,
      invalid: parsed.invalid,
      created: 0,
      deduplicated: 0,
      issues: parsed.issues,
      cluster_ids: [],
      batch_id: batchId,
      preview: parsed.items.slice(0, 5).map((item) => previewItem(item)),
    };
  }
  if (parsed.invalid > 0 && !skipInvalid) {
    throw new CasesError(422, "invalid_params", "Import contains invalid rows", parsed.issues);
  }
  if (parsed.items.length === 0) {
    throw new CasesError(422, "invalid_params", "Import contains no valid rows", parsed.issues);
  }

  const rawProjectId =
    rawInput && typeof rawInput === "object" && !Array.isArray(rawInput) && typeof (rawInput as Record<string, unknown>).project_id === "string"
      ? ((rawInput as Record<string, unknown>).project_id as string)
      : undefined;
  let ingested = 0;
  let deduplicated = 0;
  let reopened = 0;
  let anyNonDuplicate = false;
  const clusterIds = new Set<string>();
  for (let offset = 0; offset < parsed.items.length; offset += 200) {
    const chunk = parsed.items.slice(offset, offset + 200);
    const result = await ingestValidated(
      runtime,
      tenantId,
      {
        ...(rawProjectId ? { project_id: rawProjectId } : {}),
        source: "csv_import",
        batch_id: batchId,
        items: chunk.map((item) => ({ ...item, source: "csv_import" as const })),
      },
      actor,
    );
    ingested += result.ingested;
    deduplicated += result.deduplicated;
    reopened += result.reopened ?? 0;
    if (!result.duplicate) anyNonDuplicate = true;
    for (const id of result.cluster_ids) clusterIds.add(id);
  }
  const out: ImportResult = {
    dry_run: false,
    total: parsed.total,
    valid: parsed.items.length,
    invalid: parsed.invalid,
    created: ingested,
    deduplicated,
    issues: parsed.issues,
    cluster_ids: [...clusterIds],
    batch_id: batchId,
  };
  if (reopened > 0) out.reopened = reopened;
  if (!anyNonDuplicate && ingested === 0) out.duplicate = true;
  return out;
}

export async function ingestBadcases(
  runtime: CasesRuntime,
  tenantId: string,
  rawInput: unknown,
  actor: CasesActor = { type: "system", id: "ingest" },
): Promise<IngestBatchResult> {
  const input = validateIngestBatch(rawInput);
  return ingestValidated(runtime, tenantId, input, actor);
}
