import {
  DEFAULT_LLM_MAX_TOKENS,
  randomId,
  resolveRuntimeLlmClient,
  tryGenerateStructured,
  type LlmClient,
} from "@verqua/platform";
import {
  CASE_SEVERITIES,
  CLUSTER_ROOT_CAUSE_CATEGORIES,
  type CaseSeverity,
  type ClusterRootCauseCategory,
} from "./db/schema.shared.js";
import { ruleAttribution } from "./domain/attribution.js";
import { getCluster, getClusterRow } from "./clustering.js";
import { CasesError } from "./errors.js";
import {
  insertHistory,
  isRecord,
  parseStringArray,
  runtimeNow,
  serializeAttribution,
  type AttributionDto,
  type CasesActor,
  type CasesRuntime,
  type CaseAttributionRow,
  type CaseClusterRow,
  type CaseItemRow,
  type ClusterDto,
} from "./model.js";

const VALID_ROOT_CAUSES = new Set<string>(CLUSTER_ROOT_CAUSE_CATEGORIES);

const SYSTEM_PROMPT = [
  "你是电商搜索共性问题簇的根因归纳助手。给定同一问题簇内的代表性 Query、现象标签与理由，请归纳共性技术根因。",
  "搜索场景 root_cause_category 可选：tokenization、synonym、recall、ranking、data、frontend、other、personalization_overfit（过度个性化导致低相关商品被提权）、cold_start_degradation（新客冷启或画像缺失降级异常）。",
  '只输出 JSON：{"title":"簇标题","root_cause_category":"tokenization|synonym|recall|ranking|data|frontend|other","root_cause_summary":"共性根因摘要","confidence":0到100整数,"evidence_refs":["case:<id>"],"recommendation":"修复建议"}。',
].join("\n");

export interface ClusterAttributionResult extends ClusterDto {
  attribution: AttributionDto;
  fallback: boolean;
  llm_error?: string;
}

interface LlmAttribution {
  title: string;
  root_cause_category: ClusterRootCauseCategory;
  root_cause_summary: string;
  confidence: number;
  recommendation: string;
  evidence_refs: string[];
}

function parseLlmAttribution(raw: unknown): LlmAttribution {
  if (!isRecord(raw)) throw new Error("response must be an object");
  const category = raw.root_cause_category;
  if (typeof category !== "string" || !VALID_ROOT_CAUSES.has(category)) {
    throw new Error("invalid root_cause_category");
  }
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  const summary =
    typeof raw.root_cause_summary === "string" ? raw.root_cause_summary.trim() : "";
  const recommendation =
    typeof raw.recommendation === "string" ? raw.recommendation.trim() : "";
  const confidence = Number(raw.confidence);
  if (!title || !summary || !recommendation || !Number.isFinite(confidence)) {
    throw new Error("missing attribution fields");
  }
  const evidenceRefs = Array.isArray(raw.evidence_refs)
    ? raw.evidence_refs.filter((value): value is string => typeof value === "string")
    : [];
  return {
    title: title.slice(0, 200),
    root_cause_category: category as ClusterRootCauseCategory,
    root_cause_summary: summary.slice(0, 2000),
    confidence: Math.min(100, Math.max(0, Math.round(confidence))),
    recommendation: recommendation.slice(0, 2000),
    evidence_refs: evidenceRefs.slice(0, 50),
  };
}

async function proposeWithLlm(
  client: LlmClient | null,
  input: {
    cluster: ClusterDto;
    queries: string[];
    symptomTags: string[];
    reasons: string[];
    caseIds: string[];
  },
): Promise<{ result?: LlmAttribution; error?: string }> {
  if (!client) return { error: "llm_not_configured" };
  const attempt = await tryGenerateStructured<LlmAttribution>(client, {
    system: SYSTEM_PROMPT,
    user: JSON.stringify({
      cluster_id: input.cluster.cluster_id,
      title: input.cluster.title,
      signal_bucket: input.cluster.signal_bucket,
      case_count: input.cluster.case_count,
      affected_pv: input.cluster.affected_pv,
      representative_queries: input.queries.slice(0, 10),
      symptom_tags: input.symptomTags.slice(0, 20),
      reasons: input.reasons.slice(0, 20),
      case_ids: input.caseIds.slice(0, 20),
    }),
    temperature: 0.1,
    maxTokens: DEFAULT_LLM_MAX_TOKENS,
    parse: parseLlmAttribution,
  });
  if (attempt.ok) return { result: attempt.result.data };
  return { error: attempt.error.code };
}

export async function attributeCluster(
  runtime: CasesRuntime,
  tenantId: string,
  clusterId: string,
  options: { forceRule?: boolean } = {},
): Promise<ClusterAttributionResult> {
  const cluster = await getCluster(runtime, tenantId, clusterId);
  const members = await runtime.db.all<CaseItemRow>(
    `SELECT * FROM case_items
     WHERE tenant_id = ? AND cluster_id = ?
     ORDER BY affected_pv DESC, id ASC LIMIT 25`,
    [tenantId, clusterId],
  );
  const queries = members.map((member) => member.query);
  const symptomTags = members.flatMap((member) => parseStringArray(member.symptom_tags_json));
  const reasons = members.flatMap((member) => parseStringArray(member.reasons_json));
  const caseIds = members.map((member) => member.id);

  let result: LlmAttribution | undefined;
  let fallback = false;
  let llmError: string | undefined;
  const llmClient = options.forceRule
    ? null
    : await resolveRuntimeLlmClient(runtime, tenantId);

  if (!options.forceRule) {
    const proposed = await proposeWithLlm(llmClient, {
      cluster,
      queries,
      symptomTags,
      reasons,
      caseIds,
    });
    result = proposed.result;
    llmError = proposed.error;
  }
  if (!result) {
    fallback = true;
    const ruled = ruleAttribution({
      title: cluster.title,
      signalBucket: cluster.signal_bucket,
      queries,
      symptomTags,
      reasons,
    });
    result = {
      ...ruled,
      evidence_refs: caseIds.map((id) => `case:${id}`),
    };
  }

  const now = runtimeNow(runtime);
  const attributionId = randomId("att");
  const attributionModel = fallback
    ? "heuristic-rules"
    : llmClient?.model ?? null;
  const attributionProvider = fallback
    ? "heuristic"
    : llmClient?.provider ?? "llm";
  const evidence = {
    case_ids: caseIds,
    queries,
    fallback,
    attribution_model: attributionModel,
    attribution_provider: attributionProvider,
    ...(llmError ? { llm_error: llmError } : {}),
    ...(result.evidence_refs.length > 0 ? { evidence_refs: result.evidence_refs } : {}),
  };
  await runtime.db.run(
    `INSERT INTO case_attributions (
       id, tenant_id, project_id, case_id, cluster_id, category, hypothesis, confidence,
       evidence_json, status, proposed_by, created_at
     ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, 'proposed', ?, ?)`,
    [
      attributionId,
      tenantId,
      cluster.project_id,
      clusterId,
      result.root_cause_category,
      result.root_cause_summary,
      result.confidence,
      JSON.stringify(evidence),
      fallback ? "rule" : "agent",
      now,
    ],
  );
  const nextStatus = cluster.status === "open" ? "attributed" : cluster.status;
  await runtime.db.run(
    `UPDATE case_clusters SET
       title = ?, root_cause_category = ?, root_cause_summary = ?, confidence = ?,
       recommendation = ?, status = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ?`,
    [
      result.title || cluster.title,
      result.root_cause_category,
      result.root_cause_summary,
      result.confidence,
      result.recommendation,
      nextStatus,
      now,
      clusterId,
      tenantId,
    ],
  );
  await insertHistory(runtime, {
    tenantId,
    projectId: cluster.project_id,
    clusterId,
    actorType: "system",
    actorId: null,
    kind: "attribution",
    fromStatus: cluster.status,
    toStatus: nextStatus,
    payload: {
      attribution_id: attributionId,
      category: result.root_cause_category,
      confidence: result.confidence,
      fallback,
      attribution_model: attributionModel,
      attribution_provider: attributionProvider,
    },
    createdAt: now,
  });
  const row = await runtime.db.get<CaseAttributionRow>(
    "SELECT * FROM case_attributions WHERE id = ? AND tenant_id = ?",
    [attributionId, tenantId],
  );
  const updated = await getCluster(runtime, tenantId, clusterId);
  return {
    ...updated,
    attribution: serializeAttribution(row!),
    fallback,
    ...(llmError ? { llm_error: llmError } : {}),
  };
}

export interface ClusterHandoffPayload {
  event: "cluster.handoff";
  project_id: string;
  cluster_id: string;
  title: string;
  root_cause_category: ClusterRootCauseCategory | null;
  root_cause_summary: string | null;
  recommendation: string | null;
  affected_pv: number;
  case_count: number;
  representative_queries: ClusterDto["representative_queries"];
  triggered_by: string | null;
  triggered_at: string;
}

export async function handoffCluster(
  runtime: CasesRuntime,
  tenantId: string,
  clusterId: string,
  actor: CasesActor = { type: "system", id: "cases" },
): Promise<{
  cluster_id: string;
  payload: ClusterHandoffPayload;
  published: boolean;
  event_id?: string;
}> {
  const cluster = await getCluster(runtime, tenantId, clusterId);
  const now = runtimeNow(runtime);
  const payload: ClusterHandoffPayload = {
    event: "cluster.handoff",
    project_id: cluster.project_id,
    cluster_id: cluster.cluster_id,
    title: cluster.title,
    root_cause_category: cluster.root_cause_category,
    root_cause_summary: cluster.root_cause_summary,
    recommendation: cluster.recommendation,
    affected_pv: cluster.affected_pv,
    case_count: cluster.case_count,
    representative_queries: cluster.representative_queries,
    triggered_by: actor.userId ?? actor.id ?? null,
    triggered_at: now,
  };
  let published = false;
  let eventId: string | undefined;
  if (runtime.eventBus) {
    const result = await runtime.eventBus.publish({
      type: "cases.cluster.handoff",
      tenantId,
      projectId: cluster.project_id,
      source: "cases",
      payload,
    });
    published = !result.skipped && result.handlerErrors === 0;
    eventId = result.event.id;
  }
  await insertHistory(runtime, {
    tenantId,
    projectId: cluster.project_id,
    clusterId,
    actorType: actor.type,
    actorId: actor.id ?? null,
    kind: "note",
    payload: { type: "cluster.handoff", event: "cluster.handoff", published, event_id: eventId ?? null },
    createdAt: now,
  });
  return {
    cluster_id: clusterId,
    payload,
    published,
    ...(eventId ? { event_id: eventId } : {}),
  };
}


const VALID_SEVERITIES = new Set<string>(CASE_SEVERITIES);

export interface ConfirmAttributionInput {
  root_cause_category?: ClusterRootCauseCategory;
  severity?: CaseSeverity;
  root_cause_summary?: string;
  recommendation?: string | null;
  assignee_id?: string | null;
  note?: string;
}

export interface ConfirmAttributionResult extends ClusterDto {
  attribution: AttributionDto;
  changed_fields: string[];
  override: boolean;
}

function parseConfirmInput(raw: unknown): ConfirmAttributionInput {
  if (!isRecord(raw)) {
    throw new CasesError(422, "invalid_params", "Request body must be an object");
  }
  const out: ConfirmAttributionInput = {};
  if (raw.root_cause_category !== undefined && raw.root_cause_category !== null) {
    if (
      typeof raw.root_cause_category !== "string" ||
      !VALID_ROOT_CAUSES.has(raw.root_cause_category)
    ) {
      throw new CasesError(422, "invalid_params", "root_cause_category is invalid");
    }
    out.root_cause_category = raw.root_cause_category as ClusterRootCauseCategory;
  }
  if (raw.severity !== undefined && raw.severity !== null) {
    if (typeof raw.severity !== "string" || !VALID_SEVERITIES.has(raw.severity)) {
      throw new CasesError(422, "invalid_params", "severity is invalid");
    }
    out.severity = raw.severity as CaseSeverity;
  }
  if (raw.root_cause_summary !== undefined && raw.root_cause_summary !== null) {
    if (typeof raw.root_cause_summary !== "string") {
      throw new CasesError(422, "invalid_params", "root_cause_summary must be a string");
    }
    const trimmed = raw.root_cause_summary.trim();
    if (!trimmed) {
      throw new CasesError(422, "invalid_params", "root_cause_summary must not be empty");
    }
    if (trimmed.length > 2000) {
      throw new CasesError(422, "invalid_params", "root_cause_summary exceeds 2000 characters");
    }
    out.root_cause_summary = trimmed;
  }
  if (raw.recommendation !== undefined) {
    if (raw.recommendation === null) {
      out.recommendation = null;
    } else if (typeof raw.recommendation !== "string") {
      throw new CasesError(422, "invalid_params", "recommendation must be a string or null");
    } else {
      const trimmed = raw.recommendation.trim();
      if (trimmed.length > 2000) {
        throw new CasesError(422, "invalid_params", "recommendation exceeds 2000 characters");
      }
      out.recommendation = trimmed ? trimmed : null;
    }
  }
  if (raw.assignee_id !== undefined) {
    if (raw.assignee_id === null) {
      out.assignee_id = null;
    } else if (typeof raw.assignee_id !== "string") {
      throw new CasesError(422, "invalid_params", "assignee_id must be a string or null");
    } else {
      const trimmed = raw.assignee_id.trim();
      if (trimmed.length > 200) {
        throw new CasesError(422, "invalid_params", "assignee_id exceeds 200 characters");
      }
      out.assignee_id = trimmed ? trimmed : null;
    }
  }
  if (raw.note !== undefined && raw.note !== null) {
    if (typeof raw.note !== "string") {
      throw new CasesError(422, "invalid_params", "note must be a string");
    }
    const trimmed = raw.note.trim();
    if (trimmed.length > 1000) {
      throw new CasesError(422, "invalid_params", "note exceeds 1000 characters");
    }
    if (trimmed) out.note = trimmed;
  }
  return out;
}

export async function confirmClusterAttribution(
  runtime: CasesRuntime,
  tenantId: string,
  clusterId: string,
  raw: unknown,
  actor: CasesActor = { type: "system", id: "cases" },
): Promise<ConfirmAttributionResult> {
  const input = parseConfirmInput(raw);
  const cluster: CaseClusterRow = await getClusterRow(runtime, tenantId, clusterId);
  const category = input.root_cause_category ?? cluster.root_cause_category;
  if (!category) {
    throw new CasesError(
      422,
      "invalid_params",
      "root_cause_category is required to confirm attribution",
    );
  }
  const severity = input.severity ?? (cluster.severity as CaseSeverity) ?? "medium";
  const summary =
    input.root_cause_summary !== undefined
      ? input.root_cause_summary
      : cluster.root_cause_summary;
  const recommendation =
    input.recommendation !== undefined ? input.recommendation : cluster.recommendation;
  const assigneeId = input.assignee_id !== undefined ? input.assignee_id : cluster.assignee_id;

  const changed: string[] = [];
  if (category !== cluster.root_cause_category) changed.push("root_cause_category");
  if (severity !== cluster.severity) changed.push("severity");
  if (summary !== cluster.root_cause_summary) changed.push("root_cause_summary");
  if (recommendation !== cluster.recommendation) changed.push("recommendation");
  if (assigneeId !== cluster.assignee_id) changed.push("assignee_id");
  const override = changed.length > 0;
  const severitySource =
    input.severity !== undefined || changed.includes("severity")
      ? "human"
      : cluster.severity_source ?? "derived";

  const aiRow = await runtime.db.get<CaseAttributionRow>(
    `SELECT * FROM case_attributions
     WHERE tenant_id = ? AND cluster_id = ? AND proposed_by <> 'human'
     ORDER BY created_at DESC, id DESC LIMIT 1`,
    [tenantId, clusterId],
  );
  const now = runtimeNow(runtime);
  const attributionId = randomId("att");
  const actorId = actor.userId ?? actor.id ?? null;
  const previousValues = {
    root_cause_category: cluster.root_cause_category,
    severity: cluster.severity,
    root_cause_summary: cluster.root_cause_summary,
    recommendation: cluster.recommendation,
    assignee_id: cluster.assignee_id,
  };
  const effectiveValues = {
    root_cause_category: category,
    severity,
    root_cause_summary: summary ?? null,
    recommendation: recommendation ?? null,
    assignee_id: assigneeId,
  };
  const evidence = {
    type: override ? "human_attribution_override" : "human_attribution_confirmed",
    override_of_attribution_id: aiRow?.id ?? null,
    ai_snapshot: {
      category: cluster.root_cause_category,
      summary: cluster.root_cause_summary,
      recommendation: cluster.recommendation,
      confidence: cluster.confidence,
      severity: cluster.severity,
      assignee_id: cluster.assignee_id,
    },
    previous_values: previousValues,
    effective_values: effectiveValues,
    changed_fields: changed,
    ...(input.note ? { note: input.note } : {}),
    actor: { type: actor.type, id: actorId },
  };
  const confidence =
    changed.includes("root_cause_category") ||
    changed.includes("root_cause_summary") ||
    changed.includes("recommendation")
      ? null
      : cluster.confidence;
  await runtime.db.run(
    `INSERT INTO case_attributions (
       id, tenant_id, project_id, case_id, cluster_id, category, hypothesis, confidence,
       evidence_json, status, proposed_by, created_at
     ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, 'confirmed', 'human', ?)`,
    [
      attributionId,
      tenantId,
      cluster.project_id,
      clusterId,
      category,
      summary ?? category,
      confidence,
      JSON.stringify(evidence),
      now,
    ],
  );
  const nextStatus = cluster.status === "open" ? "attributed" : cluster.status;
  await runtime.db.run(
    `UPDATE case_clusters SET
       root_cause_category = ?, root_cause_summary = ?, recommendation = ?,
       severity = ?, severity_source = ?, assignee_id = ?, status = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ?`,
    [
      category,
      summary ?? null,
      recommendation ?? null,
      severity,
      severitySource,
      assigneeId,
      nextStatus,
      now,
      clusterId,
      tenantId,
    ],
  );
  await insertHistory(runtime, {
    tenantId,
    projectId: cluster.project_id,
    clusterId,
    actorType: actor.type,
    actorId,
    kind: "attribution",
    fromStatus: cluster.status,
    toStatus: nextStatus,
    payload: {
      type: override ? "human_attribution_override" : "human_attribution_confirmed",
      attribution_id: attributionId,
      category,
      previous_category: cluster.root_cause_category,
      severity,
      previous_severity: cluster.severity,
      assignee_id: assigneeId,
      previous_assignee_id: cluster.assignee_id,
      changed_fields: changed,
      ...(input.note ? { note: input.note } : {}),
      ai_attribution_id: aiRow?.id ?? null,
    },
    createdAt: now,
  });
  const row = await runtime.db.get<CaseAttributionRow>(
    "SELECT * FROM case_attributions WHERE id = ? AND tenant_id = ?",
    [attributionId, tenantId],
  );
  const updated = await getCluster(runtime, tenantId, clusterId);
  return {
    ...updated,
    attribution: serializeAttribution(row!),
    changed_fields: changed,
    override,
  };
}
