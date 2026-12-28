import {
  type DomainEventBus,
  type LlmClient,
  type LlmClientResolver,
  type PlatformDatabase,
  randomId,
  resolveTenantProject,
} from "@verqua/platform";
import { CasesError } from "./errors.js";
import {
  buildSanitizedPersonalizationTrace,
  buildSanitizedUserSnapshot,
} from "./personalization-snapshot.js";
import type {
  CaseSeverity,
  CaseSignalType,
  CaseSource,
  CaseStatus,
  ClusterRootCauseCategory,
  ClusterSignalBucket,
  ClusterStatus,
} from "./db/schema.shared.js";
import type { ClusterOnlineMetrics, MetricsWindow } from "./metrics.js";
import type {
  OccupyingItemDiagnostic,
  OccupyingItemThresholds,
} from "./item-diagnostics.js";
import type { CaseOfflineMetrics, ClusterOfflineAggregate } from "./offline-metrics.js";
import type {
  AttributionMeta,
  CaseProvenance,
  ClusterProvenance,
} from "./provenance.js";
import type { ClusterStageInfo } from "./stage.js";

export interface CasesRuntime {
  db: PlatformDatabase;
  eventBus?: DomainEventBus;
  llmClient?: LlmClient | null;
  llmClientResolver?: LlmClientResolver;
  now?: () => Date;
}

export interface CasesActor {
  type: "user" | "token" | "system";
  id?: string | null;
  userId?: string | null;
}

export interface CaseItemRow {
  id: string;
  tenant_id: string;
  project_id: string;
  query: string;
  query_hash: string;
  title: string | null;
  description: string | null;
  source: CaseSource;
  status: CaseStatus;
  severity: CaseSeverity;
  signal_type: CaseSignalType;
  affected_pv: number;
  occurrence_count: number;
  recurrence_count: number;
  symptom_tags_json: string | null;
  reasons_json: string | null;
  snapshot_items_json: string | null;
  user_context_snapshot_json?: string | null;
  personalization_trace_json?: string | null;
  metadata_json: string | null;
  batch_id: string | null;
  cluster_id: string | null;
  source_round_id: string | null;
  experiment_id: string | null;
  variant_key: string | null;
  linked_ruleset_version: string | null;
  linked_experiment_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface CaseClusterRow {
  id: string;
  tenant_id: string;
  project_id: string;
  cluster_key: string;
  title: string;
  status: ClusterStatus;
  signal_bucket: ClusterSignalBucket;
  root_cause_category: ClusterRootCauseCategory | null;
  root_cause_summary: string | null;
  confidence: number | null;
  recommendation: string | null;
  affected_pv: number;
  case_count: number;
  centroid_embedding_json: string | null;
  assignee_id: string | null;
  linked_ruleset_version: string | null;
  linked_experiment_id: string | null;
  severity: CaseSeverity;
  severity_source: string;
  created_at: string;
  updated_at: string;
}

export interface CaseAttributionRow {
  id: string;
  tenant_id: string;
  project_id: string;
  case_id: string | null;
  cluster_id: string | null;
  category: ClusterRootCauseCategory;
  hypothesis: string;
  confidence: number | null;
  evidence_json: string | null;
  status: string;
  proposed_by: string;
  created_at: string;
}

export interface CaseHistoryEventRow {
  id: string;
  tenant_id: string;
  project_id: string;
  case_id: string | null;
  cluster_id: string | null;
  actor_type: string;
  actor_id: string | null;
  kind: string;
  from_status: string | null;
  to_status: string | null;
  payload_json: string | null;
  created_at: string;
}

export interface IngestBatchResult {
  ingested: number;
  deduplicated: number;
  cluster_ids: string[];
  batch_id: string;
  reopened?: number;
  duplicate?: boolean;
}

export interface CaseDto {
  id: string;
  project_id: string;
  query: string;
  query_hash: string;
  title: string | null;
  description: string | null;
  source: CaseSource;
  status: CaseStatus;
  severity: CaseSeverity;
  signal_type: CaseSignalType;
  affected_pv: number;
  occurrence_count: number;
  recurrence_count: number;
  symptom_tags: string[];
  reasons: string[];
  snapshot_items: unknown[];
  user_context_snapshot?: Record<string, unknown> | null;
  personalization_trace?: Array<Record<string, unknown>> | null;
  metadata: Record<string, unknown> | null;
  batch_id: string | null;
  cluster_id: string | null;
  source_round_id: string | null;
  experiment_id: string | null;
  variant_key: string | null;
  linked_ruleset_version: string | null;
  linked_experiment_id: string | null;
  created_at: string;
  updated_at: string;
  stored_affected_pv?: number;
  pv?: number;
  pv_source?: "live" | "stored";
  metrics?: ClusterOnlineMetrics;
  metrics_window?: MetricsWindow;
  offline_metrics?: CaseOfflineMetrics;
  provenance?: CaseProvenance;
}

export interface ClusterRepresentativeQuery {
  case_id: string;
  query: string;
  query_hash: string;
  affected_pv: number;
  symptom_tags: string[];
}

export interface ClusterDto {
  cluster_id: string;
  project_id: string;
  title: string;
  status: ClusterStatus;
  signal_bucket: ClusterSignalBucket;
  root_cause_category: ClusterRootCauseCategory | null;
  root_cause_summary: string | null;
  confidence: number | null;
  recommendation: string | null;
  affected_pv: number;
  case_count: number;
  representative_queries: ClusterRepresentativeQuery[];
  linked_ruleset_version: string | null;
  linked_experiment_id: string | null;
  assignee_id: string | null;
  severity: CaseSeverity;
  severity_source: string;
  created_at: string;
  updated_at: string;
  stored_affected_pv?: number;
  pv?: number;
  pv_source?: "live" | "stored";
  metrics?: ClusterOnlineMetrics;
  offline_metrics?: ClusterOfflineAggregate;
  stage?: ClusterStageInfo;
  provenance?: ClusterProvenance;
  attribution_meta?: AttributionMeta;
  metrics_window?: MetricsWindow;
  /** High viewable-impression, low-click items occupying top ranks. */
  occupying_items?: OccupyingItemDiagnostic[];
  occupying_items_known?: boolean;
  occupying_item_thresholds?: OccupyingItemThresholds;
}

export interface AttributionDto {
  id: string;
  cluster_id: string | null;
  case_id: string | null;
  category: ClusterRootCauseCategory;
  hypothesis: string;
  confidence: number | null;
  evidence: unknown;
  status: string;
  proposed_by: string;
  created_at: string;
}

export function runtimeNow(runtime: CasesRuntime): string {
  return (runtime.now ? runtime.now() : new Date()).toISOString();
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function parseStringArray(raw: string | null | undefined): string[] {
  const parsed = safeJson<unknown>(raw, []);
  return Array.isArray(parsed)
    ? parsed.filter((value): value is string => typeof value === "string")
    : [];
}

export function inClause(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

export async function resolveCasesProjectId(
  db: PlatformDatabase,
  tenantId: string,
  projectIdOrSlug?: string | null,
): Promise<string> {
  const project = await resolveTenantProject(db, tenantId, projectIdOrSlug);
  if (!project) {
    throw new CasesError(404, "project_not_found", "Project not found");
  }
  return project.id;
}

export function serializeCase(row: CaseItemRow, extras: Partial<CaseDto> = {}): CaseDto {
  return {
    ...extras,
    id: row.id,
    project_id: row.project_id,
    query: row.query,
    query_hash: row.query_hash,
    title: row.title,
    description: row.description,
    source: row.source,
    status: row.status,
    severity: row.severity,
    signal_type: row.signal_type,
    affected_pv: Number(row.affected_pv ?? 0),
    occurrence_count: Number(row.occurrence_count ?? 1),
    recurrence_count: Number(row.recurrence_count ?? 0),
    symptom_tags: parseStringArray(row.symptom_tags_json),
    reasons: parseStringArray(row.reasons_json),
    snapshot_items: safeJson<unknown[]>(row.snapshot_items_json, []),
    user_context_snapshot: row.user_context_snapshot_json
      ? buildSanitizedUserSnapshot(safeJson<unknown>(row.user_context_snapshot_json, null))
      : null,
    personalization_trace: row.personalization_trace_json
      ? buildSanitizedPersonalizationTrace(safeJson<unknown>(row.personalization_trace_json, null))
      : null,
    metadata: row.metadata_json
      ? safeJson<Record<string, unknown> | null>(row.metadata_json, null)
      : null,
    batch_id: row.batch_id,
    cluster_id: row.cluster_id,
    source_round_id: row.source_round_id,
    experiment_id: row.experiment_id,
    variant_key: row.variant_key,
    linked_ruleset_version: row.linked_ruleset_version,
    linked_experiment_id: row.linked_experiment_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function serializeAttribution(row: CaseAttributionRow): AttributionDto {
  return {
    id: row.id,
    cluster_id: row.cluster_id,
    case_id: row.case_id,
    category: row.category,
    hypothesis: row.hypothesis,
    confidence: row.confidence,
    evidence: safeJson<unknown>(row.evidence_json, null),
    status: row.status,
    proposed_by: row.proposed_by,
    created_at: row.created_at,
  };
}

export function serializeCluster(
  row: CaseClusterRow,
  representatives: ClusterRepresentativeQuery[] = [],
  extras: Partial<ClusterDto> = {},
): ClusterDto {
  return {
    ...extras,
    cluster_id: row.id,
    project_id: row.project_id,
    title: row.title,
    status: row.status,
    signal_bucket: row.signal_bucket,
    root_cause_category: row.root_cause_category,
    root_cause_summary: row.root_cause_summary,
    confidence: row.confidence,
    recommendation: row.recommendation,
    affected_pv: Number(row.affected_pv ?? 0),
    case_count: Number(row.case_count ?? 0),
    representative_queries: representatives,
    linked_ruleset_version: row.linked_ruleset_version,
    linked_experiment_id: row.linked_experiment_id,
    assignee_id: row.assignee_id,
    severity: (row.severity ?? "medium") as CaseSeverity,
    severity_source: row.severity_source ?? "derived",
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function insertHistory(
  runtime: CasesRuntime,
  input: {
    tenantId: string;
    projectId: string;
    caseId?: string | null;
    clusterId?: string | null;
    actorType: string;
    actorId?: string | null;
    kind: string;
    fromStatus?: string | null;
    toStatus?: string | null;
    payload?: unknown;
    createdAt?: string;
  },
): Promise<void> {
  await runtime.db.run(
    `INSERT INTO case_history_events
      (id, tenant_id, project_id, case_id, cluster_id, actor_type, actor_id, kind, from_status, to_status, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      randomId("cev"),
      input.tenantId,
      input.projectId,
      input.caseId ?? null,
      input.clusterId ?? null,
      input.actorType,
      input.actorId ?? null,
      input.kind,
      input.fromStatus ?? null,
      input.toStatus ?? null,
      input.payload === undefined ? null : JSON.stringify(input.payload),
      input.createdAt ?? runtimeNow(runtime),
    ],
  );
}
