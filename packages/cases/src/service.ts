import { randomId } from "@verqua/platform";
import { ingestBadcases, importCases, type ImportResult } from "./ingest.js";
import { importCasesFromEval, type EvalImportResult } from "./import-eval.js";
import {
  getCasesOverview,
  type CasesOverviewOptions,
  type CasesOverviewResult,
} from "./overview.js";
import { organizeCases, type OrganizeClustersInput, type OrganizeClustersResult } from "./organize.js";
import {
  attributeCluster,
  confirmClusterAttribution,
  handoffCluster,
  type ClusterAttributionResult,
  type ClusterHandoffPayload,
  type ConfirmAttributionResult,
} from "./attribution.js";
import {
  getCluster,
  getClusterRow,
  listClusters,
  listClustersPage,
  mergeClusters,
  reclusterCluster,
  splitCluster,
  type ClusterListFilters,
  type ClusterPageResult,
  type ClusterQueryOptions,
} from "./clustering.js";
import { computeCaseInsights } from "./case-insights.js";
import { parseDaysParam, type MetricsWindow } from "./metrics.js";
import {
  handleAutopilotBriefCompleted,
  handleAutopilotTriageBrief,
  handleEvalRoundCompleted,
  handleExperimentConcluded,
  handleRulesetEvent,
} from "./events.js";
import {
  getCasesLoopFunnel,
  type CasesLoopFunnel,
} from "./funnel.js";
import {
  AUTOPILOT_BRIEF_COMPLETED_EVENT,
  AUTOPILOT_TRIAGE_BRIEF_EVENT,
  CASES_CLUSTER_CLOSED_EVENT,
  type CasesClusterClosedEventPayload,
} from "@verqua/shared";
import {
  inClause,
  runtimeNow,
  serializeCase,
  type CasesActor,
  type CasesRuntime,
  type CaseDto,
  type CaseHistoryEventRow,
  type CaseItemRow,
  type ClusterDto,
  type IngestBatchResult,
} from "./model.js";
import {
  CASE_SEVERITIES,
  CASE_SIGNAL_TYPES,
} from "./db/schema.shared.js";
import {
  autoDiagnoseBadcase,
  type AutoDiagnoseResult,
  type CaseAutoDiagnoser,
} from "./auto-diagnose.js";
import { CasesError } from "./errors.js";
import {
  confirmClusterClosure,
  getClusterVerification,
  sampleClusterSerp,
  type ClusterVerificationLinkResolver,
  type ClusterVerificationSummary,
} from "./verification.js";
import {
  createActionTicket,
  createClusterQuerySet,
  exportClusterBrief,
  exportClusterSamples,
  getClusterRouting,
  listActionTickets,
  updateActionTicket,
} from "./routing.js";
import {
  confirmMergeSuggestion,
  generateMergeSuggestions,
  ignoreMergeSuggestion,
  listMergeSuggestions,
  type MergeSuggestionPage,
} from "./merge-suggestions.js";
import {
  batchAssignCluster,
  batchCloseCases,
  batchCreateEval,
  type CaseEvalRoundCreator,
} from "./batch.js";
import {
  scanTelemetryBadcases,
  type TelemetryScanInput,
  type TelemetryScanResult,
} from "./telemetry-scan.js";
import {
  createExpandedBadcases,
  discoverSimilarBadcases,
  type DiscoverSimilarInput,
  type DiscoverSimilarResult,
  type ExpandedBadcasesResult,
} from "./query-expansion.js";
import { escapeLikePattern } from "./filters.js";

export interface CasesRouteDeps extends CasesRuntime {
  sessionSecret: string;
  autoDiagnosis?: CaseAutoDiagnoser;
  metricsReader?: CasesOverviewOptions["metricsReader"];
  evalRounds?: CaseEvalRoundCreator;
  verificationLinks?: ClusterVerificationLinkResolver;
}

export interface CaseListFilters {
  project_id?: string;
  status?: string;
  cluster_id?: string;
  query_hash?: string;
  search?: string;
  signal_type?: string;
  severity?: string;
  limit?: number;
  offset?: number;
  days?: number;
}

export interface CasePageResult {
  items: CaseDto[];
  total: number;
  limit: number;
  offset: number;
  window?: MetricsWindow;
}

export function buildCaseListFilters(
  tenantId: string,
  filters: CaseListFilters,
): { clauses: string[]; params: unknown[] } {
  const clauses = ["tenant_id = ?"];
  const params: unknown[] = [tenantId];
  if (filters.project_id) {
    clauses.push("project_id = ?");
    params.push(filters.project_id);
  }
  if (filters.status) {
    const statuses = filters.status.split(",").map((value) => value.trim()).filter(Boolean);
    if (statuses.length > 0) {
      clauses.push(`status IN (${inClause(statuses.length)})`);
      params.push(...statuses);
    }
  }
  if (filters.cluster_id) {
    clauses.push("cluster_id = ?");
    params.push(filters.cluster_id);
  }
  if (filters.query_hash) {
    clauses.push("query_hash = ?");
    params.push(filters.query_hash);
  }
  if (filters.signal_type) {
    if (!(CASE_SIGNAL_TYPES as readonly string[]).includes(filters.signal_type)) {
      throw new CasesError(422, "invalid_params", "signal_type is invalid");
    }
    clauses.push("signal_type = ?");
    params.push(filters.signal_type);
  }
  if (filters.severity) {
    if (!(CASE_SEVERITIES as readonly string[]).includes(filters.severity)) {
      throw new CasesError(422, "invalid_params", "severity is invalid");
    }
    clauses.push("severity = ?");
    params.push(filters.severity);
  }
  const search = filters.search?.trim();
  if (search) {
    if (search.length > 200) {
      throw new CasesError(422, "invalid_params", "search exceeds 200 characters");
    }
    const pattern = `%${escapeLikePattern(search.toLowerCase())}%`;
    clauses.push(
      `(LOWER(query) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(title, '')) LIKE ? ESCAPE '\\' OR LOWER(id) LIKE ? ESCAPE '\\')`,
    );
    params.push(pattern, pattern, pattern);
  }
  return { clauses, params };
}

export interface CasesServiceDeps extends CasesRuntime {}

export class CasesService {
  readonly runtime: CasesRuntime;
  private readonly unsubscribers: Array<() => void> = [];
  private started = false;

  constructor(deps: CasesServiceDeps) {
    this.runtime = deps;
    this.start();
  }

  start(): void {
    if (this.started || !this.runtime.eventBus) return;
    this.started = true;
    const bus = this.runtime.eventBus;
    this.unsubscribers.push(
      bus.on(
        "eval.round.completed",
        (event) => handleEvalRoundCompleted(this.runtime, event).catch(() => undefined),
        "cases",
      ),
      bus.on(
        "rules.ruleset.published",
        (event) => handleRulesetEvent(this.runtime, event).catch(() => undefined),
        "cases",
      ),
      bus.on(
        "rules.ruleset.rolled_back",
        (event) => handleRulesetEvent(this.runtime, event).catch(() => undefined),
        "cases",
      ),
      bus.on(
        "experiments.concluded",
        (event) => handleExperimentConcluded(this.runtime, event).catch(() => undefined),
        "cases",
      ),
      bus.on(
        AUTOPILOT_TRIAGE_BRIEF_EVENT,
        (event) => handleAutopilotTriageBrief(this.runtime, event).catch(() => undefined),
        "cases",
      ),
      bus.on(
        AUTOPILOT_BRIEF_COMPLETED_EVENT,
        (event) => handleAutopilotBriefCompleted(this.runtime, event).catch(() => undefined),
        "cases",
      ),
    );
  }

  stop(): void {
    for (const unsubscribe of this.unsubscribers.splice(0)) unsubscribe();
    this.started = false;
  }

  ingestBadcases(
    tenantId: string,
    raw: unknown,
    actor: CasesActor = { type: "system", id: "ingest" },
  ): Promise<IngestBatchResult> {
    return ingestBadcases(this.runtime, tenantId, raw, actor);
  }

  importCases(
    tenantId: string,
    raw: unknown,
    actor: CasesActor = { type: "system", id: "import" },
  ): Promise<ImportResult> {
    return importCases(this.runtime, tenantId, raw, actor);
  }

  importFromEval(
    tenantId: string,
    raw: unknown,
    actor: CasesActor = { type: "system", id: "eval_import" },
  ): Promise<EvalImportResult> {
    return importCasesFromEval(this.runtime, tenantId, raw, actor);
  }

  organizeClusters(
    tenantId: string,
    input: OrganizeClustersInput = {},
  ): Promise<OrganizeClustersResult> {
    return organizeCases(this.runtime, tenantId, input);
  }

  autoDiagnoseBadcase(
    diagnoser: CaseAutoDiagnoser,
    input: {
      tenantId: string;
      projectKey?: string;
      query: string;
      env?: "primary" | "staging";
      actor?: CasesActor;
    },
  ): Promise<AutoDiagnoseResult> {
    return autoDiagnoseBadcase(this.runtime, diagnoser, input);
  }

  batchAssignCluster(
    tenantId: string,
    raw: unknown,
    actor: CasesActor,
  ) {
    return batchAssignCluster(this.runtime, tenantId, raw, actor);
  }

  batchCloseCases(tenantId: string, raw: unknown, actor: CasesActor) {
    return batchCloseCases(this.runtime, tenantId, raw, actor);
  }

  batchCreateEval(
    tenantId: string,
    raw: unknown,
    actor: CasesActor,
    evalCreator?: CaseEvalRoundCreator,
  ) {
    return batchCreateEval(this.runtime, tenantId, raw, actor, evalCreator);
  }

  scanTelemetry(
    tenantId: string,
    raw: unknown,
    actor: CasesActor = { type: "system", id: "telemetry_scan" },
    options: { metricsReader?: TelemetryScanInput["metricsReader"] } = {},
  ): Promise<TelemetryScanResult> {
    const body =
      raw && typeof raw === "object" && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : {};
    const projectKey =
      typeof body.project_id === "string" && body.project_id.trim()
        ? body.project_id.trim()
        : undefined;
    const days = body.days as number | undefined;
    const env = body.env as string | undefined;
    const thresholds = body.thresholds as TelemetryScanInput["thresholds"];
    const minPv = body.min_pv as number | undefined;
    const limit = body.limit as number | undefined;
    const dryRun = body.dry_run as boolean | undefined;
    const idempotencyKey = body.idempotency_key as string | undefined;
    return scanTelemetryBadcases(this.runtime, {
      tenantId,
      ...(projectKey ? { projectKey } : {}),
      ...(days !== undefined ? { days } : {}),
      ...(env !== undefined ? { env } : {}),
      ...(thresholds !== undefined ? { thresholds } : {}),
      ...(minPv !== undefined ? { min_pv: minPv } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(dryRun !== undefined ? { dryRun } : {}),
      ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
      ...(options.metricsReader ? { metricsReader: options.metricsReader } : {}),
      actor,
    });
  }

  getOverview(
    tenantId: string,
    projectId: string,
    options: CasesOverviewOptions = {},
  ): Promise<CasesOverviewResult> {
    return getCasesOverview(this.runtime, tenantId, projectId, options);
  }

  listCases(
    tenantId: string,
    filters: CaseListFilters = {},
  ): Promise<CaseDto[]> {
    return this.listCasesPage(tenantId, filters).then((page) => page.items);
  }

  async listCasesPage(
    tenantId: string,
    filters: CaseListFilters = {},
    options: {
      metricsReader?: CasesRouteDeps["metricsReader"];
      now?: Date;
    } = {},
  ): Promise<CasePageResult> {
    const { clauses, params } = buildCaseListFilters(tenantId, filters);
    const days = parseDaysParam(filters.days);
    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
    const offset = Math.max(filters.offset ?? 0, 0);
    const countRow = await this.runtime.db.get<{ total: number | string }>(
      `SELECT COUNT(*) AS total FROM case_items WHERE ${clauses.join(" AND ")}`,
      params,
    );
    const rows = await this.runtime.db.all<CaseItemRow>(
      `SELECT * FROM case_items
       WHERE ${clauses.join(" AND ")}
       ORDER BY affected_pv DESC, created_at DESC, id ASC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );
    const insights = await computeCaseInsights(this.runtime, tenantId, rows, {
      ...(options.metricsReader ? { metricsReader: options.metricsReader } : {}),
      days,
      ...(options.now ? { now: options.now } : {}),
    });
    return {
      items: rows.map((row) => {
        const extras = insights.extras.get(row.id);
        return serializeCase(
          row,
          extras
            ? {
                stored_affected_pv: extras.stored_affected_pv,
                pv: extras.pv,
                pv_source: extras.pv_source,
                metrics: extras.metrics,
                metrics_window: extras.metrics_window,
                offline_metrics: extras.offline_metrics,
                provenance: extras.provenance,
              }
            : {},
        );
      }),
      total: Number(countRow?.total ?? 0),
      limit,
      offset,
      window: insights.window,
    };
  }

  async getCase(
    tenantId: string,
    caseId: string,
    options: {
      metricsReader?: CasesRouteDeps["metricsReader"];
      days?: number;
      now?: Date;
    } = {},
  ): Promise<CaseDto> {
    const row = await this.runtime.db.get<CaseItemRow>(
      "SELECT * FROM case_items WHERE id = ? AND tenant_id = ?",
      [caseId, tenantId],
    );
    if (!row) throw new CasesError(404, "not_found", "Case not found");
    const days = parseDaysParam(options.days);
    const insights = await computeCaseInsights(this.runtime, tenantId, [row], {
      ...(options.metricsReader ? { metricsReader: options.metricsReader } : {}),
      days,
      ...(options.now ? { now: options.now } : {}),
    });
    const extras = insights.extras.get(row.id);
    return serializeCase(
      row,
      extras
        ? {
            stored_affected_pv: extras.stored_affected_pv,
            pv: extras.pv,
            pv_source: extras.pv_source,
            metrics: extras.metrics,
            metrics_window: extras.metrics_window,
            offline_metrics: extras.offline_metrics,
            provenance: extras.provenance,
          }
        : {},
    );
  }

  async listClusterEvents(
    tenantId: string,
    clusterId: string,
  ): Promise<
    Array<{
      id: string;
      actor_type: string;
      actor_id: string | null;
      kind: string;
      from_status: string | null;
      to_status: string | null;
      payload: unknown;
      created_at: string;
    }>
  > {
    await getClusterRow(this.runtime, tenantId, clusterId);
    const rows = await this.runtime.db.all<CaseHistoryEventRow>(
      `SELECT * FROM case_history_events
       WHERE tenant_id = ? AND cluster_id = ?
       ORDER BY created_at DESC, id DESC LIMIT 100`,
      [tenantId, clusterId],
    );
    return rows.map((row) => ({
      id: row.id,
      actor_type: row.actor_type,
      actor_id: row.actor_id,
      kind: row.kind,
      from_status: row.from_status,
      to_status: row.to_status,
      payload: row.payload_json ? JSON.parse(row.payload_json) : null,
      created_at: row.created_at,
    }));
  }

  listClusters(
    tenantId: string,
    filters: ClusterListFilters = {},
    options: ClusterQueryOptions = {},
  ): Promise<ClusterDto[]> {
    return listClusters(this.runtime, tenantId, filters, options);
  }

  listClustersPage(
    tenantId: string,
    filters: ClusterListFilters = {},
    options: ClusterQueryOptions = {},
  ): Promise<ClusterPageResult> {
    return listClustersPage(this.runtime, tenantId, filters, options);
  }

  getLoopFunnel(
    tenantId: string,
    projectId: string,
    options: { days?: number; now?: Date } = {},
  ): Promise<CasesLoopFunnel> {
    return getCasesLoopFunnel(this.runtime, tenantId, projectId, options);
  }

  getCluster(
    tenantId: string,
    clusterId: string,
    options: ClusterQueryOptions & { days?: number } = {},
  ): Promise<ClusterDto> {
    return getCluster(this.runtime, tenantId, clusterId, options);
  }

  listMergeSuggestions(
    tenantId: string,
    filters: { project_id?: string; limit?: number; offset?: number } = {},
  ): Promise<MergeSuggestionPage> {
    return listMergeSuggestions(this.runtime, tenantId, filters);
  }

  refreshMergeSuggestions(
    tenantId: string,
    input: { project_id?: string; threshold?: number } = {},
  ) {
    return generateMergeSuggestions(this.runtime, tenantId, {
      ...(input.project_id ? { projectId: input.project_id } : {}),
      ...(input.threshold !== undefined ? { threshold: input.threshold } : {}),
    });
  }

  confirmMergeSuggestion(
    tenantId: string,
    suggestionId: string,
    input: { projectKey?: unknown; actor?: CasesActor } = {},
  ) {
    return confirmMergeSuggestion(this.runtime, tenantId, suggestionId, input);
  }

  ignoreMergeSuggestion(
    tenantId: string,
    suggestionId: string,
    input: { projectKey?: unknown; actor?: CasesActor } = {},
  ) {
    return ignoreMergeSuggestion(this.runtime, tenantId, suggestionId, input);
  }

  mergeClusters(
    tenantId: string,
    input: { cluster_ids: string[]; target_cluster_id?: string },
  ) {
    return mergeClusters(this.runtime, tenantId, input);
  }

  splitCluster(
    tenantId: string,
    input: { cluster_id: string; case_ids: string[]; target_cluster_id?: string; title?: string },
  ) {
    return splitCluster(this.runtime, tenantId, input);
  }

  reclusterCluster(tenantId: string, clusterId: string) {
    return reclusterCluster(this.runtime, tenantId, clusterId);
  }

  attributeCluster(
    tenantId: string,
    clusterId: string,
    options: { forceRule?: boolean } = {},
  ): Promise<ClusterAttributionResult> {
    return attributeCluster(this.runtime, tenantId, clusterId, options);
  }

  confirmClusterAttribution(
    tenantId: string,
    clusterId: string,
    raw: unknown,
    actor: CasesActor = { type: "system", id: "cases" },
  ): Promise<ConfirmAttributionResult> {
    return confirmClusterAttribution(this.runtime, tenantId, clusterId, raw, actor);
  }

  getClusterVerification(
    tenantId: string,
    clusterId: string,
    options: {
      days?: number;
      env?: "primary" | "staging";
      metricsReader?: CasesRouteDeps["metricsReader"];
      linkResolver?: ClusterVerificationLinkResolver;
    } = {},
  ): Promise<ClusterVerificationSummary> {
    return getClusterVerification(this.runtime, tenantId, clusterId, options);
  }

  sampleClusterSerp(
    tenantId: string,
    clusterId: string,
    raw: unknown,
    diagnoser: CasesRouteDeps["autoDiagnosis"],
    actor: CasesActor = { type: "system", id: "cases" },
  ) {
    return sampleClusterSerp(this.runtime, diagnoser, tenantId, clusterId, raw, actor);
  }

  confirmClusterClosure(
    tenantId: string,
    clusterId: string,
    raw: unknown,
    actor: CasesActor = { type: "system", id: "cases" },
    options: {
      metricsReader?: CasesRouteDeps["metricsReader"];
      linkResolver?: ClusterVerificationLinkResolver;
    } = {},
  ) {
    return confirmClusterClosure(this.runtime, tenantId, clusterId, raw, actor, options);
  }

  getClusterRouting(tenantId: string, clusterId: string) {
    return getClusterRouting(this.runtime, tenantId, clusterId);
  }

  discoverSimilarBadcases(
    tenantId: string,
    input: Omit<DiscoverSimilarInput, "tenantId" | "metricsReader" | "now">,
    options: {
      diagnoser?: CasesRouteDeps["autoDiagnosis"];
      metricsReader?: CasesRouteDeps["metricsReader"];
      now?: Date;
    } = {},
  ): Promise<DiscoverSimilarResult> {
    return discoverSimilarBadcases(this.runtime, options.diagnoser, {
      tenantId,
      ...input,
      ...(options.metricsReader ? { metricsReader: options.metricsReader } : {}),
      ...(options.now ? { now: options.now } : {}),
    });
  }

  createExpandedBadcases(
    tenantId: string,
    clusterId: string,
    raw: unknown,
    actor: CasesActor = { type: "system", id: "cases_expansion" },
  ): Promise<ExpandedBadcasesResult> {
    return createExpandedBadcases(this.runtime, tenantId, clusterId, raw, actor);
  }

  createClusterQuerySet(tenantId: string, clusterId: string, raw: unknown, actor?: CasesActor) {
    return createClusterQuerySet(this.runtime, tenantId, clusterId, raw, actor);
  }

  createActionTicket(tenantId: string, clusterId: string, raw: unknown, actor?: CasesActor) {
    return createActionTicket(this.runtime, tenantId, clusterId, raw, actor);
  }

  listActionTickets(tenantId: string, clusterId: string) {
    return listActionTickets(this.runtime, tenantId, clusterId);
  }

  updateActionTicket(tenantId: string, ticketId: string, raw: unknown, actor?: CasesActor) {
    return updateActionTicket(this.runtime, tenantId, ticketId, raw, actor);
  }

  exportClusterSamples(
    tenantId: string,
    clusterId: string,
    options: { format?: string; projectKey?: string; include_user_context?: boolean } = {},
  ) {
    return exportClusterSamples(this.runtime, tenantId, clusterId, options);
  }

  exportClusterBrief(
    tenantId: string,
    clusterId: string,
    options: { format?: string; ticketId?: string; projectKey?: string } = {},
  ) {
    return exportClusterBrief(this.runtime, tenantId, clusterId, options);
  }

  handoffCluster(
    tenantId: string,
    clusterId: string,
    actor: CasesActor = { type: "system", id: "cases" },
  ): Promise<{
    cluster_id: string;
    payload: ClusterHandoffPayload;
    published: boolean;
    event_id?: string;
  }> {
    return handoffCluster(this.runtime, tenantId, clusterId, actor);
  }

  async updateClusterStatus(
    tenantId: string,
    clusterId: string,
    status: string,
  ): Promise<ClusterDto> {
    const row = await getClusterRow(this.runtime, tenantId, clusterId);
    if (row.status === status) return getCluster(this.runtime, tenantId, clusterId);
    const now = runtimeNow(this.runtime);
    await this.runtime.db.run(
      "UPDATE case_clusters SET status = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
      [status, now, clusterId, tenantId],
    );
    await this.runtime.db.run(
      `INSERT INTO case_history_events
        (id, tenant_id, project_id, case_id, cluster_id, actor_type, actor_id, kind, from_status, to_status, payload_json, created_at)
       VALUES (?, ?, ?, NULL, ?, 'system', NULL, 'transition', ?, ?, ?, ?)`,
      [
        randomId("cev"),
        tenantId,
        row.project_id,
        clusterId,
        row.status,
        status,
        JSON.stringify({ type: "cluster.status_updated" }),
        now,
      ],
    );
    if (status === "closed" && this.runtime.eventBus) {
      const payload: CasesClusterClosedEventPayload = {
        cluster_id: clusterId,
        project_id: row.project_id,
        source: "status_updated",
        note: null,
        closed_by: null,
        closed_at: now,
      };
      await this.runtime.eventBus
        .publish({
          type: CASES_CLUSTER_CLOSED_EVENT,
          tenantId,
          projectId: row.project_id,
          source: "cases",
          payload,
        })
        .catch(() => undefined);
    }
    return getCluster(this.runtime, tenantId, clusterId);
  }

  handleEvalRoundCompleted(event: Parameters<typeof handleEvalRoundCompleted>[1]) {
    return handleEvalRoundCompleted(this.runtime, event);
  }

  handleRulesetEvent(event: Parameters<typeof handleRulesetEvent>[1]) {
    return handleRulesetEvent(this.runtime, event);
  }

  handleExperimentConcluded(event: Parameters<typeof handleExperimentConcluded>[1]) {
    return handleExperimentConcluded(this.runtime, event);
  }
}

export function createCasesService(deps: CasesServiceDeps): CasesService {
  return new CasesService(deps);
}
