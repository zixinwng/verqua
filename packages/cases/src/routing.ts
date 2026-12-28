import { createSampledQuerySet, randomId } from "@verqua/platform";
import {
  CASES_ROUTING_TICKET_UPDATED_EVENT,
  computeUserItemCrossFeatures,
  type CasesRoutingTicketUpdatedEventPayload,
  type UserProfileV1,
} from "@verqua/shared";
import {
  buildSanitizedPersonalizationTrace,
  buildSanitizedUserSnapshot,
} from "./personalization-snapshot.js";
import type { ClusterRootCauseCategory } from "./db/schema.shared.js";
import { getClusterRow } from "./clustering.js";
import { CasesError } from "./errors.js";
import {
  insertHistory,
  isRecord,
  parseStringArray,
  resolveCasesProjectId,
  runtimeNow,
  safeJson,
  type CaseClusterRow,
  type CaseItemRow,
  type CasesActor,
  type CasesRuntime,
} from "./model.js";

export type DispositionTrack =
  | "rules"
  | "model"
  | "data_engineering"
  | "ai_answer_trigger"
  | "ai_answer_prompt"
  | "ai_answer_model"
  | "pending";
export type ActionTicketKind = "model_optimization" | "data_engineering";
export type ActionTicketStatus = "open" | "in_progress" | "resolved" | "closed";

export const ACTION_TICKET_KINDS: readonly ActionTicketKind[] = [
  "model_optimization",
  "data_engineering",
];
export const ACTION_TICKET_STATUSES: readonly ActionTicketStatus[] = [
  "open",
  "in_progress",
  "resolved",
  "closed",
];

export interface ActionTicketRow {
  id: string;
  tenant_id: string;
  project_id: string;
  cluster_id: string;
  kind: ActionTicketKind;
  title: string;
  status: ActionTicketStatus;
  assignee_id: string | null;
  external_ref: string | null;
  brief_json: string;
  query_set_id: string | null;
  outbound_event_id: string | null;
  webhook_scheduled: number;
  created_by: string | null;
  created_by_type: string | null;
  created_at: string;
  updated_at: string;
}

export interface ActionTicketDto {
  id: string;
  tenant_id: string;
  project_id: string;
  cluster_id: string;
  kind: ActionTicketKind;
  title: string;
  status: ActionTicketStatus;
  assignee_id: string | null;
  external_ref: string | null;
  brief: Record<string, unknown>;
  query_set_id: string | null;
  outbound_event_id: string | null;
  webhook_scheduled: number;
  created_by: string | null;
  created_by_type: string | null;
  created_at: string;
  updated_at: string;
}

export interface SampleItem {
  item_id: string;
  title: string;
  rank: number | null;
  score: number | null;
  category: string | null;
  price: string | number | null;
  grade: number | null;
}

export interface ModelSamplePair {
  case_id: string;
  query: string;
  query_hash: string;
  positive: SampleItem[];
  negative: SampleItem[];
  label_source: "grade" | "rank_score_heuristic";
}

export interface ModelBrief {
  track: "model";
  problem_pattern: string;
  root_cause_category: ClusterRootCauseCategory;
  root_cause_summary: string | null;
  recommendation: string | null;
  representative_queries: Array<{
    case_id: string;
    query: string;
    query_hash: string;
    affected_pv: number;
    symptom_tags: string[];
  }>;
  sample_pairs: ModelSamplePair[];
  feature_evidence: Array<{
    case_id: string;
    query: string;
    item_id: string;
    title: string;
    rank: number | null;
    score: number | null;
    category: string | null;
    price: string | number | null;
    sample_kind: "positive" | "negative" | "unlabeled";
  }>;
  expected_pv: number;
  sample_count: number;
  query_count: number;
}

export interface DataBrief {
  track: "data_engineering";
  problem_pattern: string;
  root_cause_category: ClusterRootCauseCategory;
  root_cause_summary: string | null;
  recommendation: string | null;
  abnormal_items: Array<{
    case_id: string;
    query: string;
    item_id: string;
    title: string;
    rank: number | null;
    score: number | null;
    category: string | null;
  }>;
  serp_snapshots: Array<{
    case_id: string;
    query: string;
    captured_at: string;
    snapshot_items: Array<Record<string, unknown>>;
  }>;
  repro_queries: Array<{
    case_id: string;
    query: string;
    query_hash: string;
    affected_pv: number;
    symptom_tags: string[];
  }>;
  expected_pv: number;
  query_count: number;
}

export interface AutopilotSyncedBrief {
  brief_id: string | null;
  run_id: string | null;
  track: string | null;
  title: string | null;
  summary: string | null;
  root_cause_category: string | null;
  affected_pv: number | null;
  problem_patterns: string[];
  recommended_actions: string[];
  source: string | null;
  created_at: string | null;
}

export interface ClusterRoutingResult {
  cluster_id: string;
  project_id: string;
  status: string;
  root_cause_category: ClusterRootCauseCategory | null;
  severity: string;
  severity_source: string;
  assignee_id: string | null;
  affected_pv: number;
  routing: { track: DispositionTrack; ready: boolean };
  rules: { handoff_available: boolean; sandbox_path: string; autopilot_path: string };
  model_brief: ModelBrief | null;
  data_brief: DataBrief | null;
  mitigation: {
    available: boolean;
    handoff_available: boolean;
    sandbox_path: string;
    autopilot_path: string;
  };
  ai_answer_brief?: AiAnswerRoutingBrief | null;
  autopilot_brief?: AutopilotSyncedBrief | null;
  tickets: ActionTicketDto[];
}

export interface AiAnswerRoutingBrief {
  track: DispositionTrack;
  root_cause_category: ClusterRootCauseCategory;
  evidence_queries: string[];
  suggested_action: string;
  prompt_revision_diff?: {
    before: string;
    after: string;
  } | null;
  sandbox_path: string;
}

export function buildAiAnswerRoutingBrief(
  clusterId: string,
  category: ClusterRootCauseCategory | string | null | undefined,
  queries: string[],
): AiAnswerRoutingBrief | null {
  switch (category) {
    case "retrieval_context_missing":
      return {
        track: "data_engineering",
        root_cause_category: category,
        evidence_queries: queries.slice(0, 8),
        suggested_action:
          "补充外部知识库 / FAQ 文档或优化底层 SERP 召回，避免因多源证据缺失导致 AI 回答拒答或幻觉。",
        sandbox_path: `/rules/ai-answers?tab=sources&cluster_id=${encodeURIComponent(clusterId)}`,
      };
    case "trigger_mismatch":
      return {
        track: "ai_answer_trigger",
        root_cause_category: category,
        evidence_queries: queries.slice(0, 8),
        suggested_action:
          "调整触发策略（屏蔽词/放行词/意图门控或最小证据阈值），降低误触发与漏触发。",
        sandbox_path: `/rules/ai-answers?tab=overview&cluster_id=${encodeURIComponent(clusterId)}`,
      };
    case "prompt_defect":
      return {
        track: "ai_answer_prompt",
        root_cause_category: category,
        evidence_queries: queries.slice(0, 8),
        suggested_action:
          "在 System Prompt 中强化逐句引文约束与拒答指令，随后带入沙箱做 A/B Diff 验证。",
        prompt_revision_diff: {
          before: "请基于提供的证据简洁回答用户问题。",
          after:
            "请严格逐句基于提供的多源证据回答，每条关键事实必须标注对应编号引文 [n]；任何未出现在证据中的参数/承诺一律省略，证据不足时返回 [ABSTAIN]。",
        },
        sandbox_path: `/rules/ai-answers?tab=sandbox&cluster_id=${encodeURIComponent(clusterId)}`,
      };
    case "model_capability_gap":
      return {
        track: "ai_answer_model",
        root_cause_category: category,
        evidence_queries: queries.slice(0, 8),
        suggested_action:
          "当前模型在多对象对比/复杂推理场景下表现受限，建议在沙箱中对比更高阶模型或外部专有 RAG 服务。",
        sandbox_path: `/rules/ai-answers?tab=sandbox&cluster_id=${encodeURIComponent(clusterId)}`,
      };
    default:
      return null;
  }
}

export function trackForRootCause(
  category: ClusterRootCauseCategory | string | null | undefined,
): DispositionTrack {
  switch (category) {
    case "synonym":
    case "tokenization":
    case "personalization_overfit":
      return "rules";
    case "cold_start_degradation":
      return "model";
    case "ranking":
    case "recall":
      return "model";
    case "trigger_mismatch":
      return "ai_answer_trigger";
    case "prompt_defect":
      return "ai_answer_prompt";
    case "model_capability_gap":
      return "ai_answer_model";
    case "data":
    case "retrieval_context_missing":
    case "frontend":
    case "other":
      return "data_engineering";
    default:
      return "pending";
  }
}

function serializeTicket(row: ActionTicketRow): ActionTicketDto {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    cluster_id: row.cluster_id,
    kind: row.kind,
    title: row.title,
    status: row.status,
    assignee_id: row.assignee_id,
    external_ref: row.external_ref,
    brief: safeJson<Record<string, unknown>>(row.brief_json, {}),
    query_set_id: row.query_set_id,
    outbound_event_id: row.outbound_event_id,
    webhook_scheduled: Number(row.webhook_scheduled ?? 0),
    created_by: row.created_by,
    created_by_type: row.created_by_type,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function loadMembers(
  runtime: CasesRuntime,
  tenantId: string,
  clusterId: string,
): Promise<CaseItemRow[]> {
  return runtime.db.all<CaseItemRow>(
    `SELECT * FROM case_items
     WHERE tenant_id = ? AND cluster_id = ?
     ORDER BY affected_pv DESC, id ASC LIMIT 50`,
    [tenantId, clusterId],
  );
}

function normalizeSnapshotItem(entry: unknown, index: number): SampleItem | null {
  if (!isRecord(entry)) return null;
  const itemId =
    typeof entry.item_id === "string"
      ? entry.item_id
      : typeof entry.product_id === "string"
        ? entry.product_id
        : null;
  if (!itemId) return null;
  const title =
    typeof entry.title === "string" && entry.title.trim() ? entry.title.trim() : itemId;
  const rank =
    typeof entry.rank === "number" && Number.isFinite(entry.rank)
      ? entry.rank
      : typeof entry.rank === "string" && Number.isFinite(Number(entry.rank))
        ? Number(entry.rank)
        : index + 1;
  const score =
    typeof entry.score === "number" && Number.isFinite(entry.score) ? entry.score : null;
  const category = typeof entry.category === "string" ? entry.category : null;
  const price =
    typeof entry.price === "string" || typeof entry.price === "number" ? entry.price : null;
  const grade =
    typeof entry.grade === "number" && Number.isFinite(entry.grade) ? entry.grade : null;
  return { item_id: itemId, title, rank, score, category, price, grade };
}

function snapshotsFor(row: CaseItemRow): SampleItem[] {
  const raw = safeJson<unknown[]>(row.snapshot_items_json, []);
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry, index) => normalizeSnapshotItem(entry, index))
    .filter((item): item is SampleItem => Boolean(item))
    .slice(0, 20);
}

function representativeQueries(members: CaseItemRow[]): ModelBrief["representative_queries"] {
  return members.slice(0, 10).map((row) => ({
    case_id: row.id,
    query: row.query,
    query_hash: row.query_hash,
    affected_pv: Number(row.affected_pv ?? 0),
    symptom_tags: parseStringArray(row.symptom_tags_json),
  }));
}

function buildProblemPattern(cluster: CaseClusterRow, members: CaseItemRow[]): string {
  const top = members[0]?.query ?? cluster.title;
  return `${cluster.title}（${cluster.root_cause_category ?? "unattributed"}）：${top}`;
}

export function buildModelBrief(
  cluster: CaseClusterRow,
  members: CaseItemRow[],
): ModelBrief {
  const samplePairs: ModelSamplePair[] = [];
  const featureEvidence: ModelBrief["feature_evidence"] = [];
  for (const row of members.slice(0, 20)) {
    const items = snapshotsFor(row);
    if (items.length === 0) continue;
    const graded = items.some((item) => item.grade !== null);
    let positive: SampleItem[];
    let negative: SampleItem[];
    if (graded) {
      positive = items.filter((item) => (item.grade ?? 0) >= 2);
      negative = items.filter((item) => (item.grade ?? 0) <= 1 && item.grade !== null);
    } else {
      const ordered = [...items].sort((left, right) => {
        const leftRank = left.rank ?? 9999;
        const rightRank = right.rank ?? 9999;
        if (leftRank !== rightRank) return leftRank - rightRank;
        return (right.score ?? 0) - (left.score ?? 0);
      });
      const cut = Math.max(1, Math.ceil(ordered.length / 3));
      positive = ordered.slice(0, cut);
      negative = ordered.length > 1 ? ordered.slice(ordered.length - cut) : [];
      const overlap = new Set(positive.map((item) => item.item_id));
      negative = negative.filter((item) => !overlap.has(item.item_id) || ordered.length === 1);
    }
    samplePairs.push({
      case_id: row.id,
      query: row.query,
      query_hash: row.query_hash,
      positive,
      negative,
      label_source: graded ? "grade" : "rank_score_heuristic",
    });
    const positiveIds = new Set(positive.map((item) => item.item_id));
    const negativeIds = new Set(negative.map((item) => item.item_id));
    for (const item of items) {
      featureEvidence.push({
        case_id: row.id,
        query: row.query,
        item_id: item.item_id,
        title: item.title,
        rank: item.rank,
        score: item.score,
        category: item.category,
        price: item.price,
        sample_kind: positiveIds.has(item.item_id)
          ? "positive"
          : negativeIds.has(item.item_id)
            ? "negative"
            : "unlabeled",
      });
    }
  }
  return {
    track: "model",
    problem_pattern: buildProblemPattern(cluster, members),
    root_cause_category: cluster.root_cause_category as ClusterRootCauseCategory,
    root_cause_summary: cluster.root_cause_summary,
    recommendation: cluster.recommendation,
    representative_queries: representativeQueries(members),
    sample_pairs: samplePairs,
    feature_evidence: featureEvidence.slice(0, 100),
    expected_pv: Number(cluster.affected_pv ?? 0),
    sample_count: samplePairs.reduce(
      (sum, pair) => sum + pair.positive.length + pair.negative.length,
      0,
    ),
    query_count: members.length,
  };
}

export function buildDataBrief(cluster: CaseClusterRow, members: CaseItemRow[]): DataBrief {
  const abnormalItems: DataBrief["abnormal_items"] = [];
  const serpSnapshots: DataBrief["serp_snapshots"] = [];
  for (const row of members.slice(0, 50)) {
    const items = snapshotsFor(row);
    if (items.length > 0) {
      serpSnapshots.push({
        case_id: row.id,
        query: row.query,
        captured_at: row.updated_at,
        snapshot_items: items.slice(0, 20).map((item) => ({ ...item })),
      });
      for (const item of items) {
        abnormalItems.push({
          case_id: row.id,
          query: row.query,
          item_id: item.item_id,
          title: item.title,
          rank: item.rank,
          score: item.score,
          category: item.category,
        });
      }
    }
  }
  return {
    track: "data_engineering",
    problem_pattern: buildProblemPattern(cluster, members),
    root_cause_category: cluster.root_cause_category as ClusterRootCauseCategory,
    root_cause_summary: cluster.root_cause_summary,
    recommendation: cluster.recommendation,
    abnormal_items: abnormalItems.slice(0, 100),
    serp_snapshots: serpSnapshots.slice(0, 50),
    repro_queries: representativeQueries(members),
    expected_pv: Number(cluster.affected_pv ?? 0),
    query_count: members.length,
  };
}

async function loadTickets(
  runtime: CasesRuntime,
  tenantId: string,
  clusterId: string,
): Promise<ActionTicketDto[]> {
  const rows = await runtime.db.all<ActionTicketRow>(
    `SELECT * FROM case_action_tickets
     WHERE tenant_id = ? AND cluster_id = ?
     ORDER BY created_at DESC, id DESC`,
    [tenantId, clusterId],
  );
  return rows.map(serializeTicket);
}

function toStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    : [];
}

async function loadLatestAutopilotBrief(
  runtime: CasesRuntime,
  tenantId: string,
  clusterId: string,
): Promise<AutopilotSyncedBrief | null> {
  const row = await runtime.db.get<{ payload_json: string | null; created_at: string }>(
    `SELECT payload_json, created_at FROM case_history_events
     WHERE tenant_id = ? AND cluster_id = ? AND kind = 'brief'
     ORDER BY created_at DESC, id DESC LIMIT 1`,
    [tenantId, clusterId],
  );
  if (!row?.payload_json) return null;
  const payload = safeJson<Record<string, unknown> | null>(row.payload_json, null);
  if (!isRecord(payload)) return null;
  const detail = isRecord(payload.detail) ? payload.detail : {};
  return {
    brief_id: typeof payload.brief_id === "string" ? payload.brief_id : typeof detail.brief_id === "string" ? detail.brief_id : null,
    run_id: typeof payload.run_id === "string" ? payload.run_id : typeof detail.run_id === "string" ? detail.run_id : null,
    track: typeof payload.track === "string" ? payload.track : typeof detail.track === "string" ? detail.track : null,
    title: typeof payload.title === "string" ? payload.title : typeof detail.title === "string" ? detail.title : null,
    summary: typeof payload.summary === "string" ? payload.summary : typeof detail.summary === "string" ? detail.summary : null,
    root_cause_category: typeof payload.root_cause_category === "string" ? payload.root_cause_category : typeof detail.root_cause_category === "string" ? detail.root_cause_category : null,
    affected_pv: typeof payload.affected_pv === "number" ? payload.affected_pv : typeof detail.affected_pv === "number" ? detail.affected_pv : null,
    problem_patterns: toStringArray(
      Array.isArray(payload.problem_patterns)
        ? payload.problem_patterns
        : detail.problem_patterns,
    ),
    recommended_actions: toStringArray(
      Array.isArray(payload.recommended_actions)
        ? payload.recommended_actions
        : detail.recommended_actions,
    ),
    source: typeof payload.source === "string" ? payload.source : typeof detail.source === "string" ? detail.source : null,
    created_at: row.created_at,
  };
}

async function buildRoutingForCluster(
  runtime: CasesRuntime,
  tenantId: string,
  cluster: CaseClusterRow,
): Promise<ClusterRoutingResult> {
  const members = await loadMembers(runtime, tenantId, cluster.id);
  const track = trackForRootCause(cluster.root_cause_category);
  const sandboxPath = `/rules/sandbox?cluster_id=${encodeURIComponent(cluster.id)}`;
  const autopilotPath = `/overview/autopilot?cluster_id=${encodeURIComponent(cluster.id)}`;
  const tickets = await loadTickets(runtime, tenantId, cluster.id);
  const modelBrief = track === "model" ? buildModelBrief(cluster, members) : null;
  const dataBrief = track === "data_engineering" ? buildDataBrief(cluster, members) : null;
  const aiAnswerBrief = buildAiAnswerRoutingBrief(
    cluster.id,
    cluster.root_cause_category,
    members.map((m) => m.query),
  );
  const autopilotBrief = await loadLatestAutopilotBrief(runtime, tenantId, cluster.id);
  return {
    cluster_id: cluster.id,
    project_id: cluster.project_id,
    status: cluster.status,
    root_cause_category: cluster.root_cause_category,
    severity: cluster.severity,
    severity_source: cluster.severity_source ?? "derived",
    assignee_id: cluster.assignee_id,
    affected_pv: Number(cluster.affected_pv ?? 0),
    routing: { track, ready: track !== "pending" },
    rules: { handoff_available: true, sandbox_path: sandboxPath, autopilot_path: autopilotPath },
    model_brief: modelBrief,
    data_brief: dataBrief,
    ...(aiAnswerBrief ? { ai_answer_brief: aiAnswerBrief } : {}),
    ...(autopilotBrief ? { autopilot_brief: autopilotBrief } : {}),
    mitigation: {
      available: true,
      handoff_available: true,
      sandbox_path: sandboxPath,
      autopilot_path: autopilotPath,
    },
    tickets,
  };
}

export async function getClusterRouting(
  runtime: CasesRuntime,
  tenantId: string,
  clusterId: string,
): Promise<ClusterRoutingResult> {
  const cluster = await getClusterRow(runtime, tenantId, clusterId);
  return buildRoutingForCluster(runtime, tenantId, cluster);
}

function optionalProjectCheck(
  cluster: CaseClusterRow,
  raw: Record<string, unknown>,
): void {
  if (raw.project_id === undefined || raw.project_id === null) return;
  if (typeof raw.project_id !== "string" || !raw.project_id.trim()) {
    throw new CasesError(422, "invalid_params", "project_id must be a non-empty string");
  }
}

async function assertBodyProject(
  runtime: CasesRuntime,
  tenantId: string,
  cluster: CaseClusterRow,
  raw: Record<string, unknown>,
): Promise<void> {
  optionalProjectCheck(cluster, raw);
  if (typeof raw.project_id === "string" && raw.project_id.trim()) {
    const resolved = await resolveCasesProjectId(runtime.db, tenantId, raw.project_id.trim());
    if (resolved !== cluster.project_id) {
      throw new CasesError(
        400,
        "cross_project_operation_forbidden",
        "Cluster belongs to a different project",
      );
    }
  }
}

function parseOptionalString(
  value: unknown,
  field: string,
  maxLength: number,
  allowNull = false,
): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) {
    if (allowNull) return null;
    throw new CasesError(422, "invalid_params", `${field} must be a string`);
  }
  if (typeof value !== "string") {
    throw new CasesError(422, "invalid_params", `${field} must be a string`);
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw new CasesError(422, "invalid_params", `${field} exceeds ${maxLength} characters`);
  }
  return trimmed || (allowNull ? null : undefined);
}

function actorFields(actor?: CasesActor): { actorType: string; actorId: string | null } {
  return {
    actorType: actor?.type ?? "system",
    actorId: actor ? (actor.userId ?? actor.id ?? null) : null,
  };
}

async function persistQuerySetForCluster(
  runtime: CasesRuntime,
  tenantId: string,
  cluster: CaseClusterRow,
  members: CaseItemRow[],
  options: { name?: string; actorId?: string | null; now: string },
): Promise<{ query_set_id: string; name: string; item_count: number }> {
  const name = (options.name?.trim() || `${cluster.title} samples`).slice(0, 120);
  const seen = new Set<string>();
  const items: Array<{ query: string; daily_pv?: number | null; tags?: string[] }> = [];
  for (const member of members) {
    if (seen.has(member.query_hash)) continue;
    seen.add(member.query_hash);
    items.push({
      query: member.query,
      daily_pv: Number(member.affected_pv ?? 0),
      tags: [cluster.id, `root_cause:${cluster.root_cause_category ?? "unknown"}`],
    });
  }
  const created = await createSampledQuerySet(runtime.db, {
    tenantId,
    projectId: cluster.project_id,
    name,
    kind: "custom",
    method: "cases_cluster",
    spec: {
      source: "cases_cluster",
      cluster_id: cluster.id,
      root_cause_category: cluster.root_cause_category,
      generated_at: options.now,
    },
    description: cluster.root_cause_summary,
    createdBy: options.actorId ?? null,
    items,
    now: new Date(options.now),
  });
  return {
    query_set_id: created.item.id,
    name: created.item.name,
    item_count: created.items.length,
  };
}

export async function createClusterQuerySet(
  runtime: CasesRuntime,
  tenantId: string,
  clusterId: string,
  raw: unknown,
  actor?: CasesActor,
): Promise<{ query_set_id: string; name: string; item_count: number }> {
  if (!isRecord(raw)) {
    throw new CasesError(422, "invalid_params", "Request body must be an object");
  }
  const cluster = await getClusterRow(runtime, tenantId, clusterId);
  await assertBodyProject(runtime, tenantId, cluster, raw);
  let name: string | undefined;
  if (raw.name !== undefined && raw.name !== null) {
    if (typeof raw.name !== "string") {
      throw new CasesError(422, "invalid_params", "name must be a string");
    }
    name = raw.name.trim();
    if (name.length > 120) {
      throw new CasesError(422, "invalid_params", "name exceeds 120 characters");
    }
  }
  const members = await loadMembers(runtime, tenantId, clusterId);
  const now = runtimeNow(runtime);
  const { actorType, actorId } = actorFields(actor);
  const created = await persistQuerySetForCluster(runtime, tenantId, cluster, members, {
    ...(name ? { name } : {}),
    actorId,
    now,
  });
  await insertHistory(runtime, {
    tenantId,
    projectId: cluster.project_id,
    clusterId,
    actorType,
    actorId,
    kind: "note",
    payload: {
      type: "cluster_query_set_saved",
      query_set_id: created.query_set_id,
      name: created.name,
      item_count: created.item_count,
    },
    createdAt: now,
  });
  return created;
}

export async function createActionTicket(
  runtime: CasesRuntime,
  tenantId: string,
  clusterId: string,
  raw: unknown,
  actor?: CasesActor,
): Promise<{
  ticket: ActionTicketDto;
  routing: ClusterRoutingResult;
  query_set?: { query_set_id: string; name: string; item_count: number };
  webhook: { event_id?: string; scheduled: number };
}> {
  if (!isRecord(raw)) {
    throw new CasesError(422, "invalid_params", "Request body must be an object");
  }
  const cluster = await getClusterRow(runtime, tenantId, clusterId);
  await assertBodyProject(runtime, tenantId, cluster, raw);
  const track = trackForRootCause(cluster.root_cause_category);
  if (track === "pending") {
    throw new CasesError(
      422,
      "invalid_params",
      "Attribution must be confirmed before creating a task ticket",
    );
  }
  if (track === "rules") {
    throw new CasesError(
      422,
      "invalid_params",
      "Rules track uses handoff and rule suggestions rather than model/data tickets",
    );
  }
  const expectedKind: ActionTicketKind =
    track === "model" ? "model_optimization" : "data_engineering";
  let kind = expectedKind;
  if (raw.kind !== undefined && raw.kind !== null) {
    if (typeof raw.kind !== "string" || !ACTION_TICKET_KINDS.includes(raw.kind as ActionTicketKind)) {
      throw new CasesError(422, "invalid_params", "kind is invalid");
    }
    if (raw.kind !== expectedKind) {
      throw new CasesError(422, "invalid_params", `kind must be ${expectedKind} for this root cause`);
    }
    kind = raw.kind as ActionTicketKind;
  }
  let title: string | undefined;
  if (raw.title !== undefined && raw.title !== null) {
    if (typeof raw.title !== "string" || !raw.title.trim()) {
      throw new CasesError(422, "invalid_params", "title must be a non-empty string");
    }
    title = raw.title.trim();
    if (title.length > 200) {
      throw new CasesError(422, "invalid_params", "title exceeds 200 characters");
    }
  }
  const assigneeId = parseOptionalString(raw.assignee_id, "assignee_id", 200, true);
  const note = parseOptionalString(raw.note, "note", 1000, false);
  let persistQuerySet = false;
  if (raw.persist_query_set !== undefined && raw.persist_query_set !== null) {
    if (typeof raw.persist_query_set !== "boolean") {
      throw new CasesError(422, "invalid_params", "persist_query_set must be a boolean");
    }
    persistQuerySet = raw.persist_query_set;
  }
  let querySetName: string | undefined;
  if (raw.query_set_name !== undefined && raw.query_set_name !== null) {
    if (typeof raw.query_set_name !== "string") {
      throw new CasesError(422, "invalid_params", "query_set_name must be a string");
    }
    querySetName = raw.query_set_name.trim() || undefined;
  }
  if (raw.external_ref !== undefined && raw.external_ref !== null) {
    const parsed = parseOptionalString(raw.external_ref, "external_ref", 200, true);
    if (parsed) {
      throw new CasesError(
        422,
        "invalid_params",
        "external_ref is assigned through ticket updates after creation",
      );
    }
  }
  const members = await loadMembers(runtime, tenantId, clusterId);
  const brief =
    track === "model" ? buildModelBrief(cluster, members) : buildDataBrief(cluster, members);
  const now = runtimeNow(runtime);
  const { actorType, actorId } = actorFields(actor);
  let querySet: { query_set_id: string; name: string; item_count: number } | undefined;
  if (persistQuerySet) {
    querySet = await persistQuerySetForCluster(runtime, tenantId, cluster, members, {
      ...(querySetName ? { name: querySetName } : {}),
      actorId,
      now,
    });
  }
  const ticketId = randomId("tkt");
  const finalTitle = title ?? `${cluster.title} (${kind})`.slice(0, 200);
  const briefJson = JSON.stringify(brief);
  await runtime.db.run(
    `INSERT INTO case_action_tickets (
       id, tenant_id, project_id, cluster_id, kind, title, status, assignee_id,
       external_ref, brief_json, query_set_id, outbound_event_id, webhook_scheduled,
       created_by, created_by_type, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, NULL, ?, ?, NULL, 0, ?, ?, ?, ?)`,
    [
      ticketId,
      tenantId,
      cluster.project_id,
      clusterId,
      kind,
      finalTitle,
      assigneeId ?? null,
      briefJson,
      querySet?.query_set_id ?? null,
      actorId,
      actorType,
      now,
      now,
    ],
  );
  let eventId: string | undefined;
  let webhookScheduled = 0;
  if (runtime.eventBus) {
    const reps =
      track === "model"
        ? (brief as ModelBrief).representative_queries
        : (brief as DataBrief).repro_queries;
    const payload = {
      ticket_id: ticketId,
      cluster_id: clusterId,
      project_id: cluster.project_id,
      kind,
      title: finalTitle,
      status: "open",
      assignee_id: assigneeId ?? null,
      external_ref: null,
      root_cause_category: cluster.root_cause_category,
      affected_pv: Number(cluster.affected_pv ?? 0),
      expected_pv: Number(cluster.affected_pv ?? 0),
      representative_queries: reps.slice(0, 5),
      query_set_id: querySet?.query_set_id ?? null,
      query_set_name: querySet?.name ?? null,
      sample_count:
        track === "model"
          ? (brief as ModelBrief).sample_count
          : (brief as DataBrief).abnormal_items.length,
      brief_summary: {
        problem_pattern: brief.problem_pattern,
        root_cause_summary: brief.root_cause_summary,
        recommendation: brief.recommendation,
        query_count: brief.query_count,
        ...(track === "model"
          ? {
              positive_count: (brief as ModelBrief).sample_pairs.reduce(
                (sum, pair) => sum + pair.positive.length,
                0,
              ),
              negative_count: (brief as ModelBrief).sample_pairs.reduce(
                (sum, pair) => sum + pair.negative.length,
                0,
              ),
            }
          : {
              abnormal_item_count: (brief as DataBrief).abnormal_items.length,
              snapshot_count: (brief as DataBrief).serp_snapshots.length,
            }),
      },
      ...(note ? { note } : {}),
      created_by: actorId,
      created_at: now,
    };
    const result = await runtime.eventBus.publish({
      type: "cases.routing.ticket_created",
      tenantId,
      projectId: cluster.project_id,
      source: "cases",
      payload,
    });
    eventId = result.event.id;
    webhookScheduled = result.webhookScheduled;
    await runtime.db.run(
      "UPDATE case_action_tickets SET outbound_event_id = ?, webhook_scheduled = ? WHERE id = ? AND tenant_id = ?",
      [eventId, webhookScheduled, ticketId, tenantId],
    );
  }
  await insertHistory(runtime, {
    tenantId,
    projectId: cluster.project_id,
    clusterId,
    actorType,
    actorId,
    kind: "note",
    payload: {
      type: "action_ticket_created",
      ticket_id: ticketId,
      kind,
      assignee_id: assigneeId ?? null,
      query_set_id: querySet?.query_set_id ?? null,
      event_id: eventId ?? null,
      webhook_scheduled: webhookScheduled,
      ...(note ? { note } : {}),
    },
    createdAt: now,
  });
  const row = await runtime.db.get<ActionTicketRow>(
    "SELECT * FROM case_action_tickets WHERE id = ? AND tenant_id = ?",
    [ticketId, tenantId],
  );
  const routing = await buildRoutingForCluster(runtime, tenantId, cluster);
  return {
    ticket: serializeTicket(row!),
    routing,
    ...(querySet ? { query_set: querySet } : {}),
    webhook: {
      ...(eventId ? { event_id: eventId } : {}),
      scheduled: webhookScheduled,
    },
  };
}

export async function listActionTickets(
  runtime: CasesRuntime,
  tenantId: string,
  clusterId: string,
): Promise<{ items: ActionTicketDto[] }> {
  await getClusterRow(runtime, tenantId, clusterId);
  return { items: await loadTickets(runtime, tenantId, clusterId) };
}

export async function updateActionTicket(
  runtime: CasesRuntime,
  tenantId: string,
  ticketId: string,
  raw: unknown,
  actor?: CasesActor,
): Promise<{ ticket: ActionTicketDto }> {
  if (!isRecord(raw)) {
    throw new CasesError(422, "invalid_params", "Request body must be an object");
  }
  const row = await runtime.db.get<ActionTicketRow>(
    "SELECT * FROM case_action_tickets WHERE id = ? AND tenant_id = ?",
    [ticketId, tenantId],
  );
  if (!row) throw new CasesError(404, "not_found", "Ticket not found");
  const sets: string[] = [];
  const params: unknown[] = [];
  const changed: string[] = [];
  if (raw.status !== undefined && raw.status !== null) {
    if (
      typeof raw.status !== "string" ||
      !ACTION_TICKET_STATUSES.includes(raw.status as ActionTicketStatus)
    ) {
      throw new CasesError(422, "invalid_params", "status is invalid");
    }
    if (raw.status !== row.status) {
      sets.push("status = ?");
      params.push(raw.status);
      changed.push("status");
    }
  }
  if (raw.assignee_id !== undefined) {
    const assignee = parseOptionalString(raw.assignee_id, "assignee_id", 200, true);
    const value = assignee ?? null;
    if (value !== row.assignee_id) {
      sets.push("assignee_id = ?");
      params.push(value);
      changed.push("assignee_id");
    }
  }
  if (raw.external_ref !== undefined) {
    const externalRef = parseOptionalString(raw.external_ref, "external_ref", 200, true);
    const value = externalRef ?? null;
    if (value !== row.external_ref) {
      sets.push("external_ref = ?");
      params.push(value);
      changed.push("external_ref");
    }
  }
  if (sets.length === 0) {
    throw new CasesError(422, "invalid_params", "No updatable fields supplied");
  }
  const now = runtimeNow(runtime);
  sets.push("updated_at = ?");
  params.push(now, ticketId, tenantId);
  await runtime.db.run(
    `UPDATE case_action_tickets SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`,
    params,
  );
  const { actorType, actorId } = actorFields(actor);
  await insertHistory(runtime, {
    tenantId,
    projectId: row.project_id,
    clusterId: row.cluster_id,
    actorType,
    actorId,
    kind: "note",
    payload: {
      type: "action_ticket_updated",
      ticket_id: ticketId,
      changed_fields: changed,
    },
    createdAt: now,
  });
  const updated = await runtime.db.get<ActionTicketRow>(
    "SELECT * FROM case_action_tickets WHERE id = ? AND tenant_id = ?",
    [ticketId, tenantId],
  );
  if (changed.includes("status") && runtime.eventBus && updated) {
    const payload: CasesRoutingTicketUpdatedEventPayload = {
      ticket_id: ticketId,
      cluster_id: row.cluster_id,
      project_id: row.project_id,
      kind: row.kind,
      status: updated.status,
      previous_status: row.status,
      external_ref: updated.external_ref,
      updated_by: actorId,
      updated_at: now,
    };
    await runtime.eventBus
      .publish({
        type: CASES_ROUTING_TICKET_UPDATED_EVENT,
        tenantId,
        projectId: row.project_id,
        source: "cases",
        payload,
      })
      .catch(() => undefined);
  }
  return { ticket: serializeTicket(updated!) };
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "string" ? value : typeof value === "object" ? JSON.stringify(value) : String(value);
  if (/[",\n\r]/u.test(text)) {
    return `"${text.replace(/"/gu, '""')}"`;
  }
  return text;
}

export async function exportClusterSamples(
  runtime: CasesRuntime,
  tenantId: string,
  clusterId: string,
  options: { format?: string; projectKey?: string; include_user_context?: boolean } = {},
): Promise<{ filename: string; format: "jsonl" | "csv"; content: string; row_count: number }> {
  const format = options.format ?? "jsonl";
  if (format !== "jsonl" && format !== "csv") {
    throw new CasesError(422, "invalid_params", "format must be jsonl or csv");
  }
  const cluster = await getClusterRow(runtime, tenantId, clusterId);
  if (options.projectKey) {
    const resolved = await resolveCasesProjectId(runtime.db, tenantId, options.projectKey);
    if (resolved !== cluster.project_id) {
      throw new CasesError(
        400,
        "cross_project_operation_forbidden",
        "Cluster belongs to a different project",
      );
    }
  }
  const track = trackForRootCause(cluster.root_cause_category);
  if (track === "pending") {
    throw new CasesError(422, "invalid_params", "Attribution must be confirmed before export");
  }
  const members = await loadMembers(runtime, tenantId, clusterId);
  const rows: Array<Record<string, unknown>> = [];
  if (track === "model") {
    const brief = buildModelBrief(cluster, members);
    for (const pair of brief.sample_pairs) {
      for (const item of pair.positive) {
        rows.push({
          cluster_id: cluster.id,
          root_cause_category: cluster.root_cause_category,
          case_id: pair.case_id,
          query: pair.query,
          query_hash: pair.query_hash,
          label: "positive",
          label_source: pair.label_source,
          item_id: item.item_id,
          title: item.title,
          rank: item.rank,
          score: item.score,
          category: item.category,
          price: item.price,
          grade: item.grade,
          affected_pv: Number(cluster.affected_pv ?? 0),
        });
      }
      for (const item of pair.negative) {
        rows.push({
          cluster_id: cluster.id,
          root_cause_category: cluster.root_cause_category,
          case_id: pair.case_id,
          query: pair.query,
          query_hash: pair.query_hash,
          label: "negative",
          label_source: pair.label_source,
          item_id: item.item_id,
          title: item.title,
          rank: item.rank,
          score: item.score,
          category: item.category,
          price: item.price,
          grade: item.grade,
          affected_pv: Number(cluster.affected_pv ?? 0),
        });
      }
    }
  } else if (track === "data_engineering") {
    const brief = buildDataBrief(cluster, members);
    for (const item of brief.abnormal_items) {
      rows.push({
        cluster_id: cluster.id,
        root_cause_category: cluster.root_cause_category,
        case_id: item.case_id,
        query: item.query,
        query_hash: null,
        label: "abnormal",
        label_source: "snapshot",
        item_id: item.item_id,
        title: item.title,
        rank: item.rank,
        score: item.score,
        category: item.category,
        price: null,
        grade: null,
        affected_pv: Number(cluster.affected_pv ?? 0),
      });
    }
  } else {
    for (const rep of representativeQueries(members)) {
      rows.push({
        cluster_id: cluster.id,
        root_cause_category: cluster.root_cause_category,
        case_id: rep.case_id,
        query: rep.query,
        query_hash: rep.query_hash,
        label: "query",
        label_source: "representative",
        item_id: null,
        title: null,
        rank: null,
        score: null,
        category: null,
        price: null,
        grade: null,
        affected_pv: rep.affected_pv,
      });
    }
  }
  const USER_CONTEXT_EXPORT_FIELDS = [
    "user_id_hash",
    "cohort",
    "user_profile_json",
    "recent_clicks_json",
    "base_score",
    "personalization_delta",
    "brand_match_score",
    "category_match_score",
    "price_zscore_to_user",
  ];
  if (options.include_user_context) {
    const caseMap = new Map<string, CaseItemRow>();
    for (const m of members) {
      if (m.id) caseMap.set(m.id, m);
    }
    for (const row of rows) {
      const member = caseMap.get(String(row.case_id));
      let snapshot: Record<string, unknown> | null = null;
      if (member?.user_context_snapshot_json) {
        try {
          snapshot = buildSanitizedUserSnapshot(JSON.parse(member.user_context_snapshot_json));
        } catch {
          snapshot = null;
        }
      }
      let traceList: Array<Record<string, unknown>> | null = null;
      if (member?.personalization_trace_json) {
        try {
          traceList = buildSanitizedPersonalizationTrace(JSON.parse(member.personalization_trace_json));
        } catch {
          traceList = null;
        }
      }
      const traceEntry = traceList?.find((t) => t.item_id === row.item_id) ?? traceList?.[0];
      const profile =
        snapshot && snapshot.profile && typeof snapshot.profile === "object"
          ? (snapshot.profile as UserProfileV1)
          : null;
      const cross = computeUserItemCrossFeatures(profile, {
        category: typeof row.category === "string" ? row.category : null,
        price: typeof row.price === "number" ? row.price : null,
      });
      const rtEvents = Array.isArray(snapshot?.realtime_events)
        ? (snapshot!.realtime_events as Array<Record<string, unknown>>)
        : [];
      const clicks = rtEvents.filter((e) => e.event === "click").slice(0, 5);
      row.user_id_hash = (snapshot?.user_id_hash as string | undefined) ?? null;
      row.cohort = (snapshot?.cohort as string | undefined) ?? profile?.cohort ?? null;
      row.user_profile_json = profile ? JSON.stringify(profile) : null;
      row.recent_clicks_json = clicks.length > 0 ? JSON.stringify(clicks) : null;
      row.base_score =
        typeof traceEntry?.base_score === "number"
          ? traceEntry.base_score
          : typeof row.score === "number"
            ? row.score
            : null;
      row.personalization_delta =
        typeof traceEntry?.personalization_delta === "number"
          ? traceEntry.personalization_delta
          : null;
      row.brand_match_score = cross.brand_match_score;
      row.category_match_score = cross.category_match_score;
      row.price_zscore_to_user = cross.price_zscore_to_user;
    }
  }
  if (format === "jsonl") {
    const content = rows.map((row) => JSON.stringify(row)).join("\n");
    return {
      filename: `cluster-${clusterId}-samples.jsonl`,
      format: "jsonl",
      content,
      row_count: rows.length,
    };
  }
  const headers = [
    "cluster_id",
    "root_cause_category",
    "case_id",
    "query",
    "query_hash",
    "label",
    "label_source",
    "item_id",
    "title",
    "rank",
    "score",
    "category",
    "price",
    "grade",
    "affected_pv",
    ...(options.include_user_context ? USER_CONTEXT_EXPORT_FIELDS : []),
  ];
  const lines = [headers.join(",")];
  for (const row of rows) {
    lines.push(headers.map((header) => csvCell(row[header])).join(","));
  }
  return {
    filename: `cluster-${clusterId}-samples.csv`,
    format: "csv",
    content: lines.join("\n"),
    row_count: rows.length,
  };
}

function renderBriefMarkdown(
  cluster: CaseClusterRow,
  track: DispositionTrack,
  brief: ModelBrief | DataBrief | Record<string, unknown>,
  ticket?: ActionTicketDto,
): string {
  const lines: string[] = [];
  const categories = cluster.root_cause_category ?? "unknown";
  lines.push(`# ${ticket?.title ?? cluster.title}`);
  lines.push("");
  lines.push(`- Cluster: ${cluster.title} (${cluster.id})`);
  lines.push(`- Root cause: ${categories}`);
  lines.push(`- Severity: ${cluster.severity}`);
  lines.push(`- Affected PV: ${cluster.affected_pv}`);
  lines.push(`- Track: ${track}`);
  if (cluster.assignee_id) lines.push(`- Assignee: ${cluster.assignee_id}`);
  if (cluster.root_cause_summary) {
    lines.push("");
    lines.push("## Diagnosis");
    lines.push("");
    lines.push(cluster.root_cause_summary);
  }
  if (cluster.recommendation) {
    lines.push("");
    lines.push("## Recommendation");
    lines.push("");
    lines.push(cluster.recommendation);
  }
  const asRecord = brief as Record<string, unknown>;
  const reps = Array.isArray(asRecord.representative_queries)
    ? (asRecord.representative_queries as Array<Record<string, unknown>>)
    : Array.isArray(asRecord.repro_queries)
      ? (asRecord.repro_queries as Array<Record<string, unknown>>)
      : [];
  if (reps.length > 0) {
    lines.push("");
    lines.push("## Representative Queries");
    lines.push("");
    for (const rep of reps.slice(0, 10)) {
      const query = typeof rep.query === "string" ? rep.query : "";
      const pv = typeof rep.affected_pv === "number" ? rep.affected_pv : 0;
      lines.push(`- ${query} (PV ${pv})`);
    }
  }
  if (track === "model" || brief.track === "model") {
    const model = brief as ModelBrief;
    lines.push("");
    lines.push("## Model Optimization Samples");
    lines.push("");
    lines.push(`- Expected PV: ${model.expected_pv}`);
    lines.push(`- Sample count: ${model.sample_count}`);
    for (const pair of (model.sample_pairs ?? []).slice(0, 10)) {
      lines.push("");
      lines.push(`### ${pair.query}`);
      lines.push(`- Label source: ${pair.label_source}`);
      for (const item of pair.positive) {
        lines.push(
          `- [positive] ${item.item_id} ${item.title} (rank ${item.rank ?? "-"}, score ${item.score ?? "-"}, grade ${item.grade ?? "-"})`,
        );
      }
      for (const item of pair.negative) {
        lines.push(
          `- [negative] ${item.item_id} ${item.title} (rank ${item.rank ?? "-"}, score ${item.score ?? "-"}, grade ${item.grade ?? "-"})`,
        );
      }
    }
    if ((model.feature_evidence ?? []).length > 0) {
      lines.push("");
      lines.push("## Feature and Score Evidence");
      lines.push("");
      for (const ev of model.feature_evidence.slice(0, 20)) {
        lines.push(
          `- ${ev.query}: ${ev.item_id} ${ev.title} [${ev.sample_kind}] rank=${ev.rank ?? "-"} score=${ev.score ?? "-"} category=${ev.category ?? "-"}`,
        );
      }
    }
  }
  if (track === "data_engineering" || brief.track === "data_engineering") {
    const data = brief as DataBrief;
    lines.push("");
    lines.push("## Data / Engineering Investigation");
    lines.push("");
    lines.push(`- Expected PV: ${data.expected_pv}`);
    lines.push(`- Abnormal items: ${data.abnormal_items?.length ?? 0}`);
    lines.push(`- SERP snapshots: ${data.serp_snapshots?.length ?? 0}`);
    for (const item of (data.abnormal_items ?? []).slice(0, 30)) {
      lines.push(
        `- ${item.item_id} ${item.title} (query: ${item.query}, rank ${item.rank ?? "-"}, score ${item.score ?? "-"}, category ${item.category ?? "-"})`,
      );
    }
  }
  if (ticket) {
    lines.push("");
    lines.push("## Ticket");
    lines.push("");
    lines.push(`- Ticket: ${ticket.id}`);
    lines.push(`- Kind: ${ticket.kind}`);
    lines.push(`- Status: ${ticket.status}`);
    lines.push(`- Assignee: ${ticket.assignee_id ?? "-"}`);
    lines.push(`- External ref: ${ticket.external_ref ?? "-"}`);
  }
  return `${lines.join("\n")}\n`;
}

export async function exportClusterBrief(
  runtime: CasesRuntime,
  tenantId: string,
  clusterId: string,
  options: { format?: string; ticketId?: string; projectKey?: string } = {},
): Promise<{ filename: string; format: "markdown" | "json"; content: string }> {
  const format = options.format ?? "markdown";
  if (format !== "markdown" && format !== "json") {
    throw new CasesError(422, "invalid_params", "format must be markdown or json");
  }
  const cluster = await getClusterRow(runtime, tenantId, clusterId);
  if (options.projectKey) {
    const resolved = await resolveCasesProjectId(runtime.db, tenantId, options.projectKey);
    if (resolved !== cluster.project_id) {
      throw new CasesError(
        400,
        "cross_project_operation_forbidden",
        "Cluster belongs to a different project",
      );
    }
  }
  const track = trackForRootCause(cluster.root_cause_category);
  let ticket: ActionTicketDto | undefined;
  if (options.ticketId) {
    const row = await runtime.db.get<ActionTicketRow>(
      "SELECT * FROM case_action_tickets WHERE id = ? AND tenant_id = ?",
      [options.ticketId, tenantId],
    );
    if (!row || row.cluster_id !== clusterId) {
      throw new CasesError(404, "not_found", "Ticket not found");
    }
    ticket = serializeTicket(row);
  }
  const members = await loadMembers(runtime, tenantId, clusterId);
  const brief =
    ticket?.brief ??
    (track === "model"
      ? buildModelBrief(cluster, members)
      : track === "data_engineering"
        ? buildDataBrief(cluster, members)
        : {
            problem_pattern: buildProblemPattern(cluster, members),
            root_cause_category: cluster.root_cause_category,
            root_cause_summary: cluster.root_cause_summary,
            recommendation: cluster.recommendation,
            representative_queries: representativeQueries(members),
            expected_pv: Number(cluster.affected_pv ?? 0),
            query_count: members.length,
          });
  if (format === "json") {
    return {
      filename: `cluster-${clusterId}-brief.json`,
      format: "json",
      content: JSON.stringify(
        {
          cluster_id: cluster.id,
          title: cluster.title,
          track,
          root_cause_category: cluster.root_cause_category,
          severity: cluster.severity,
          assignee_id: cluster.assignee_id,
          affected_pv: cluster.affected_pv,
          ...(ticket ? { ticket } : {}),
          brief,
        },
        null,
        2,
      ),
    };
  }
  return {
    filename: `cluster-${clusterId}-brief.md`,
    format: "markdown",
    content: renderBriefMarkdown(cluster, track, brief, ticket),
  };
}
